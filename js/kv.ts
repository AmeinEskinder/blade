// Workers KV, kept by js/system/kv.ts.

const _MAX_KV_VALUE = 26214400;

/// What a KV read answers: the value in the asked form, its metadata, and no cache status.
interface KvRead {
  value: unknown;
  metadata: unknown;
  cacheStatus: null;
}
const _kvAs = async (response: Response, type: string = "text"): Promise<unknown> => {
  if (type === "stream") return response.body;
  if (type !== "text" && type !== "json" && type !== "arrayBuffer") throw new TypeError("Unknown type " + type);
  return await (response as unknown as Record<string, () => unknown>)[type as string]();
};

interface KvPutOptions {
  expiration?: unknown;
  expirationTtl?: unknown;
  metadata?: unknown;
}
interface KvNamespaceListOptions {
  prefix?: unknown;
  limit?: unknown;
  cursor?: unknown;
}
_BINDINGS.kv = ({ id }: { id: string }): unknown => {
  const stub = _systemStub("$KV", id, ["remove", "list"]);
  const read = async (key: unknown, options?: unknown): Promise<KvRead> => {
    const type = typeof options === "string" ? options : (options as { type?: string } | undefined)?.type;
    const { result, response } = await _callStore(stub, "read", [_checkStoreKey(key, 512)]);
    if (result === null) return { value: null, metadata: null, cacheStatus: null };
    return { value: await _kvAs(response, type), metadata: (result as { metadata: unknown }).metadata, cacheStatus: null };
  };
  const readAny = async (key: unknown, options: unknown, pick: (found: KvRead) => unknown): Promise<unknown> => {
    if (!Array.isArray(key)) return pick(await read(key, options));
    if (key.length > 100) throw new RangeError("get() takes at most 100 keys");
    return new Map(await Promise.all(key.map(async (k): Promise<[unknown, unknown]> => [k, pick(await read(k, options))])));
  };
  return {
    get: (key: unknown, options?: unknown): Promise<unknown> => readAny(key, options, ({ value }) => value),
    getWithMetadata: (key: unknown, options?: unknown): Promise<unknown> => readAny(key, options, (found) => found),
    async put(key: unknown, value: unknown, { expiration, expirationTtl, metadata = null }: KvPutOptions = {}): Promise<void> {
      _checkStoreKey(key, 512);
      const now = Math.floor(Date.now() / 1000);
      const expires = expiration ?? (expirationTtl === undefined ? null : now + (expirationTtl as number));
      if (expires !== null && !(Number.isInteger(expires) && (expires as number) >= now + 60)) throw new RangeError("A value must expire at least 60 seconds from now");
      if (new TextEncoder().encode(JSON.stringify(metadata)).length > 1024) throw new RangeError("Metadata holds at most 1024 bytes as JSON");
      await _callStore(stub, "write", [key, metadata, expires, _MAX_KV_VALUE], _storable(value, _MAX_KV_VALUE));
    },
    delete: async (key: unknown): Promise<void> => { await stub.remove(_checkStoreKey(key, 512)); },
    list: async ({ prefix = "", limit, cursor }: KvNamespaceListOptions = {}): Promise<unknown> =>
      await stub.list(prefix ?? "", _listLimit(limit as number), cursor || null),
  };
};
