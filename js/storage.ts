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
// Rows come from the host as arrays of cells; Blood turns them into what the program gets.
const _rows = __ps_lib("rows") as {
  cells<U extends SqlStorageValue[]>(row: unknown[]): U;
  objects<T extends SqlRow>(columns: string[], rows: unknown[][], from: number): T[];
};

type SqlStorageValue = ArrayBuffer | string | number | null;
interface SqlRow {
  [column: string]: unknown;
}
interface CursorState {
  columns: string[];
  rows: unknown[][];
  cursor?: number;
  read: number;
  written: number;
  changed: boolean;
  // How many statements ran; the rest is about the last.
  statements: number;
  at: number;
}
const _cursors = new WeakMap<Cursor, CursorState>();
const _cursorState = (cursor: Cursor): CursorState => {
  const s = _cursors.get(cursor);
  if (s === undefined) throw new TypeError("Invalid Cursor");
  return s;
};
let _cursorId = 0;
// Bless clears WeakRefs during collection, but does not run JS finalizers. So queries
// close what was abandoned, each time that there are twice as many.
const _liveCursors = new Map<number, WeakRef<Cursor>>();
let _collectAt = 16;
const _collectCursors = (): void => {
  for (const [id, ref] of _liveCursors) {
    if (ref.deref() !== undefined) continue;
    _liveCursors.delete(id);
    __blade_sql(id, false);
  }
  _collectAt = Math.max(16, _liveCursors.size * 2);
};
const _nextCells = (cursor: Cursor): unknown[] | undefined => {
  const s = _cursorState(cursor);
  const row = s.rows[s.at++];
  if (s.cursor !== undefined) {
    // exec() already stepped onto the first row. Both iterator forms advance
    // before returning it, so any failure belongs to this next() call.
    const id = s.cursor;
    s.cursor = undefined;
    s.rows = [];
    s.at = 0;
    try {
      const next = __blade_sql(id, true);
      if (next !== null) {
        s.rows.push(next);
        s.read++;
        s.cursor = id;
      }
    } finally {
      if (s.cursor === undefined) _liveCursors.delete(id);
    }
  }
  return row;
};
// Nothing can write in between, so many rows may come at once. After the last one comes null.
const _restOf = (s: CursorState, id: number): void => {
  s.cursor = undefined;
  s.at = 0;
  s.rows = [];
  try {
    const rows = __blade_sql(id, "rest");
    if (rows.at(-1) === null) rows.pop();
    else s.cursor = id;
    s.rows = rows as unknown[][];
    s.read += rows.length;
  } finally {
    if (s.cursor === undefined) _liveCursors.delete(id);
  }
};
class Cursor<T extends SqlRow = SqlRow> {
  constructor(...args: [] | [symbol, SqlCursorData]) {
    if (!args.length) throw new TypeError("Illegal constructor");
    const [key, data] = args;
    _requireInternal(key);
    const { c, r, w, d, n, cursor, read } = data;
    _cursors.set(this, { columns: c, rows: r, written: w, changed: d, statements: n, at: 0, cursor, read: read ?? r.length });
    if (cursor !== undefined) _liveCursors.set(cursor, new WeakRef(this));
  }
  get columnNames(): string[] { return [..._cursorState(this).columns]; }
  get rowsRead(): number { return _cursorState(this).read; }
  get rowsWritten(): number { return _cursorState(this).written; }
  next(): IteratorResult<T, undefined> {
    const s = _cursorState(this);
    const row = _nextCells(this);
    if (!row) return { done: true, value: undefined };
    return { done: false, value: _rows.objects<T>(s.columns, [row], 0)[0] };
  }
  [Symbol.iterator](): Cursor<T> { return this; }
  toArray(): T[] {
    const s = _cursorState(this);
    const out: T[] = [];
    for (;;) {
      for (const row of _rows.objects<T>(s.columns, s.rows, s.at)) out.push(row);
      s.at = s.rows.length;
      if (s.cursor === undefined) return out;
      _restOf(s, s.cursor);
    }
  }
  one(): T {
    const rows = this.toArray();
    if (rows.length !== 1) {
      throw new Error("Expected exactly one result from SQL query, but got " + (rows.length === 0 ? "no" : "multiple") + " results.");
    }
    return rows[0];
  }
  *raw<U extends SqlStorageValue[] = SqlStorageValue[]>(): Generator<U> {
    for (let row = _nextCells(this); row; row = _nextCells(this)) yield _rows.cells<U>(row);
  }
  close(): void {
    const s = _cursorState(this);
    s.rows = [];
    if (s.cursor !== undefined) {
      const id = s.cursor;
      s.cursor = undefined;
      _liveCursors.delete(id);
      __blade_sql(id, false);
    }
  }
  [Symbol.dispose](): void { this.close(); }
}

const _key = (key: unknown, count: number, method: string, sync = false): string => {
  if (!count) {
    const owner = sync ? "SyncKvStorage" : "DurableObjectStorage";
    const type = sync ? "string" : "string or Array";
    throw new TypeError(`Failed to execute '${method}' on '${owner}': parameter 1 is not of type '${type}'.`);
  }
  return `${key}`;
};
interface KvListOptions {
  prefix?: unknown;
  start?: unknown;
  startAfter?: unknown;
  end?: unknown;
  limit?: unknown;
  reverse?: unknown;
}
// The native accessors check their receiver's internal slots. A plain object
// inheriting one of these prototypes still has ordinary enumerable data.
const _storageSpecial = (value: object): { $: string; data: string } | undefined => {
  let name: string;
  try {
    if (value instanceof URL) { URL.prototype.toString.call(value); name = "URL"; }
    else if (value instanceof URLSearchParams) { URLSearchParams.prototype.has.call(value, ""); name = "URLSearchParams"; }
    else if (value instanceof FormData) { FormData.prototype.has.call(value, ""); name = "FormData"; }
    else return undefined;
  } catch {
    return { $: "storedObject", data: _encode({ ...value }, _storageSpecial) };
  }
  throw new DOMException(`Could not serialize object of type "${name}". This type does not support serialization.`, "DataCloneError");
};
const _storeValue = (value: unknown): string => {
  if (typeof value === "function" || typeof value === "symbol") throw new DOMException(String(value) + " could not be cloned.", "DataCloneError");
  try { return _encode(value, _storageSpecial); }
  catch (e) {
    if (e instanceof TypeError && e.message.startsWith("Cannot clone ")) throw new DOMException(e.message, "DataCloneError");
    throw e;
  }
};
const _stored = (text: string): unknown => _decode(text, (node) => {
  if (node.$ === "storedObject" && "data" in node && typeof node.data === "string") return _stored(node.data);
  throw new TypeError("Invalid stored object");
});

_bindingClass(Cursor);

class Statement {
  constructor() { throw new TypeError("Illegal constructor"); }
}

type FacetPath = () => string;
class SqlStorage {
  #facet: FacetPath | undefined;
  constructor(key: symbol, facet?: FacetPath) { _requireInternal(key); this.#facet = facet; }
  declare Cursor: typeof Cursor;
  declare Statement: typeof Statement;
  exec<T extends SqlRow = SqlRow>(query: unknown, ...params: unknown[]): Cursor<T> {
    const facet = this.#facet;
    const text = String(query);
    const values = params.map(_sqlParam);
    if (_liveCursors.size >= _collectAt) _collectCursors();
    return new Cursor<T>(_internal, facet ? __blade_facet(facet(), "sql", text, values) : __blade_sql(text, values, ++_cursorId));
  }
  get databaseSize(): number { return this.#facet ? __blade_facet(this.#facet(), "sql", "", null) : __blade_sql("", null); }
}
Object.assign(SqlStorage.prototype, { Cursor, Statement });
_bindingClass(SqlStorage);

// The list inherits the Workers iterator helpers, including the two that
// the pinned runtime does not yet install.
if (!("includes" in Iterator.prototype)) {
  Object.defineProperty(Iterator.prototype, "includes", {
    configurable: true, writable: true,
    value: function includes(this: IteratorObject<unknown>, item: unknown): boolean {
      for (const value of this) if (value === item || Object.is(value, item)) return true;
      return false;
    },
  });
}
if (!("join" in Iterator.prototype)) {
  Object.defineProperty(Iterator.prototype, "join", {
    configurable: true, writable: true,
    value: function join(this: IteratorObject<unknown>, separator?: string): string {
      return Array.from(this).join(separator);
    },
  });
}
const _entries = new WeakMap<ListIterator, MapIterator<[string, unknown]>>();
class ListIterator extends Iterator<[string, unknown]> {
  constructor(key: symbol, rows: Map<string, unknown>) {
    super();
    _requireInternal(key);
    // Older programs use keys() on the result of a synchronous list.
    const iterator = new Proxy(this, {
      get(target, key, receiver) {
        return key === "keys" ? () => rows.keys() : Reflect.get(target, key, receiver);
      },
    });
    _entries.set(iterator, rows.entries());
    return iterator;
  }
  next(): IteratorResult<[string, unknown]> {
    const entries = _entries.get(this);
    if (!entries) throw _illegalInvocation();
    return entries.next();
  }
}
_bindingClass(ListIterator);

class SyncKvStorage {
  #facet: FacetPath | undefined;
  constructor(key: symbol, facet?: FacetPath) { _requireInternal(key); this.#facet = facet; }
  get<T = unknown>(key: string): T | undefined;
  get(key: unknown): unknown {
    const k = _key(key, arguments.length, "get", true);
    const s = this.#facet ? __blade_facet(this.#facet(), "kv", "get", k) : __blade_kv("get", k);
    return s === null ? undefined : _stored(s);
  }
  put(key: unknown, value: unknown): void {
    const k = _key(key, arguments.length, "put", true);
    if (arguments.length === 1) throw new TypeError("Failed to execute 'put' on 'SyncKvStorage': parameter 2 is not of type 'Value'.");
    const text = _storeValue(value);
    if (this.#facet) __blade_facet(this.#facet(), "kv", "put", k, text);
    else __blade_kv("put", k, text);
  }
  delete(key: unknown): boolean {
    const k = _key(key, arguments.length, "delete", true);
    return this.#facet ? __blade_facet(this.#facet(), "kv", "delete", k) : __blade_kv("delete", k);
  }
  list<T = unknown>(options?: KvListOptions): Iterable<[string, T]>;
  list(options?: KvListOptions): ListIterator {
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
    const args = [optStr(o.prefix), optStr(o.start), optStr(o.startAfter), optStr(o.end), limit, Boolean(o.reverse)] as const;
    const rows = this.#facet ? __blade_facet(this.#facet(), "kv", "list", ...args) : __blade_kv("list", ...args);
    return new ListIterator(_internal, new Map(rows.map(([k, v]) => [k, _stored(v)])));
  }
}
_bindingClass(SyncKvStorage);

const _PUT_SHAPE_ERROR =
  "put() may only be called with a single key-value pair and optional options as put(key, value, options) or with multiple key-value pairs and optional options as put(entries, options)";

const _putValue = (storage: DurableObjectStorage, hasArgs: boolean, key: unknown, value: unknown, options?: unknown): void => {
  if (!hasArgs) throw new TypeError("Failed to execute 'put' on 'DurableObjectStorage': parameter 1 is not of type 'string or object'.");
  const isEntries = ((typeof key === "object" && key !== null) || typeof key === "function") && !Array.isArray(key);
  if (isEntries) {
    if (value !== undefined && value !== null && typeof value !== "object" && typeof value !== "function") {
      throw new TypeError(_PUT_SHAPE_ERROR);
    }
    storage.transactionSync(() => {
      for (const [k, v] of Object.entries(key)) {
        if (v !== undefined) storage.kv.put(k, v);
      }
    });
    return;
  }
  if (typeof key === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
  const strKey = String(key);
  _checkDict(options, "put", "DurableObjectStorage", 3, "PutOptions");
  if (value === undefined) throw new TypeError("put() called with undefined value.");
  storage.kv.put(strKey, value);
};

// A transaction shares its owner's resources and queue, including after an await.
interface StorageOwner {
  facet?: FacetPath;
  startup?: () => string;
  kv: SyncKvStorage;
  sql: SqlStorage;
  savepoint: (op: "begin" | "release" | "rollback") => void;
  queue: Promise<unknown>;
}
const _makeStorage = (facet?: FacetPath, startup?: () => string): DurableObjectStorage =>
  new DurableObjectStorage(_internal, {
    facet, startup, kv: new SyncKvStorage(_internal, facet), sql: new SqlStorage(_internal, facet),
    savepoint: (op) => facet ? __blade_facet(facet(), "savepoint", op) : __blade_savepoint(op),
    queue: Promise.resolve(),
  });

interface DurableObjectTransaction extends DurableObjectStorage {
  rollback(): void;
}
const _noPitr = "This Durable Object's storage back-end does not implement point-in-time recovery.";
class DurableObjectStorage {
  #owner: StorageOwner;
  declare kv: SyncKvStorage;
  declare sql: SqlStorage;
  constructor(key: symbol, owner: StorageOwner) {
    _requireInternal(key);
    this.#owner = owner;
    this.kv = owner.kv;
    this.sql = owner.sql;
  }

  transactionSync<T>(run: () => T): T {
    const { savepoint } = this.#owner;
    savepoint("begin");
    try {
      const value = run();
      if (value instanceof Promise) throw new TypeError("transactionSync callbacks must not return a promise");
      savepoint("release");
      return value;
    } catch (e) {
      savepoint("rollback");
      throw e;
    }
  }

  // Track the enclosing transaction via the VM async context so sibling transactions serialize
  // while awaited calls nested inside a callback run as savepoints.
  #inTransaction(): boolean {
    const ctx = __ps_async_ctx_get() as unknown[] | undefined;
    if (ctx === undefined) return false;
    for (let i = ctx.length - 2; i >= 0; i -= 2) {
      if (ctx[i] === this.#owner) return true;
    }
    return false;
  }

  async transaction<T>(run: (txn: DurableObjectTransaction) => Promise<T>): Promise<T> {
    const owner = this.#owner;
    const { savepoint } = owner;
    let rolledBack = false;
    const txn = Object.assign(new DurableObjectStorage(_internal, owner), {
      rollback(): void { rolledBack = true; },
    });
    const execute = async (): Promise<T> => {
      savepoint("begin");
      const cur = __ps_async_ctx_get() as unknown[] | undefined;
      const prev = __ps_async_ctx_swap(cur === undefined ? [owner, true] : [...cur, owner, true]);
      try {
        const value = await run(txn);
        // rollback() discards the writes, but the callback still answers the caller.
        savepoint(rolledBack ? "rollback" : "release");
        return value;
      } catch (e) {
        savepoint("rollback");
        throw e;
      } finally {
        __ps_async_ctx_swap(prev);
      }
    };
    if (this.#inTransaction()) return execute();
    const next = owner.queue.then(execute, execute);
    // Defer the tail by a microtask so callers' reactions on `next` settle before the next transaction runs.
    owner.queue = next.then(() => Promise.resolve(), () => Promise.resolve());
    return next;
  }

  get<T = unknown>(key: string, options?: unknown): Promise<T | undefined>;
  get<T = unknown>(keys: string[], options?: unknown): Promise<Map<string, T>>;
  async get(key: unknown, options?: unknown): Promise<unknown> {
    _checkDict(options, "get", "DurableObjectStorage", 2, "GetOptions");
    if (!Array.isArray(key)) return this.kv.get(_key(key, arguments.length, "get"));
    return new Map(key.map((k) => `${k}`).sort().map((k): [string, unknown] => [k, this.kv.get(k)]).filter(([, v]) => v !== undefined));
  }
  async put(key?: unknown, value?: unknown, options?: unknown): Promise<void> {
    _putValue(this, arguments.length > 0, key, value, options);
  }
  delete(key: string, options?: unknown): Promise<boolean>;
  delete(keys: string[], options?: unknown): Promise<number>;
  async delete(key: unknown, options?: unknown): Promise<boolean | number> {
    _checkDict(options, "delete", "DurableObjectStorage", 2, "PutOptions");
    if (!Array.isArray(key)) return this.kv.delete(_key(key, arguments.length, "delete"));
    return key.map((k) => `${k}`).filter((k) => this.kv.delete(k)).length;
  }
  async list<T = unknown>(options?: KvListOptions): Promise<Map<string, T>> { return new Map(this.kv.list<T>(options)); }
  async deleteAll(options?: unknown): Promise<void> {
    _checkDict(options, "deleteAll", "DurableObjectStorage", 1, "PutOptions");
    const { facet } = this.#owner;
    if (facet) __blade_facet(facet(), "kv", "deleteAll");
    else __blade_kv("deleteAll");
  }
  async setAlarm(at: unknown, options?: unknown): Promise<void> {
    _checkDict(options, "setAlarm", "DurableObjectStorage", 2, "SetAlarmOptions");
    if (!(at instanceof Date) && (typeof at !== "number" || !Number.isFinite(at))) {
      throw new TypeError("Failed to execute 'setAlarm' on 'DurableObjectStorage': parameter 1 is not of type 'date'.");
    }
    const { facet, startup } = this.#owner;
    if (facet && startup) {
      __blade_facet(facet(), "alarm", "set", at instanceof Date ? at.getTime() : at, startup());
      return;
    }
    if (typeof (_object as unknown as { alarm?: unknown } | null)?.alarm !== "function") {
      throw new TypeError("Your Durable Object class must have an alarm() handler in order to call setAlarm()");
    }
    __blade_alarm("set", at instanceof Date ? at.getTime() : at);
  }
  async getAlarm(options?: unknown): Promise<number | null> {
    _checkDict(options, "getAlarm", "DurableObjectStorage", 1, "GetAlarmOptions");
    const { facet } = this.#owner;
    return facet ? __blade_facet(facet(), "alarm", "get") : __blade_alarm("get");
  }
  async deleteAlarm(options?: unknown): Promise<void> {
    _checkDict(options, "deleteAlarm", "DurableObjectStorage", 1, "SetAlarmOptions");
    const { facet } = this.#owner;
    if (facet) __blade_facet(facet(), "alarm", "delete");
    else __blade_alarm("delete");
  }

  // The local backend numbers each bookmark request in the owner's transaction.
  // deleteAll resets the sequence and rolling back a savepoint rewinds it.
  async getCurrentBookmark(): Promise<string> {
    const { facet } = this.#owner;
    const next = facet ? __blade_facet(facet(), "sql", "sequence", true) : __blade_sql("sequence", true);
    return "00000000-" + (next - 1).toString(16).padStart(8, "0") + "-00000000-00000000000000000000000000000000";
  }
  async getBookmarkForTime(timestamp: unknown): Promise<never> {
    if (!(timestamp instanceof Date) && typeof timestamp !== "number") {
      throw new TypeError("Failed to execute 'getBookmarkForTime' on 'DurableObjectStorage': parameter 1 is not of type 'date'.");
    }
    if (!Number.isFinite(new Date(timestamp).getTime())) throw new TypeError("The value cannot be converted because it is not a valid Date.");
    throw new Error(_noPitr);
  }
  async onNextSessionRestoreBookmark(bookmark: unknown): Promise<never> {
    if (!arguments.length) throw new TypeError("Failed to execute 'onNextSessionRestoreBookmark' on 'DurableObjectStorage': parameter 1 is not of type 'string'.");
    if (typeof bookmark === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
    throw new Error(_noPitr);
  }
  // Writes are durable before anything leaves the object.
  async sync(): Promise<void> {}
}
_bindingClass(DurableObjectStorage);
