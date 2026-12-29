// Each delivery starts run() at the top. Only the step journal and event queue
// cross deliveries. A blocked step never throws into user catch/finally blocks.
interface WorkflowRetry {
  limit: number;
  delay: string | number;
  backoff?: "constant" | "linear" | "exponential";
}
interface WorkflowStepConfig { retries?: WorkflowRetry; timeout?: string | number }
interface WorkflowStepContext {
  step: { name: string; count: number };
  attempt: number;
  config: WorkflowStepConfig;
}
type WorkflowCallback = (ctx: WorkflowStepContext) => Promise<unknown>;
interface WorkflowRollback {
  rollback(options: { ctx: WorkflowStepContext; error: Error; output: unknown; stepName: string }): Promise<void>;
}
interface WorkflowStep {
  do(name: string, callback: WorkflowCallback, options?: WorkflowRollback): Promise<unknown>;
  do(name: string, config: WorkflowStepConfig, callback: WorkflowCallback, options?: WorkflowRollback): Promise<unknown>;
  sleep(name: string, duration: string | number): Promise<void>;
  sleepUntil(name: string, timestamp: Date | number): Promise<void>;
  waitForEvent(name: string, options: { type: string; timeout?: string | number }): Promise<unknown>;
}

const _workflowUnits: Record<string, number> = {
  millisecond: 1, second: 1000, minute: 60000, hour: 3600000, day: 86400000,
  week: 604800000, month: 2592000000, year: 31536000000,
};
const _workflowDuration = (value: string | number): number => {
  if (typeof value === "string") {
    const m = /^(\d+(?:\.\d+)?)\s+(millisecond|second|minute|hour|day|week|month|year)s?$/i.exec(value.trim());
    if (!m) throw new TypeError("Invalid workflow duration: " + value);
    value = Math.ceil(Number(m[1]) * _workflowUnits[m[2].toLowerCase()]);
  }
  if (!Number.isSafeInteger(value) || value < 0 || !Number.isSafeInteger(Date.now() + value)) throw new RangeError("Invalid workflow duration");
  return value;
};
const _workflowTimeout = (ms: number): Error => new Error("WorkflowTimeoutError: Execution timed out after " + ms + "ms");
const _workflowSave = (key: string, phase: string, attempt: number, due: number, result?: unknown): void => {
  _workflowSql("INSERT INTO steps(k,phase,attempt,due,result) VALUES(?,?,?,?,?) ON CONFLICT(k) DO UPDATE SET phase=excluded.phase,attempt=excluded.attempt,due=excluded.due,result=excluded.result", key, phase, attempt, due, _storeValue(result));
};
const _workflowReplay = (row: SqlRow): unknown => {
  if (typeof row.result !== "string") throw new Error("Invalid workflow result");
  const result = _decode(row.result);
  if (row.phase === "failed") throw result;
  return result;
};
const _workflowPending = (): Promise<never> => new Promise(() => {});

class WorkflowRun {
  declare suspended: PromiseWithResolvers<object>;
  declare step: WorkflowStep;
  declare pausing: boolean;
  #stopped = false;
  #callbacks = 0;
  #counts = new Map<string, number>();
  #timers = new Set<number>();
  #due = Infinity;
  #waiting = new Set<string>();

  #undo = new Map<string, (error: Error) => Promise<void>>();
  #recovering: boolean;

  constructor(recovering = false) {
    this.#recovering = recovering;
    this.pausing = false;
    this.suspended = Promise.withResolvers<object>();
    this.step = {
      do: async (name: string, config: WorkflowCallback | WorkflowStepConfig, callback?: WorkflowCallback | WorkflowRollback, options?: WorkflowRollback) => {
        if (typeof config === "function") return this.#do(name, {}, config, typeof callback === "object" ? callback : undefined);
        if (typeof callback !== "function") throw new TypeError("step.do needs a callback");
        return this.#do(name, config, callback, options);
      },
      sleep: async (name, duration) => this.#sleep("sleep", name, Date.now() + _workflowDuration(duration)),
      sleepUntil: async (name, timestamp) => this.#sleep("sleepUntil", name, timestamp instanceof Date ? timestamp.getTime() : timestamp),
      waitForEvent: async (name, { type, timeout = "24 hours" }) => this.#event(name, type, _workflowDuration(timeout)),
    };
  }

  // Closures stay in the VM. The durable stack contains completed keys in
  // completion order, so cold recovery can rebuild closures by replay alone.
  #remember(key: string, ctx: WorkflowStepContext, output: unknown, options?: WorkflowRollback): void {
    if (!options) return;
    const saved = _storeValue(output);
    this.#undo.set(key, error => options.rollback({ ctx, error, output: _decode(saved), stepName: ctx.step.name }));
  }

  async compensate(error: Error): Promise<void> {
    for (const { k } of _workflowSql("SELECT k FROM compensations ORDER BY n DESC")) {
      if (this.#stopped || typeof k !== "string") return;
      const undo = this.#undo.get(k);
      if (!undo) {
        // The code changed since the step completed. Dropping the entry ends
        // the unwind instead of retrying a recovery that can never succeed.
        console.error("Workflow has no rollback handler for " + k);
        _workflowSql("DELETE FROM compensations WHERE k=?", k);
        continue;
      }
      try { await undo(error); }
      catch (e) { console.error("Workflow rollback failed", k, e); }
      if (this.#stopped) return;
      _workflowSql("DELETE FROM compensations WHERE k=?", k);
    }
  }

  stop(): void {
    this.#stopped = true;
    for (const timer of this.#timers) clearTimeout(timer);
    this.suspended.resolve(this.suspended);
  }

  nextWake(): number {
    // An event may have arrived while another branch of Promise.all was working.
    for (const type of this.#waiting) {
      if (_workflowSql("SELECT n FROM events WHERE type=? LIMIT 1", type).length) return Date.now();
    }
    return this.#due;
  }

  #checkpoint(kind: string, name: string) {
    const prefix = kind + ":" + name;
    const count = (this.#counts.get(prefix) ?? 0) + 1;
    this.#counts.set(prefix, count);
    const key = prefix + ":" + count;
    const [row] = _workflowSql("SELECT * FROM steps WHERE k=?", key);
    return { key, count, row };
  }

  #suspend(): void {
    if (!this.#callbacks && (this.pausing || this.#due !== Infinity)) this.suspended.resolve(this.suspended);
  }
  #block(due: number): Promise<never> {
    this.#due = Math.min(this.#due, due);
    this.#suspend();
    return _workflowPending();
  }

  async #sleep(kind: string, name: string, target: number): Promise<void> {
    if (this.#stopped || this.pausing) return this.#block(Infinity);
    const { key, row } = this.#checkpoint(kind, name);
    if (row?.phase === "done") return;
    if (this.#recovering) return this.#block(0);
    const due = typeof row?.due === "number" ? row.due : target;
    if (!Number.isSafeInteger(due)) throw new RangeError("Invalid workflow wake time");
    if (due > Date.now()) {
      if (!row) _workflowSave(key, "sleep", 0, due);
      return this.#block(due);
    }
    _workflowSave(key, "done", 0, 0);
  }

  async #event(name: string, type: string, timeout: number): Promise<unknown> {
    if (this.#stopped || this.pausing) return this.#block(Infinity);
    const { key, row } = this.#checkpoint("event", name);
    if (row?.phase === "done" || row?.phase === "failed") return _workflowReplay(row);
    if (this.#recovering) return this.#block(0);
    const due = typeof row?.due === "number" ? row.due : Date.now() + timeout;
    const [event] = _workflowSql("SELECT * FROM events WHERE type=? AND sent<=? ORDER BY n LIMIT 1", type, due);
    if (event && typeof event.sent === "number" && typeof event.payload === "string") {
      const result = { type, timestamp: new Date(event.sent), payload: _decode(event.payload) };
      _workflowSave(key, "done", 0, 0, result);
      _workflowSql("DELETE FROM events WHERE n=?", event.n);
      return result;
    }
    if (Date.now() >= due) {
      const error = _workflowTimeout(timeout);
      _workflowSave(key, "failed", 0, 0, error);
      throw error;
    }
    if (!row) _workflowSave(key, "event", 0, due);
    this.#waiting.add(type);
    return this.#block(due);
  }

  async #do(name: string, config: WorkflowStepConfig, callback: WorkflowCallback, options?: WorkflowRollback): Promise<unknown> {
    if (this.#stopped || this.pausing) return this.#block(Infinity);
    const { key, count, row } = this.#checkpoint("do", name);
    if (options && typeof options.rollback !== "function") throw new TypeError("step.do needs a rollback function");
    if (row?.phase === "done" || row?.phase === "failed") {
      const result = _workflowReplay(row);
      this.#remember(key, { step: { name, count }, attempt: Number(row.attempt), config }, result, options);
      return result;
    }
    if (this.#recovering) return this.#block(0);
    if (row?.phase === "retry" && typeof row.due === "number" && row.due > Date.now()) return this.#block(row.due);
    const { retries = { limit: 5, delay: 10000, backoff: "exponential" }, timeout = "10 minutes" } = config;
    const { limit, delay, backoff = "constant" } = retries;
    if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError("Invalid retry limit");
    const delayMs = _workflowDuration(delay);
    const ms = _workflowDuration(timeout);
    const attempt = (typeof row?.attempt === "number" ? row.attempt : 0) + 1;
    // A crash in a callback consumes that attempt. Never exceed the configured budget.
    if (attempt > limit + 1) {
      const error = new Error("Workflow step interrupted");
      _workflowSave(key, "failed", attempt - 1, 0, error);
      throw error;
    }
    _workflowSave(key, "doing", attempt, Date.now() + ms);
    this.#callbacks++;
    const timed = Promise.withResolvers<never>();
    const timer = setTimeout(() => timed.reject(_workflowTimeout(ms)), ms);
    this.#timers.add(timer);
    try {
      const ctx = { step: { name, count }, attempt, config: { retries: { ...retries }, timeout } };
      const result = await Promise.race([callback(ctx), timed.promise]);
      if (this.#stopped) return _workflowPending();
      _workflowSave(key, "done", attempt, 0, result);
      if (options) {
        this.#remember(key, ctx, result, options);
        _workflowSql("INSERT INTO compensations(k) VALUES(?)", key);
      }
      return result;
    } catch (e) {
      if (this.#stopped) return _workflowPending();
      if (e instanceof NonRetryableError || attempt > limit) {
        _workflowSave(key, "failed", attempt, 0, e instanceof Error ? e : new Error(String(e)));
        throw e;
      }
      const factor = backoff === "exponential" ? 2 ** (attempt - 1) : backoff === "linear" ? attempt : 1;
      const due = Date.now() + _workflowDuration(delayMs * factor);
      _workflowSave(key, "retry", attempt, due);
      return this.#block(due);
    } finally {
      clearTimeout(timer);
      this.#timers.delete(timer);
      this.#callbacks--;
      this.#suspend();
    }
  }
}
