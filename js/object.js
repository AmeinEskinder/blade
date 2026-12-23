// Durable Object classes, ids and stubs.

class DurableObject {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
}

class DurableObjectId {
  constructor(hex, name) { this._hex = hex; this.name = name; }
  toString() { return this._hex; }
  equals(other) { return other instanceof DurableObjectId && other._hex === this._hex; }
}

// Handlers the runtime calls, which a stub must not.
const _HANDLERS = ["constructor", "fetch", "alarm", "webSocketMessage", "webSocketClose", "webSocketError"];

// The methods a caller may use: those of the program's classes, not of Object or DurableObject.
// A class that does not extend DurableObject has none, only its handlers.
const _rpcNames = (Class) => {
  if (!(Class.prototype instanceof DurableObject)) return [];
  const names = new Set();
  for (let p = Class.prototype; p && p !== DurableObject.prototype && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const name of Object.getOwnPropertyNames(p)) {
      if (typeof Object.getOwnPropertyDescriptor(p, name).value === "function" && !_HANDLERS.includes(name)) names.add(name);
    }
  }
  return [...names];
};

const _rpc = async (to, method, args) => {
  const { head, payload } = await _call((id) => { _sendText({ t: "req", id, to, kind: "rpc", method }, _encode(args)); });
  return _decode(await _textOf(head, payload));
};

const _makeStub = (cls, id, names) => {
  const to = { cls, obj: id._hex, name: id.name ?? null };
  const stub = {
    id,
    name: id.name,
    fetch: async (input, init) => _fetch(to, input instanceof Request && init === undefined ? input : new Request(input, init)),
  };
  // There is no Proxy, so a stub gets one method per method of the class it points at.
  for (const name of names) stub[name] = (...args) => _rpc(to, name, args);
  return stub;
};

const _idFromName = (cls, name) => new DurableObjectId(__blade_id(cls, name), name);

const _makeNamespace = (cls, Class) => {
  const names = _rpcNames(Class);
  const get = (id) => {
    if (!(id instanceof DurableObjectId)) throw new TypeError("get() takes a DurableObjectId");
    return _makeStub(cls, id, names);
  };
  return {
    idFromName: (name) => _idFromName(cls, String(name)),
    idFromString(hex) {
      if (!/^[0-9a-f]{64}$/.test(hex)) throw new TypeError("Invalid Durable Object id");
      return new DurableObjectId(hex, undefined);
    },
    newUniqueId: () => new DurableObjectId(crypto.getRandomValues(new Uint8Array(32)).toHex(), undefined),
    get,
    getByName: (name) => get(_idFromName(cls, String(name))),
  };
};

// A stub for the built-in object that serves a binding; js/system/ has their classes.
const _systemStub = (cls, name, methods) => _makeStub(cls, _idFromName(cls, name), methods);
