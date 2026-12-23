// A Durable Object's `ctx.storage`, over the host functions of cell/vm.blood.

const _sqlParam = (v) => {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new TypeError("SQL parameters must be finite numbers");
    return v;
  }
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof ArrayBuffer) return { b: new Uint8Array(v).toBase64() };
  if (ArrayBuffer.isView(v)) return { b: new Uint8Array(v.buffer, v.byteOffset, v.byteLength).toBase64() };
  throw new TypeError("SQL parameters must be null, strings, numbers, booleans or bytes");
};
const _sqlCell = (v) => v !== null && typeof v === "object" ? Uint8Array.fromBase64(v.b).buffer : v;

class SqlStorageCursor {
  constructor({ c, r, w, n }) {
    this.columnNames = c;
    this.rowsRead = r.length;
    this.rowsWritten = w;
    this._rows = r;
    // How many statements ran; the rest is about the last.
    this._statements = n;
    this._at = 0;
  }
  next() {
    if (this._at >= this._rows.length) return { done: true, value: undefined };
    const row = this._rows[this._at++];
    const value = {};
    for (let i = 0; i < row.length; i++) value[this.columnNames[i]] = _sqlCell(row[i]);
    return { done: false, value };
  }
  [Symbol.iterator]() { return this; }
  toArray() { return [...this]; }
  one() {
    const rows = this.toArray();
    if (rows.length !== 1) throw new Error("Expected exactly one result from SQL query, but got " + rows.length);
    return rows[0];
  }
  *raw() { while (this._at < this._rows.length) yield this._rows[this._at++].map(_sqlCell); }
}

const _key = (k) => {
  if (typeof k !== "string") throw new TypeError("Storage keys must be strings");
  return k;
};
const _kv = {
  get(key) {
    const s = __blade_kv("get", _key(key));
    return s === null ? undefined : _decode(s);
  },
  put(key, value) {
    if (value === undefined) throw new TypeError("Storage values cannot be undefined");
    __blade_kv("put", _key(key), _encode(value));
  },
  delete: (key) => __blade_kv("delete", _key(key)),
  list(options) {
    const o = options ?? {};
    const rows = __blade_kv("list", o.prefix ?? null, o.start ?? null, o.startAfter ?? null, o.end ?? null, o.limit ?? null, o.reverse === true);
    return new Map(rows.map(([k, v]) => [k, _decode(v)]));
  },
};

const _transactionSync = (run) => {
  __blade_savepoint("begin");
  try {
    const value = run();
    if (value instanceof Promise) throw new TypeError("transactionSync callbacks must not return a promise");
    __blade_savepoint("release");
    return value;
  } catch (e) {
    __blade_savepoint("rollback");
    throw e;
  }
};

const _storage = {
  sql: { exec: (query, ...params) => new SqlStorageCursor(__blade_sql(String(query), params.map(_sqlParam))) },
  kv: _kv,
  async get(key) {
    if (!Array.isArray(key)) return _kv.get(key);
    return new Map(key.map((k) => [k, _kv.get(k)]).filter(([, v]) => v !== undefined));
  },
  async put(key, value) {
    if (typeof key === "string") _kv.put(key, value);
    else _transactionSync(() => { for (const [k, v] of Object.entries(key)) _kv.put(k, v); });
  },
  async delete(key) {
    if (!Array.isArray(key)) return _kv.delete(key);
    return key.filter((k) => _kv.delete(k)).length;
  },
  async list(options) { return _kv.list(options); },
  async deleteAll() { __blade_kv("deleteAll"); },
  async setAlarm(at) { __blade_alarm("set", at instanceof Date ? at.getTime() : at); },
  async getAlarm() { return __blade_alarm("get"); },
  async deleteAlarm() { __blade_alarm("delete"); },
  transactionSync: _transactionSync,
  // Writes are durable before anything leaves the object, so there is nothing to wait for.
  async sync() {},
};
