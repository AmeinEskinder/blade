// A Durable Object's `ctx.storage`, over the host functions of cell/vm.blood.

type SqlParam = string | number | { b: string } | null;
const _sqlParam = (v: unknown): SqlParam => {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new TypeError("SQL parameters must be finite numbers");
    return v;
  }
  if (typeof v === "boolean") return _compatDate >= "2026-11-24" ? String(v) : (v ? 1 : 0);
  if (v instanceof Date) return v.getTime();
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return { b: _view(v).toBase64() };
  throw new TypeError("SQL parameters must be null, strings, numbers, booleans or bytes");
};
// D1 keeps integer 1/0 for booleans regardless of the DO compat date.
const _sqlParamD1 = (v: unknown): SqlParam => typeof v === "boolean" ? (v ? 1 : 0) : _sqlParam(v);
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
const _storeValue = (value: unknown): string => {
  try { return _encode(value); }
  catch (e) {
    if (e instanceof TypeError && e.message.startsWith("Cannot clone ")) throw new DOMException(e.message, "DataCloneError");
    throw e;
  }
};
const _kv = {
  get(key: unknown): unknown {
    const s = __blade_kv("get", _key(key));
    return s === null ? undefined : _decode(s);
  },
  put(key: unknown, value: unknown): void {
    if (value === undefined) throw new TypeError("put() called with undefined value.");
    __blade_kv("put", _key(key), _storeValue(value));
  },
  delete: (key: unknown): boolean => __blade_kv("delete", _key(key)),
  list(options?: KvListOptions): Map<string, unknown> {
    const o: KvListOptions = _checkDict(options, "list", "DurableObjectStorage", 1, "ListOptions");
    if (o.start !== undefined && o.startAfter !== undefined) {
      throw new TypeError("list() cannot be called with both start and startAfter values.");
    }
    const optStr = (v: unknown): string | null => v === undefined ? null : String(v);
    let limit: number | null = null;
    if (o.limit !== undefined) {
      if (typeof o.limit === "bigint") throw new TypeError("Cannot convert a BigInt value to a number");
      const num = Number(o.limit);
      if (Number.isFinite(num) && (num > 2147483647 || num < -2147483648)) {
        throw new TypeError("Value out of range. Must be between -2147483648 and 2147483647 (inclusive).");
      }
      limit = Number.isFinite(num) ? Math.trunc(num) : 0;
      if (limit < 1) throw new TypeError("List limit must be positive.");
    }
    const rows = __blade_kv("list", optStr(o.prefix), optStr(o.start), optStr(o.startAfter), optStr(o.end), limit, Boolean(o.reverse));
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
  get: (key: unknown, options?: unknown) => Promise<unknown>;
  put: (key?: unknown, value?: unknown, options?: unknown) => Promise<void>;
  delete: (key: unknown, options?: unknown) => Promise<unknown>;
  list: (options?: KvListOptions) => Promise<Map<string, unknown>>;
  deleteAll: (options?: unknown) => Promise<void>;
  setAlarm: (at: unknown, options?: unknown) => Promise<void>;
  getAlarm: (options?: unknown) => Promise<number | null>;
  deleteAlarm: (options?: unknown) => Promise<void>;
  transaction: (run: (txn: DurableObjectTransaction) => unknown) => Promise<unknown>;
  transactionSync: (run: () => unknown) => unknown;
  sync: () => Promise<void>;
}
interface DurableObjectTransaction extends DurableObjectStorage {
  rollback: () => void;
}
let _txQueue: Promise<unknown> = Promise.resolve();

const _PUT_SHAPE_ERROR =
  "put() may only be called with a single key-value pair and optional options as put(key, value, options) or with multiple key-value pairs and optional options as put(entries, options)";

const _putValue = (hasArgs: boolean, key: unknown, value: unknown, options?: unknown): void => {
  if (!hasArgs) throw new TypeError("Failed to execute 'put' on 'DurableObjectStorage': parameter 1 is not of type 'string or object'.");
  const isEntries = ((typeof key === "object" && key !== null) || typeof key === "function") && !Array.isArray(key);
  if (isEntries) {
    if (value !== undefined && value !== null && typeof value !== "object" && typeof value !== "function") {
      throw new TypeError(_PUT_SHAPE_ERROR);
    }
    _transactionSync(() => {
      for (const [k, v] of Object.entries(key as Record<string, unknown>)) {
        if (v !== undefined) _kv.put(k, v);
      }
    });
    return;
  }
  if (typeof key === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
  const strKey = String(key);
  _checkDict(options, "put", "DurableObjectStorage", 3, "PutOptions");
  if (value === undefined) throw new TypeError("put() called with undefined value.");
  __blade_kv("put", strKey, _storeValue(value));
};

// Track the enclosing transaction via the VM async context so sibling transactions serialize
// while awaited calls nested inside a callback run as savepoints.
const _TX_CTX_KEY = {};
const _inTransaction = (): boolean => {
  const ctx = __ps_async_ctx_get() as unknown[] | undefined;
  if (ctx === undefined) return false;
  for (let i = ctx.length - 2; i >= 0; i -= 2) {
    if (ctx[i] === _TX_CTX_KEY) return true;
  }
  return false;
};

const _runTransaction = async (run: (txn: DurableObjectTransaction) => unknown): Promise<unknown> => {
  let rolledBack = false;
  const txn: DurableObjectTransaction = {
    ..._storage,
    rollback(): void { rolledBack = true; },
  };
  const execute = async (): Promise<unknown> => {
    __blade_savepoint("begin");
    const cur = __ps_async_ctx_get() as unknown[] | undefined;
    const prev = __ps_async_ctx_swap(cur === undefined ? [_TX_CTX_KEY, true] : [...cur, _TX_CTX_KEY, true]);
    try {
      const value = await run(txn);
      if (rolledBack) {
        __blade_savepoint("rollback");
        return undefined;
      }
      __blade_savepoint("release");
      return value;
    } catch (e) {
      __blade_savepoint("rollback");
      throw e;
    } finally {
      __ps_async_ctx_swap(prev);
    }
  };
  if (_inTransaction()) return execute();
  const next = _txQueue.then(execute, execute);
  // Defer the tail by a microtask so callers' reactions on `next` settle before the next transaction runs.
  _txQueue = next.then(() => Promise.resolve(), () => Promise.resolve());
  return next;
};

const _storage: DurableObjectStorage = {
  sql: {
    exec: (query: unknown, ...params: unknown[]): SqlStorageCursor => new SqlStorageCursor(__blade_sql(String(query), params.map(_sqlParam))),
    get databaseSize(): number { return __blade_sql("", null); },
  },
  kv: _kv,
  async get(key: unknown, options?: unknown): Promise<unknown> {
    _checkDict(options, "get", "DurableObjectStorage", 2, "GetOptions");
    if (!Array.isArray(key)) return _kv.get(key);
    return new Map(key.map((k): [unknown, unknown] => [k, _kv.get(k)]).filter(([, v]) => v !== undefined));
  },
  async put(key?: unknown, value?: unknown, options?: unknown): Promise<void> {
    _putValue(arguments.length > 0, key, value, options);
  },
  async delete(key: unknown, options?: unknown): Promise<unknown> {
    _checkDict(options, "delete", "DurableObjectStorage", 2, "PutOptions");
    if (!Array.isArray(key)) return _kv.delete(key);
    return key.filter((k) => _kv.delete(k)).length;
  },
  async list(options?: KvListOptions): Promise<Map<string, unknown>> { return _kv.list(options); },
  async deleteAll(options?: unknown): Promise<void> {
    _checkDict(options, "deleteAll", "DurableObjectStorage", 1, "PutOptions");
    __blade_kv("deleteAll");
  },
  async setAlarm(at: unknown, options?: unknown): Promise<void> {
    _checkDict(options, "setAlarm", "DurableObjectStorage", 2, "SetAlarmOptions");
    if (!(at instanceof Date) && (typeof at !== "number" || !Number.isFinite(at))) {
      throw new TypeError("Failed to execute 'setAlarm' on 'DurableObjectStorage': parameter 1 is not of type 'date'.");
    }
    if (typeof (_object as unknown as { alarm?: unknown } | null)?.alarm !== "function") {
      throw new TypeError("Your Durable Object class must have an alarm() handler in order to call setAlarm()");
    }
    __blade_alarm("set", at instanceof Date ? at.getTime() : at);
  },
  async getAlarm(options?: unknown): Promise<number | null> {
    _checkDict(options, "getAlarm", "DurableObjectStorage", 1, "GetAlarmOptions");
    return __blade_alarm("get");
  },
  async deleteAlarm(options?: unknown): Promise<void> {
    _checkDict(options, "deleteAlarm", "DurableObjectStorage", 1, "SetAlarmOptions");
    __blade_alarm("delete");
  },
  transaction: _runTransaction,
  transactionSync: _transactionSync,
  // Writes are durable before anything leaves the object, so there is nothing to wait for.
  async sync() {},
};
