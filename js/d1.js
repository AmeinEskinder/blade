// D1, kept by js/system/d1.js.

const _d1Param = (v) => {
  if (v === undefined) throw new TypeError("D1_TYPE_ERROR: undefined is not a value; use null");
  return _sqlParam(v);
};
// Bytes come back as an array of numbers, as from Cloudflare.
const _d1Cell = (v) => v instanceof ArrayBuffer ? [...new Uint8Array(v)] : v;

class D1PreparedStatement {
  constructor(query, sql, params) { this._query = query; this._sql = String(sql); this._params = params; }
  bind(...params) { return new D1PreparedStatement(this._query, this._sql, params.map(_d1Param)); }
  async all() { return (await this._query([this]))[0]._result(); }
  run() { return this.all(); }
  async first(column) {
    const [row] = (await this.all()).results;
    if (row === undefined) return null;
    if (column === undefined) return row;
    if (!Object.hasOwn(row, column)) throw new Error("D1_ERROR: No such column: " + column);
    return row[column];
  }
  async raw({ columnNames = false } = {}) {
    const [{ columns, rows }] = await this._query([this]);
    return columnNames ? [columns, ...rows] : rows;
  }
}

_BINDINGS.d1 = ({ database_id }) => {
  const stub = _systemStub("$D1", database_id, ["query", "script"]);
  const reported = async (call) => {
    try { return await call; } catch (e) { throw new Error("D1_ERROR: " + e.message); }
  };
  const query = async (statements) => {
    const answers = await reported(stub.query(statements.map(({ _sql, _params }) => [_sql, _params])));
    return answers.map(({ columns, rows, meta }) => ({
      columns,
      rows: rows.map((row) => row.map(_d1Cell)),
      _result() {
        return { success: true, meta, results: this.rows.map((row) => Object.fromEntries(row.map((v, i) => [columns[i], v]))) };
      },
    }));
  };
  const database = {
    prepare: (sql) => new D1PreparedStatement(query, sql, []),
    batch: async (statements) => (await query(statements)).map((answer) => answer._result()),
    exec: (sql) => reported(stub.script(String(sql))),
  };
  // There is one copy of the database, so every session sees the latest of it.
  return { ...database, withSession: () => ({ prepare: database.prepare, batch: database.batch, getBookmark: () => null }) };
};
