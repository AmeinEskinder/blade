// What a program imports from `cloudflare:workers`.

// The bindings live for the VM's lifetime. Only the imported view follows withEnv.
const _baseEnv: Env = {};
let _env: Env = _baseEnv;

interface WorkerContext {
  readonly props: unknown;
  waitUntil: (work: unknown) => void;
  passThroughOnException: () => void;
  readonly exports: Record<string, unknown>;
}

// A loopback binding is both a stub and a factory for stubs with their own props.
let _localWorker = "worker";
const _loopback = (entrypoint: string) => {
  const stub = _makeServiceStub(_localWorker, entrypoint);
  const bind = (options?: unknown) => {
    const { props } = _checkDict(options, "(called as function)", "LoopbackServiceStub", 1, "Options");
    if (props !== undefined && (props === null || typeof props !== "object")) {
      throw new TypeError("Incorrect type for the 'props' field on 'Options': the provided value is not of type 'Object'.");
    }
    try { return _makeServiceStub(_localWorker, entrypoint, props); }
    catch (e) { throw new DOMException(_failure(e).message, "DataCloneError"); }
  };
  return _bindingProxy(new Proxy(bind, { get: (_, prop) => Reflect.get(stub, prop) }), { $: "service", to: _localWorker, entrypoint });
};

let _cachedExports: Record<string, unknown> | null = null;
const _buildExports = (): Record<string, unknown> => {
  if (_cachedExports !== null) return _cachedExports;
  const out: Record<string, unknown> = {};
  if (_app !== null) {
    for (const [name, value] of Object.entries(_app)) {
      if (typeof value === "function" && value.prototype instanceof DurableObject) {
        const namespace = new DurableObjectNamespace(name, () => _rpcNames(_exportedClass(name)));
        _facetClasses.set(namespace, _exportedClass(name));
        out[name] = namespace;
      } else if (typeof value === "function" ? value.prototype instanceof WorkerEntrypoint : value !== null && typeof value === "object") {
        out[name] = _loopback(name === "default" ? "" : name);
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

const _FETCH = Symbol();
class ExtendableEvent extends Event {
  constructor(...[token]: [symbol]) {
    if (token !== _FETCH) throw new TypeError("Illegal constructor");
    super("fetch");
  }
  waitUntil(...[work]: [unknown]): void { _waitUntil(work); }
}

interface FetchState {
  response?: Promise<Response>;
  passThrough: boolean;
}
const _fetchEvents = new WeakMap<FetchEvent, FetchState>();
const _fetchState = (event: FetchEvent): FetchState => {
  const state = _fetchEvents.get(event);
  if (!state) throw new TypeError("Illegal invocation");
  return state;
};
class FetchEvent extends ExtendableEvent {
  declare readonly request: Request;
  constructor(...[token, request]: [symbol, Request]) {
    super(token);
    Object.defineProperties(this, {
      request: { value: request, enumerable: true, configurable: true },
      actorState: { value: undefined, enumerable: true, configurable: true },
    });
    _fetchEvents.set(this, { passThrough: false });
  }
  respondWith(...[value]: [Response | Promise<Response>]): void {
    const state = _fetchState(this);
    if (state.response) throw new DOMException("FetchEvent.respondWith() has already been called; it can only be called once.", "InvalidStateError");
    if (this.eventPhase === Event.NONE) throw new DOMException("Too late to call FetchEvent.respondWith().", "InvalidStateError");
    state.response = Promise.resolve(value);
    this.stopImmediatePropagation();
  }
  passThroughOnException(): void { _fetchState(this).passThrough = true; }
}
_setTag(FetchEvent.prototype, "FetchEvent");
_setTag(ExtendableEvent.prototype, "ExtendableEvent");
Object.defineProperties(FetchEvent.prototype, {
  target: { get: () => _globalThis, configurable: true },
  currentTarget: { get: () => _globalThis, configurable: true },
  isTrusted: { get: () => true, configurable: true },
  respondWith: { enumerable: true },
  passThroughOnException: { enumerable: true },
});
Object.defineProperty(ExtendableEvent.prototype, "waitUntil", { enumerable: true });

const _serviceWorkerFetch = async (request: Request): Promise<Response> => {
  const event = new FetchEvent(_FETCH, request);
  _globalEvents.dispatchEvent(event);
  const state = _fetchState(event);
  if (state.response) {
    try { return await state.response; }
    catch (error) { if (!state.passThrough) throw error; }
  }
  if (state.passThrough && !request.bodyUsed) return fetch(request);
  throw new Error("The main module has no fetch handler");
};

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

// Static imports retain the proxy. Resolve each access in the caller's context,
// including enumeration (e.g. spreading env to override a single binding).
const _currentEnv = (): object => {
  const scoped = _envScope.getStore();
  return scoped !== null && (typeof scoped === "object" || typeof scoped === "function") ? scoped : _baseEnv;
};
const _importedEnv = new Proxy({}, {
  get: (_, key) => Reflect.get(_currentEnv(), key),
  has: (_, key) => Reflect.has(_currentEnv(), key),
  ownKeys: () => Reflect.ownKeys(_currentEnv()),
  getOwnPropertyDescriptor(_, key) {
    const descriptor = Reflect.getOwnPropertyDescriptor(_currentEnv(), key);
    return descriptor && { ...descriptor, configurable: true };
  },
  set: (_, key, value) => Reflect.set(_currentEnv(), key, value),
  deleteProperty: (_, key) => Reflect.deleteProperty(_currentEnv(), key),
  defineProperty: (_, key, descriptor) => Reflect.defineProperty(_currentEnv(), key, descriptor),
  preventExtensions: () => false,
});
const withEnv = (newEnv: unknown, fn: () => unknown): unknown => {
  if (typeof fn !== "function") throw new TypeError("Failed to execute 'withEnv' on 'EnvModule': parameter 2 is not of type 'function'.");
  return _envScope.run(newEnv === _importedEnv ? _currentEnv() : newEnv, fn);
};
const _WORKERS_MODULE = { DurableObject, WorkerEntrypoint, WorkflowEntrypoint, RpcTarget, env: _importedEnv, withEnv, waitUntil: _waitUntil };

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
