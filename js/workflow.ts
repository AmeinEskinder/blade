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
interface WorkflowStatus {
  status: WorkflowState;
  error: { name: string; message: string } | undefined;
  output: unknown;
}
const _isWorkflowState = (s: unknown): s is WorkflowState =>
  s === "queued" || s === "running" || s === "paused" || s === "waitingForPause" ||
  s === "waiting" || s === "terminated" || s === "complete" || s === "errored" || s === "unknown";
const _isWorkflowStatus = (v: unknown): v is WorkflowStatus =>
  typeof v === "object" && v !== null && "status" in v && _isWorkflowState(v.status) && "output" in v &&
  "error" in v && (v.error === undefined || (typeof v.error === "object" && v.error !== null &&
    "name" in v.error && typeof v.error.name === "string" && "message" in v.error && typeof v.error.message === "string"));

interface WorkflowOptions { id?: string; params?: unknown }
interface WorkflowDeleteResult {
  deleted: { id: string }[];
  errors: { id: string; code: number; message: string }[];
}
type WorkflowAction = "create" | "exists" | "delete" | "status" | "pause" | "resume" | "restart" | "terminate" | "sendEvent";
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
  async restart(): Promise<void> { await _workflowCall(this.#cls, this.id, "restart"); }
  async terminate(): Promise<void> { await _workflowCall(this.#cls, this.id, "terminate"); }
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
const _workflowSet = (status: WorkflowState, output: unknown = null, error?: WorkflowStatus["error"]): void => {
  _workflowStore.kv.put("status", { status, error, output });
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
      case "delete":
      case "restart":
        this.#stop();
        _workflowSql("DELETE FROM steps");
        _workflowSql("DELETE FROM events");
        if (action === "restart") this.#queue();
        else { _workflowStore.kv.delete("event"); _workflowStore.kv.delete("status"); }
        return true;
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
        _workflowSet("terminated");
        return;
      case "sendEvent":
        if (terminal) return;
        _workflowSql("INSERT INTO events(type,sent,payload) VALUES(?,?,?)", arg, Date.now(), payload);
        if (status === "waiting") __blade_alarm("set", Date.now());
        return;
    }
  }

  async alarm(): Promise<void> {
    const old = _workflowStore.kv.get("status");
    if (!_isWorkflowStatus(old)) return;
    if (old.status === "waitingForPause") { _workflowSet("paused"); return; }
    if (old.status !== "queued" && old.status !== "waiting" && old.status !== "running") return;
    const run = new WorkflowRun();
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
      const output = await Promise.race([handler.run({
        instanceId: event.instanceId, timestamp: event.timestamp, workflowName: this.#flow.name, payload: event.payload,
      }, run.step), run.suspended.promise]);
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
      _workflowSet("errored", null, _failure(e));
      __blade_alarm("delete");
    } finally {
      if (this.#run === run) { run.stop(); this.#run = null; }
    }
  }
}
