// The object behind a KV namespace. Times are in seconds, as in KV itself.

_SYSTEM.$KV = class $KV extends _BlobStore {
  constructor(ctx, env) {
    super(ctx, env);
    this._sql("CREATE TABLE IF NOT EXISTS entries(key TEXT PRIMARY KEY, blob INTEGER NOT NULL, size INTEGER NOT NULL, metadata TEXT NOT NULL, expires INTEGER) WITHOUT ROWID");
    this._sql("CREATE INDEX IF NOT EXISTS entries_expires ON entries(expires)");
  }

  _find(key) {
    return this._sql("SELECT blob AS id, size, metadata FROM entries WHERE key = ? AND (expires IS NULL OR expires > ?)", key, Date.now() / 1000)[0] ?? null;
  }

  async read(key) {
    const entry = this._find(key);
    if (entry === null) return null;
    return { result: { metadata: JSON.parse(entry.metadata) }, body: this._read([entry], 0, entry.size) };
  }

  async write(key, metadata, expires, limit, body) {
    const blob = await this._write(body, limit);
    this._drop(key);
    this._sql("INSERT INTO entries VALUES (?, ?, ?, ?, ?)", key, blob.id, blob.size, JSON.stringify(metadata), expires);
    this._use(blob);
    await this._schedule();
  }

  async remove(key) {
    this._drop(key);
    await this._schedule();
  }
  _drop(key) { for (const blob of this._sql("DELETE FROM entries WHERE key = ? RETURNING blob AS id", key)) this._release(blob); }

  async list(prefix, limit, cursor) {
    const rows = this._sql("SELECT key, metadata, expires FROM entries WHERE " + _KEY_RANGE + " AND (expires IS NULL OR expires > ?) ORDER BY key LIMIT ?",
      ..._keyRange(prefix, cursor), Date.now() / 1000, limit + 1);
    const keys = rows.slice(0, limit).map(({ key, metadata, expires }) => {
      const entry = { name: key };
      if (expires !== null) entry.expiration = expires;
      if (metadata !== "null") entry.metadata = JSON.parse(metadata);
      return entry;
    });
    if (rows.length <= limit) return { keys, list_complete: true, cacheStatus: null };
    return { keys, list_complete: false, cursor: _toCursor(keys.at(-1).name), cacheStatus: null };
  }

  _nextExpiry() {
    const [{ expires }] = this._sql("SELECT MIN(expires) AS expires FROM entries");
    return expires === null ? null : expires * 1000;
  }
  _expire() { for (const blob of this._sql("DELETE FROM entries WHERE expires <= ? RETURNING blob AS id", Date.now() / 1000)) this._release(blob); }
};
