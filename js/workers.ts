// What a program imports from `cloudflare:workers`.

// The bindings. One object for as long as the VM lives: a program may import it before they are there.
const _env: Env = {};

interface WorkerContext {
  readonly props: unknown;
  waitUntil: (work: unknown) => void;
  passThroughOnException: () => void;
  readonly exports: Record<string, unknown>;
}

// A loopback binding is both a stub and a factory for stubs with their own props.
let _localWorker = "worker";
const _objectClasses = new Set<string>();
const _facetClasses = new WeakMap<object, ObjectClass>();
const _facetProps = new WeakMap<object, string>();
class DurableObjectClass {}
class LoopbackDurableObjectClass extends DurableObjectClass {}
class LoopbackDurableObjectNamespace extends DurableObjectNamespace {}
_bindingClass(DurableObjectClass);
_bindingClass(LoopbackDurableObjectClass);
_bindingClass(LoopbackDurableObjectNamespace);

// A bound function has no own prototype. Both call and construct return
// the specialization and inherit their binding methods from the handle.
const _loopbackHandle = (prototype: object, bind: (options?: unknown) => object): object => {
  const handle = function(options?: unknown) { return arguments.length ? bind(options) : bind(); }.bind(null);
  Reflect.deleteProperty(handle, "length");
  Reflect.deleteProperty(handle, "name");
  return Object.setPrototypeOf(handle, prototype);
};
const _props = (options: unknown, owner: string): unknown => {
  const { props } = _checkDict(options, "(called as function)", owner, 1, "Options");
  if (props !== undefined && (props === null || typeof props !== "object")) {
    throw new TypeError("Incorrect type for the 'props' field on 'Options': the provided value is not of type 'Object'.");
  }
  return props;
};
const _objectHandle = (name: string, Class: ObjectClass): object => {
  const namespace = _objectClasses.has(name) || Class.prototype instanceof DurableObject;
  const ctor = namespace ? LoopbackDurableObjectNamespace : LoopbackDurableObjectClass;
  const handle = _loopbackHandle(ctor.prototype, function(options) {
    if (!arguments.length) throw new TypeError(`Failed to execute '(called as function)' on '${ctor.name}': parameter 1 is not of type 'Options'.`);
    const props = _props(options, ctor.name);
    const specialized = new DurableObjectClass();
    _facetClasses.set(specialized, Class);
    if (props !== undefined) _facetProps.set(specialized, _encode(props));
    return specialized;
  });
  if (namespace) _namespaces.set(handle, { cls: name, rpcNames: () => _rpcNames(Class) });
  _facetClasses.set(handle, Class);
  return handle;
};
const _loopback = (entrypoint: string) => {
  const stub = _makeServiceStub(_localWorker, entrypoint);
  const bind = (options?: unknown) => {
    const props = _props(options, "LoopbackServiceStub");
    try { return _makeServiceStub(_localWorker, entrypoint, props); }
    catch (e) { throw new DOMException(_failure(e).message, "DataCloneError"); }
  };
  return _bindingProxy(new Proxy(_loopbackHandle(LoopbackServiceStub.prototype, bind), { get: (target, prop, receiver) =>
    prop in target ? Reflect.get(target, prop, receiver) : Reflect.get(stub, prop) }), { $: "service", to: _localWorker, entrypoint });
};

let _cachedExports: Record<string, unknown> | null = null;
const _buildExports = (): Record<string, unknown> => {
  if (_cachedExports !== null) return _cachedExports;
  const out: Record<string, unknown> = {};
  if (_app !== null) {
    for (const [name, value] of Object.entries(_app)) {
      if (typeof value === "function" ? value.prototype instanceof WorkerEntrypoint : value !== null && typeof value === "object") {
        out[name] = _loopback(name === "default" ? "" : name);
      } else if (typeof value === "function" && !(value.prototype instanceof WorkflowEntrypoint)) {
        out[name] = _objectHandle(name, value as ObjectClass);
      }
    }
  }
  for (const flow of _workflows.values()) {
    if (flow.exported) out[flow.className] = _workflowBinding(flow.actor);
  }
  _cachedExports = out;
  return out;
};
const _workerContext = (props: unknown): WorkerContext => ({
  props,
  waitUntil: _waitUntil,
  passThroughOnException() {},
  get exports(): Record<string, unknown> { return _buildExports(); },
});

/// What a worker's default export may answer to.
type WorkerHandler = (...args: unknown[]) => unknown;
interface WorkerHandlers {
  fetch?: WorkerHandler;
  connect?: WorkerHandler;
  scheduled?: WorkerHandler;
  queue?: WorkerHandler;
  tail?: WorkerHandler;
}

class WorkerEntrypoint {
  declare ctx: WorkerContext;
  declare env: Env;
  constructor(ctx: WorkerContext, env: Env) { this.ctx = ctx; this.env = env; }
}

class WorkflowEntrypoint {
  declare ctx: WorkerContext;
  declare env: Env;
  constructor(ctx: WorkerContext, env: Env) { this.ctx = ctx; this.env = env; }
}

// Instances cross an RPC boundary by reference.
class RpcTarget {}

const _WORKERS_MODULE = { DurableObject, WorkerEntrypoint, WorkflowEntrypoint, RpcTarget, env: _env, waitUntil: _waitUntil };

const _ENTRYPOINT_HANDLERS = ["constructor", "fetch", "connect", "scheduled", "queue", "tail", "trace", "email", "test"];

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
const _workerHandlers = (exported: unknown, ctx: WorkerContext): WorkerHandlers | null | undefined => {
  if (typeof exported !== "function" || !(exported.prototype instanceof WorkerEntrypoint)) return exported as WorkerHandlers | null | undefined;
  const instance = new (exported as new (ctx: WorkerContext, env: Env) => WorkerHandlers)(ctx, _env);
  // It has the environment and the context already, so a handler gets its event alone.
  const bound = (name: keyof WorkerHandlers): WorkerHandler | undefined =>
    typeof instance[name] === "function" ? (event) => instance[name]!(event) : undefined;
  return { fetch: bound("fetch"), connect: bound("connect"), scheduled: bound("scheduled"), queue: bound("queue"), tail: bound("tail") };
};
