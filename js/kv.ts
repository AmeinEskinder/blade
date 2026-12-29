// Workers KV, kept by js/system/kv.ts.

const _MAX_KV_VALUE = 26214400;
const _MAX_KV_KEY = 512;
const _MAX_KV_METADATA = 1024;
const _UNKNOWN_KV_TYPE = 'Unknown response type. Possible types are "text", "arrayBuffer", "json", and "stream".';

const _checkKvKey = (key: unknown, op: string): string => {
  if (typeof key !== "string") throw new TypeError("Key name must be a string.");
  if (key === "") throw new TypeError("Key name cannot be empty.");
  if (key === "." || key === "..") throw new TypeError(`"${key}" is not allowed as a key name.`);
  const len = new TextEncoder().encode(key).length;
  if (len > _MAX_KV_KEY) throw new Error(`KV ${op} failed: 414 UTF-8 encoded length of ${len} exceeds key length limit of ${_MAX_KV_KEY}.`);
  return key;
};

const _kvType = (options: unknown): string => {
  if (options === undefined || options === null) return "text";
  const raw = typeof options === "object" || typeof options === "function"
    ? (options as { type?: unknown }).type ?? "text"
    : String(options);
  if (raw !== "text" && raw !== "json" && raw !== "arrayBuffer" && raw !== "stream") {
    throw new TypeError(_UNKNOWN_KV_TYPE);
  }
  return raw;
};

const _kvAs = async (response: Response, size: number, type: string): Promise<unknown> => {
  if (type === "stream") return response.body;
  if (type === "arrayBuffer") {
    if (size === 0) return new ArrayBuffer(0);
    const out = new Uint8Array(size);
    const reader = (response.body as ReadableStream).getReader();
    let at = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value as Uint8Array;
      out.set(chunk, at);
      at += chunk.length;
    }
    return at === size ? out.buffer : out.slice(0, at).buffer;
  }
  return await (response as unknown as Record<string, () => unknown>)[type]();
};

const _kvBody = (value: unknown): ReadableStream | Uint8Array => {
  if (value instanceof ReadableStream) {
    const reader = value.getReader();
    return new ReadableStream({
      async pull(controller) {
        const { done, value: chunk } = await reader.read();
        if (done) return controller.close();
        if (typeof chunk === "string") controller.enqueue(new TextEncoder().encode(chunk));
        else if (chunk instanceof ArrayBuffer || ArrayBuffer.isView(chunk)) controller.enqueue(_view(chunk));
        else throw new TypeError("A body stream must produce bytes");
      },
      cancel(reason) { return reader.cancel(reason); },
    });
  }
  let bytes: Uint8Array;
  if (typeof value === "string") bytes = new TextEncoder().encode(value);
  else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) bytes = _view(value);
  else throw new TypeError("KV put() accepts only strings, ArrayBuffers, ArrayBufferViews, and ReadableStreams as values.");
  if (bytes.byteLength > _MAX_KV_VALUE) {
    throw new Error(`KV PUT failed: 413 Value length of ${bytes.byteLength} exceeds limit of ${_MAX_KV_VALUE}.`);
  }
  // Stream large buffers without cloning them inside `new Request`.
  return bytes.byteLength > _INLINE ? _asStream(bytes) : bytes;
};

class KvNamespace {
  #stub: ReturnType<typeof _systemStub>;
  constructor(key: symbol, id: string) {
    _requireInternal(key);
    this.#stub = _systemStub("$KV", id, ["remove", "list"]);
  }
  async #read(key: unknown, type: string, op: string): Promise<{ value: unknown; metadata: unknown; found: boolean }> {
    const { result, response } = await _callStore(this.#stub, "read", [_checkKvKey(key, op)]);
    if (result === null) return { value: null, metadata: null, found: false };
    const meta = result as { metadata: unknown; size: number };
    return { value: await _kvAs(response, meta.size, type), metadata: meta.metadata, found: true };
  }
  async #readAny(key: unknown, options: unknown, withMeta: boolean): Promise<unknown> {
    const type = _kvType(options);
    if (!Array.isArray(key)) {
      const { value, metadata } = await this.#read(key, type, "GET");
      return withMeta ? { value, metadata, cacheStatus: null } : value;
    }
    if (key.length < 1) throw new Error("KV GET_BULK failed: 400 You must request a minimum of 1 key");
    if (key.length > 100) throw new Error("KV GET_BULK failed: 400 You can request a maximum of 100 keys");
    return new Map(await Promise.all(key.map(async (k): Promise<[unknown, unknown]> => {
      const entry = await this.#read(k, type, "GET");
      if (!withMeta) return [k, entry.value];
      return [k, entry.found ? { value: entry.value, metadata: entry.metadata } : null];
    })));
  }
  get(key: unknown, options?: unknown): Promise<unknown> { return this.#readAny(key, options, false); }
  getWithMetadata(key: unknown, options?: unknown): Promise<unknown> { return this.#readAny(key, options, true); }
  async put(key: unknown, value: unknown, options?: unknown): Promise<void> {
    const { expiration, expirationTtl, metadata = null } = _checkDict(options, "put", "KvNamespace", 3, "PutOptions");
    _checkKvKey(key, "PUT");
    const now = Math.floor(Date.now() / 1000);
    let expires: number | null = null;
    if (expirationTtl !== undefined) {
      if (typeof expirationTtl !== "number" || !Number.isFinite(expirationTtl) || expirationTtl < 60) {
        throw new Error(`KV PUT failed: 400 Invalid expiration_ttl of ${String(expirationTtl)}. Expiration TTL must be at least 60.`);
      }
      expires = now + Math.floor(expirationTtl);
    } else if (expiration !== undefined) {
      if (typeof expiration !== "number" || !Number.isInteger(expiration) || expiration <= now) {
        throw new Error(`KV PUT failed: 400 Invalid expiration of ${String(expiration)}. Please specify integer greater than the current number of seconds since the UNIX epoch.`);
      }
      if (expiration < now + 60) {
        throw new Error(`KV PUT failed: 400 Invalid expiration of ${expiration}. Expiration times must be at least 60 seconds in the future.`);
      }
      expires = expiration;
    }
    const metaLen = new TextEncoder().encode(JSON.stringify(metadata)).length;
    if (metaLen > _MAX_KV_METADATA) {
      throw new Error(`KV PUT failed: 413 Metadata length of ${metaLen} exceeds limit of ${_MAX_KV_METADATA}.`);
    }
    await _callStore(this.#stub, "write", [key, metadata, expires, _MAX_KV_VALUE], _kvBody(value));
  }
  async delete(key: unknown): Promise<void> { await this.#stub.remove(_checkKvKey(key, "DELETE")); }
  async list(options?: unknown): Promise<unknown> {
    const { prefix = "", limit, cursor } = _checkDict(options, "list", "KvNamespace", 1, "ListOptions");
    const count = limit === undefined ? 1000 : Number(limit);
    if (!Number.isInteger(count) || count < 1 || count > 1000) {
      throw new Error(`KV GET failed: 400 Invalid key_count_limit of ${String(limit)}. Please specify an integer less than 1000.`);
    }
    return await this.#stub.list(prefix ?? "", count, cursor || null);
  }
}
_bindingClass(KvNamespace);
_BINDINGS.kv = ({ id }: { id: string }) => new KvNamespace(_internal, id);
