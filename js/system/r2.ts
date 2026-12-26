// The object behind an R2 bucket. A stored object is a list of blobs: one, or the parts of a
// multipart upload, which completing it therefore does not copy.

const _NOTHING = new Uint8Array(0);
const _UPLOAD_MS = 7 * 86400000;
const _MIN_PART = 5242880;

const _newEtag = (): string => crypto.getRandomValues(new Uint8Array(16)).toHex();
const _objectOf = ({ key, version, size, etag, uploaded, http, custom }: SqlRow): R2ObjectData =>
  ({ key, version, size, etag, uploaded: new Date(uploaded as string | number), http: _decode(http as string), custom: _decode(custom as string) });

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
  }

  _find(key: string): SqlRow | null { return this._sql("SELECT * FROM objects WHERE key = ?", key)[0] ?? null; }

  async head(key: string): Promise<R2ObjectData | null> {
    const row = this._find(key);
    return row === null ? null : _objectOf(row);
  }

  async read(key: string, condition: unknown, range: unknown): Promise<{ result: R2ObjectData; body?: ReadableStream } | null> {
    const row = this._find(key);
    if (row === null) return null;
    const object = _objectOf(row);
    if (!_meets(condition, row)) return { result: object };
    object.range = _resolveRange(range as R2Range | null, row.size as number);
    return { result: object, body: this._read(JSON.parse(row.blobs as string), (object.range as { offset: number }).offset, (object.range as { length: number }).length) };
  }

  // Writes a body while hashing its bytes incrementally in the host's bounded MD5 table.
  async _writeWithMd5(body: BlobBody): Promise<{ blob: BlobRef; etag: string }> {
    const slot = __bless_crypto(_NOTHING, "md5New") as unknown as number | null;
    if (slot === null) throw new Error("Too many concurrent uploads");
    let finished = false;
    try {
      const blob = await this._write(body, Infinity, (chunk) => {
        if (!__bless_crypto(chunk, "md5Update", slot)) throw new Error("Digest state was lost");
      });
      const encoded = __bless_crypto(_NOTHING, "md5Final", slot) as unknown as string | null;
      finished = true;
      if (typeof encoded !== "string") throw new Error("Digest state was lost");
      return { blob, etag: Uint8Array.fromBase64(encoded).toHex() };
    } finally {
      if (!finished) __bless_crypto(_NOTHING, "md5Drop", slot);
    }
  }

  async write(key: string, http: string, custom: string, condition: unknown, body: BlobBody): Promise<{ result: R2ObjectData } | null> {
    if (!_meets(condition, this._find(key))) return null;
    const { blob, etag } = await this._writeWithMd5(body);
    // Another upload may have finished in the meantime.
    if (!_meets(condition, this._find(key))) return null;
    return { result: await this._put(key, [blob], _encode(http), _encode(custom), etag) };
  }

  async _put(key: string, blobs: BlobRef[], http: string, custom: string, etag: string): Promise<R2ObjectData> {
    this._drop(key);
    const row = {
      key, version: crypto.randomUUID(), blobs: JSON.stringify(blobs), size: blobs.reduce((sum, { size }) => sum + size, 0),
      etag, uploaded: Date.now(), http, custom,
    };
    this._sql("INSERT INTO objects VALUES (?, ?, ?, ?, ?, ?, ?, ?)", ...Object.values(row));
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

  async begin(key: string, http: string, custom: string): Promise<string> {
    const id = _newEtag();
    this._sql("INSERT INTO uploads VALUES (?, ?, ?, ?, ?)", id, key, _encode(http), _encode(custom), Date.now());
    await this._schedule();
    return id;
  }
  _upload(key: string, id: unknown): SqlRow {
    const [row] = this._sql("SELECT * FROM uploads WHERE id = ? AND key = ?", id, key);
    if (!row) throw new Error("The multipart upload does not exist");
    return row;
  }

  async part(key: string, id: unknown, number: unknown, body: BlobBody): Promise<{ result: { partNumber: unknown; etag: string } }> {
    this._upload(key, id);
    const { blob, etag } = await this._writeWithMd5(body);
    this._upload(key, id);
    this._dropParts("upload = ? AND number = ?", id, number);
    this._sql("INSERT INTO parts VALUES (?, ?, ?, ?, ?)", id, number, blob.id, blob.size, etag);
    this._use(blob);
    await this._schedule();
    return { result: { partNumber: number, etag } };
  }
  _dropParts(which: string, ...params: unknown[]): void { for (const blob of this._sql("DELETE FROM parts WHERE " + which + " RETURNING blob AS id", ...params)) this._release(blob as unknown as BlobRef); }

  async complete(key: string, id: unknown, uploaded: { partNumber: number; etag: string }[]): Promise<R2ObjectData> {
    const { http, custom } = this._upload(key, id);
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
    const combined = _join(blobs.map(({ etag }) => _hexToBytes(etag)));
    const etag = `${Uint8Array.fromBase64(__bless_crypto(combined, "digest", "MD5") as string).toHex()}-${blobs.length}`;
    this._dropUpload(id);
    return await this._put(key, blobs.map(({ id, size }) => ({ id, size })), http as string, custom as string, etag);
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
  _expire(): void { for (const { id } of this._sql("SELECT id FROM uploads WHERE begun <= ?", Date.now() - _UPLOAD_MS)) this._dropUpload(id); }
};
