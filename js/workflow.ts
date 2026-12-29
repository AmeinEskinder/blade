// A binding and ctx.exports share a private actor class. Only the script that owns
// the class gets its definition. A delegated binding carries just the address.
interface WorkflowDefinition { actor: string; name: string; className: string; exported: boolean }
const _workflows = new Map<string, WorkflowDefinition>();
interface WorkflowEvent { instanceId: string; timestamp: Date; payload: unknown; workflowName: string }
interface WorkflowHandler extends WorkflowEntrypoint {
  run(event: WorkflowEvent, step: WorkflowStep): Promise<unknown>;
}
type WorkflowClass = new (ctx: WorkerContext, env: Env) => WorkflowHandler;
const _isWorkflow = (value: unknown): value is WorkflowClass =>
  typeof value === "function" && value.prototype instanceof WorkflowEntrypoint && "run" in value.prototype && typeof value.prototype.run === "function";
const _workflowClass = (flow: WorkflowDefinition): WorkflowClass => {
  const value = _app?.[flow.className];
  if (!_isWorkflow(value)) throw new Error("The main module does not export a WorkflowEntrypoint with run(): " + flow.className);
  return value;
};

class NonRetryableError extends Error {
  constructor(message: string, name = "NonRetryableError") { super(message); this.name = name; }
}

type WorkflowState = "queued" | "running" | "paused" | "waitingForPause" | "waiting" | "terminated" | "complete" | "errored" | "unknown";
interface WorkflowRollbackResult {
  outcome: "complete" | "failed";
  error: { name: string; message: string } | null;
}
interface WorkflowStatus {
  status: WorkflowState;
  error: { name: string; message: string } | undefined;
  output: unknown;
  rollback?: WorkflowRollbackResult | null;
}
const _isWorkflowState = (s: unknown): s is WorkflowState =>
  s === "queued" || s === "running" || s === "paused" || s === "waitingForPause" ||
  s === "waiting" || s === "terminated" || s === "complete" || s === "errored" || s === "unknown";
const _isWorkflowRollback = (v: unknown): v is WorkflowRollbackResult =>
  typeof v === "object" && v !== null && "outcome" in v && (v.outcome === "complete" || v.outcome === "failed") &&
  "error" in v && (v.error === null || (typeof v.error === "object" && v.error !== null &&
    "name" in v.error && typeof v.error.name === "string" && "message" in v.error && typeof v.error.message === "string"));
const _isWorkflowStatus = (v: unknown): v is WorkflowStatus =>
  typeof v === "object" && v !== null && "status" in v && _isWorkflowState(v.status) && "output" in v &&
  "error" in v && (v.error === undefined || (typeof v.error === "object" && v.error !== null &&
    "name" in v.error && typeof v.error.name === "string" && "message" in v.error && typeof v.error.message === "string")) &&
  (!("rollback" in v) || v.rollback === null || v.rollback === undefined || _isWorkflowRollback(v.rollback));

interface WorkflowOptions { id?: string; params?: unknown }
interface WorkflowDeleteResult {
  deleted: { id: string }[];
  errors: { id: string; code: number; message: string }[];
}
interface WorkflowRestart {
  from?: { name: string; count?: number; type?: "do" | "sleep" | "waitForEvent" };
}
const _workflowEvents = {
  queued: "workflow_queued", running: "workflow_running", waiting: "workflow_waiting",
  paused: "workflow_paused", waitingForPause: "workflow_waiting_for_pause", errored: "workflow_errored",
  terminated: "workflow_terminated", complete: "workflow_completed", unknown: "workflow_unknown",
} as const;
interface WorkflowChange { eventId: number; timestamp: number; value: WorkflowStatus }
const _isChange = (v: unknown): v is WorkflowChange => typeof v === "object" && v !== null &&
  "eventId" in v && typeof v.eventId === "number" && "timestamp" in v && typeof v.timestamp === "number" &&
  "value" in v && _isWorkflowStatus(v.value);

type WorkflowAction = "next" | "cancelWatch" | "create" | "exists" | "delete" | "status" | "pause" | "resume" | "restart" | "terminate" | "sendEvent";
const _workflowCall = (cls: string, id: string, action: WorkflowAction, ...args: unknown[]): Promise<unknown> =>
  _rpc({ cls, obj: __blade_id(cls, id), name: id }, "invoke", [action, ...args]);
const _workflowId = (id: string): boolean => typeof id === "string" && /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,99}$/.test(id);
const _workflowError = (reason: string): Error => new Error("WorkflowError: " + reason);
const _missingInstance = (): Error => new Error("instance.not_found");

class WrappedBinding {}
Object.defineProperty(WrappedBinding.prototype, Symbol.toStringTag, { value: "WrappedBinding", configurable: true });

const _workflowKey = {};
class WorkflowImpl extends WrappedBinding {
  #cls: string;
  constructor(key: object, cls: string) {
    super();
    if (key !== _workflowKey) throw new TypeError("Illegal constructor");
    this.#cls = cls;
  }
  async get(id: string): Promise<WorkflowInstance> {
    if (!_workflowId(id) || !await _workflowCall(this.#cls, id, "exists")) throw _missingInstance();
    return _workflowInstance(this.#cls, id);
  }
  async create({ id = crypto.randomUUID(), params = {} }: WorkflowOptions = {}): Promise<WorkflowInstance> {
    if (!_workflowId(id)) throw _workflowError("Workflow instance has invalid id");
    if (!await _workflowCall(this.#cls, id, "create", _storeValue(params))) {
      throw _workflowError('(instance.already_exists) Workflow instance with id "' + id + '" already exists');
    }
    return _workflowInstance(this.#cls, id);
  }
  async createBatch(batch: WorkflowOptions[]): Promise<WorkflowInstance[]> {
    if (!Array.isArray(batch) || !batch.length) throw _workflowError("batchCreate should have at least 1 instance");
    if (batch.length > 100) throw _workflowError("batchCreate only supports 100 instances at a time");
    const result: WorkflowInstance[] = [];
    for (const { id = crypto.randomUUID(), params = {} } of batch) {
      if (_workflowId(id) && await _workflowCall(this.#cls, id, "create", _storeValue(params))) {
        result.push(_workflowInstance(this.#cls, id));
      }
    }
    return result;
  }
  async deleteBatch(ids: string[]): Promise<WorkflowDeleteResult> {
    if (!Array.isArray(ids)) throw _workflowError("(body) Provided argument is invalid");
    if (ids.length > 100) throw _workflowError("(body) batchDeleteInstances only supports 100 instances at a time");
    const result: WorkflowDeleteResult = { deleted: [], errors: [] };
    const deleted = new Set<string>();
    for (const id of ids) {
      if (deleted.has(id) || (_workflowId(id) && await _workflowCall(this.#cls, id, "delete"))) {
        deleted.add(id);
        result.deleted.push({ id });
      } else result.errors.push({ id, code: 10400, message: "workflows.api.error.instance.not_found" });
    }
    return result;
  }
}

class WorkflowInstance {
  #cls: string;
  declare readonly id: string;
  constructor(key: object, cls: string, id: string) {
    if (key !== _workflowKey) throw new TypeError("Illegal constructor");
    this.#cls = cls;
    // A Worker receiving one instance cannot retarget it by changing the id.
    Object.defineProperty(this, "id", { value: id, enumerable: true });
  }
  async status(): Promise<WorkflowStatus> {
    const value = await _workflowCall(this.#cls, this.id, "status");
    if (!_isWorkflowStatus(value)) throw _missingInstance();
    return value;
  }
  async pause(): Promise<void> { await _workflowCall(this.#cls, this.id, "pause"); }
  async resume(): Promise<void> { await _workflowCall(this.#cls, this.id, "resume"); }
  async restart(options: WorkflowRestart = {}): Promise<void> {
    await _workflowCall(this.#cls, this.id, "restart", options.from && JSON.stringify(options.from));
  }
  async terminate({ rollback = false }: { rollback?: boolean } = {}): Promise<void> {
    await _workflowCall(this.#cls, this.id, "terminate", rollback ? "rollback" : "skip");
  }
  async subscribe({ cursor = 0, filter }: { cursor?: number; filter?: string[] } = {}) {
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw _workflowError("Invalid subscription cursor");
    const id = this.id;
    const cls = this.#cls;
    const ticket = crypto.randomUUID();
    const end = Promise.withResolvers<null>();
    let done = false;
    let reading = false;
    const close = () => {
      if (done) return;
      done = true;
      end.resolve(null);
      if (reading) _workflowCall(cls, id, "cancelWatch", ticket).catch(() => {});
    };
    return {
      [Symbol.dispose]: close,
      [Symbol.asyncIterator]() { return this; },
      async return() { close(); return { done: true, value: undefined } as const; },
      async next() {
        while (!done) {
          if (reading) throw new TypeError("A subscription read is already pending");
          reading = true;
          const change = await Promise.race([_workflowCall(cls, id, "next", String(cursor), ticket), end.promise])
            .finally(() => { reading = false; });
          if (done || change === null) { done = true; break; }
          if (!_isChange(change)) throw _missingInstance();
          const { eventId, timestamp, value } = change;
          cursor = eventId;
          const type = _workflowEvents[value.status];
          if (type === "workflow_unknown" || (filter && !filter.includes(type))) continue;
          const base = { instanceId: id, eventId, timestamp };
          if (type === "workflow_errored") {
            if (!value.error) throw _workflowError("Missing failure details");
            return { done: false, value: { ...base, type, error: value.error } } as const;
          }
          if (type === "workflow_completed") return { done: false, value: { ...base, type, output: value.output } } as const;
          return { done: false, value: { ...base, type } } as const;
        }
        return { done: true, value: undefined } as const;
      },
    };
  }
  async delete(): Promise<void> { if (!await _workflowCall(this.#cls, this.id, "delete")) throw _missingInstance(); }
  async sendEvent({ type, payload }: { type: string; payload: unknown }): Promise<void> {
    if (typeof type !== "string" || !type) throw _workflowError("Workflow event has invalid type");
    await _workflowCall(this.#cls, this.id, "sendEvent", type, _storeValue(payload));
  }
}
const _workflowBinding = (cls: string): WorkflowImpl =>
  _bindingProxy(new WorkflowImpl(_workflowKey, cls), { $: "workflow", cls });
const _workflowInstance = (cls: string, id: string): WorkflowInstance =>
  _bindingProxy(new WorkflowInstance(_workflowKey, cls, id), { $: "workflow", cls, id });
_BINDINGS.workflow = _workflowBinding;

// That of the one actor in this VM.
let _workflowStore: DurableObjectStorage;
const _workflowSql = (query: string, ...args: unknown[]): SqlRow[] => _workflowStore.sql.exec(query, ...args).toArray();
const _workflowObservers = new Map<string, (value?: WorkflowStatus) => void>();
const _workflowSet = (status: WorkflowState, output: unknown = null, error?: WorkflowStatus["error"], rollback?: WorkflowRollbackResult | null): void => {
  const value = rollback === undefined || rollback === null ? { status, error, output } : { status, error, output, rollback };
  _workflowStore.kv.put("status", value);
  _workflowSql("INSERT INTO changes(stamp,value) VALUES(?,?)", Date.now(), _storeValue(value));
  // A cursor older than the kept tail resumes at the oldest kept row.
  _workflowSql("DELETE FROM changes WHERE n <= (SELECT MAX(n) - 1000 FROM changes)");
  for (const notify of _workflowObservers.values()) notify(value);
};
const _workflowWatch = (timeout: number, ticket: string = crypto.randomUUID()): Promise<WorkflowStatus> => {
  const { promise, resolve, reject } = Promise.withResolvers<WorkflowStatus>();
  const timer = setTimeout(() => {
    _workflowObservers.delete(ticket);
    reject(_workflowTimeout(timeout));
  }, timeout);
  _workflowObservers.set(ticket, (value?: WorkflowStatus) => {
    clearTimeout(timer);
    _workflowObservers.delete(ticket);
    if (value) resolve(value);
    else reject(_missingInstance());
  });
  return promise;
};

const _restartAt = (encoded: string): number => {
  const { name, count = 1, type } = JSON.parse(encoded);
  if (typeof name !== "string" || !Number.isSafeInteger(count) || count < 1 ||
      (type !== undefined && !["do", "sleep", "waitForEvent"].includes(type))) throw _workflowError("Invalid restart step");
  const kinds = type === "do" ? ["do"] : type === "waitForEvent" ? ["event"] : type === "sleep" ? ["sleep", "sleepUntil"] :
    ["do", "sleep", "sleepUntil", "event"];
  const keys = kinds.map(kind => kind + ":" + name + ":" + count);
  const [row] = _workflowSql("SELECT rowid AS n FROM steps WHERE k IN (" + keys.map(() => "?").join(",") + ") ORDER BY rowid LIMIT 1", ...keys);
  if (typeof row?.n !== "number") throw _workflowError("Restart step not found");
  return row.n;
};

// All state changes, including the next alarm, commit together at the turn boundary.
// The actor runs in the owning script, so its workflow has the same env and grants.
class WorkflowActor extends DurableObject {
  #flow: WorkflowDefinition;
  #run: WorkflowRun | null = null;
  constructor(ctx: DurableObjectCtx, flow: WorkflowDefinition) {
    super(ctx, _env);
    _workflowStore = ctx.storage;
    this.#flow = flow;
    _workflowSql("CREATE TABLE IF NOT EXISTS steps(k TEXT PRIMARY KEY, phase TEXT, attempt INTEGER, due INTEGER, result TEXT)");
    try { _workflowSql("SELECT rb FROM steps LIMIT 0"); }
    catch { _workflowSql("ALTER TABLE steps ADD COLUMN rb INTEGER"); }
    _workflowSql("CREATE TABLE IF NOT EXISTS changes(n INTEGER PRIMARY KEY, stamp INTEGER, value TEXT)");
    _workflowSql("CREATE TABLE IF NOT EXISTS events(n INTEGER PRIMARY KEY, type TEXT, sent INTEGER, payload TEXT)");
    _workflowSql("CREATE INDEX IF NOT EXISTS by_type ON events(type,n)");
  }

  #stop(): void {
    this.#run?.stop();
    this.#run = null;
    __blade_alarm("delete");
  }
  #queue(): void {
    _workflowSet("queued");
    __blade_alarm("set", Date.now());
  }

  invoke(action: WorkflowAction, arg: string, payload: string): unknown {
    const old = _workflowStore.kv.get("status");
    if (action === "exists") return old !== undefined;
    if (action === "create") {
      if (old !== undefined) return false;
      _workflowStore.kv.put("event", { instanceId: (this.ctx.id as DurableObjectId).name, workflowName: this.#flow.name, timestamp: new Date(), payload: _decode(arg) });
      this.#queue();
      return true;
    }
    if (!_isWorkflowStatus(old)) {
      if (action === "delete") return false;
      throw _missingInstance();
    }
    const { status } = old;
    const terminal = status === "complete" || status === "errored" || status === "terminated";
    switch (action) {
      case "status": return old;
      case "cancelWatch": _workflowObservers.get(arg)?.(); return;
      case "next": {
        const [row] = _workflowSql("SELECT * FROM changes WHERE n>? ORDER BY n LIMIT 1", Number(arg));
        if (row && typeof row.value === "string") return { eventId: row.n, timestamp: row.stamp, value: _decode(row.value) };
        if (terminal) return null;
        return _workflowWatch(300000, payload).then(() => this.invoke("next", arg, payload));
      }
      case "delete":
      case "restart": {
        const at = action === "restart" && arg ? _restartAt(arg) : 0;
        this.#stop();
        _workflowStore.kv.delete("unwind");
        _workflowSql("DELETE FROM steps WHERE rowid>=?", at);
        _workflowSql("DELETE FROM events");
        if (action === "restart") this.#queue();
        else {
          _workflowSql("DELETE FROM changes");
          _workflowStore.kv.delete("event");
          _workflowStore.kv.delete("status");
          for (const notify of _workflowObservers.values()) notify();
        }
        return true;
      }
      case "pause":
        if (terminal || status === "paused") return;
        if (this.#run) {
          this.#run.pausing = true;
          _workflowSet("waitingForPause");
        } else {
          this.#stop();
          _workflowSet("paused");
        }
        return;
      case "resume":
        if (status !== "paused") throw _workflowError('(instance.cannot_resume) Cannot resume instance with status "' + status + '"');
        this.#queue();
        return;
      case "terminate":
        if (terminal) throw _workflowError("(instance.cannot_terminate) Cannot terminate instance since its on a finite state");
        this.#stop();
        if (arg === "rollback" && _workflowSql("SELECT k FROM steps WHERE rb IS NOT NULL LIMIT 1").length) {
          _workflowSql("UPDATE steps SET due=0 WHERE rb IS NOT NULL");
          _workflowStore.kv.put("unwind", { status: "terminated", output: null, error: undefined });
          return this.alarm();
        }
        _workflowSet("terminated");
        return;
      case "sendEvent":
        if (terminal) return;
        _workflowSql("INSERT INTO events(type,sent,payload) VALUES(?,?,?)", arg, Date.now(), payload);
        if (status === "waiting") __blade_alarm("set", Date.now());
        return;
    }
  }

  async #compensate(run: WorkflowRun, end: WorkflowStatus): Promise<void> {
    const error = end.error ? _makeError(end.error.name, end.error.message) : new Error("Workflow terminated");
    const result = await run.compensate(error);
    if (result.stopped || this.#run !== run) return;
    if (result.wake !== null) {
      // A retry is pending: stay running and keep the unwind for its wake.
      __blade_alarm("set", result.wake);
      return;
    }
    _workflowStore.kv.delete("unwind");
    _workflowSet(end.status, null, end.error, result.error
      ? { outcome: "failed", error: _failure(result.error) }
      : { outcome: "complete", error: null });
    __blade_alarm("delete");
  }

  async alarm(): Promise<void> {
    const old = _workflowStore.kv.get("status");
    if (!_isWorkflowStatus(old)) return;
    const pending = _workflowStore.kv.get("unwind");
    const unwind = _isWorkflowStatus(pending) ? pending : undefined;
    if (!unwind && old.status === "waitingForPause") { _workflowSet("paused"); return; }
    if (!unwind && old.status !== "queued" && old.status !== "waiting" && old.status !== "running") return;
    const run = new WorkflowRun(!!unwind);
    this.#run = run;
    _workflowSet("running");
    // A cold restart during an external call must replay even if the VM vanished.
    __blade_alarm("set", Date.now() + 2000);
    try {
      const event = _workflowStore.kv.get("event");
      if (!event || typeof event !== "object" || !("timestamp" in event) || !(event.timestamp instanceof Date) ||
          !("instanceId" in event) || typeof event.instanceId !== "string" || !("payload" in event)) throw new Error("Missing workflow event");
      const Class = _workflowClass(this.#flow);
      const handler = new Class(_workerContext({}), _env);
      const execution = Promise.race([handler.run({
        instanceId: event.instanceId, timestamp: event.timestamp, workflowName: this.#flow.name, payload: event.payload,
      }, run.step), run.suspended.promise]);
      if (unwind) {
        // Replay reconstructs closures up to the interrupted step. A recorded
        // failure may end the replay just as it ended the original execution.
        await execution.catch(() => {});
        await this.#compensate(run, unwind);
        return;
      }
      const output = await execution;
      if (this.#run !== run) return;
      if (run.pausing) _workflowSet("paused");
      else if (output === run.suspended) {
        _workflowSet("waiting");
        __blade_alarm("set", run.nextWake());
        return;
      } else _workflowSet("complete", output);
      __blade_alarm("delete");
    } catch (e) {
      if (this.#run !== run) return;
      if (unwind) throw e;
      if (_workflowSql("SELECT k FROM steps WHERE rb IS NOT NULL LIMIT 1").length) {
        const failure: WorkflowStatus = { status: "errored", output: null, error: _failure(e), rollback: null };
        _workflowStore.kv.put("unwind", failure);
        _workflowSql("UPDATE steps SET due=0 WHERE rb IS NOT NULL");
        await this.#compensate(run, failure);
      } else {
        _workflowSet("errored", null, _failure(e));
        __blade_alarm("delete");
      }
    } finally {
      if (this.#run === run) { run.stop(); this.#run = null; }
    }
  }
}
