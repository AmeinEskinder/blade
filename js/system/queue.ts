// The object behind each queue. A turn leases messages and sets an alarm before any can leave
// the cell. Only that lease can decide their fate. A lost turn leaves them for the next alarm.

const _RETENTION_MS = 4 * 86400000;
const _REDELIVER_MS = 30000;

type QueueConsumer = {
  retries: number;
  dead?: string;
} & ({ type: "http_pull"; visibility: number } |
  { type: "worker"; to: string; size: number; timeout: number; concurrency: number; delay: number });

interface LeasedMessage extends QueueMessage { lease_id: string }
interface QueueSettlement { lease: string; decision: QueueDecision }

const _queueInteger = (v: unknown, min: number, max: number): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new RangeError("Invalid queue setting");
  return v;
};

// Validate the whole request before acknowledging anything.
const _queueSettlements = (acks: unknown = [], retries: unknown = []): QueueSettlement[] => {
  if (!Array.isArray(acks) || !Array.isArray(retries) || acks.length + retries.length > _MAX_BATCH_COUNT) throw new TypeError("Invalid acknowledgements");
  const read = (item: unknown, retry: boolean): QueueSettlement => {
    if (!item || typeof item !== "object" || !("lease_id" in item) || typeof item.lease_id !== "string" || !item.lease_id) {
      throw new TypeError("Expected a lease_id");
    }
    const delay = "delay_seconds" in item ? _delaySeconds(item.delay_seconds) : 0;
    return { lease: item.lease_id, decision: retry ? delay : null };
  };
  return [...acks.map(item => read(item, false)), ...retries.map(item => read(item, true))];
};

_SYSTEM.$Queue = class $Queue extends DurableObject {
  declare _queue: string;
  declare _consumer: QueueConsumer | null;
  constructor(ctx: DurableObjectCtx, env: Env) {
    super(ctx, env);
    this._queue = typeof ctx.id === "string" ? ctx.id : ctx.id.name as string;
    this._consumer = null;
    const found = _config.consumers.find(({ consumer }) => consumer.queue === this._queue);
    if (found) {
      const { max_retries: retries = 3, dead_letter_queue: dead } = found.consumer;
      if (found.consumer.type === "http_pull") {
        this._consumer = { type: "http_pull", visibility: found.consumer.visibility_timeout_ms ?? 30000, retries, dead };
      } else {
        const { max_batch_size: size = 10, max_batch_timeout = 5, max_concurrency: concurrency = 1, retry_delay: delay = 0 } = found.consumer;
        this._consumer = { type: "worker", to: found.to, size, timeout: max_batch_timeout * 1000, concurrency, retries, delay, dead };
      }
    }
    this._sql("CREATE TABLE IF NOT EXISTS messages(n INTEGER PRIMARY KEY, id TEXT NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL, sent INTEGER NOT NULL, due INTEGER NOT NULL, attempts INTEGER NOT NULL, size INTEGER, lease_id TEXT, leased_until INTEGER)");
    const columns = this._sql("PRAGMA table_info(messages)").map(column => column.name);
    if (!columns.includes("lease_id")) this._sql("ALTER TABLE messages ADD COLUMN lease_id TEXT");
    if (!columns.includes("leased_until")) this._sql("ALTER TABLE messages ADD COLUMN leased_until INTEGER");
    if (!columns.includes("size")) {
      this._sql("ALTER TABLE messages ADD COLUMN size INTEGER");
      this._sql("UPDATE messages SET size = CASE WHEN type = 'bytes' THEN length(rtrim(body, '=')) * 3 / 4 ELSE length(CAST(body AS BLOB)) END");
    }
    this._sql("CREATE INDEX IF NOT EXISTS messages_due ON messages(due)");
    this._sql("CREATE UNIQUE INDEX IF NOT EXISTS messages_lease ON messages(lease_id) WHERE lease_id IS NOT NULL");
    this._sql("CREATE INDEX IF NOT EXISTS messages_expiry ON messages(leased_until)");
  }

  _sql(query: string, ...values: unknown[]): SqlRow[] { return this.ctx.storage.sql.exec(query, ...values).toArray(); }

  metrics(): QueueMetrics {
    const [row] = this._sql("SELECT count(*) AS count, coalesce(sum(size), 0) AS bytes, min(sent) AS oldest FROM messages WHERE sent >= ?", Date.now() - _RETENTION_MS);
    const metrics: QueueMetrics = { backlogCount: Number(row.count), backlogBytes: Number(row.bytes) };
    if (typeof row.oldest === "number") metrics.oldestMessageTimestamp = new Date(row.oldest);
    return metrics;
  }

  async push(messages: PackedMessage[]): Promise<QueueMetrics> {
    const now = Date.now();
    this._sql("DELETE FROM messages WHERE sent < ?", now - _RETENTION_MS);
    for (const { type, body, size, delay } of messages) {
      this._sql("INSERT INTO messages(id, type, body, size, sent, due, attempts) VALUES (?, ?, ?, ?, ?, ?, 0)",
        crypto.randomUUID().replaceAll("-", ""), type, body, size, now, now + delay * 1000);
    }
    await this._schedule();
    return this.metrics();
  }

  // NULL is ready at due. Zero is waiting for the dead-letter queue. A time is a lease.
  _expire(now: number, retries: number): void {
    this._sql("DELETE FROM messages WHERE sent < ?", now - _RETENTION_MS);
    this._sql("UPDATE messages SET lease_id = NULL, leased_until = CASE WHEN attempts > ? THEN 0 END WHERE leased_until > 0 AND leased_until <= ?", retries, now);
  }

  _lease(now: number, count: number, visibility: number): LeasedMessage[] {
    // Limit the bytes crossing the cell in one call even when every message is 128 KiB.
    const ready = this._sql("SELECT n, size FROM messages WHERE leased_until IS NULL AND due <= ? ORDER BY due, n LIMIT ?", now, count);
    const batch: LeasedMessage[] = [];
    let bytes = 0;
    for (const { n, size } of ready) {
      bytes += Number(size);
      if (bytes > _MAX_BATCH) break;
      const lease = crypto.randomUUID();
      const [row] = this._sql("UPDATE messages SET attempts = attempts + 1, lease_id = ?, leased_until = ? WHERE n = ? RETURNING id, type, body, sent, attempts, lease_id", lease, now + visibility, n);
      batch.push(row as unknown as LeasedMessage);
    }
    return batch;
  }

  _settle({ lease, decision }: QueueSettlement, now: number, retries: number, live = false): void {
    // A Worker can finish after its deadline if it still owns the lease. A pull client cannot.
    const after = live ? 0 : now;
    if (decision === null) {
      this._sql("DELETE FROM messages WHERE lease_id = ? AND leased_until > ?", lease, after);
    } else {
      this._sql("UPDATE messages SET due = ?, lease_id = NULL, leased_until = CASE WHEN attempts > ? THEN 0 END WHERE lease_id = ? AND leased_until > ?",
        now + decision * 1000, retries, lease, after);
    }
  }

  // Front has checked the bearer token and kept only the action in the URL.
  async fetch(request: Request): Promise<Response> {
    const consumer = this._consumer;
    if (consumer?.type !== "http_pull") return new Response(null, { status: 404 });
    let count = 0;
    let visibility = consumer.visibility;
    let settlements: QueueSettlement[] = [];
    try {
      const input: unknown = await request.json();
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError();
      if (request.url.endsWith("/pull")) {
        count = "batch_size" in input ? _queueInteger(input.batch_size, 1, _MAX_BATCH_COUNT) : 5;
        if ("visibility_timeout_ms" in input) visibility = _queueInteger(input.visibility_timeout_ms, 1, 43200000);
      } else {
        settlements = _queueSettlements("acks" in input ? input.acks : [], "retries" in input ? input.retries : []);
      }
    } catch {
      return Response.json({ error: "Invalid queue request" }, { status: 400 });
    }
    const now = Date.now();
    this._expire(now, consumer.retries);
    if (count) {
      const messages = this._lease(now, count, visibility).map(({ id, sent, attempts, type, body, lease_id }) => ({
        id, timestamp_ms: sent, attempts, lease_id, metadata: { "CF-Content-Type": type },
        body: type === "json" ? JSON.parse(body) : type === "v8" ? _utf8(body).toBase64() : body,
      }));
      await this._schedule();
      return Response.json({ messages, message_backlog_count: this.metrics().backlogCount });
    }
    for (const settlement of settlements) this._settle(settlement, now, consumer.retries);
    await this._schedule();
    return Response.json({ success: true });
  }

  async alarm(): Promise<void> {
    const consumer = this._consumer;
    if (!consumer) return await this._schedule();
    const now = Date.now();
    this._expire(now, consumer.retries);
    await this.ctx.storage.setAlarm(now + _REDELIVER_MS);
    if (consumer.type === "worker") {
      const batches: LeasedMessage[][] = [];
      while (batches.length < consumer.concurrency && this._nextBatch(consumer) <= now) {
        batches.push(this._lease(now, consumer.size, _REDELIVER_MS));
      }
      const metrics = this.metrics();
      await Promise.all(batches.map(batch => this._deliver(consumer, batch, metrics)));
    }
    // Only the alarm moves exhausted rows. Keep them here until the other queue has them.
    if (!consumer.dead) this._sql("DELETE FROM messages WHERE leased_until = 0");
    else {
      const failed = this._sql("SELECT id, type, body, size FROM messages WHERE leased_until = 0 LIMIT 8");
      if (failed.length) {
        await _systemStub("$Queue", consumer.dead, ["push"]).push(failed.map(({ type, body, size }) => ({ type, body, size, delay: 0 })));
        for (const { id } of failed) this._sql("DELETE FROM messages WHERE id = ? AND leased_until = 0", id);
      }
    }
    await this._schedule();
  }

  async _deliver(consumer: Extract<QueueConsumer, { type: "worker" }>, batch: LeasedMessage[], metrics: QueueMetrics): Promise<void> {
    const renewal = setInterval(async () => {
      const until = Date.now() + _REDELIVER_MS;
      for (const { lease_id } of batch) {
        this._sql("UPDATE messages SET leased_until = ? WHERE lease_id = ? AND leased_until > 0", until, lease_id);
      }
      await this._schedule();
    }, _REDELIVER_MS / 2);
    let outcomes: QueueDecision[];
    try {
      const sent = batch.map(({ id, type, body, sent, attempts }) => ({ id, type, body, sent, attempts }));
      outcomes = await _callWorker(consumer.to, "queue", this._queue, sent, metrics) as QueueDecision[];
    } catch (e) {
      console.error("The queue " + this._queue + " could not be delivered", e);
      if (e instanceof Error && e.name === "Stopped") return;
      outcomes = batch.map(() => -1);
    } finally {
      clearInterval(renewal);
    }
    const now = Date.now();
    batch.forEach(({ lease_id }, i) => {
      const outcome = outcomes[i];
      this._settle({ lease: lease_id, decision: outcome === -1 ? consumer.delay : outcome }, now, consumer.retries, true);
    });
  }

  // Once a batch is full, or its first message waited long enough.
  _nextBatch(consumer: Extract<QueueConsumer, { type: "worker" }>): number {
    const ready = this._sql("SELECT due FROM messages WHERE leased_until IS NULL ORDER BY due, n LIMIT ?", consumer.size);
    if (!ready.length) return Infinity;
    const full = ready.length === consumer.size ? Number(ready[ready.length - 1].due) : Infinity;
    return Math.min(Number(ready[0].due) + consumer.timeout, full);
  }

  async _schedule(): Promise<void> {
    const consumer = this._consumer;
    let at = consumer?.type === "worker" ? this._nextBatch(consumer) : Infinity;
    if (consumer) {
      const [lease] = this._sql("SELECT min(leased_until) AS expiry FROM messages");
      if (typeof lease.expiry === "number") at = Math.min(at, lease.expiry);
    }
    if (at === Infinity) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(at);
  }
};
