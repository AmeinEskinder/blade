// A Durable Object's `ctx.storage`, over the host functions of cell/vm.blood.

type SqlParam = string | number | { b: string } | null;
const _sqlParam = (v: unknown): SqlParam => {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new TypeError("SQL parameters must be finite numbers");
    return v;
  }
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return { b: _view(v).toBase64() };
  throw new TypeError("SQL parameters must be null, strings, numbers, booleans or bytes");
};
const _sqlCell = (v: unknown): unknown => v !== null && typeof v === "object" ? Uint8Array.fromBase64((v as { b: string }).b).buffer : v;

interface SqlRow {
  [column: string]: unknown;
}
interface CursorState {
  columns: string[];
  rows: unknown[][];
  written: number;
  changed: boolean;
  // How many statements ran; the rest is about the last.
  statements: number;
  at: number;
}
const _cursors = new WeakMap<SqlStorageCursor, CursorState>();
const _cursorState = (cursor: SqlStorageCursor): CursorState => {
  const s = _cursors.get(cursor);
  if (s === undefined) throw new TypeError("Invalid SqlStorageCursor");
  return s;
};
class SqlStorageCursor {
  constructor({ c, r, w, d, n }: SqlCursorData) {
    _cursors.set(this, { columns: c, rows: r, written: w, changed: d, statements: n, at: 0 });
  }
  get columnNames(): string[] { return [..._cursorState(this).columns]; }
  get rowsRead(): number { return _cursorState(this).rows.length; }
  get rowsWritten(): number { return _cursorState(this).written; }
  next(): IteratorResult<SqlRow> {
    const s = _cursorState(this);
    if (s.at >= s.rows.length) return { done: true, value: undefined };
    const row = s.rows[s.at++];
    const value: SqlRow = {};
    for (let i = 0; i < row.length; i++) value[s.columns[i]] = _sqlCell(row[i]);
    return { done: false, value };
  }
  [Symbol.iterator](): SqlStorageCursor { return this; }
  toArray(): SqlRow[] { return [...this]; }
  one(): SqlRow {
    const rows = this.toArray();
    if (rows.length !== 1) {
      throw new Error("Expected exactly one result from SQL query, but got " + (rows.length === 0 ? "no" : "multiple") + " results.");
    }
    return rows[0];
  }
  *raw(): Generator<unknown[]> {
    const s = _cursorState(this);
    while (s.at < s.rows.length) yield s.rows[s.at++].map(_sqlCell);
  }
}

const _key = (k: unknown): string => {
  if (typeof k !== "string") throw new TypeError("Storage keys must be strings");
  return k;
};
interface KvListOptions {
  prefix?: unknown;
  start?: unknown;
  startAfter?: unknown;
  end?: unknown;
  limit?: unknown;
  reverse?: unknown;
}
const _kv = {
  get(key: unknown): unknown {
    const s = __blade_kv("get", _key(key));
    return s === null ? undefined : _decode(s);
  },
  put(key: unknown, value: unknown): void {
    if (value === undefined) throw new TypeError("Storage values cannot be undefined");
    __blade_kv("put", _key(key), _encode(value));
  },
  delete: (key: unknown): boolean => __blade_kv("delete", _key(key)),
  list(options?: KvListOptions): Map<string, unknown> {
    const o: KvListOptions = options ?? {};
    const rows = __blade_kv("list", o.prefix ?? null, o.start ?? null, o.startAfter ?? null, o.end ?? null, o.limit ?? null, o.reverse === true);
    return new Map(rows.map(([k, v]) => [k, _decode(v)]));
  },
};

const _transactionSync = (run: () => unknown): unknown => {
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

interface DurableObjectStorage {
  sql: { exec: (query: unknown, ...params: unknown[]) => SqlStorageCursor; readonly databaseSize: number };
  kv: typeof _kv;
  get: (key: unknown) => Promise<unknown>;
  put: (key: unknown, value?: unknown) => Promise<void>;
  delete: (key: unknown) => Promise<unknown>;
  list: (options?: KvListOptions) => Promise<Map<string, unknown>>;
  deleteAll: () => Promise<void>;
  setAlarm: (at: unknown) => Promise<void>;
  getAlarm: () => Promise<number | null>;
  deleteAlarm: () => Promise<void>;
  transactionSync: (run: () => unknown) => unknown;
  sync: () => Promise<void>;
}
const _storage: DurableObjectStorage = {
  sql: {
    exec: (query: unknown, ...params: unknown[]): SqlStorageCursor => new SqlStorageCursor(__blade_sql(String(query), params.map(_sqlParam))),
    get databaseSize(): number { return __blade_sql("", null); },
  },
  kv: _kv,
  async get(key: unknown): Promise<unknown> {
    if (!Array.isArray(key)) return _kv.get(key);
    return new Map(key.map((k): [unknown, unknown] => [k, _kv.get(k)]).filter(([, v]) => v !== undefined));
  },
  async put(key: unknown, value?: unknown): Promise<void> {
    if (typeof key === "string") _kv.put(key, value);
    else _transactionSync(() => { for (const [k, v] of Object.entries(key as Record<string, unknown>)) _kv.put(k, v); });
  },
  async delete(key: unknown): Promise<unknown> {
    if (!Array.isArray(key)) return _kv.delete(key);
    return key.filter((k) => _kv.delete(k)).length;
  },
  async list(options?: KvListOptions): Promise<Map<string, unknown>> { return _kv.list(options); },
  async deleteAll(): Promise<void> { __blade_kv("deleteAll"); },
  async setAlarm(at: unknown): Promise<void> { __blade_alarm("set", at instanceof Date ? at.getTime() : at); },
  async getAlarm(): Promise<number | null> { return __blade_alarm("get"); },
  async deleteAlarm(): Promise<void> { __blade_alarm("delete"); },
  transactionSync: _transactionSync,
  // Writes are durable before anything leaves the object, so there is nothing to wait for.
  async sync() {},
};
