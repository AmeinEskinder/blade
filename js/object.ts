// Durable Object classes, ids and stubs.

/// What a Durable Object may be built from: its context, and the worker's environment.
type Env = Record<string, unknown>;
interface DurableObjectCtx {
  readonly props: Record<string, unknown>;
  readonly exports: Record<string, unknown>;
  id: DurableObjectId | string;
  facets: DurableObjectFacets;
  storage: DurableObjectStorage;
  waitUntil: (work: unknown) => void;
  blockConcurrencyWhile<T>(run: () => Promise<T>): Promise<T>;
}
/// A class an app exports for a binding: constructed with its context and environment.
type ObjectClass = new (ctx: DurableObjectCtx, env: Env) => DurableObject;

/// Where an RPC goes: the class, the hex id, and the name the id was made from or null.
interface ObjectAddress {
  cls: string;
  obj: string;
  name: string | null;
}

class DurableObject {
  declare ctx: DurableObjectCtx;
  declare env: Env;
  constructor(ctx: DurableObjectCtx, env: Env) { this.ctx = ctx; this.env = env; }
}

// Scoped ids carry a fixed tag across boot, alarm delivery and RPC. Keep existing
// unscoped ids byte-for-byte, including the names of their files.
const _jurisdictions = ["eu", "fedramp", "fedramp-high", "us"] as const;
type Jurisdiction = typeof _jurisdictions[number];
const _scopeTags = new Map(_jurisdictions.map((name) => [name, __blade_id("jurisdiction", name).slice(0, 16)]));
const _jurisdiction = (value: unknown): Jurisdiction | undefined => {
  if (value == null) return undefined;
  const name = `${value}`;
  for (const known of _jurisdictions) if (known === name) return known;
  throw new Error("Jurisdiction restrictions are not implemented in workerd.");
};
const _scopedHex = (hex: string, scope?: Jurisdiction): string =>
  scope === undefined ? hex : hex.slice(0, 48) + _scopeTags.get(scope);

class DurableObjectId {
  #hex: string;
  #name: string | undefined;
  constructor(hex: string, name: string | undefined) { this.#hex = hex; this.#name = name; }
  get name(): string | undefined { return this.#name; }
  get jurisdiction(): Jurisdiction | undefined {
    for (const [name, tag] of _scopeTags) if (this.#hex.endsWith(tag)) return name;
    return undefined;
  }
  toString(): string { return this.#hex; }
  equals(other: unknown): boolean { return other instanceof DurableObjectId && other.#hex === this.#hex; }
}

// Handlers the runtime calls, which a stub must not.
const _HANDLERS = ["constructor", "fetch", "connect", "alarm", "webSocketMessage", "webSocketClose", "webSocketError"];

// The methods a caller may use: those of the program's classes, not of Object or DurableObject.
// A class that does not extend DurableObject answers null so stubs report RPC is unsupported.
const _rpcNames = (Class: ObjectClass): string[] | null => {
  if (!(Class.prototype instanceof DurableObject)) return null;
  const names = new Set<string>();
  for (let p = Class.prototype; p && p !== DurableObject.prototype && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const name of Object.getOwnPropertyNames(p)) {
      if (typeof (Object.getOwnPropertyDescriptor(p, name) as { value?: unknown }).value === "function" && !_HANDLERS.includes(name)) names.add(name);
    }
  }
  return [...names];
};

const _compatibilityFlags: Record<string, boolean> = {};
const _Cloudflare = { compatibilityFlags: _compatibilityFlags };
const _globalEvents = new EventTarget();
// The global object is the receiver even though dispatch uses a private target.
// Reuse each wrapper so duplicate registration and removal keep their identity.
const _fetchCallbacks = new WeakMap<object, (event: Event) => unknown>();
const _globalCallback = (type: string, callback: unknown): unknown => {
  if (type !== "fetch" || typeof callback !== "function") return callback;
  let listener = _fetchCallbacks.get(callback);
  if (!listener) {
    listener = (event) => Reflect.apply(callback, _globalThis, [event]);
    _fetchCallbacks.set(callback, listener);
  }
  return listener;
};
let _hasFetchListener = false;
const _addEventListener = (type: string, callback: unknown, options?: boolean | AddEventListenerOptions): void => {
  _globalEvents.addEventListener(type, _globalCallback(type, callback), options);
  if (type === "fetch" && callback != null) _hasFetchListener = true;
};
const _removeEventListener = (type: string, callback: unknown, options?: boolean | { capture?: boolean }): void => {
  _globalEvents.removeEventListener(type, _globalCallback(type, callback), options);
};

const _rpcDisposeCancels = (): boolean =>
  _flags.has("rpc_dispose_cancels_call") && !_flags.has("no_rpc_dispose_cancels_call");
const _hasExtraHandlers = (): boolean => _flags.has("service_binding_extra_handlers");

const _DISPOSES_NOTHING = { value: (): void => {}, configurable: true };
// With `using`, or a call of its Symbol.dispose, a promise can cancel the call it is for.
const _disposableCall = (run: () => Promise<unknown>, cancelMessage: string): Promise<unknown> => {
  if (!_rpcDisposeCancels()) return Object.defineProperty(run(), Symbol.dispose, _DISPOSES_NOTHING);
  let settled = false;
  const { promise, resolve, reject } = Promise.withResolvers();
  // A microtask later, so that what is disposed at once never runs.
  queueMicrotask(() => {
    if (settled) return;
    run().then(
      (v) => { if (settled) return _disposeResult(v); settled = true; resolve(v); },
      (e) => { settled = true; reject(e); },
    );
  });
  return Object.defineProperty(promise, Symbol.dispose, {
    value: () => {
      if (settled) return;
      settled = true;
      // `using` disposes without waiting for it.
      promise.catch(() => {});
      reject(new DOMException(cancelMessage, "AbortError"));
    },
    configurable: true,
  });
};

const _rpc = (to: ObjectAddress, method: string, args: unknown[]): Promise<unknown> =>
  _rpcCall({ t: "req", id: 0, kind: "rpc", to, method }, args);

interface RpcStub {
  id: DurableObjectId;
  name: string | undefined;
  connect: Fetcher["connect"];
  fetch: (input: string | Request, init?: RequestInit) => Promise<Response>;
}
const _NO_DO_RPC =
  "The receiving Durable Object does not support RPC, because its class was not declared with `extends DurableObject`. " +
  "In order to enable RPC, make sure your class extends the special class `DurableObject`, which can be imported from the module \"cloudflare:workers\".";

// For a class whose methods only the other Worker knows.
const _rpcProxy = <T extends object>(stub: T, call: (method: string, args: unknown[]) => Promise<unknown>): T =>
  new Proxy(stub, {
    get(target, prop, receiver) {
      if (prop === "connect" && target instanceof Fetcher) return (...args: Parameters<Fetcher["connect"]>) => target.connect(...args);
      if (typeof prop === "symbol" || prop === "dup" || Object.hasOwn(target, prop)) return Reflect.get(target, prop, receiver);
      if (prop === "then" || prop === "toJSON") return undefined;
      return (...args: unknown[]): Promise<unknown> => call(prop, args);
    },
  });

const _makeStub = (cls: string, id: DurableObjectId, names: string[] | null | undefined): RpcStub => {
  const to: ObjectAddress = { cls, obj: id.toString(), name: id.name ?? null };
  const stub = new Fetcher(to) as Fetcher & RpcStub;
  stub.id = id;
  stub.name = id.name;
  stub.fetch = async (input: string | Request, init?: RequestInit): Promise<Response> =>
    _fetch(to, _fetchRequest(input, init));
  if (names === undefined) return _bindingProxy(_rpcProxy(stub, (method, args) => _rpc(to, method, args)), to);
  if (names === null) return _bindingProxy(_rpcProxy(stub, () => { throw new TypeError(_NO_DO_RPC); }), to);
  // One method per method of the class it points at: a Proxy would run a trap for every call.
  for (const name of names) (stub as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[name] = (...args: unknown[]): Promise<unknown> => _rpc(to, name, args);
  return stub;
};

const _idFromName = (cls: string, name: string, scope?: Jurisdiction): DurableObjectId =>
  new DurableObjectId(scope ? _scopedHex(__blade_id(cls, name), scope) : __blade_id(cls, name), name);

// A loopback export identifies the local constructor a facet can start.
const _facetClasses = new WeakMap<object, ObjectClass>();
// A parameter with a default does not count in a method's `length`, which is zero on Workers.
class DurableObjectNamespace {
  #cls: string;
  #scope: Jurisdiction | undefined;
  #rpcNames: (() => string[] | null) | undefined;
  #names: string[] | null | undefined;
  constructor(cls: string, rpcNames?: () => string[] | null, scope?: Jurisdiction) {
    this.#cls = cls;
    this.#rpcNames = rpcNames;
    this.#scope = scope;
  }
  jurisdiction(...args: [name?: Jurisdiction]): DurableObjectNamespace {
    const [name] = args;
    return new DurableObjectNamespace(this.#cls, this.#rpcNames, _jurisdiction(name));
  }
  idFromName(name: string = undefined!): DurableObjectId {
    return _idFromName(this.#cls, String(name), this.#scope);
  }
  idFromString(hex: string = undefined!): DurableObjectId {
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new TypeError("Invalid Durable Object ID: must be 64 hex digits");
    const id = new DurableObjectId(hex, undefined);
    this.#checkScope(id);
    return id;
  }
  newUniqueId(...args: [options?: { jurisdiction?: Jurisdiction }]): DurableObjectId {
    const [raw] = args;
    const options = _checkDict(raw, "newUniqueId", "DurableObjectNamespace", 1, "NewUniqueIdOptions");
    const scope = _jurisdiction(options.jurisdiction) ?? this.#scope;
    if (this.#scope && this.#scope !== scope) throw new TypeError("Jurisdiction does not match the namespace.");
    return new DurableObjectId(_scopedHex(crypto.getRandomValues(new Uint8Array(32)).toHex(), scope), undefined);
  }
  #checkScope(id: DurableObjectId): void {
    if (this.#scope && id.jurisdiction !== this.#scope) throw new TypeError("Jurisdiction does not match the namespace.");
  }
  get(id: DurableObjectId = undefined!, rawOptions?: unknown): RpcStub {
    if (!(id instanceof DurableObjectId)) throw new TypeError("get() takes a DurableObjectId");
    if (this.#scope) this.#checkScope(id);
    if (rawOptions !== undefined) {
      const options = _checkDict(rawOptions, "get", "DurableObjectNamespace", 2, "GetDurableObjectOptions");
      if (options.locationHint === "offpeak" && !_flags.has("offpeak_location_hint")) {
        throw new TypeError('get called with an unsupported locationHint: "offpeak"');
      }
    }
    if (this.#names === undefined && this.#rpcNames) this.#names = this.#rpcNames();
    return _makeStub(this.#cls, id, this.#names);
  }
  getByName(name: string = undefined!, options?: unknown): RpcStub {
    return this.get(this.idFromName(name), options);
  }
}

// A stub for the built-in object that serves a binding; js/system/ has their classes.
const _systemStub = (cls: string, name: string, methods: string[]): RpcStub & Record<string, (...args: unknown[]) => Promise<unknown>> =>
  _makeStub(cls, _idFromName(cls, name), methods) as RpcStub & Record<string, (...args: unknown[]) => Promise<unknown>>;
