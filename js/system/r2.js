// The object behind an R2 bucket. A stored object is a list of blobs: one, or the parts of a
// multipart upload, which completing it therefore does not copy.

const _UPLOAD_MS = 7 * 86400000;
const _MIN_PART = 5242880;

const _newEtag = () => crypto.getRandomValues(new Uint8Array(16)).toHex();
const _objectOf = ({ key, version, size, etag, uploaded, http, custom }) =>
  ({ key, version, size, etag, uploaded: new Date(uploaded), http: _decode(http), custom: _decode(custom) });

const _meets = (condition, row) => {
  if (condition === null) return true;
  const { etagMatches, etagDoesNotMatch, uploadedBefore, uploadedAfter } = condition;
  const names = (etags) => row !== null && [etags].flat().some((etag) => etag === "*" || etag === row.etag);
  // HTTP dates have no milliseconds, so neither has a comparison with one.
  const seconds = row === null ? 0 : Math.floor(row.uploaded / 1000);
  if (etagMatches !== undefined && !names(etagMatches)) return false;
  if (etagDoesNotMatch !== undefined && names(etagDoesNotMatch)) return false;
  if (uploadedBefore !== undefined && !(row !== null && seconds < uploadedBefore.getTime() / 1000)) return false;
  return uploadedAfter === undefined || (row !== null && seconds > uploadedAfter.getTime() / 1000);
};

// The `{ offset, length }` a request for part of `size` bytes comes to.
const _resolveRange = (range, size) => {
  if (range === null) return { offset: 0, length: size };
  const length = range.suffix !== undefined ? Math.min(range.suffix, size) : range.length ?? size;
  const offset = range.suffix !== undefined ? size - length : range.offset ?? 0;
  if (!(offset >= 0 && offset < size && length > 0)) throw new RangeError("The object does not have the requested range");
  return { offset, length: Math.min(length, size - offset) };
};

_SYSTEM.$R2 = class $R2 extends _BlobStore {
  constructor(ctx, env) {
    super(ctx, env);
    this._sql("CREATE TABLE IF NOT EXISTS objects(key TEXT PRIMARY KEY, version TEXT NOT NULL, blobs TEXT NOT NULL, size INTEGER NOT NULL, etag TEXT NOT NULL, uploaded INTEGER NOT NULL, http TEXT NOT NULL, custom TEXT NOT NULL) WITHOUT ROWID");
    this._sql("CREATE TABLE IF NOT EXISTS uploads(id TEXT PRIMARY KEY, key TEXT NOT NULL, http TEXT NOT NULL, custom TEXT NOT NULL, begun INTEGER NOT NULL)");
    this._sql("CREATE TABLE IF NOT EXISTS parts(upload TEXT NOT NULL, number INTEGER NOT NULL, blob INTEGER NOT NULL, size INTEGER NOT NULL, etag TEXT NOT NULL, PRIMARY KEY (upload, number))");
  }

  _find(key) { return this._sql("SELECT * FROM objects WHERE key = ?", key)[0] ?? null; }

  async head(key) {
    const row = this._find(key);
    return row === null ? null : _objectOf(row);
  }

  async read(key, condition, range) {
    const row = this._find(key);
    if (row === null) return null;
    const object = _objectOf(row);
    if (!_meets(condition, row)) return { result: object };
    object.range = _resolveRange(range, row.size);
    return { result: object, body: this._read(JSON.parse(row.blobs), object.range.offset, object.range.length) };
  }

  async write(key, http, custom, condition, body) {
    if (!_meets(condition, this._find(key))) return null;
    const blob = await this._write(body);
    // Another upload may have finished in the meantime.
    if (!_meets(condition, this._find(key))) return null;
    return { result: await this._put(key, [blob], _encode(http), _encode(custom)) };
  }

  async _put(key, blobs, http, custom) {
    this._drop(key);
    const row = {
      key, version: crypto.randomUUID(), blobs: JSON.stringify(blobs), size: blobs.reduce((sum, { size }) => sum + size, 0),
      etag: _newEtag(), uploaded: Date.now(), http, custom,
    };
    this._sql("INSERT INTO objects VALUES (?, ?, ?, ?, ?, ?, ?, ?)", ...Object.values(row));
    for (const blob of blobs) this._use(blob);
    await this._schedule();
    return _objectOf(row);
  }
  _drop(key) {
    for (const { blobs } of this._sql("DELETE FROM objects WHERE key = ? RETURNING blobs", key)) for (const blob of JSON.parse(blobs)) this._release(blob);
  }

  async remove(keys) {
    for (const key of keys) this._drop(key);
    await this._schedule();
  }

  async list(prefix, delimiter, limit, cursor) {
    const objects = [];
    const delimitedPrefixes = [];
    for (;;) {
      const [row] = this._sql("SELECT * FROM objects WHERE " + _KEY_RANGE + " ORDER BY key LIMIT 1", ..._keyRange(prefix, cursor));
      if (!row) return { objects, truncated: false, delimitedPrefixes };
      if (objects.length + delimitedPrefixes.length === limit) return { objects, truncated: true, cursor, delimitedPrefixes };
      const end = delimiter ? row.key.indexOf(delimiter, prefix.length) : -1;
      if (end < 0) {
        objects.push(_objectOf(row));
        cursor = _toCursor(row.key);
      } else {
        const group = row.key.slice(0, end + delimiter.length);
        delimitedPrefixes.push(group);
        cursor = _toCursor(group + "\u{10ffff}");
      }
    }
  }

  async begin(key, http, custom) {
    const id = _newEtag();
    this._sql("INSERT INTO uploads VALUES (?, ?, ?, ?, ?)", id, key, _encode(http), _encode(custom), Date.now());
    await this._schedule();
    return id;
  }
  _upload(key, id) {
    const [row] = this._sql("SELECT * FROM uploads WHERE id = ? AND key = ?", id, key);
    if (!row) throw new Error("The multipart upload does not exist");
    return row;
  }

  async part(key, id, number, body) {
    this._upload(key, id);
    const blob = await this._write(body);
    this._upload(key, id);
    this._dropParts("upload = ? AND number = ?", id, number);
    const etag = _newEtag();
    this._sql("INSERT INTO parts VALUES (?, ?, ?, ?, ?)", id, number, blob.id, blob.size, etag);
    this._use(blob);
    await this._schedule();
    return { result: { partNumber: number, etag } };
  }
  _dropParts(which, ...params) { for (const blob of this._sql("DELETE FROM parts WHERE " + which + " RETURNING blob AS id", ...params)) this._release(blob); }

  async complete(key, id, uploaded) {
    const { http, custom } = this._upload(key, id);
    const numbers = uploaded.map((part) => part.partNumber);
    const blobs = uploaded.map(({ partNumber, etag }, i) => {
      const [part] = this._sql("SELECT blob AS id, size FROM parts WHERE upload = ? AND number = ? AND etag = ?", id, partNumber, etag);
      if (!part || numbers.indexOf(partNumber) !== i) throw new Error("Part " + partNumber + " was not uploaded, or is not the latest");
      return { number: partNumber, id: part.id, size: part.size };
    }).sort((a, b) => a.number - b.number);
    if (blobs.length === 0) throw new Error("A multipart upload needs a part");
    if (blobs.slice(0, -1).some(({ size }) => size < _MIN_PART)) throw new Error("Every part but the last must have at least 5 MiB");
    this._dropUpload(id);
    return await this._put(key, blobs.map(({ id, size }) => ({ id, size })), http, custom);
  }
  _dropUpload(id) {
    this._dropParts("upload = ?", id);
    this._sql("DELETE FROM uploads WHERE id = ?", id);
  }
  async abort(key, id) {
    this._upload(key, id);
    this._dropUpload(id);
    await this._schedule();
  }

  _nextExpiry() {
    const [{ begun }] = this._sql("SELECT MIN(begun) AS begun FROM uploads");
    return begun === null ? null : begun + _UPLOAD_MS;
  }
  _expire() { for (const { id } of this._sql("SELECT id FROM uploads WHERE begun <= ?", Date.now() - _UPLOAD_MS)) this._dropUpload(id); }
};
