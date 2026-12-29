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
interface WorkflowRollbackOptions {
  rollback(options: { ctx: WorkflowStepContext; error: Error; output: unknown; stepName: string }): Promise<void>;
  rollbackConfig?: WorkflowStepConfig;
}
interface WorkflowStep {
  do(name: string, callback: WorkflowCallback, options?: WorkflowRollbackOptions): Promise<unknown>;
  do(name: string, config: WorkflowStepConfig, callback: WorkflowCallback, options?: WorkflowRollbackOptions): Promise<unknown>;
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
interface WorkflowRetrySettings {
  limit: number; delayMs: number; backoff: "constant" | "linear" | "exponential"; ms: number;
  retries: WorkflowRetry; timeout: string | number;
}
const _workflowRetrySettings = (config: { retries?: WorkflowRetry; timeout?: string | number }): WorkflowRetrySettings => {
  const { retries = { limit: 5, delay: 10000, backoff: "exponential" }, timeout = "10 minutes" } = config;
  const { limit, delay, backoff = "constant" } = retries;
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError("Invalid retry limit");
  return { limit, delayMs: _workflowDuration(delay), backoff, ms: _workflowDuration(timeout), retries, timeout };
};
const _workflowRetryDue = (retry: Pick<WorkflowRetrySettings, "delayMs" | "backoff">, attempt: number): number => {
  const factor = retry.backoff === "exponential" ? 2 ** (attempt - 1) : retry.backoff === "linear" ? attempt : 1;
  return Date.now() + _workflowDuration(retry.delayMs * factor);
};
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

  #undo = new Map<string, { ctx: WorkflowStepContext; output: unknown; options: WorkflowRollbackOptions }>();
  #recovering: boolean;

  constructor(recovering = false) {
    this.#recovering = recovering;
    this.pausing = false;
    this.suspended = Promise.withResolvers<object>();
    this.step = {
      do: async (name: string, config: WorkflowCallback | WorkflowStepConfig, callback?: WorkflowCallback | WorkflowRollbackOptions, options?: WorkflowRollbackOptions) => {
        if (typeof config === "function") return this.#do(name, {}, config, typeof callback === "object" ? callback : undefined);
        if (typeof callback !== "function") throw new TypeError("step.do needs a callback");
        return this.#do(name, config, callback, options);
      },
      sleep: async (name, duration) => this.#sleep("sleep", name, Date.now() + _workflowDuration(duration)),
      sleepUntil: async (name, timestamp) => this.#sleep("sleepUntil", name, timestamp instanceof Date ? timestamp.getTime() : timestamp),
      waitForEvent: async (name, { type, timeout = "24 hours" }) => this.#event(name, type, _workflowDuration(timeout)),
    };
  }

  // Closures stay in the VM. Recovery rebuilds them by replay alone, without
  // running callbacks: every started step can take part, even a failed one.
  #remember(key: string, ctx: WorkflowStepContext, output: unknown, options: WorkflowRollbackOptions | undefined, recorded: boolean): void {
    if (!options || !recorded) return;
    const saved = output === undefined ? undefined : _storeValue(output);
    this.#undo.set(key, { ctx, output: saved === undefined ? undefined : _decode(saved), options });
  }

  // Undoes recorded steps in reverse start order. The attempt count and the
  // wake time live in the steps row, so a restart resumes where it left off.
  async compensate(error: Error): Promise<{ wake: number | null; error?: Error; stopped?: boolean }> {
    for (const row of _workflowSql("SELECT k, rb, due, attempt FROM steps WHERE rb IS NOT NULL ORDER BY rowid DESC")) {
      if (this.#stopped || typeof row.k !== "string" || typeof row.rb !== "number") return { wake: null, stopped: true };
      if (row.rb < 0) return { wake: null, stopped: true };
      const key = row.k;
      const entry = this.#undo.get(key);
      if (!entry) return this.#failRollback(key, new Error("Workflow has no rollback handler for " + key));
      if (typeof row.due === "number" && row.due > Date.now()) return { wake: row.due };
      const retry = _workflowRetrySettings(entry.options.rollbackConfig ?? {});
      const attempt = row.rb + 1;
      // As for a step, a crash in the handler has used up its attempt.
      if (attempt > retry.limit + 1) return this.#failRollback(key, new Error("Workflow rollback interrupted"));
      _workflowSql("UPDATE steps SET rb=? WHERE k=?", attempt, key);
      const timed = Promise.withResolvers<never>();
      const timer = setTimeout(() => timed.reject(_workflowTimeout(retry.ms)), retry.ms);
      this.#timers.add(timer);
      try {
        await Promise.race([entry.options.rollback({ ctx: entry.ctx, error, output: entry.output, stepName: entry.ctx.step.name }), timed.promise]);
        if (this.#stopped) return { wake: null, stopped: true };
        _workflowSql("UPDATE steps SET rb=NULL WHERE k=?", key);
      } catch (e) {
        if (this.#stopped) return { wake: null, stopped: true };
        const failure = e instanceof Error ? e : new Error(String(e));
        if (e instanceof NonRetryableError || attempt > retry.limit) return this.#failRollback(key, failure);
        const due = _workflowRetryDue(retry, attempt);
        _workflowSql("UPDATE steps SET due=? WHERE k=?", due, key);
        return { wake: due };
      } finally {
        clearTimeout(timer);
        this.#timers.delete(timer);
      }
    }
    return { wake: null };
  }

  #failRollback(key: string, error: Error): { wake: null; error: Error } {
    _workflowSql("UPDATE steps SET rb=-1 WHERE k=?", key);
    return { wake: null, error };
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

  async #do(name: string, config: WorkflowStepConfig, callback: WorkflowCallback, options?: WorkflowRollbackOptions): Promise<unknown> {
    if (this.#stopped || this.pausing) return this.#block(Infinity);
    const { key, count, row } = this.#checkpoint("do", name);
    if (options && typeof options.rollback !== "function") throw new TypeError("step.do needs a rollback function");
    if (options?.rollbackConfig) _workflowRetrySettings(options.rollbackConfig);
    const recorded = row?.rb != null;
    if (row?.phase === "done" || row?.phase === "failed") {
      const ctx = { step: { name, count }, attempt: Number(row.attempt), config };
      if (row.phase === "failed") {
        // A failed step still takes part in a later rollback, without an output.
        this.#remember(key, ctx, undefined, options, recorded);
        return _workflowReplay(row);
      }
      const result = _workflowReplay(row);
      this.#remember(key, ctx, result, options, recorded);
      return result;
    }
    if (row && recorded) {
      // An unfinished step takes part too; its closure needs no callback run.
      this.#remember(key, { step: { name, count }, attempt: Number(row.attempt), config }, undefined, options, true);
    }
    if (this.#recovering) return this.#block(0);
    if (row?.phase === "retry" && typeof row.due === "number" && row.due > Date.now()) return this.#block(row.due);
    const { limit, delayMs, backoff, ms, retries, timeout } = _workflowRetrySettings(config);
    const attempt = (typeof row?.attempt === "number" ? row.attempt : 0) + 1;
    const ctx = { step: { name, count }, attempt, config: { retries: { ...retries }, timeout } };
    // A crash in a callback consumes that attempt. Never exceed the configured budget.
    if (attempt > limit + 1) {
      const error = new Error("Workflow step interrupted");
      _workflowSave(key, "failed", attempt - 1, 0, error);
      if (options) this.#remember(key, { ...ctx, attempt: attempt - 1 }, undefined, options, row?.rb != null);
      throw error;
    }
    _workflowSave(key, "doing", attempt, Date.now() + ms);
    if (options) _workflowSql("UPDATE steps SET rb=0 WHERE k=? AND rb IS NULL", key);
    this.#callbacks++;
    const timed = Promise.withResolvers<never>();
    const timer = setTimeout(() => timed.reject(_workflowTimeout(ms)), ms);
    this.#timers.add(timer);
    try {
      const result = await Promise.race([callback(ctx), timed.promise]);
      if (this.#stopped) return _workflowPending();
      _workflowSave(key, "done", attempt, 0, result);
      if (options) this.#remember(key, ctx, result, options, true);
      return result;
    } catch (e) {
      if (this.#stopped) return _workflowPending();
      if (e instanceof NonRetryableError || attempt > limit) {
        _workflowSave(key, "failed", attempt, 0, e instanceof Error ? e : new Error(String(e)));
        // The failed step takes part in a later rollback, without an output.
        if (options) this.#remember(key, ctx, undefined, options, true);
        throw e;
      }
      const due = _workflowRetryDue({ delayMs, backoff }, attempt);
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
