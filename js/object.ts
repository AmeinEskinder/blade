// Durable Object classes, ids and stubs.

/// What a Durable Object may be built from: its context, and the worker's environment.
type Env = Record<string, unknown>;
interface DurableObjectCtx {
  id: DurableObjectId;
  storage: DurableObjectStorage;
  waitUntil: (work: unknown) => void;
  blockConcurrencyWhile: (run: () => unknown) => Promise<unknown>;
}
/// A class an app exports for a binding: constructed with its context and environment.
type ObjectClass = new (ctx: DurableObjectCtx, env: Env) => DurableObject;

/// Where an RPC goes: the class, the hex id, and the name the id was made from or null.
interface RpcTarget {
  cls: string;
  obj: string;
  name: string | null;
}

class DurableObject {
  declare ctx: DurableObjectCtx;
  declare env: Env;
  constructor(ctx: DurableObjectCtx, env: Env) { this.ctx = ctx; this.env = env; }
}

class DurableObjectId {
  declare _hex: string;
  declare name: string | undefined;
  constructor(hex: string, name: string | undefined) { this._hex = hex; this.name = name; }
  toString(): string { return this._hex; }
  equals(other: unknown): boolean { return other instanceof DurableObjectId && other._hex === this._hex; }
}

// Handlers the runtime calls, which a stub must not.
const _HANDLERS = ["constructor", "fetch", "alarm", "webSocketMessage", "webSocketClose", "webSocketError"];

// The methods a caller may use: those of the program's classes, not of Object or DurableObject.
// A class that does not extend DurableObject has none, only its handlers.
const _rpcNames = (Class: ObjectClass): string[] => {
  if (!(Class.prototype instanceof DurableObject)) return [];
  const names = new Set<string>();
  for (let p = Class.prototype; p && p !== DurableObject.prototype && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const name of Object.getOwnPropertyNames(p)) {
      if (typeof (Object.getOwnPropertyDescriptor(p, name) as { value?: unknown }).value === "function" && !_HANDLERS.includes(name)) names.add(name);
    }
  }
  return [...names];
};

const _rpc = async (to: RpcTarget, method: string, args: unknown[]): Promise<unknown> => {
  const { head, payload } = await _call((id) => { _sendText({ t: "req", id, to, kind: "rpc", method }, _encode(args)); });
  return _decode(await _textOf(head, payload));
};

interface RpcStub {
  id: DurableObjectId;
  name: string | undefined;
  fetch: (input: string | Request, init?: RequestInit) => Promise<Response>;
}
const _makeStub = (cls: string, id: DurableObjectId, names: string[]): RpcStub => {
  const to: RpcTarget = { cls, obj: id._hex, name: id.name ?? null };
  const stub: RpcStub = {
    id,
    name: id.name,
    fetch: async (input: string | Request, init?: RequestInit): Promise<Response> =>
      _fetch(to, input instanceof Request && init === undefined ? input : new Request(input, init)),
  };
  // One method per method of the class it points at: a Proxy would run a trap for every call.
  for (const name of names) (stub as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[name] = (...args: unknown[]): Promise<unknown> => _rpc(to, name, args);
  return stub;
};

const _idFromName = (cls: string, name: string): DurableObjectId => new DurableObjectId(__blade_id(cls, name), name);

interface DurableObjectNamespace {
  idFromName: (name: string) => DurableObjectId;
  idFromString: (hex: string) => DurableObjectId;
  newUniqueId: () => DurableObjectId;
  get: (id: DurableObjectId) => RpcStub;
  getByName: (name: string) => RpcStub;
}
// `rpcNames` is asked once, when the first stub is made: by then the program has loaded.
const _makeNamespace = (cls: string, rpcNames: () => string[]): DurableObjectNamespace => {
  let names: string[] | null = null;
  const get = (id: DurableObjectId): RpcStub => {
    if (!(id instanceof DurableObjectId)) throw new TypeError("get() takes a DurableObjectId");
    return _makeStub(cls, id, names ??= rpcNames());
  };
  return {
    idFromName: (name: unknown): DurableObjectId => _idFromName(cls, String(name)),
    idFromString(hex: string): DurableObjectId {
      if (!/^[0-9a-f]{64}$/.test(hex)) throw new TypeError("Invalid Durable Object id");
      return new DurableObjectId(hex, undefined);
    },
    newUniqueId: (): DurableObjectId => new DurableObjectId(crypto.getRandomValues(new Uint8Array(32)).toHex(), undefined),
    get,
    getByName: (name: unknown): RpcStub => get(_idFromName(cls, String(name))),
  };
};

// A stub for the built-in object that serves a binding; js/system/ has their classes.
const _systemStub = (cls: string, name: string, methods: string[]): RpcStub & Record<string, (...args: unknown[]) => Promise<unknown>> =>
  _makeStub(cls, _idFromName(cls, name), methods) as RpcStub & Record<string, (...args: unknown[]) => Promise<unknown>>;
