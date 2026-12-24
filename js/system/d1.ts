// The object behind a D1 database, which is the object's own.

_SYSTEM.$D1 = class $D1 extends DurableObject {
  declare _wrote: boolean;
  constructor(ctx: DurableObjectCtx, env: Env) {
    super(ctx, env);
    this._wrote = false;
  }
  // All of them take effect, or none.
  async query(statements: [unknown, unknown[]][]): Promise<unknown> {
    const { sql } = this.ctx.storage;
    return this.ctx.storage.transactionSync(() => statements.map(([text, params]) => {
      const start = performance.now();
      const cursor = sql.exec(text, ...params.map((v) => v !== null && typeof v === "object" ? Uint8Array.fromBase64((v as { b: string }).b) : v));
      const info = _cursorState(cursor);
      const written = cursor.rowsWritten;
      if (written > 0) this._wrote = true;
      const rows = [...cursor.raw()];
      const duration = performance.now() - start;
      const meta = {
        duration, timings: { sql_duration_ms: duration }, changes: written, changed_db: info.changed,
        rows_read: rows.length, rows_written: written, total_attempts: 1,
        size_after: Math.max(4096, sql.databaseSize - 8192),
        last_row_id: this._wrote ? sql.exec("SELECT last_insert_rowid() AS id").one().id : 0,
      };
      return { columns: cursor.columnNames, rows, meta };
    }));
  }

  async script(text: unknown): Promise<unknown> {
    const start = performance.now();
    const cursor = this.ctx.storage.transactionSync(() => this.ctx.storage.sql.exec(text)) as SqlStorageCursor;
    if (cursor.rowsWritten > 0) this._wrote = true;
    return { count: _cursorState(cursor).statements, duration: performance.now() - start };
  }
};
