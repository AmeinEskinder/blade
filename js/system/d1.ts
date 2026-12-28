// The object behind a D1 database, which is the object's own.

_SYSTEM.$D1 = class $D1 extends DurableObject {
  declare _wrote: boolean;
  constructor(ctx: DurableObjectCtx, env: Env) {
    super(ctx, env);
    this._wrote = false;
  }
  // The sequence lives in the same SQLite transaction as the user tables.
  // A failed statement, batch or commit therefore cannot advance the bookmark.
  _sequence(changed: boolean, minimum: string | null): string {
    const sequence = __blade_sql("sequence", changed);
    if (!Number.isSafeInteger(sequence)) throw new Error("Invalid D1 sequence");
    if (_config.workerdStorage) {
      // The local D1 service timestamps each query, including read-only batches.
      // Its client keeps the greater of this token and any opaque initial token.
      return Date.now().toString(16).padStart(12, "0") + "-" + sequence.toString(16).padStart(8, "0");
    }
    const bookmark = "00000001-" + sequence.toString(16).padStart(16, "0");
    if (minimum !== null && minimum > bookmark) throw new Error("Bookmark is ahead of the database");
    return bookmark;
  }

  async query(statements: [unknown, unknown[]][], minimum: string | null): Promise<unknown> {
    const { sql } = this.ctx.storage;
    return this.ctx.storage.transactionSync(() => {
      // Only this object writes the primary. A future bookmark cannot be
      // satisfied by waiting for a replica, so reject it before executing SQL.
      const current = _config.workerdStorage ? null : this._sequence(false, minimum);
      const answers = statements.map(([text, params]) => {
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
      });
      const changed = answers.some((answer) => answer.meta.changed_db);
      return { answers, bookmark: changed || current === null ? this._sequence(true, null) : current };
    });
  }

  async script(text: unknown): Promise<unknown> {
    const start = performance.now();
    return this.ctx.storage.transactionSync(() => {
      const cursor = this.ctx.storage.sql.exec(text);
      if (cursor.rowsWritten > 0) this._wrote = true;
      const info = _cursorState(cursor);
      if (info.changed) this._sequence(true, null);
      return { count: info.statements, duration: performance.now() - start };
    });
  }

  async dump(): Promise<ArrayBuffer> {
    const image = Uint8Array.fromBase64(__blade_sql("dump", null)).buffer;
    if (!(image instanceof ArrayBuffer)) throw new Error("Invalid database image");
    return image;
  }
};
