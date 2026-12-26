// Loads the program and hands it the messages the cell process delivers.

/// The WebAssembly module that came with the program at this place.
const { moduleAt: _moduleAt } = __ps_lib("wasm") as { moduleAt(index: number): object };

// Who this VM is, as WebSocket names begin: "<class>/<id>" or "@/<shard>".
let _self: string | null = null;
let _app: Record<string, unknown> | null = null;
let _object: DurableObject | null = null;

/// A binding from `wrangler.json`: its `type` picks how the worker sees `value`.
interface ConfigBinding {
  type: string;
  name: string;
  value: unknown;
}
/// A queue consumer from `wrangler.json`: which queue, and how it is delivered.
interface ConsumerConfig {
  queue: string;
  max_batch_size?: number;
  max_batch_timeout?: number;
  max_retries?: number;
  retry_delay?: number;
  dead_letter_queue?: unknown;
}
interface AppConfig {
  assets?: AssetOptions;
  bindings: ConfigBinding[];
  date?: string;
  flags?: string[];
  node?: { noBundle?: boolean; date: string; env: Record<string, string> };
}

// Workerd's Buffers have no pool. Its inspect method is also usable as
// a formatter on other receivers, which need not have native Buffer slots.
interface NodeBufferModule {
  Buffer: { prototype: { inspect(depth?: number, options?: unknown): string }; isBuffer(value: unknown): boolean };
}
const _nodeBuffer = ({ Buffer }: NodeBufferModule): void => {
  Object.defineProperty(Buffer, "poolSize", { writable: false, configurable: false });
  for (const name of ["offset", "parent"]) {
    const getter = Object.getOwnPropertyDescriptor(Buffer.prototype, name)?.get;
    if (getter) Object.defineProperty(getter, "name", { value: "get" });
  }
  const format = Buffer.prototype.inspect;
  Buffer.prototype.inspect = function inspect(depth, options) {
    if (Buffer.isBuffer(this)) return format.call(this, depth, options);
    const text = (this as unknown as { toString(encoding: string): string }).toString("hex");
    return "<Buffer " + (text.match(/.{1,2}/g) ?? []).join(" ") + ">";
  };
};

interface NodeProcessModule {
  default: { env: Record<string, string>; getBuiltinModule: ModuleRequire };
  getBuiltinModule: ModuleRequire;
}

type ModuleFactory = ((module: { exports: unknown }, exports: unknown, require: (name: string) => unknown, fs?: FsHost) => void) | number;
// The modules of Node that BLADE does not have. Packages import some that they need for a few of their functions, or on
// Node alone, so one loads: what it is asked for is there, and throws when it is used.
const _NODE_MISSING = new Set((
  "child_process cluster console dgram dns dns/promises domain http2 inspector module path/win32 perf_hooks " +
  "readline readline/promises repl sys tty util/types v8 vm worker_threads"
).split(" "));
const _missing = (name: string) => function (): never { throw new Error(name + " is not supported by BLADE"); };
const _missingModule = (name: string): unknown => {
  const made: Record<string, unknown> = {};
  const module: unknown = new Proxy(_missing(name), {
    get(target, key, receiver) {
      if (key === "default") return module;
      if (typeof key === "symbol" || key === "then" || key === "__esModule" || key in target) return Reflect.get(target, key, receiver);
      return made[key] ??= _missing(name + "." + key);
    },
  });
  return module;
};

// `require` of a module of Node answers its default export, as Node does. Where that is a function, as for `events`, it
// gets the other exports too, so that an `import` finds the same in it as in a namespace.
const _nodeExports = (exports: Record<string, unknown>): unknown => {
  const main = exports.default;
  if (typeof main !== "function") return exports;
  for (const name of Object.keys(exports)) {
    if (!Object.hasOwn(main, name)) Object.defineProperty(main, name, { value: exports[name], writable: true, configurable: true });
  }
  return main;
};

type ModuleRequire = (name: string) => unknown;
const _require = (modules: Record<string, ModuleFactory>, node: AppConfig["node"]): ModuleRequire => {
  if (Object.hasOwn(modules, "node:internal/fs")) _fsHost = _makeFsHost(modules, node?.noBundle === true);
  const loaded: Record<string, { exports: unknown }> = {
    "cloudflare:workflows": { exports: { NonRetryableError } },
    "cloudflare:workers": { exports: _WORKERS_MODULE },
    "cloudflare:sockets": { exports: _SOCKETS_MODULE },
    "node:async_hooks": { exports: _ASYNC_HOOKS_MODULE },
  };
  const require = (given: string): unknown => {
    // `process/` is `process`, see `node_short` in pkg/cell.
    let name = given.replace(/\/$/, "");
    if (name === "cloudflare:node") name = "node:internal/cloudflare";
    const known = (name: string): boolean => Object.hasOwn(loaded, name) || Object.hasOwn(modules, name);
    // A bare name reaches its `node:` module: `require("buffer")` loads "node:buffer".
    if (!known(name) && known("node:" + name)) name = "node:" + name;
    if (!Object.hasOwn(loaded, name)) {
      if (!Object.hasOwn(modules, name)) {
        const bare = name.replace(/^node:/, "");
        if (!node || !_NODE_MISSING.has(bare)) throw new Error("Module not found: " + name);
        return (loaded[name] = { exports: _missingModule("node:" + bare) }).exports;
      }
      const module = (loaded[name] = { exports: {} });
      const entry = modules[name];
      if (typeof entry === "number") {
        module.exports = { __esModule: true, default: _moduleAt(entry) };
      } else {
        entry(module, module.exports, require, name === "node:internal/fs" ? _fsHost : undefined);
        if (name === "node:buffer") _nodeBuffer(module.exports as NodeBufferModule);
        // The `process.env` workerd populates for compatibility dates from 2025-04-01 on. Assign into
        // the object, never a new one: the named `env` import is the same reference.
        if (name === "node:process" && node !== undefined) {
          const proc = module.exports as NodeProcessModule;
          if (node.date >= "2025-04-01") Object.assign(proc.default.env, node.env);
          // Bless knows its own builtins. The fs and HTTP modules live here.
          const builtin = proc.getBuiltinModule;
          proc.default.getBuiltinModule = proc.getBuiltinModule = (id) => {
            if (typeof id !== "string" || !/^(node:)?(fs(\/promises)?|https?)$/.test(id)) return builtin(id);
            const key = id.startsWith("node:") ? id : "node:" + id;
            return known(key) ? (require(key) as { default: unknown }).default : undefined;
          };
        }
        if (name.startsWith("node:")) module.exports = _nodeExports(module.exports as Record<string, unknown>) as {};
      }
    }
    return loaded[name].exports;
  };
  return require;
};

/// `import(name)`, with `require` that of the module it is in.
const _namespaces = new WeakMap<object, object>();
const _load = async (require: ModuleRequire, name: unknown): Promise<unknown> => {
  const exports = require(`${name}`) as object;
  if ((exports as { __esModule?: boolean }).__esModule) return exports;
  let namespace = _namespaces.get(exports);
  if (namespace === undefined) _namespaces.set(exports, namespace = { default: exports, ...exports });
  return namespace;
};

// Names whose values come from `load` when the program asks for the first of them. An object that uses none
// would hold a third more memory with them.
const _defineLazily = (names: string[], load: () => Record<string, unknown>): void => {
  const define = (name: string, value: unknown): void => { Object.defineProperty(_globalThis, name, { value, writable: true, enumerable: true, configurable: true }); };
  for (const name of names) {
    Object.defineProperty(_globalThis, name, {
      get(): unknown {
        const values = load();
        // The program may have set some of them itself by now.
        for (const other of names) if (Object.getOwnPropertyDescriptor(_globalThis, other)?.get) define(other, values[other]);
        return values[name];
      },
      set(value: unknown) { define(name, value); },
      enumerable: true, configurable: true,
    });
  }
};

// The globals that `nodejs_compat` adds.
const _defineNodeGlobals = (require: ModuleRequire, node: NonNullable<AppConfig["node"]>): void => {
  _defineGlobals({ global: _globalThis });
  _defineLazily(["Buffer"], () => require("node:buffer") as Record<string, unknown>);
  _defineLazily(["process"], () => ({ process: (require("node:process") as NodeProcessModule).default }));
  const timers = ["setImmediate", "clearImmediate"];
  if (node.date >= "2026-02-10") timers.push("setTimeout", "setInterval", "clearTimeout", "clearInterval");
  _defineLazily(timers, () => require("node:timers") as Record<string, unknown>);
};

const _start = (modules: Record<string, ModuleFactory>, main: string, config: AppConfig, to: string, classes: string[], subrequests: number, rules: AssetRules | null, workflows: WorkflowDefinition[], tracing: boolean, aiRest: boolean): typeof _exports => {
  if (tracing) __ps_lib("base/trace", undefined, _observe);
  _localWorker = to;
  _subrequestLimit = subrequests;
  _BINDINGS.ai = (target: string) => new Ai(target, aiRest);
  for (const flag of config.flags ?? []) _flags.add(flag);
  _compatDate = config.date ?? "";
  for (const flag of _flags) _compatibilityFlags[flag] = true;
  _compatibilityFlags.rpc_dispose_cancels_call = _rpcDisposeCancels();
  const streamFlag = (name: string, since: string): boolean =>
    _compatibilityFlags[name] = _flags.has(name) || (_compatDate >= since && !_flags.has(`no_${name}`));
  const writer = streamFlag("writable_stream_spec_compliant_writer", "2026-03-24");
  _configureStreams(
    writer,
    streamFlag("encoder_stream_spec_compliant_backpressure", "2026-03-24"),
    streamFlag("pipe_to_backward_propagation", "2026-11-17"),
    writer || !_compatDate, // Undated apps have always allowed each tee branch to cancel independently.
  );
  for (const { type, name, value } of config.bindings) {
    if (type === "worker_loader") {
      Object.defineProperty(_env, name, {
        enumerable: true,
        get() { throw new Error("Worker Loader bindings are not supported by BLADE."); },
      });
    } else _env[name] = _BINDINGS[type](value as never);
  }
  if (config.assets && rules) {
    _assets = _configureAssets(config.assets, rules);
    if (_assets.binding) Object.defineProperty(_env, _assets.binding, { value: _assetBinding(_assets), enumerable: true, writable: true, configurable: true });
  }
  const require = _require(modules, config.node);
  _defineIntl();
  if (config.node !== undefined) _defineNodeGlobals(require, config.node);
  _app = main ? require(main) as Record<string, unknown> : {};
  _fsHost?.current().release();
  // Including classes bound only by another Worker.
  for (const flow of workflows) {
    _workflowClass(flow);
    _workflows.set(flow.actor, flow);
  }
  for (const name of classes) if (!_workflows.has(name)) _exportedClass(name);
  return _exports;
};

// Bless drains microtasks after deliver returns its promise, then serializes its
// result just before Cell.turn takes the outbox. A finally in deliver itself
// would run before those microtasks, including sends from an open handler.
const _turnEnd: (() => void)[] = [];
const _turnResult = {
  __proto__: null,
  toJSON(): null {
    try {
      for (let i = 0; i < _turnEnd.length; i++) _turnEnd[i]();
    } finally {
      _turnEnd.length = 0;
    }
    return null;
  },
};

// What the cell process calls.
const _exports = {
  async deliver(head: FrameHead, payload: string, traced = false): Promise<typeof _turnResult> {
    // A fresh root for each event. Resumed promises and timers restore their own context, and share
    // its state across awaits even when several requests overlap in this VM.
    const event: EventState = { remaining: _subrequestLimit };
    if (_fsHost && ["req", "boot", "alarm", "ws-open", "ws-msg", "ws-close"].includes(head.t)) event.files = new FsScope();
    __ps_async_ctx_swap([_EVENT, event]);
    try {
      const result = head.t === "req" ? _request(event, head, payload, traced) : _DELIVER[head.t](head, payload);
      // Delivery must finish this turn so the cell can send any I/O the
      // handler awaits. Keep the directory alive until the handler settles.
      if (event.files) _holdFiles(Promise.resolve(result)).catch((e) => console.error("Uncaught", e));
    } catch (e) {
      console.error("Uncaught", e);
    } finally {
      event.files?.release();
    }
    return _turnResult;
  },
};

const _MAX_BLOCK_DEPTH = 64;
interface BlockFrame {
  depth: number;
  children?: Promise<void>;
}

// The root and each of its facets have their own input gate. Siblings wait on
// their parent's queue. A descendant can run while its parent awaits it.
class ObjectGate {
  #count = 0;
  #open: (() => void) | undefined;
  #fail: (reason: unknown) => void;
  #parent: ObjectGate | undefined;
  blocked: Promise<void> | null = null;
  failure: { reason: unknown } | null = null;
  constructor(fail: (reason: unknown) => void, parent?: ObjectGate) { this.#fail = fail; this.#parent = parent; }
  break(reason: unknown): void {
    if (this.failure) return;
    this.failure = { reason };
    this.#fail(reason);
  }
  check(): void {
    this.#parent?.check();
    if (this.failure) throw this.failure.reason;
  }
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (typeof fn !== "function") {
      throw new TypeError("Failed to execute 'blockConcurrencyWhile' on 'DurableObjectState': parameter 1 is not of type 'function'.");
    }
    const ctx = __ps_async_ctx_get() as AsyncContext;
    let outer: BlockFrame | undefined;
    if (ctx) {
      for (let i = ctx.length - 2; i >= 0; i -= 2) {
        if (ctx[i] === this) { outer = ctx[i + 1] as BlockFrame; break; }
      }
    }
    if (outer && outer.depth >= _MAX_BLOCK_DEPTH) throw new Error("blockConcurrencyWhile() calls are nested too deeply.");
    const frame: BlockFrame = { depth: outer ? outer.depth + 1 : 0 };
    const previous = outer?.children;
    let release: (() => void) | undefined;
    if (outer) {
      outer.children = new Promise<void>((done) => { release = done; });
    } else {
      while (this.blocked) await this.blocked;
    }
    if (!this.#count++) this.blocked = new Promise<void>((done) => { this.#open = done; });
    try {
      if (outer) {
        if (previous) await previous;
        this.check();
        await new Promise<void>((done) => setTimeout(() => done(), 0));
      } else {
        await Promise.resolve();
      }
      this.check();
      const prev = __ps_async_ctx_swap(ctx ? [...ctx, this, frame] : [this, frame]);
      let value: Promise<T>;
      try { value = fn(); } finally { __ps_async_ctx_swap(prev); }
      const result = await value;
      if (outer && frame.children) await frame.children;
      this.check();
      return result;
    } catch (e) {
      this.break(e);
      throw e;
    } finally {
      release?.();
      if (!--this.#count) {
        this.blocked = null;
        this.#open?.();
        this.#open = undefined;
      }
    }
  }
}
const _rootGate = new ObjectGate((reason) => _broken(reason));

let _hibWsTimeout: number | null = null;
class DurableObjectState<Id extends DurableObjectId | string = DurableObjectId> {
  #gate: ObjectGate;
  declare facets: DurableObjectFacets;
  declare container: undefined;
  declare storage: DurableObjectStorage;
  declare id: Id;
  declare props: Record<string, unknown>;
  declare exports: Record<string, unknown>;
  constructor(id: Id, gate = _rootGate, path = "") {
    this.#gate = gate;
    this.facets = new DurableObjectFacets(id, path, gate);
    this.container = undefined;
    this.storage = _makeStorage(path ? () => { gate.check(); return path; } : undefined);
    this.id = id;
    this.props = {};
    this.exports = _buildExports();
  }
  waitUntil(work: unknown): void { _waitUntil(work); }
  blockConcurrencyWhile<T>(run: () => Promise<T>): Promise<T> { return this.#gate.run(run); }
  abort(reason?: unknown): never {
    const err = new Error(reason === undefined ? "Application called abort() to reset Durable Object." : String(reason));
    this.#gate.break(err);
    throw err;
  }
  acceptWebSocket(socket: unknown, tags?: unknown): void { _socketContext.acceptWebSocket(socket, tags); }
  getWebSockets(tag?: unknown): WebSocket[] { return _socketContext.getWebSockets(tag); }
  getTags(socket: unknown): string[] { return _socketContext.getTags(socket); }
  setWebSocketAutoResponse(pair: unknown): void { _socketContext.setWebSocketAutoResponse(pair); }
  getWebSocketAutoResponse(): WebSocketRequestResponsePair | null { return _socketContext.getWebSocketAutoResponse(); }
  getWebSocketAutoResponseTimestamp(socket: unknown): Date | null { return _socketContext.getWebSocketAutoResponseTimestamp(socket); }
  setHibernatableWebSocketEventTimeout(timeoutMs?: unknown): void {
    _hibWsTimeout = timeoutMs === undefined ? null : Number(timeoutMs);
  }
  getHibernatableWebSocketEventTimeout(): number | null { return _hibWsTimeout; }
}
Object.defineProperty(DurableObjectState.prototype, Symbol.toStringTag, { value: "DurableObjectState", writable: true, enumerable: false, configurable: true });
for (const name of [
  "abort", "acceptWebSocket", "blockConcurrencyWhile", "getHibernatableWebSocketEventTimeout",
  "getTags", "getWebSocketAutoResponse", "getWebSocketAutoResponseTimestamp", "getWebSockets",
  "setHibernatableWebSocketEventTimeout", "setWebSocketAutoResponse", "waitUntil",
]) {
  const desc = Object.getOwnPropertyDescriptor(DurableObjectState.prototype, name);
  if (desc) Object.defineProperty(DurableObjectState.prototype, name, { ...desc, enumerable: true });
}

const _boot = async ({ cls, obj, name }: FrameHead): Promise<void> => {
  _self = (cls as string) + "/" + (obj as string);
  if ((cls as string).startsWith("@")) return;
  try {
    const ctx = new DurableObjectState(new DurableObjectId(obj as string, name as string | undefined ?? undefined));
    const flow = typeof cls === "string" && _workflows.get(cls);
    _object = flow ? new WorkflowActor(ctx, flow) : new (_app as Record<string, ObjectClass>)[cls as string](ctx, _env);
    while (_rootGate.blocked) await _rootGate.blocked;
  } catch (e) {
    _broken(e);
  }
};
// The object never became what its events expect: drop it, and let the next one start afresh.
const _broken = (e: unknown): void => {
  console.error("Uncaught in the constructor or blockConcurrencyWhile", e);
  _send({ t: "broken", message: _failure(e).message });
};

type ObjectMethod = (...args: unknown[]) => unknown;
const _objectEvent = async (method: string, ...args: unknown[]): Promise<void> => {
  while (_rootGate.blocked) await _rootGate.blocked;
  try {
    if (typeof (_object as unknown as Record<string, ObjectMethod>)[method] === "function") await (_object as unknown as Record<string, ObjectMethod>)[method](...args);
  } catch (e) {
    console.error("Uncaught in " + method, e);
  }
};

const _alarm = async (): Promise<void> => {
  let error: { name: string; message: string } | null = null;
  try {
    while (_rootGate.blocked) await _rootGate.blocked;
    if (typeof (_object as unknown as { alarm?: unknown }).alarm !== "function") throw new Error("The Durable Object has no alarm handler");
    await (_object as unknown as { alarm: () => unknown }).alarm();
  } catch (e) {
    console.error("Uncaught in alarm", e);
    error = _failure(e);
  }
  _send({ t: "alarm-done", ok: error === null });
};

// Those of `_object`.
let _ownRpcNames: Set<string> | null = null;
const _serve = async (head: FrameHead, payload: string): Promise<void> => {
  // A release can follow the request before even its last argument has arrived.
  const owner = head.kind === "cap-rpc" && typeof head.cap === "number" ? _capExports.get(head.cap) : undefined;
  if (owner) owner.refs++;
  let rpc: RpcValue | undefined;
  let socket: Socket | undefined;
  try {
    if (head.kind === "connect") socket = _incomingSocket(head);
    if (head.kind === "rpc" || head.kind === "cap-rpc") {
      const read = _rpcDecode(head, payload);
      rpc = read instanceof Promise ? await read : read;
    }
    while (_rootGate.blocked) await _rootGate.blocked;
    const args = rpc?.value;
    if (rpc && !Array.isArray(args)) throw new TypeError("Invalid RPC arguments");
    if (head.kind === "cap-rpc") {
      if (!owner || !Array.isArray(args)) throw new Error("The RPC target is gone");
      const result = await _invokeCap(owner.value, head, args);
      try { return _rpcEncode({ t: "res", id: head.id }, result); }
      finally {
        // A forwarded answer has given the caller its own share of every handle.
        if (_capStubs.has(owner.value)) _disposeResult(result);
      }
    }
    if (_object !== null) {
      const object = _object as unknown as Record<string, ObjectMethod>;
      if (socket) {
        if (typeof object.connect !== "function") throw new Error(_CONNECT_REFUSED);
        return await _serveSocket(head, socket, (s) => object.connect(s));
      }
      if (head.kind === "http") {
        if (typeof object.fetch !== "function") throw new Error("The Durable Object has no fetch handler");
        return await _serveHttp(head, payload, (request) => object.fetch(request) as Promise<Response>);
      }
      if (!(_object instanceof DurableObject)) throw new TypeError(_NO_DO_RPC);
      const names = _ownRpcNames ??= new Set(_rpcNames(_object.constructor as unknown as ObjectClass));
      if (!Array.isArray(args) || !names.has(head.method as string)) throw new TypeError("The Durable Object has no method " + head.method);
      return _rpcEncode({ t: "res", id: head.id }, await object[head.method as string](...args));
    }

    const name = typeof head.entrypoint === "string" ? head.entrypoint : "";
    const exported = _app?.[name || "default"];
    if (name) {
      if (exported === undefined) throw new TypeError("The worker does not export entrypoint " + name);
      if (typeof exported !== "function" || !(exported.prototype instanceof WorkerEntrypoint)) {
        throw new TypeError("Entrypoint " + name + " must extend WorkerEntrypoint");
      }
    }
    const ctx = _workerContext(typeof head.props === "string" ? _decode(head.props) : {});
    if (Array.isArray(args)) {
      if (!_entrypointRpcNames(exported).includes(head.method as string)) {
        throw new TypeError(`The RPC receiver does not implement the method "${head.method as string}".`);
      }
      const instance = new (exported as new (ctx: WorkerContext, env: Env) => Record<string, ObjectMethod>)(ctx, _env);
      return _rpcEncode({ t: "res", id: head.id }, await instance[head.method as string](...args));
    }
    const who = name ? "Entrypoint " + name : "The main module";
    if (head.kind === "http") {
      return await _serveHttp(head, payload, (request) => {
        if (!name && _assets) {
          const answer = _routeAsset(_assets, request, exported !== undefined);
          if (answer) return answer;
        }
        const target = _workerHandlers(exported, ctx);
        if (typeof target?.fetch !== "function") throw new Error(who + " has no fetch handler");
        return target.fetch(request, _env, ctx) as Promise<Response>;
      });
    }
    const target = _workerHandlers(exported, ctx);
    if (socket) {
      if (typeof target?.connect !== "function") throw new Error(_CONNECT_REFUSED);
      return await _serveSocket(head, socket, (s) => target.connect!(s, _env, ctx));
    }
    const eventArgs = _decode(await _textOf(head, payload)) as unknown[];
    if (_invocation()) {
      const [name, detail] = eventArgs;
      if (head.method === "scheduled") _record("event", { cron: name, scheduledTime: detail });
      if (head.method === "queue" && Array.isArray(detail)) _record("event", { queue: name, batchSize: detail.length });
    }
    if (head.kind === "event") return _answer(head, await _WORKER_EVENTS[head.method as string](target, ctx, ...eventArgs));
    if (head.kind === "queue") return _answer(head, await _serviceQueue(target, ctx, who, ...(eventArgs as [string, QueueMessage[]])));
    if (head.kind !== "scheduled" || typeof target?.scheduled !== "function") throw new Error(who + " has no scheduled handler");
    const [cron, scheduledTime] = eventArgs;
    let noRetry = false;
    await target.scheduled({ cron, scheduledTime, type: "scheduled", noRetry() { noRetry = true; } }, _env, ctx);
    _answer(head, _hasExtraHandlers() ? { outcome: "ok", noRetry } : undefined);
  } catch (e) {
    if (socket) {
      // No response stream has been advertised, so only cancel the request stream.
      socket._state.txEnded = true;
      await socket.close();
    } else _uncaught("Uncaught", e);
    _send({ t: "res", id: head.id, error: _failure(e) });
  } finally {
    rpc?.dispose();
    if (owner) _dropRef(owner);
  }
};
const _answer = ({ id }: FrameHead, value: unknown): void => { _sendText({ t: "res", id }, _encode(value)); };

type DeliverHandler = (head: FrameHead, payload: string) => unknown;
const _DELIVER: Record<string, DeliverHandler> = {
  "cap-release": _releaseCap, "cap-end": ({ cap }) => { if (typeof cap === "number") _capImports.delete(cap); },
  boot: _boot, alarm: _alarm, timer: _fireTimer, res: _answered,
  data: _received, end: _ended, starttls: ({ sid }) => _tcpHandleStartTls(sid as number), credit: _credited, cancel: _cancelled,
  "ws-open": _socketOpened, "ws-msg": _socketMessage, "ws-close": _socketClosed,
};
