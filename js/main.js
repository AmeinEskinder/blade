// Loads the program and hands it the messages the cell process delivers.

// Who this VM is, as WebSocket names begin: "<class>/<id>" or "@/<shard>".
let _self = null;
let _app = null;
let _env = null;
let _object = null;
// While set, blockConcurrencyWhile() is running and events wait for it.
let _gate = null;

const _waitUntil = (work) => { Promise.resolve(work).catch((e) => { console.error("Uncaught in waitUntil", e); }); };
const _workerContext = { waitUntil: _waitUntil, passThroughOnException() {} };

const _require = (modules) => {
  const loaded = { "cloudflare:workers": { exports: { DurableObject } } };
  const require = (name) => {
    if (!Object.hasOwn(loaded, name)) {
      if (!Object.hasOwn(modules, name)) throw new Error("Module not found: " + name);
      const module = (loaded[name] = { exports: {} });
      modules[name](module, module.exports, require);
    }
    return loaded[name].exports;
  };
  return require;
};

const _start = (modules, main, config) => {
  _app = _require(modules)(main);
  _env = Object.fromEntries(config.bindings.map(({ type, name, value }) => [name, _BINDINGS[type](value)]));
  return _exports;
};

// What the cell process calls.
const _exports = {
  async deliver(head, payload) {
    try { _DELIVER[head.t](head, payload); } catch (e) { console.error("Uncaught", e); }
  },
};

const _boot = async ({ cls, obj, name }) => {
  _self = cls + "/" + obj;
  if (cls === "@") return;
  try {
    const ctx = {
      id: new DurableObjectId(obj, name ?? undefined),
      storage: _storage,
      waitUntil: _waitUntil,
      async blockConcurrencyWhile(run) {
        while (_gate !== null) await _gate;
        const { promise, resolve } = Promise.withResolvers();
        _gate = promise;
        try { return await run(); } catch (e) { _broken(e); throw e; } finally { _gate = null; resolve(); }
      },
      ..._socketContext,
    };
    _object = new _app[cls](ctx, _env);
    while (_gate !== null) await _gate;
  } catch (e) {
    _broken(e);
  }
};
// The object never became what its events expect: drop it, and let the next one start afresh.
const _broken = (e) => {
  console.error("Uncaught in the constructor or blockConcurrencyWhile", e);
  _send({ t: "broken", message: _failure(e).message });
};

const _objectEvent = async (method, ...args) => {
  while (_gate !== null) await _gate;
  try {
    if (typeof _object[method] === "function") await _object[method](...args);
  } catch (e) {
    console.error("Uncaught in " + method, e);
  }
};

const _alarm = async () => {
  let error = null;
  try {
    while (_gate !== null) await _gate;
    if (typeof _object.alarm !== "function") throw new Error("The Durable Object has no alarm handler");
    await _object.alarm();
  } catch (e) {
    console.error("Uncaught in alarm", e);
    error = _failure(e);
  }
  _send({ t: "alarm-done", ok: error === null });
};

const _serve = async (head, payload) => {
  try {
    while (_gate !== null) await _gate;
    const target = _object ?? _app.default;
    if (head.kind === "http") {
      if (typeof target?.fetch !== "function") throw new Error(_object ? "The Durable Object has no fetch handler" : "The main module has no fetch handler");
      return await _serveHttp(head, payload, (request) => _object ? target.fetch(request) : target.fetch(request, _env, _workerContext));
    }
    const args = _decode(await _textOf(head, payload));
    if (head.kind === "event" && _object === null) return _answer(head, await _WORKER_EVENTS[head.method](target, ...args));
    if (head.kind !== "rpc" || _object === null || !_rpcNames(_object.constructor).includes(head.method)) {
      throw new TypeError("The Durable Object has no method " + head.method);
    }
    _answer(head, await _object[head.method](...args));
  } catch (e) {
    console.error("Uncaught", e);
    _send({ t: "res", id: head.id, error: _failure(e) });
  }
};
const _answer = ({ id }, value) => { _sendText({ t: "res", id }, _encode(value)); };

const _DELIVER = {
  boot: _boot, req: _serve, alarm: _alarm, timer: _fireTimer, res: _answered,
  data: _received, end: _ended, credit: _credited, cancel: _cancelled,
  "ws-open": _socketOpened, "ws-msg": _socketMessage, "ws-close": _socketClosed,
};
