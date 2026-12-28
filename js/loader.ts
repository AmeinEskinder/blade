// A loader sends data only. The cell checks the binding and grants, compiles the
// module table in a new VM, and gives its parent a cell-local service address.
interface LoaderCode {
  compatibilityDate: string;
  compatibilityFlags?: string[];
  mainModule: string;
  modules: Record<string, unknown>;
  env?: Record<string, unknown>;
  globalOutbound?: unknown;
}

const _loaderModule = (name: string, value: unknown) => {
  if (typeof value === "string") {
    if (name.endsWith(".js")) return { name, kind: "js", value };
    if (!name.endsWith(".py")) {
      const help = name.endsWith(".ts") ? ". If you're trying to load TypeScript, bundle it first with '@cloudflare/worker-bundler' and pass the generated JavaScript modules." : "";
      throw new TypeError("Module name must end with '.js' or '.py' (or the content must be an object indicating the type explicitly). Got: " + name + help);
    }
    value = { py: value };
  }
  if (value && typeof value === "object") {
    const fields = Object.entries(value);
    if (fields.length === 1) {
      const [kind, data] = fields[0];
      if (kind === "py") throw new TypeError('Module "' + name + '" is a Python module, but the main module isn\'t a Python module.');
      if ((kind === "js" || kind === "cjs" || kind === "text") && typeof data === "string") return { name, kind, value: data };
      if (kind === "json") return { name, kind, value: JSON.stringify(data) };
      if ((kind === "wasm" || kind === "data") && (data instanceof ArrayBuffer || ArrayBuffer.isView(data))) {
        return { name, kind, value: _view(data).toBase64() };
      }
    }
  }
  throw new TypeError("Invalid Worker Loader module: " + name);
};

const _configured = new WeakMap<object, ConfigBinding>();
const _loaderBinding = (value: unknown) =>
  value && (typeof value === "object" || typeof value === "function") ? Fetcher.binding(value) : undefined;

const _loadWorker = async (binding: string, code: LoaderCode): Promise<string> => {
  const { mainModule, compatibilityDate, compatibilityFlags = [], globalOutbound } = code;
  const modules = Object.entries(code.modules).map(([name, value]) => _loaderModule(name, value));
  const vars = Object.create(null);
  const capabilities = [];
  const resources = [];
  for (const [name, value] of Object.entries(code.env ?? {})) {
    const stub = _loaderBinding(value);
    const resource = value && typeof value === "object" ? _configured.get(value) : undefined;
    if (stub) capabilities.push({ name, stub });
    else if (resource) resources.push({ name, binding: resource });
    else vars[name] = value;
  }
  const outbound = _loaderBinding(globalOutbound);
  if (globalOutbound != null && !outbound) throw new TypeError("globalOutbound must be a Fetcher or null");
  const payload = JSON.stringify({ mainModule, modules, capabilities, resources, outbound,
    options: { compatibility_date: compatibilityDate, compatibility_flags: compatibilityFlags, vars } });
  const { head } = await _call((id) => _send({ t: "req", to: "loader", kind: "load", binding, id }, payload));
  if (typeof head.address !== "string") throw new Error("Worker Loader did not return an address");
  return head.address;
};

const _workerLoader = (binding: string) => {
  const cache = new Map<string, Promise<string>>();
  const get = (id: string | null, getCode: () => LoaderCode | Promise<LoaderCode>) => {
    const address = (): Promise<string> => {
      const known = id === null ? undefined : cache.get(id);
      const load = () => Promise.resolve().then(getCode).then((code) => _loadWorker(binding, code));
      const ready = known ? known.then(async (to) => {
        const { head } = await _call((id) => _send({ t: "req", to, kind: "probe", id }));
        return head.live ? to : load();
      }) : load();
      if (id !== null) {
        cache.delete(id);
        cache.set(id, ready);
        if (cache.size > 32) cache.delete(cache.keys().next().value ?? "");
        ready.catch(() => { if (cache.get(id) === ready) cache.delete(id); });
      }
      return ready;
    };
    let current: Promise<string> | undefined;
    const target = () => id === null ? (current ??= address()) : address();
    return {
      getEntrypoint(name = "", options?: { props?: unknown }) {
        const service: ServiceOptions = { entrypoint: name };
        if (options?.props !== undefined) service.props = _encode(options.props);
        const endpoint = { head: async () => ({ t: "req", kind: "rpc", to: await target(), ...service }) };
        return _rpcProxy({
          async fetch(input: string | Request, init?: RequestInit): Promise<Response> {
            const request = input instanceof Request && init === undefined ? input : new Request(input, init);
            return _fetch(await target(), request, service);
          },
        }, (name) => _rpcProperty(endpoint, [name]));
      },
    };
  };
  return { get, load: (code: LoaderCode) => get(null, () => code) };
};

let _outbound: { fetch: (input: Request) => Promise<Response> } | null | undefined;
const _outboundDenied = () => new Error("This Worker has no outbound network access.");
