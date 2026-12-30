// The object behind an R2 bucket. A stored object is a list of blobs: one, or the parts of a
// multipart upload, which completing it therefore does not copy.

const _NOTHING = new Uint8Array(0);
const _UPLOAD_MS = 7 * 86400000;
const _MIN_PART = 5242880;

const _newEtag = (): string => crypto.getRandomValues(new Uint8Array(16)).toHex();
interface R2Integrity {
  check: R2Checksum | null;
  ssecKeyMd5?: string;
}
const _integrity = (row: SqlRow): R2Integrity => row.integrity == null ? { check: null } : JSON.parse(String(row.integrity));
const _objectOf = (row: SqlRow): R2ObjectData => ({
  key: String(row.key), version: String(row.version), size: Number(row.size), etag: String(row.etag), uploaded: new Date(Number(row.uploaded)),
  http: _httpMetadata(_decode(String(row.http))), custom: _customMetadata(_decode(String(row.custom))), ..._integrity(row),
});

const _md5 = (bytes: Uint8Array): string => {
  const digest = __bless_crypto(bytes, "digest", "MD5");
  if (typeof digest !== "string") throw new Error("Cannot compute MD5");
  return Uint8Array.fromBase64(digest).toHex();
};
const _fingerprint = (secret: string | null): string | undefined =>
  secret === null ? undefined : _md5(Uint8Array.fromBase64(secret));
const _checkSecret = (row: SqlRow, secret: string | null, op: string): void => {
  if (_integrity(row).ssecKeyMd5 !== _fingerprint(secret)) throw new Error(op + ": The provided SSE-C key does not match the object.");
};

// Each piece carries a fresh 96-bit nonce and a 128-bit tag. Authenticate the object name,
// blob and plaintext offset too, so another piece cannot take this one's place.
const _r2Cipher = (op: "seal" | "open", key: string, secret: string | null): ChunkTransform | undefined => {
  if (secret === null) return undefined;
  return (bytes, id, at) => {
    const iv = op === "seal" ? crypto.getRandomValues(new Uint8Array(12)) : bytes.subarray(0, 12);
    const aad = _utf8(JSON.stringify([key, id, at]));
    const out = __bless_crypto(op === "seal" ? bytes : bytes.subarray(12), op, secret, iv.toBase64(), aad.toBase64(), 128);
    if (typeof out !== "string") throw new Error("R2 chunk authentication failed");
    const result = Uint8Array.fromBase64(out);
    return op === "seal" ? _join([iv, result]) : result;
  };
};

// The host keeps only the hash state. Give the slot back on a broken stream too.
class _R2Digest {
  declare _prefix: string;
  declare _slot: number;
  constructor(algorithm: R2Algorithm) {
    this._prefix = algorithm === "md5" ? "md5" : "shaDigest";
    const slot: unknown = __bless_crypto(_NOTHING, this._prefix + "New", algorithm);
    if (typeof slot !== "number") throw new Error("Too many concurrent uploads");
    this._slot = slot;
  }
  update(bytes: Uint8Array): void {
    if (!__bless_crypto(bytes, this._prefix + "Update", this._slot)) throw new Error("Digest state was lost");
  }
  finish(): string {
    const encoded = __bless_crypto(_NOTHING, this._prefix + "Final", this._slot);
    this._slot = 0;
    if (typeof encoded !== "string") throw new Error("Digest state was lost");
    return Uint8Array.fromBase64(encoded).toHex();
  }
  drop(): void { if (this._slot) __bless_crypto(_NOTHING, this._prefix + "Drop", this._slot); }
}
const _verifyChecksum = (check: R2Checksum, actual: string, op: string): void => {
  if (check.hex === actual) return;
  const [name] = _R2_CHECKS[check.algorithm];
  throw new Error(`${op}: The ${name} checksum you specified did not match what we received.\nYou provided a ${name} checksum with value: ${check.hex}\nActual ${name} was: ${actual} (10037)`);
};

/// A condition as `_r2Condition` answers it: etags and dates an object must match.
interface R2Condition {
  etagMatches?: unknown;
  etagDoesNotMatch?: unknown;
  uploadedBefore?: Date;
  uploadedAfter?: Date;
}
const _meets = (condition: unknown, row: SqlRow | null): boolean => {
  if (condition === null) return true;
  const { etagMatches, etagDoesNotMatch, uploadedBefore, uploadedAfter }: R2Condition = condition as R2Condition;
  const names = (etags: unknown): boolean => row !== null && [etags].flat().some((etag) => etag === "*" || etag === row.etag);
  // HTTP dates have no milliseconds, so neither has a comparison with one.
  const seconds = row === null ? 0 : Math.floor((row.uploaded as number) / 1000);
  if (etagMatches !== undefined && !names(etagMatches)) return false;
  if (etagDoesNotMatch !== undefined && names(etagDoesNotMatch)) return false;
  if (uploadedBefore !== undefined && !(row !== null && seconds < (uploadedBefore as Date).getTime() / 1000)) return false;
  return uploadedAfter === undefined || (row !== null && seconds > (uploadedAfter as Date).getTime() / 1000);
};

/// A range as `_r2Range` answers it: a suffix, or an offset and a length.
interface R2Range {
  suffix?: unknown;
  length?: unknown;
  offset?: unknown;
}
// The `{ offset, length }` a request for part of `size` bytes comes to.
const _resolveRange = (range: R2Range | null, size: number): { offset: number; length: number } => {
  if (range === null) return { offset: 0, length: size };
  const length = range.suffix !== undefined ? Math.min(range.suffix as number, size) : (range.length as number | undefined) ?? size;
  const offset = range.suffix !== undefined ? size - length : (range.offset as number | undefined) ?? 0;
  if (!(offset >= 0 && offset < size && length > 0)) throw new Error("get: The requested range is not satisfiable (10039)");
  return { offset, length: Math.min(length, size - offset) };
};

_SYSTEM.$R2 = class $R2 extends _BlobStore {
  constructor(ctx: DurableObjectCtx, env: Env) {
    super(ctx, env);
    this._sql("CREATE TABLE IF NOT EXISTS objects(key TEXT PRIMARY KEY, version TEXT NOT NULL, blobs TEXT NOT NULL, size INTEGER NOT NULL, etag TEXT NOT NULL, uploaded INTEGER NOT NULL, http TEXT NOT NULL, custom TEXT NOT NULL) WITHOUT ROWID");
    this._sql("CREATE TABLE IF NOT EXISTS uploads(id TEXT PRIMARY KEY, key TEXT NOT NULL, http TEXT NOT NULL, custom TEXT NOT NULL, begun INTEGER NOT NULL)");
    this._sql("CREATE TABLE IF NOT EXISTS parts(upload TEXT NOT NULL, number INTEGER NOT NULL, blob INTEGER NOT NULL, size INTEGER NOT NULL, etag TEXT NOT NULL, PRIMARY KEY (upload, number))");
    this._sql("CREATE INDEX IF NOT EXISTS uploads_activity ON uploads(begun)");
    // Buckets made before SHA and SSE-C have neither field.
    for (const table of ["objects", "uploads"]) {
      if (!this._sql("PRAGMA table_info(" + table + ")").some((column) => column.name === "integrity")) {
        this._sql("ALTER TABLE " + table + " ADD COLUMN integrity TEXT");
      }
    }
  }

  _find(key: string): SqlRow | null { return this._sql("SELECT * FROM objects WHERE key = ?", key)[0] ?? null; }

  async head(key: string, secret: string | null): Promise<R2ObjectData | null> {
    const row = this._find(key);
    if (!row) return null;
    _checkSecret(row, secret, "head");
    return _objectOf(row);
  }

  async read(key: string, condition: unknown, range: R2Range | null, secret: string | null): Promise<{ result: R2ObjectData; body?: ReadableStream } | null> {
    const row = this._find(key);
    if (row === null) return null;
    _checkSecret(row, secret, "get");
    const object = _objectOf(row);
    if (!_meets(condition, row)) return { result: object };
    object.range = _resolveRange(range, Number(row.size));
    return { result: object, body: this._read(JSON.parse(String(row.blobs)), object.range.offset, object.range.length, _r2Cipher("open", key, secret)) };
  }

  async _writePart(key: string, body: BlobBody, check: R2Checksum | null, secret: string | null): Promise<{ blob: BlobRef; etag: string }> {
    const md5 = new _R2Digest("md5");
    let sha: _R2Digest | undefined;
    try {
      if (check && check.algorithm !== "md5") sha = new _R2Digest(check.algorithm);
      const blob = await this._write(body, Infinity, (chunk) => {
        md5.update(chunk);
        sha?.update(chunk);
      }, _r2Cipher("seal", key, secret));
      const etag = md5.finish();
      if (check) _verifyChecksum(check, sha?.finish() ?? etag, "put");
      return { blob, etag };
    } finally {
      md5.drop();
      sha?.drop();
    }
  }

  async write(key: string, http: R2HttpMetadata, custom: Record<string, string>, condition: unknown, check: R2Checksum | null, secret: string | null, body: BlobBody): Promise<{ result: R2ObjectData } | null> {
    if (!_meets(condition, this._find(key))) return null;
    const { blob, etag } = await this._writePart(key, body, check, secret);
    // Another upload may have finished in the meantime.
    if (!_meets(condition, this._find(key))) return null;
    const integrity = { check, ssecKeyMd5: _fingerprint(secret) };
    return { result: await this._put(key, [blob], _encode(http), _encode(custom), etag, integrity) };
  }

  async _put(key: string, blobs: BlobRef[], http: string, custom: string, etag: string, integrity: R2Integrity): Promise<R2ObjectData> {
    this._drop(key);
    const row = {
      key, version: crypto.randomUUID(), blobs: JSON.stringify(blobs), size: blobs.reduce((sum, { size }) => sum + size, 0),
      etag, uploaded: Date.now(), http, custom, integrity: JSON.stringify(integrity),
    };
    this._sql("INSERT INTO objects VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", ...Object.values(row));
    for (const blob of blobs) this._use(blob);
    await this._schedule();
    return _objectOf(row);
  }
  _drop(key: string): void {
    for (const { blobs } of this._sql("DELETE FROM objects WHERE key = ? RETURNING blobs", key)) for (const blob of JSON.parse(blobs as string)) this._release(blob as unknown as BlobRef);
  }

  async remove(keys: string[]): Promise<void> {
    for (const key of keys) this._drop(key);
    await this._schedule();
  }

  async list(prefix: string, delimiter: string | null, limit: number, cursor: string | null, startAfter: string | null): Promise<{
    objects: R2ObjectData[]; truncated: boolean; cursor?: string | null; delimitedPrefixes: string[];
  }> {
    let after: string | null = startAfter;
    if (cursor !== null) {
      try {
        const decoded = _fromCursor(cursor);
        if (after === null || decoded > after) after = decoded;
      } catch {
        return { objects: [], truncated: false, delimitedPrefixes: [] };
      }
    }
    const objects: R2ObjectData[] = [];
    const delimitedPrefixes: string[] = [];
    for (;;) {
      const bound = after === null ? "" : after;
      const [row] = this._sql("SELECT * FROM objects WHERE key >= ? AND key > ? AND key < ? || char(1114111) ORDER BY key LIMIT 1", prefix, bound, prefix);
      if (!row) return { objects, truncated: false, delimitedPrefixes };
      if (objects.length + delimitedPrefixes.length === limit) return { objects, truncated: true, cursor: after === null ? null : _toCursor(after), delimitedPrefixes };
      const end = delimiter ? (row.key as string).indexOf(delimiter, prefix.length) : -1;
      if (end < 0) {
        objects.push(_objectOf(row));
        after = row.key as string;
      } else {
        const group = (row.key as string).slice(0, end + (delimiter as string).length);
        delimitedPrefixes.push(group);
        after = group + "\u{10ffff}";
      }
    }
  }

  async begin(key: string, http: R2HttpMetadata, custom: Record<string, string>, check: R2Checksum | null, secret: string | null): Promise<string> {
    const id = _newEtag();
    const integrity = { check, ssecKeyMd5: _fingerprint(secret) };
    this._sql("INSERT INTO uploads VALUES (?, ?, ?, ?, ?, ?)", id, key, _encode(http), _encode(custom), Date.now(), JSON.stringify(integrity));
    await this._schedule();
    return id;
  }
  _upload(key: string, id: unknown): SqlRow {
    const [row] = this._sql("SELECT * FROM uploads WHERE id = ? AND key = ?", id, key);
    if (!row) throw new Error("The multipart upload does not exist");
    return row;
  }

  async part(key: string, id: unknown, number: unknown, secret: string | null, body: BlobBody): Promise<{ result: { partNumber: unknown; etag: string } }> {
    _checkSecret(this._upload(key, id), secret, "uploadPart");
    const { blob, etag } = await this._writePart(key, body, null, secret);
    this._upload(key, id);
    // Keep the existing column for buckets created before expiry tracked activity.
    this._sql("UPDATE uploads SET begun = ? WHERE id = ?", Date.now(), id);
    this._dropParts("upload = ? AND number = ?", id, number);
    this._sql("INSERT INTO parts VALUES (?, ?, ?, ?, ?)", id, number, blob.id, blob.size, etag);
    this._use(blob);
    await this._schedule();
    return { result: { partNumber: number, etag } };
  }
  _dropParts(which: string, ...params: unknown[]): void {
    // Staging blobs have no public readers. Completion claims its selected
    // parts synchronously in _put before the alarm can collect the rest.
    this._sql("UPDATE blobs SET unused = 0 WHERE id IN (SELECT blob FROM parts WHERE " + which + ")", ...params);
    this._sql("DELETE FROM parts WHERE " + which, ...params);
  }

  async complete(key: string, id: unknown, uploaded: { partNumber: number; etag: string }[], supplied: R2Checksum | null, secret: string | null): Promise<R2ObjectData> {
    const upload = this._upload(key, id);
    _checkSecret(upload, secret, "complete");
    const integrity = _integrity(upload);
    if (supplied && integrity.check && (supplied.algorithm !== integrity.check.algorithm || supplied.hex !== integrity.check.hex)) {
      throw new TypeError("The checksum differs from the one specified when the upload began.");
    }
    const check = integrity.check ?? supplied;
    const numbers = uploaded.map((part) => part.partNumber);
    const blobs = uploaded.map(({ partNumber, etag }, i): { number: number; id: unknown; size: number; etag: string } => {
      const [part] = this._sql("SELECT blob AS id, size FROM parts WHERE upload = ? AND number = ? AND etag = ?", id, partNumber, etag) as unknown as {
        id: unknown; size: number;
      }[];
      if (!part || numbers.indexOf(partNumber) !== i) throw new Error("Part " + partNumber + " was not uploaded, or is not the latest");
      return { number: partNumber, id: part.id, size: part.size, etag };
    }).sort((a, b) => a.number - b.number);
    if (blobs.length === 0) throw new Error("A multipart upload needs a part");
    if (blobs.slice(0, -1).some(({ size }) => size < _MIN_PART)) throw new Error("Every part but the last must have at least 5 MiB");
    // A whole-object checksum is in part order, regardless of the order the parts arrived.
    if (check) {
      const digest = new _R2Digest(check.algorithm);
      try {
        const size = blobs.reduce((total, part) => total + part.size, 0);
        let chunks = 0;
        for await (const bytes of this._read(blobs, 0, size, _r2Cipher("open", key, secret))) {
          digest.update(bytes);
          if (++chunks % 32 === 0) await scheduler.wait(0);
        }
        _verifyChecksum(check, digest.finish(), "complete");
      } finally {
        digest.drop();
      }
      this._upload(key, id);
      for (const part of blobs) {
        if (!this._sql("SELECT 1 FROM parts WHERE upload = ? AND number = ? AND blob = ?", id, part.number, part.id).length) {
          throw new Error("Part " + part.number + " was replaced during completion");
        }
      }
    }
    const combined = _join(blobs.map(({ etag }) => _hexToBytes(etag)));
    const etag = `${_md5(combined)}-${blobs.length}`;
    this._dropUpload(id);
    return await this._put(key, blobs.map(({ id, size }) => ({ id, size })), String(upload.http), String(upload.custom), etag, { ...integrity, check });
  }
  _dropUpload(id: unknown): void {
    this._dropParts("upload = ?", id);
    this._sql("DELETE FROM uploads WHERE id = ?", id);
  }
  async abort(key: string, id: unknown): Promise<void> {
    this._upload(key, id);
    this._dropUpload(id);
    await this._schedule();
  }

  _nextExpiry(): number | null {
    const [{ begun }] = this._sql("SELECT MIN(begun) AS begun FROM uploads");
    return begun === null ? null : (begun as number) + _UPLOAD_MS;
  }
  _expire(): void {
    this._sql("DELETE FROM uploads WHERE begun <= ?", Date.now() - _UPLOAD_MS);
    this._dropParts("upload NOT IN (SELECT id FROM uploads)");
  }

  // The operator data plane: POST http://admin/r2/<action>. Reads and deletes take a JSON
  // body; the put streams the request body as the object, so its key and metadata ride the
  // query string instead. Only front writes these URLs, behind its bearer token.
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.host !== "admin" || !url.pathname.startsWith("/r2/")) return super.fetch(request);
    try {
      return await this._admin(url.pathname.slice("/r2/".length), request, url);
    } catch (e) {
      return _adminFail(e);
    }
  }

  async _admin(op: string, request: Request, url: URL): Promise<Response> {
    const name = typeof this.ctx.id === "string" ? this.ctx.id : this.ctx.id.name as string;
    if (op === "put") {
      const key = url.searchParams.get("key") ?? "";
      _adminR2Key(key);
      const { http, custom } = _adminR2Metadata(url.searchParams.get("httpMetadata"), url.searchParams.get("customMetadata"));
      const result = await this.write(key, http, custom, null, null, null, _adminCapped(request.body));
      return Response.json(result);
    }
    const input = await _adminBody(request, 64 << 20);
    _adminScope(input, "bucket", this.ctx);
    if (op === "get" || op === "head") {
      const key = _adminR2Key(_adminString(input, "key"));
      let range: R2Range | null = null;
      if ("range" in input && input.range !== undefined && input.range !== null) {
        const raw: unknown = input.range;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error('"range" must be {offset, length} or {suffix}');
        const fields: Record<string, unknown> = {};
        for (const [fieldName, fieldValue] of Object.entries(raw)) fields[fieldName] = fieldValue;
        const pick = (field: "suffix" | "length" | "offset"): number | undefined => {
          const value: unknown = fields[field];
          if (value === undefined) return undefined;
          if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
            throw new Error(`"range.${field}" must be a non-negative number`);
          }
          return value;
        };
        range = { suffix: pick("suffix"), length: pick("length"), offset: pick("offset") };
      }
      if (op === "head") {
        const object = await this.head(key, null);
        if (object === null) return Response.json({ error: "not_found", bucket: name, key }, { status: 404 });
        return Response.json(object);
      }
      const found = await this.read(key, null, range, null);
      if (found === null) return Response.json({ error: "not_found", bucket: name, key }, { status: 404 });
      const object = found.result;
      const { offset, length } = _resolveRange(range, object.size);
      const headers: Record<string, string> = { etag: object.etag, "content-length": String(length) };
      if (object.http.contentType !== undefined) headers["content-type"] = object.http.contentType;
      if (object.http.contentLanguage !== undefined) headers["content-language"] = object.http.contentLanguage;
      if (object.http.contentDisposition !== undefined) headers["content-disposition"] = object.http.contentDisposition;
      if (object.http.contentEncoding !== undefined) headers["content-encoding"] = object.http.contentEncoding;
      if (object.http.cacheControl !== undefined) headers["cache-control"] = object.http.cacheControl;
      headers["last-modified"] = object.uploaded.toUTCString();
      if (range !== null) {
        headers["content-range"] = `bytes ${offset}-${offset + length - 1}/${object.size}`;
        return new Response(found.body, { status: 206, headers });
      }
      return new Response(found.body, { headers });
    }
    if (op === "delete") {
      const keys = input.keys;
      if (!Array.isArray(keys) || keys.length === 0) throw new Error('"keys" must be a non-empty array of strings');
      for (const key of keys) await this.remove([_adminR2Key(key)]);
      return Response.json({ deleted: keys.length });
    }
    if (op === "list") {
      const text = (value: unknown, field: string): string => {
        if (value === undefined || value === null) return "";
        if (typeof value !== "string") throw new Error(`"${field}" must be a string`);
        return value;
      };
      const limit: unknown = input.limit === undefined ? 1000 : input.limit;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 1000) {
        throw new Error('"limit" must be a whole number from 1 to 1000');
      }
      return Response.json(await this.list(
        text(input.prefix, "prefix"),
        text(input.delimiter, "delimiter") === "" ? null : text(input.delimiter, "delimiter"),
        limit,
        text(input.cursor, "cursor") === "" ? null : text(input.cursor, "cursor"),
        text(input.startAfter, "startAfter") === "" ? null : text(input.startAfter, "startAfter"),
      ));
    }
    return _adminFail(null, "not_found");
  }
};

// The largest object the data plane accepts in one put: R2's own single-upload ceiling.
// The body streams to the store, so nothing this size ever sits whole in memory.
const _ADMIN_R2_PUT_MAX = 5368709120;

// An R2 key is a non-empty string of limited length, as the binding demands.
const _adminR2Key = (key: unknown): string => {
  if (typeof key !== "string" || key === "") throw new Error("a key must be a string that is not empty");
  if (new TextEncoder().encode(key).length > 1024) throw new Error("R2 failed: 414 key length exceeds limit of 1024 bytes.");
  return key;
};

// The put's metadata from the query string: JSON objects, custom values all strings.
const _adminR2Metadata = (http: string | null, custom: string | null): { http: R2HttpMetadata; custom: Record<string, string> } => {
  let parsedHttp: Record<string, unknown> = {};
  if (http !== null) {
    const decoded: unknown = JSON.parse(http);
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) throw new Error("httpMetadata must be a JSON object");
    for (const [fieldName, fieldValue] of Object.entries(decoded)) parsedHttp[fieldName] = fieldValue;
  }
  const httpOut: R2HttpMetadata = {};
  for (const field of ["contentType", "contentLanguage", "contentDisposition", "contentEncoding", "cacheControl"] as const) {
    const value: unknown = parsedHttp[field];
    if (value === undefined) continue;
    if (typeof value !== "string") throw new Error(`httpMetadata.${field} must be a string`);
    httpOut[field] = value;
  }
  let parsedCustom: Record<string, unknown> = {};
  if (custom !== null) {
    const decoded: unknown = JSON.parse(custom);
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
      throw new Error("customMetadata must be a JSON object of strings");
    }
    for (const [fieldName, fieldValue] of Object.entries(decoded)) parsedCustom[fieldName] = fieldValue;
  }
  const customOut: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsedCustom)) {
    if (typeof value !== "string") throw new Error("customMetadata values must be strings");
    customOut[name] = value;
  }
  return { http: httpOut, custom: customOut };
};

// The request body, failing past the put ceiling instead of swelling the store.
const _adminCapped = (body: ReadableStream | null): ReadableStream | null => {
  if (body === null) return null;
  let seen = 0;
  return body.pipeThrough(new TransformStream({
    transform(chunk: Uint8Array, controller: TransformStreamDefaultController): void {
      seen += chunk.byteLength;
      if (seen > _ADMIN_R2_PUT_MAX) throw Object.assign(new Error("the object is larger than the data-plane limit"), { status: 413 });
      controller.enqueue(chunk);
    },
  }));
};
