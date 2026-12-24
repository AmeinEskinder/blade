// Loads the program and hands it the messages the cell process delivers.

// Who this VM is, as WebSocket names begin: "<class>/<id>" or "@/<shard>".
let _self: string | null = null;
let _app: Record<string, unknown> | null = null;
let _object: DurableObject | null = null;
// While set, blockConcurrencyWhile() is running and events wait for it.
let _gate: Promise<unknown> | null = null;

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
  bindings: ConfigBinding[];
  consumers: ConsumerConfig[];
  crons: string[];
  node?: { date: string; env: Record<string, string> };
}

interface NodeProcessModule {
  default: { env: Record<string, string> };
}

type ModuleFactory = (module: { exports: unknown }, exports: unknown, require: (name: string) => unknown) => void;
type ModuleRequire = (name: string) => unknown;
// The modules of Node that BLADE does not have. Packages import some that they need for a few of their functions, or on
// Node alone, so one loads: what it is asked for is there, and throws when it is used.
const _NODE_MISSING = new Set((
  "child_process cluster console dgram dns dns/promises domain fs fs/promises http http2 https inspector module path/win32 perf_hooks " +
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

const _require = (modules: Record<string, ModuleFactory>, node: boolean): ModuleRequire => {
  const loaded: Record<string, { exports: unknown }> = {
    "cloudflare:workers": { exports: _WORKERS_MODULE },
    "cloudflare:sockets": { exports: _SOCKETS_MODULE },
    "node:async_hooks": { exports: _ASYNC_HOOKS_MODULE },
  };
  const require = (given: string): unknown => {
    // `process/` is `process`, see `node_short` in pkg/cell.
    let name = given.replace(/\/$/, "");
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
      modules[name](module, module.exports, require);
      if (name.startsWith("node:")) module.exports = _nodeExports(module.exports as Record<string, unknown>) as {};
    }
    return loaded[name].exports;
  };
  return require;
};

// The globals that `nodejs_compat` adds.
const _defineNodeGlobals = (require: ModuleRequire, node: NonNullable<AppConfig["node"]>): void => {
  const buffer = require("node:buffer") as { Buffer: unknown };
  const timers = require("node:timers") as { setImmediate: unknown; clearImmediate: unknown };
  const { default: process } = require("node:process") as NodeProcessModule;
  _defineGlobals({
    Buffer: buffer.Buffer, process, global: _globalThis,
    setImmediate: timers.setImmediate, clearImmediate: timers.clearImmediate,
  });
  // The `process.env` workerd populates for compatibility dates from 2025-04-01 on. Assign into
  // the object, never a new one: the named `env` import is the same reference.
  if (node.date >= "2025-04-01") Object.assign(process.env, node.env);
};

const _start = (modules: Record<string, ModuleFactory>, main: string, config: AppConfig): typeof _exports => {
  for (const { type, name, value } of config.bindings) _env[name] = _BINDINGS[type](value as never);
  const require = _require(modules, config.node !== undefined);
  if (config.node !== undefined) _defineNodeGlobals(require, config.node);
  _app = require(main) as Record<string, unknown>;
  for (const { type, value } of config.bindings) if (type === "object") _exportedClass((value as { class_name: string }).class_name);
  return _exports;
};

// What the cell process calls.
const _exports = {
  async deliver(head: FrameHead, payload: string): Promise<void> {
    // Every event starts with the empty context: whatever a previous event installed stays
    // with the work it queued, and handlers, alarms and sockets never inherit one.
    __ps_async_ctx_swap(undefined);
    try { _DELIVER[head.t](head, payload); } catch (e) { console.error("Uncaught", e); }
  },
};

const _boot = async ({ cls, obj, name }: FrameHead): Promise<void> => {
  _self = (cls as string) + "/" + (obj as string);
  if ((cls as string).startsWith("@")) return;
  try {
    const ctx = {
      id: new DurableObjectId(obj as string, name as string | undefined ?? undefined),
      storage: _storage,
      waitUntil: _waitUntil,
      async blockConcurrencyWhile(run: () => unknown): Promise<unknown> {
        while (_gate !== null) await _gate;
        const { promise, resolve } = Promise.withResolvers();
        _gate = promise;
        try { return await run(); } catch (e) { _broken(e); throw e; } finally { _gate = null; (resolve as () => void)(); }
      },
      ..._socketContext,
    };
    _object = new (_app as Record<string, ObjectClass>)[cls as string](ctx, _env);
    while (_gate !== null) await _gate;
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
  while (_gate !== null) await _gate;
  try {
    if (typeof (_object as unknown as Record<string, ObjectMethod>)[method] === "function") await (_object as unknown as Record<string, ObjectMethod>)[method](...args);
  } catch (e) {
    console.error("Uncaught in " + method, e);
  }
};

const _alarm = async (): Promise<void> => {
  let error: { name: string; message: string } | null = null;
  try {
    while (_gate !== null) await _gate;
    if (typeof (_object as unknown as { alarm?: unknown }).alarm !== "function") throw new Error("The Durable Object has no alarm handler");
    await (_object as unknown as { alarm: () => unknown }).alarm();
  } catch (e) {
    console.error("Uncaught in alarm", e);
    error = _failure(e);
  }
  _send({ t: "alarm-done", ok: error === null });
};

const _serve = async (head: FrameHead, payload: string): Promise<void> => {
  try {
    while (_gate !== null) await _gate;
    const entrypointName = typeof head.entrypoint === "string" ? head.entrypoint : "";
    const rawExport = _object === null
      ? (entrypointName !== "" ? (_app as Record<string, unknown>)[entrypointName] : (_app as Record<string, unknown>).default)
      : null;
    if (_object === null && entrypointName !== "") {
      if (rawExport === undefined) throw new TypeError("The worker does not export entrypoint " + entrypointName);
      if (typeof rawExport !== "function" || !(rawExport.prototype instanceof WorkerEntrypoint)) {
        throw new TypeError("Entrypoint " + entrypointName + " must extend WorkerEntrypoint");
      }
    }
    const target = _object === null ? _workerHandlers(rawExport) : _object as WorkerHandlers;
    if (head.kind === "http") {
      if (typeof target?.fetch !== "function") {
        throw new Error(_object ? "The Durable Object has no fetch handler" : entrypointName !== "" ? `Entrypoint ${entrypointName} has no fetch handler` : "The main module has no fetch handler");
      }
      return await _serveHttp(head, payload, (request) => (_object ? target.fetch!(request) : target.fetch!(request, _env, _workerContext)) as Promise<Response>);
    }
    const args = _decode(await _textOf(head, payload));
    if (head.kind === "event" && _object === null) return _answer(head, await _WORKER_EVENTS[head.method as string](target, ...(args as unknown[])));
    if (head.kind === "scheduled" && _object === null) {
      if (typeof target?.scheduled !== "function") {
        throw new Error(entrypointName !== "" ? `Entrypoint ${entrypointName} has no scheduled handler` : "The main module has no scheduled handler");
      }
      const [cron, scheduledTime] = args as [unknown, unknown];
      await (target.scheduled as (controller: { cron: unknown; scheduledTime: unknown; type: string; noRetry: () => void }, env: Env, ctx: WorkerContext) => unknown)(
        { cron, scheduledTime, type: "scheduled", noRetry() {} }, _env, _workerContext,
      );
      return _answer(head, undefined);
    }
    if (head.kind === "rpc" && _object === null) {
      if (!_entrypointRpcNames(rawExport).includes(head.method as string)) {
        throw new TypeError(`The RPC receiver does not implement the method "${head.method as string}".`);
      }
      const instance = new (rawExport as new (ctx: WorkerContext, env: Env) => Record<string, ObjectMethod>)(_workerContext, _env);
      return _answer(head, await instance[head.method as string](...(args as unknown[])));
    }
    if (head.kind !== "rpc" || _object === null || !_rpcNames(_object.constructor as unknown as ObjectClass).includes(head.method as string)) {
      throw new TypeError("The Durable Object has no method " + (head.method as string));
    }
    _answer(head, await (_object as unknown as Record<string, ObjectMethod>)[head.method as string](...(args as unknown[])));
  } catch (e) {
    console.error("Uncaught", e);
    _send({ t: "res", id: head.id, error: _failure(e) });
  }
};
const _answer = ({ id }: FrameHead, value: unknown): void => { _sendText({ t: "res", id }, _encode(value)); };

type DeliverHandler = (head: FrameHead, payload: string) => unknown;
const _DELIVER: Record<string, DeliverHandler> = {
  boot: _boot, req: _serve, alarm: _alarm, timer: _fireTimer, res: _answered,
  data: _received, end: _ended, starttls: ({ sid }) => _tcpHandleStartTls(sid as number), credit: _credited, cancel: _cancelled,
  "ws-open": _socketOpened, "ws-msg": _socketMessage, "ws-close": _socketClosed,
};
