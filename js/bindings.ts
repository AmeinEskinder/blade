class WrappedBinding {}
_setTag(WrappedBinding.prototype, "WrappedBinding");

// What `env` holds, by the `type` that cell/app.blood gives each binding. `value` is its entry in
// wrangler.json, or the variable itself.
const _exportedClass = (name: string): ObjectClass => {
  const Class = _app?.[name];
  if (!_app || !Object.hasOwn(_app, name) || typeof Class !== "function" || !Class.prototype) {
    throw new Error("The main module does not export a Durable Object class " + name);
  }
  return Class as ObjectClass;
};

interface ServiceOptions {
  entrypoint: string;
  props?: string;
}

// The clone belongs to the stub. Each invocation gets its own decoding of it.
const _makeServiceStub = (to: string, entrypoint: string, props?: unknown) => {
  const service: ServiceOptions = { entrypoint };
  if (props !== undefined) service.props = _encode(props);
  const send = async (kind: "scheduled" | "queue", method: string, args: unknown[]): Promise<unknown> => {
    const { head, payload } = await _call((id) => {
      _sendText({ t: "req", id, to, kind, method, ...service }, _encode(args));
    });
    return _decode(await _textOf(head, payload));
  };
  const canceled = "The RPC call was canceled because its promise was disposed.";
  const binding = { $: "service", to, ...service };
  const stub = Object.assign(new Fetcher(binding), {
    scheduled: (options?: { cron?: unknown; scheduledTime?: unknown }): Promise<unknown> => {
      const cron = options?.cron === undefined ? "" : String(options.cron);
      const rawTime = options?.scheduledTime;
      const scheduledTime = rawTime instanceof Date ? rawTime.getTime() : rawTime === undefined ? Date.now() : Number(rawTime);
      const extra = _hasExtraHandlers();
      const run = async (): Promise<unknown> => {
        const result = await send("scheduled", "scheduled", [cron, scheduledTime]);
        return extra ? result : undefined;
      };
      const msg = extra ? "The scheduled() call was canceled because its promise was disposed." : canceled;
      return extra && !_rpcDisposeCancels() ? run() : _disposableCall(run, msg);
    },
  });
  if (_hasExtraHandlers()) {
    const queue = (name: unknown, messages: unknown) => {
      const args = _queueArgs(name, messages);
      const run = () => send("queue", "queue", args);
      return _rpcDisposeCancels() ? _disposableCall(run, "The queue() call was canceled because its promise was disposed.") : run();
    };
    Object.assign(stub, { queue });
  }
  const endpoint = { head: { t: "req", kind: "rpc", to, ...service } };
  return _bindingProxy(_rpcProxy(stub, (name) => _rpcProperty(endpoint, name)), binding);
};

const _mtlsFetcher = (certificateId: string) => ({
  async fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const request = _fetchRequest(input, init);
    if (!request.url.startsWith("https://")) throw new TypeError("mTLS requires HTTPS");
    return _fetch("net", request, { certificateId });
  },
});

// Declared but not served yet: the minting slice gives these their bodies. They fail closed, so a
// declared binding never hands out a token or credential it did not mint.
const _unservedOidc = (binding: string, method: string): never => {
  throw new Error(`env.${binding}.${method} is declared but OIDC minting is not served yet`);
};

const _BINDINGS: Record<string, (value: never) => unknown> = {
  mtls: _mtlsFetcher,
  loader: _workerLoader,
  var: (value: unknown): unknown => value,
  oidc_tokens(value: { binding?: unknown }): unknown {
    const binding = typeof value?.binding === "string" ? value.binding : "oidc_tokens";
    return { getToken: async (): Promise<string> => _unservedOidc(binding, "getToken()") };
  },
  federated_credentials(value: { binding?: unknown }): unknown {
    const binding = typeof value?.binding === "string" ? value.binding : "federated_credentials";
    return { fetch: async (): Promise<Response> => _unservedOidc(binding, "fetch()") };
  },
  object({ class_name, script_name }: { class_name: string; script_name: string }): unknown {
    // The program, and with it the class, loads after its environment.
    return new DurableObjectNamespace(class_name, script_name ? undefined : () => _exportedClass(class_name).prototype instanceof DurableObject);
  },
  service({ service, entrypoint, props }: { service: string; entrypoint: string; props: object }): unknown {
    return _makeServiceStub(service ? "service:" + service : _localWorker, entrypoint, props);
  },
};

// Events the built-in objects send to the worker, by method: `(handlers, ctx, ...args) => result`.
type WorkerEventHandler = (target: WorkerHandlers | null | undefined, ctx: WorkerContext, ...args: unknown[]) => Promise<unknown>;
const _WORKER_EVENTS: Record<string, WorkerEventHandler> = {};
