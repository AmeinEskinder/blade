// The namespace selects a single actor across cells. Keep at most 65,536
// admissions and no more than one minute of history, even with hostile keys.
_SYSTEM.$RateLimit = class $RateLimit extends DurableObject {
  constructor(ctx: DurableObjectCtx, env: Env) {
    super(ctx, env);
    const { sql } = ctx.storage;
    sql.exec("CREATE TABLE IF NOT EXISTS admissions(n INTEGER PRIMARY KEY, key TEXT, at_ms INTEGER, delta INTEGER)");
    sql.exec("CREATE INDEX IF NOT EXISTS admissions_key ON admissions(key, at_ms)");
    sql.exec("CREATE INDEX IF NOT EXISTS admissions_time ON admissions(at_ms)");
  }
  admit(key: string, limit: number, period: number, delta: number): boolean {
    const { sql } = this.ctx.storage;
    const now = Date.now();
    sql.exec("DELETE FROM admissions WHERE at_ms <= ?", now - 60000);
    const { used } = sql.exec("SELECT total(delta) AS used FROM admissions WHERE key = ? AND at_ms > ?", key, now - period * 1000).one();
    if (Number(used) >= limit) return false;
    const { active } = sql.exec("SELECT count(*) AS active FROM admissions").one();
    if (Number(active) >= 65536) return false;
    sql.exec("INSERT INTO admissions(key, at_ms, delta) VALUES (?, ?, ?)", key, now, delta);
    return true;
  }
};

_SYSTEM.$Analytics = class $Analytics extends DurableObject {
  constructor(ctx: DurableObjectCtx, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS points(n INTEGER PRIMARY KEY, at_ms INTEGER, idx TEXT, doubles TEXT, blobs TEXT)");
  }
  record(index: string, doubles: string, blobs: string): void {
    const { sql } = this.ctx.storage;
    sql.exec("INSERT INTO points(at_ms, idx, doubles, blobs) VALUES (?, ?, ?, ?)", Date.now(), index, doubles, blobs);
    sql.exec("DELETE FROM points WHERE n <= last_insert_rowid() - 10000");
  }
};
