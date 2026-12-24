// What a program imports from `cloudflare:workers`.

// The bindings. One object for as long as the VM lives: a program may import it before they are there.
const _env: Env = {};

const _waitUntil = (work: unknown): void => { Promise.resolve(work).catch((e) => { console.error("Uncaught in waitUntil", e); }); };

interface WorkerContext {
  waitUntil: (work: unknown) => void;
  passThroughOnException: () => void;
  readonly exports: Record<string, unknown>;
}
let _cachedExports: Record<string, unknown> | null = null;
const _buildExports = (): Record<string, unknown> => {
  if (_cachedExports !== null) return _cachedExports;
  const out: Record<string, unknown> = {};
  if (_app !== null) {
    for (const [name, value] of Object.entries(_app)) {
      if (typeof value === "function" && value.prototype instanceof WorkerEntrypoint) {
        out[name] = _makeServiceStub("", name);
      } else if (typeof value === "function" && value.prototype instanceof DurableObject) {
        out[name] = _makeNamespace(name, () => _rpcNames(value as ObjectClass));
      } else if (value !== null && typeof value === "object") {
        out[name] = _makeServiceStub("", name === "default" ? "" : name);
      }
    }
  }
  _cachedExports = out;
  return out;
};
const _workerContext: WorkerContext = {
  waitUntil: _waitUntil,
  passThroughOnException() {},
  get exports(): Record<string, unknown> { return _buildExports(); },
};

/// What a worker's default export may answer to.
type WorkerHandler = (...args: unknown[]) => unknown;
interface WorkerHandlers {
  fetch?: WorkerHandler;
  scheduled?: WorkerHandler;
  queue?: WorkerHandler;
}

class WorkerEntrypoint {
  declare ctx: WorkerContext;
  declare env: Env;
  constructor(ctx: WorkerContext, env: Env) { this.ctx = ctx; this.env = env; }
}

// Objects of it would be passed by reference. That does not work yet, but packages extend it.
class RpcTarget {}

const _WORKERS_MODULE = { DurableObject, WorkerEntrypoint, RpcTarget, env: _env, waitUntil: _waitUntil };

const _ENTRYPOINT_HANDLERS = ["constructor", "fetch", "scheduled", "queue", "tail", "trace", "email", "test"];

const _entrypointRpcNames = (Class: unknown): string[] => {
  if (typeof Class !== "function" || !(Class.prototype instanceof WorkerEntrypoint)) return [];
  const names = new Set<string>();
  for (let p = Class.prototype; p && p !== WorkerEntrypoint.prototype && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const name of Object.getOwnPropertyNames(p)) {
      if (typeof (Object.getOwnPropertyDescriptor(p, name) as { value?: unknown })?.value === "function" && !_ENTRYPOINT_HANDLERS.includes(name)) {
        names.add(name);
      }
    }
  }
  return [...names];
};

// The worker's handlers, from its default export: an object, or a class that every event gets a new
// instance of.
const _workerHandlers = (exported: unknown): WorkerHandlers | null | undefined => {
  if (typeof exported !== "function" || !(exported.prototype instanceof WorkerEntrypoint)) return exported as WorkerHandlers | null | undefined;
  const instance = new (exported as new (ctx: WorkerContext, env: Env) => WorkerHandlers)(_workerContext, _env);
  // It has the environment and the context already, so a handler gets its event alone.
  const bound = (name: keyof WorkerHandlers): WorkerHandler | undefined =>
    typeof instance[name] === "function" ? (event) => instance[name]!(event) : undefined;
  return { fetch: bound("fetch"), scheduled: bound("scheduled"), queue: bound("queue") };
};
