// What `env` holds, by the `type` that cell/app.blood gives each binding. `value` is its entry in
// wrangler.json, or the variable itself.
const _exportedClass = (name: string): ObjectClass => {
  const Class = (_app as Record<string, unknown>)[name];
  if (typeof Class !== "function") throw new Error("The main module does not export a Durable Object class " + name);
  return Class as ObjectClass;
};

const _serviceRpcSend = async (to: string, entrypoint: string, method: string, args: unknown[]): Promise<unknown> => {
  const head: FrameHead = { t: "req", id: 0, to, kind: "rpc", method };
  if (entrypoint) head.entrypoint = entrypoint;
  const { head: resHead, payload } = await _call((id) => {
    head.id = id;
    _sendText(head, _encode(args));
  });
  return _decode(await _textOf(resHead, payload));
};
const _serviceRpc = (to: string, entrypoint: string, method: string, args: unknown[]): Promise<unknown> =>
  _disposableCall(
    () => _serviceRpcSend(to, entrypoint, method, args),
    "The RPC call was canceled because its promise was disposed.",
  );

const _makeServiceStub = (service: string, entrypoint: string): unknown => {
  const to = service === "" ? "worker" : "service:" + service;
  const stub = {
    fetch: async (input: string | Request, init?: RequestInit): Promise<Response> =>
      _fetch(to, input instanceof Request && init === undefined ? input : new Request(input, init), entrypoint),
    scheduled: (options?: { cron?: unknown; scheduledTime?: unknown }): Promise<unknown> => {
      const cron = options?.cron === undefined ? "" : String(options.cron);
      const rawTime = options?.scheduledTime;
      const scheduledTime = rawTime instanceof Date ? rawTime.getTime() : rawTime === undefined ? Date.now() : Number(rawTime);
      const extra = _hasExtraHandlers();
      const send = async (): Promise<unknown> => {
        const head: FrameHead = { t: "req", id: 0, to, kind: "scheduled" };
        if (entrypoint) head.entrypoint = entrypoint;
        const { head: resHead, payload } = await _call((id) => {
          head.id = id;
          _sendText(head, _encode([cron, scheduledTime]));
        });
        const decoded = _decode(await _textOf(resHead, payload));
        return extra ? decoded : undefined;
      };
      const allowDispose = !extra || _rpcDisposeCancels();
      const msg = extra
        ? "The scheduled() call was canceled because its promise was disposed."
        : "The RPC call was canceled because its promise was disposed.";
      return _disposableCall(send, msg, allowDispose);
    },
  };
  return new Proxy(stub, {
    get(target, prop, receiver) {
      if (typeof prop === "symbol" || Object.hasOwn(target, prop)) return Reflect.get(target, prop, receiver);
      if (prop === "then" || prop === "toJSON") return undefined;
      return (...args: unknown[]): Promise<unknown> => _serviceRpc(to, entrypoint, prop, args);
    },
  });
};

const _BINDINGS: Record<string, (value: never) => unknown> = {
  var: (value: unknown): unknown => value,
  object({ class_name }: { class_name: string }): unknown {
    // The program, and with it the class, loads after its environment.
    return _makeNamespace(class_name, () => _rpcNames(_exportedClass(class_name)));
  },
  service({ service, entrypoint }: { service: string; entrypoint: string }): unknown {
    return _makeServiceStub(service, entrypoint);
  },
};

// Events the built-in objects send to the worker, by method: `(handlers, ...args) => result`.
type WorkerEventHandler = (target: unknown, ...args: unknown[]) => Promise<unknown>;
const _WORKER_EVENTS: Record<string, WorkerEventHandler> = {};
