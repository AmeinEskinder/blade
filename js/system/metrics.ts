// The namespace selects a single actor across cells. The counts live in the
// object's memory, which survives hibernation, so a check writes nothing: no
// rows, no fsync. Each key holds the counts of the two buckets covering the
// sliding window, weighted by their overlap, so the limiter is approximate the
// way Cloudflare's is. At most 65,536 keys are tracked: the expired ones go
// first, then the least recently used. A full map evicts; it never refuses.
_SYSTEM.$RateLimit = class $RateLimit extends DurableObject {
  buckets = new Map<string, { prev: number; curr: number; start: number; len: number }>();
  admit(key: string, limit: number, period: number, delta: number): boolean {
    const len = period * 1000;
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (bucket === undefined || bucket.len !== len) {
      bucket = { prev: 0, curr: 0, start: now, len };
      this.buckets.set(key, bucket);
      if (this.buckets.size > 65536) {
        for (const [name, other] of this.buckets) {
          if (this.buckets.size <= 65536) break;
          if (now - other.start >= 2 * other.len) this.buckets.delete(name);
        }
        for (const name of this.buckets.keys()) {
          if (this.buckets.size <= 65536) break;
          if (name !== key) this.buckets.delete(name);
        }
      }
    } else {
      if (now - bucket.start >= 2 * len) {
        bucket.prev = 0;
        bucket.curr = 0;
        bucket.start = now;
      } else if (now - bucket.start >= len) {
        bucket.prev = bucket.curr;
        bucket.curr = 0;
        bucket.start += len;
      }
      this.buckets.delete(key);
      this.buckets.set(key, bucket);
    }
    const elapsed = Math.min(Math.max(now - bucket.start, 0), len);
    if (bucket.curr + bucket.prev * (1 - elapsed / len) >= limit) return false;
    bucket.curr += delta;
    return true;
  }
};

// One row per point, one JSON column, the latest 10,000 rows. Nothing reads
// them back; the operator inspects the file. At most about 22 KiB a point,
// far below what an object may keep.
_SYSTEM.$Analytics = class $Analytics extends DurableObject {
  constructor(ctx: DurableObjectCtx, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS points(n INTEGER PRIMARY KEY, point TEXT)");
  }
  record(point: string): void {
    const { sql } = this.ctx.storage;
    sql.exec("INSERT INTO points(point) VALUES (?)", point);
    sql.exec("DELETE FROM points WHERE n <= last_insert_rowid() - 10000");
  }
};
