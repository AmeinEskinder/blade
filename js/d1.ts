// D1, kept by js/system/d1.js.

const _d1Param = (v: unknown): SqlParam => {
  if (v === undefined) throw new TypeError("D1_TYPE_ERROR: undefined is not a value; use null");
  return _sqlParam(v);
};
// Bytes come back as an array of numbers, as from Cloudflare.
const _d1Cell = (v: unknown): unknown => v instanceof ArrayBuffer ? [...new Uint8Array(v)] : v;

/// What a D1 query answers: the columns, the rows of cells, and the metadata.
interface D1Result {
  success: boolean;
  meta: unknown;
  results: Record<string, unknown>[];
}
interface D1RawAnswer {
  columns: string[];
  rows: unknown[][];
  meta: unknown;
}
interface D1Answer {
  columns: string[];
  rows: unknown[][];
  _result: () => D1Result;
}
type D1Query = (statements: D1PreparedStatement[]) => Promise<D1Answer[]>;

class D1PreparedStatement {
  declare _query: D1Query;
  declare _sql: string;
  declare _params: unknown[];
  constructor(query: D1Query, sql: unknown, params: unknown[]) { this._query = query; this._sql = String(sql); this._params = params; }
  bind(...params: unknown[]): D1PreparedStatement { return new D1PreparedStatement(this._query, this._sql, params.map(_d1Param)); }
  async all(): Promise<D1Result> { return (await this._query([this]))[0]._result(); }
  run(): Promise<D1Result> { return this.all(); }
  async first(column?: unknown): Promise<unknown> {
    const [row] = (await this.all()).results;
    if (row === undefined) return null;
    if (column === undefined) return row;
    if (!Object.hasOwn(row, column as string)) {
      throw new Error("D1_COLUMN_NOTFOUND: Column not found (" + (column as string) + ")", { cause: new Error("Column not found") });
    }
    return row[column as string];
  }
  async raw({ columnNames = false }: { columnNames?: unknown } = {}): Promise<unknown> {
    const [{ columns, rows }] = await this._query([this]);
    return columnNames ? [columns, ...rows] : rows;
  }
}

interface D1SessionState {
  query: D1Query;
  bookmark: string | null;
  step: number;
}
const _d1Sessions = new WeakMap<D1DatabaseSession, D1SessionState>();
class D1DatabaseSession {
  constructor(baseQuery: D1Query, constraint?: unknown) {
    const initial = constraint === undefined || constraint === "first-primary" || constraint === "first-unconstrained" ? null : String(constraint);
    const state: D1SessionState = {
      bookmark: initial,
      step: 0,
      query: async (statements) => {
        const out = await baseQuery(statements);
        state.bookmark = String(++state.step).padStart(16, "0");
        return out;
      },
    };
    _d1Sessions.set(this, state);
  }
  prepare(sql: unknown): D1PreparedStatement {
    const s = _d1Sessions.get(this);
    if (s === undefined) throw new TypeError("Invalid D1DatabaseSession");
    return new D1PreparedStatement(s.query, sql, []);
  }
  async batch(statements: D1PreparedStatement[]): Promise<D1Result[]> {
    const s = _d1Sessions.get(this);
    if (s === undefined) throw new TypeError("Invalid D1DatabaseSession");
    return (await s.query(statements)).map((answer) => answer._result());
  }
  getBookmark(): string | null {
    const s = _d1Sessions.get(this);
    if (s === undefined) throw new TypeError("Invalid D1DatabaseSession");
    return s.bookmark;
  }
}

_BINDINGS.d1 = ({ database_id }: { database_id: string }): unknown => {
  const stub = _systemStub("$D1", database_id, ["query", "script"]);
  const reported = async (call: Promise<unknown>): Promise<unknown> => {
    try { return await call; } catch (e) { throw new Error("D1_ERROR: " + (e as { message: unknown }).message as string); }
  };
  const query = async (statements: D1PreparedStatement[]): Promise<D1Answer[]> => {
    const answers = await reported(stub.query(statements.map(({ _sql, _params }) => [_sql, _params]))) as D1RawAnswer[];
    return answers.map(({ columns, rows, meta }) => ({
      columns,
      rows: rows.map((row) => (row as unknown[]).map(_d1Cell)),
      _result() {
        return { success: true, meta, results: this.rows.map((row) => Object.fromEntries(row.map((v, i) => [columns[i], v]))) };
      },
    }));
  };
  const database = {
    prepare: (sql: unknown): D1PreparedStatement => new D1PreparedStatement(query, sql, []),
    batch: async (statements: D1PreparedStatement[]): Promise<D1Result[]> => (await query(statements)).map((answer) => answer._result()),
    exec: (sql: unknown): Promise<unknown> => reported(stub.script(String(sql))),
  };
  // There is one copy of the database, so every session sees the latest of it.
  return { ...database, withSession: (constraint?: unknown): unknown => new D1DatabaseSession(query, constraint) };
};
