// The object behind a KV namespace. Times are in seconds, as in KV itself.

/// An entry behind a KV key: its blob, its size, and its metadata as text.
interface KvEntry extends BlobRef {
  metadata: string;
}
_SYSTEM.$KV = class $KV extends _BlobStore {
  constructor(ctx: DurableObjectCtx, env: Env) {
    super(ctx, env);
    this._sql("CREATE TABLE IF NOT EXISTS entries(key TEXT PRIMARY KEY, blob INTEGER NOT NULL, size INTEGER NOT NULL, metadata TEXT NOT NULL, expires INTEGER) WITHOUT ROWID");
    this._sql("CREATE INDEX IF NOT EXISTS entries_expires ON entries(expires)");
  }

  _find(key: string): KvEntry | null {
    return this._sql("SELECT blob AS id, size, metadata FROM entries WHERE key = ? AND (expires IS NULL OR expires > ?)", key, Date.now() / 1000)[0] as unknown as KvEntry ?? null;
  }

  async read(key: string): Promise<{ result: { metadata: unknown; size: number }; body: ReadableStream } | null> {
    const entry = this._find(key);
    if (entry === null) return null;
    return { result: { metadata: JSON.parse(entry.metadata), size: entry.size }, body: this._read([entry], 0, entry.size) };
  }

  async write(key: string, metadata: unknown, expires: unknown, limit: number, body: BlobBody): Promise<void> {
    let blob: BlobRef;
    try {
      blob = await this._write(body, limit);
    } catch (e) {
      if (e instanceof RangeError && e.message.startsWith("The value is larger than ")) {
        throw new Error(`KV PUT failed: 413 Value length exceeds limit of ${limit}.`);
      }
      throw e;
    }
    this._drop(key);
    this._sql("INSERT INTO entries VALUES (?, ?, ?, ?, ?)", key, blob.id, blob.size, JSON.stringify(metadata), expires);
    this._use(blob);
    await this._schedule();
  }

  async remove(key: string): Promise<void> {
    this._drop(key);
    await this._schedule();
  }
  _drop(key: string): void { for (const blob of this._sql("DELETE FROM entries WHERE key = ? RETURNING blob AS id", key)) this._release(blob as unknown as BlobRef); }

  async list(prefix: string, limit: number, cursor: string | null): Promise<{ keys: unknown[]; list_complete: boolean; cursor?: string; cacheStatus: null }> {
    let range: unknown[];
    try {
      range = _keyRange(prefix, cursor);
    } catch {
      throw new Error("KV GET failed: 400 Invalid cursor.");
    }
    const rows = this._sql("SELECT key, metadata, expires FROM entries WHERE " + _KEY_RANGE + " AND (expires IS NULL OR expires > ?) ORDER BY key LIMIT ?",
      ...range, Date.now() / 1000, limit + 1);
    const keys = rows.slice(0, limit).map(({ key, metadata, expires }) => {
      const entry: { name: string; expiration?: unknown; metadata?: unknown } = { name: key as string };
      if (expires !== null) entry.expiration = expires;
      if (metadata !== "null") entry.metadata = JSON.parse(metadata as string);
      return entry;
    });
    if (rows.length <= limit) return { keys, list_complete: true, cacheStatus: null };
    return { keys, list_complete: false, cursor: _toCursor((keys.at(-1) as { name: string }).name), cacheStatus: null };
  }

  _nextExpiry(): number | null {
    const [{ expires }] = this._sql("SELECT MIN(expires) AS expires FROM entries");
    return expires === null ? null : (expires as number) * 1000;
  }
  _expire(): void { for (const blob of this._sql("DELETE FROM entries WHERE expires <= ? RETURNING blob AS id", Date.now() / 1000)) this._release(blob as unknown as BlobRef); }

  // The operator data plane: POST http://admin/kv/<action> with a JSON body, behind
  // front's bearer token. Only front writes these URLs, and this object is the namespace
  // the path named. Reads stream the stored bytes; writes take base64 or text.
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.host !== "admin" || !url.pathname.startsWith("/kv/")) return super.fetch(request);
    try {
      return await this._admin(url.pathname.slice("/kv/".length), request);
    } catch (e) {
      return _adminFail(e);
    }
  }

  async _admin(op: string, request: Request): Promise<Response> {
    const input = await _adminBody(request, 64 << 20);
    _adminScope(input, "namespace", this.ctx);
    if (op === "get") {
      const key = _adminKvKey(_adminString(input, "key"));
      const found = await this.read(key);
      if (found === null) return _adminFail(null, "not_found");
      const meta = _utf8(JSON.stringify(found.result.metadata)).toBase64();
      return new Response(found.body, { headers: { "content-length": String(found.result.size), "x-blade-metadata": meta } });
    }
    if (op === "put" || op === "bulk-put") {
      const items = op === "put" ? [input] : input.items;
      if (!Array.isArray(items) || items.length === 0) throw new Error('"items" must be a non-empty array');
      for (const [index, item] of items.entries()) {
        if (!item || typeof item !== "object") throw new Error(`item ${index} must be an object`);
        await this._adminWrite(item, String(index));
      }
      return Response.json(op === "put" ? { ok: true } : { written: items.length });
    }
    if (op === "delete" || op === "bulk-delete") {
      const keys = op === "delete" ? [input.key] : input.keys;
      if (!Array.isArray(keys) || keys.length === 0) throw new Error('"keys" must be a non-empty array of strings');
      for (const key of keys) await this.remove(_adminKvKey(key));
      return Response.json(op === "delete" ? { ok: true } : { deleted: keys.length });
    }
    if (op === "list") {
      const prefix = input.prefix === undefined ? "" : input.prefix;
      if (typeof prefix !== "string") throw new Error('"prefix" must be a string');
      const limit: unknown = input.limit === undefined ? 1000 : input.limit;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 1000) {
        throw new Error(`KV GET failed: 400 Invalid key_count_limit of ${String(limit)}. Please specify an integer less than 1000.`);
      }
      const cursor = input.cursor === undefined || input.cursor === null ? null : input.cursor;
      if (cursor !== null && typeof cursor !== "string") throw new Error('"cursor" must be a string');
      return Response.json(await this.list(prefix, limit, cursor));
    }
    if (op === "info") {
      const [{ count, size }] = this._sql("SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS size FROM entries");
      return Response.json({ count, size });
    }
    return _adminFail(null, "not_found");
  }

  // One operator write: the binding's checks, so the two callers cannot disagree.
  async _adminWrite(input: object, what: string): Promise<void> {
    if (!("key" in input)) throw new Error(`item ${what} needs a "key" string`);
    const key = _adminKvKey(input.key);
    let bytes: Uint8Array;
    if ("value_base64" in input) {
      if (typeof input.value_base64 !== "string") throw new Error(`item ${what} needs "value_base64" to be a string`);
      bytes = Uint8Array.fromBase64(input.value_base64);
    } else if ("value" in input) {
      if (typeof input.value !== "string") throw new Error(`item ${what} needs "value" to be a string`);
      bytes = new TextEncoder().encode(input.value);
    } else {
      throw new Error(`item ${what} needs "value" or "value_base64"`);
    }
    const metadata = "metadata" in input ? input.metadata : null;
    const metaLength = new TextEncoder().encode(JSON.stringify(metadata)).length;
    if (metaLength > 1024) throw new Error(`KV PUT failed: 413 Metadata length exceeds limit of 1024.`);
    const now = Math.floor(Date.now() / 1000);
    let expires: number | null = null;
    if ("expirationTtl" in input && input.expirationTtl !== undefined && input.expirationTtl !== null) {
      if (typeof input.expirationTtl !== "number" || !Number.isFinite(input.expirationTtl) || input.expirationTtl < 60) {
        throw new Error(`KV PUT failed: 400 Invalid expiration_ttl. Expiration TTL must be at least 60.`);
      }
      expires = now + Math.floor(input.expirationTtl);
    } else if ("expiration" in input && input.expiration !== undefined && input.expiration !== null) {
      if (typeof input.expiration !== "number" || !Number.isInteger(input.expiration) || input.expiration <= now) {
        throw new Error(`KV PUT failed: 400 Invalid expiration. Please specify integer greater than the current number of seconds since the UNIX epoch.`);
      }
      if (input.expiration < now + 60) {
        throw new Error(`KV PUT failed: 400 Invalid expiration. Expiration times must be at least 60 seconds in the future.`);
      }
      expires = input.expiration;
    }
    // The store reads the body as a stream, the way the fetch transport delivers one.
    const stream = new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } });
    await this.write(key, metadata, expires, 26214400, stream);
  }
};

// A KV key is a short non-empty string, as the binding demands.
const _adminKvKey = (key: unknown): string => {
  if (typeof key !== "string" || key === "") throw new Error("a key must be a string that is not empty");
  if (new TextEncoder().encode(key).length > 512) throw new Error("KV failed: 414 UTF-8 encoded key length exceeds key length limit of 512.");
  return key;
};
