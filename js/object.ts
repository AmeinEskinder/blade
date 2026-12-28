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
  declare readonly name: string | undefined;
  declare readonly jurisdiction: Jurisdiction | undefined;
  constructor(hex: string, name: string | undefined) {
    this.#hex = hex;
    let jurisdiction: Jurisdiction | undefined;
    for (const [scope, tag] of _scopeTags) if (hex.endsWith(tag)) jurisdiction = scope;
    Object.defineProperties(this, {
      jurisdiction: { value: jurisdiction, enumerable: true, configurable: true },
      name: { value: name, enumerable: true, configurable: true },
    });
  }
  toString(): string { return this.#hex; }
  equals(other: unknown): boolean { return other instanceof DurableObjectId && other.#hex === this.#hex; }
}

// Handlers the runtime calls, which a stub must not.
const _HANDLERS = ["constructor", "fetch", "connect", "alarm", "webSocketMessage", "webSocketClose", "webSocketError"];

// Facets only expose methods, and are invoked in this VM.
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

const _rpcProxy = <T extends object>(stub: T, property: (name: string) => unknown): T =>
  new Proxy(stub, {
    get(target, prop, receiver) {
      if (prop === "connect" && target instanceof Fetcher) return (...args: Parameters<Fetcher["connect"]>) => target.connect(...args);
      if (typeof prop === "symbol" || prop === "dup" || Object.hasOwn(target, prop)) return Reflect.get(target, prop, receiver);
      if (prop === "then" || prop === "toJSON") return undefined;
      return property(prop);
    },
  });

const _objectFetcher = (to: ObjectAddress, id: DurableObjectId) => Object.assign(new Fetcher(to), {
  id, name: id.name,
  fetch: async (input: string | Request, init?: RequestInit): Promise<Response> => _fetch(to, _fetchRequest(input, init)),
});

const _makeStub = (cls: string, id: DurableObjectId, supported = true): RpcStub => {
  const to: ObjectAddress = { cls, obj: id.toString(), name: id.name ?? null };
  const stub = _objectFetcher(to, id);
  const endpoint = { head: { t: "req", kind: "rpc", to } };
  return _bindingProxy(_rpcProxy(stub, (name) => {
    // Fetch-only objects still expose a callable property. Invoking it, or a
    // reserved handler, must fail synchronously, before scheduling a request.
    if (!supported) return () => { throw new TypeError(_NO_DO_RPC); };
    if (_HANDLERS.includes(name)) return () => { throw _reservedRpcMember(name); };
    return _rpcProperty(endpoint, [name]);
  }), to);
};

const _illegalInvocation = (): TypeError =>
  new TypeError("Illegal invocation: function called with incorrect `this` reference. See https://developers.cloudflare.com/workers/observability/errors/#illegal-invocation-errors for details.");

// Existing ids are opaque digests. Remember the namespace of ids minted here
// without changing the address of any existing store.
const _idClasses = new Map<string, string>();
const _mintId = (cls: string, hex: string, name?: string): DurableObjectId => {
  if (_idClasses.size >= 4096) _idClasses.delete(_idClasses.keys().next().value!);
  _idClasses.set(hex, cls);
  return new DurableObjectId(hex, name);
};
const _idFromName = (cls: string, name: string, scope?: Jurisdiction): DurableObjectId =>
  _mintId(cls, _scopedHex(__blade_id(cls, name), scope), name);

interface NamespaceState {
  cls: string;
  scope?: Jurisdiction;
  rpcNames?: () => string[] | null;
  names?: string[] | null;
}
const _namespaces = new WeakMap<object, NamespaceState>();
const _namespaceOf = (value: object): NamespaceState => {
  const ns = _namespaces.get(value);
  if (!ns) throw _illegalInvocation();
  return ns;
};
const _checkScope = (ns: NamespaceState, id: DurableObjectId): void => {
  if (ns.scope && id.jurisdiction !== ns.scope) throw new TypeError("Jurisdiction does not match the namespace.");
};
class DurableObjectNamespace {
  #cls: string;
  #scope: Jurisdiction | undefined;
  #supportsRpc: (() => boolean) | undefined;
  #supported: boolean | undefined;
  constructor(cls: string, supportsRpc?: () => boolean, scope?: Jurisdiction) {
    this.#cls = cls;
    this.#supportsRpc = supportsRpc;
    this.#scope = scope;
  }
  jurisdiction(...args: [name?: Jurisdiction]): DurableObjectNamespace {
    const [name] = args;
    return new DurableObjectNamespace(this.#cls, this.#supportsRpc, _jurisdiction(name));
  }
  idFromName(name: string): DurableObjectId {
    const { cls, scope } = _namespaceOf(this);
    return _idFromName(cls, String(name), scope);
  }
  idFromString(hex: string): DurableObjectId {
    const ns = _namespaceOf(this);
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new TypeError("Invalid Durable Object ID: must be 64 hex digits");
    const cls = _idClasses.get(hex);
    if (cls && cls !== ns.cls) throw new TypeError("Durable Object ID is not valid for this namespace.");
    const id = new DurableObjectId(hex, undefined);
    _checkScope(ns, id);
    return id;
  }
  newUniqueId(raw?: { jurisdiction?: Jurisdiction }): DurableObjectId {
    const ns = _namespaceOf(this);
    const options = _checkDict(raw, "newUniqueId", "DurableObjectNamespace", 1, "NewUniqueIdOptions");
    const scope = _jurisdiction(options.jurisdiction) ?? ns.scope;
    if (ns.scope && ns.scope !== scope) throw new TypeError("Jurisdiction does not match the namespace.");
    return _mintId(ns.cls, _scopedHex(crypto.getRandomValues(new Uint8Array(32)).toHex(), scope));
  }
  get(id: DurableObjectId, rawOptions?: unknown): RpcStub {
    const ns = _namespaceOf(this);
    if (!(id instanceof DurableObjectId)) throw new TypeError("get() takes a DurableObjectId");
    _checkScope(ns, id);
    if (rawOptions !== undefined) {
      const options = _checkDict(rawOptions, "get", "DurableObjectNamespace", 2, "GetDurableObjectOptions");
      if (options.locationHint === "offpeak" && !_flags.has("offpeak_location_hint")) {
        throw new TypeError('get called with an unsupported locationHint: "offpeak"');
      }
    }
    if (this.#supported === undefined && this.#supportsRpc) this.#supported = this.#supportsRpc();
    return _makeStub(this.#cls, id, this.#supported);
  }
  getByName(name: string, options?: unknown): RpcStub {
    _namespaceOf(this);
    return this.get(this.idFromName(name), options);
  }
}
_bindingClass(DurableObjectId);
_bindingClass(DurableObjectNamespace);

// A stub for the built-in object that serves a binding; js/system/ has their classes.
const _systemStub = (cls: string, name: string, methods: string[]): RpcStub & Record<string, (...args: unknown[]) => Promise<unknown>> => {
  const id = _idFromName(cls, name);
  const to = { cls, obj: id.toString(), name };
  const calls: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  for (const method of methods) calls[method] = (...args) => _rpc(to, method, args);
  return Object.assign(_objectFetcher(to, id), calls);
};
