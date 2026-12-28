// Named sub-actors live in their parent's VM. A handle keeps the particular
// incarnation it was issued for, even after a later get() starts another.
type FacetId = DurableObjectId | string;
interface FacetStartupOptions {
  class: unknown;
  id?: string | { toString(): string };
}
type FacetStartup = () => FacetStartupOptions | Promise<FacetStartupOptions>;

const _facetClass = (value: unknown): ObjectClass => {
  if (typeof value === "function" && value.prototype instanceof DurableObject) return value as ObjectClass;
  if (value !== null && (typeof value === "object" || typeof value === "function")) {
    const Class = _facetClasses.get(value);
    if (Class) return Class;
    const binding = Fetcher.binding(value);
    if (binding?.$ === "objectStub" && binding.cls) return _exportedClass(binding.cls);
  }
  throw new TypeError("Incorrect type for the 'class' field on 'StartupOptions': the provided value is not of type 'DurableObjectClass or LoopbackDurableObjectNamespace or LoopbackColoLocalActorNamespace'.");
};

class FacetActor {
  #gate: ObjectGate;
  #start: FacetStartup;
  #id: FacetId;
  #path: string;
  #ready: Promise<DurableObject> | undefined;
  #methods = new Set<string>();
  #pending = new Set<(reason: unknown) => void>();
  constructor(parent: ObjectGate, id: FacetId, path: string, start: FacetStartup, remove: () => void) {
    this.#gate = new ObjectGate((reason) => {
      remove();
      for (const reject of this.#pending) reject(reason);
      this.#pending.clear();
    }, parent);
    this.#id = id;
    this.#path = path;
    this.#start = start;
  }
  abort(reason: unknown): void { this.#gate.break(reason instanceof Error ? reason : new Error(String(reason))); }
  call<T>(run: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.#pending.add(reject);
      run().then(resolve, reject).finally(() => { this.#pending.delete(reject); });
    });
  }
  async #boot(): Promise<DurableObject> {
    const start = this.#start;
    const options = await start();
    this.#gate.check();
    if (options == null) throw new TypeError("Cannot initialize StartupOptions with required members from an undefined or null value.");
    const Class = _facetClass(options.class);
    const id = options.id ?? this.#id;
    const ctx = new DurableObjectState(id instanceof DurableObjectId ? id : String(id), this.#gate, this.#path);
    const props = _facetProps.get(options.class as object);
    if (props !== undefined) Object.assign(ctx, { props: _decode(props) });
    this.#methods = new Set(_rpcNames(Class));
    return new Class(ctx, _env);
  }
  async #instance(): Promise<DurableObject> {
    this.#gate.check();
    const actor = await (this.#ready ??= this.#boot());
    while (this.#gate.blocked) await this.#gate.blocked;
    this.#gate.check();
    return actor;
  }
  async rpc(method: string, args: unknown[]): Promise<unknown> {
    const copy = structuredClone(args);
    const actor = await this.#instance();
    if (!this.#methods.has(method)) throw new TypeError(`The RPC receiver does not implement the method "${method}".`);
    const value = await Reflect.apply(Reflect.get(actor, method), actor, copy);
    this.#gate.check();
    return structuredClone(value);
  }
  async fetch(input: string | Request, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init);
    const redirect = request.redirect;
    _reqStateOf(request).redirect = "manual";
    _freezeHeaders(request.headers);
    const actor = await this.#instance();
    if (!("fetch" in actor) || typeof actor.fetch !== "function") throw new Error("The Durable Object has no fetch handler");
    const response = await actor.fetch(request);
    this.#gate.check();
    if (!(response instanceof Response)) throw new TypeError("The handler did not return a Response");
    if (redirect === "error" && _REDIRECT_STATUSES.includes(response.status)) {
      throw new TypeError('Received a redirect response with redirect mode set to "error".');
    }
    _freezeHeaders(response.headers);
    return response;
  }
}

class DurableObjectFacets {
  #gate: ObjectGate;
  #path: string;
  #id: FacetId;
  #actors = new Map<string, FacetActor>();
  constructor(id: FacetId, path: string, gate: ObjectGate) {
    this.#id = id;
    this.#path = path;
    this.#gate = gate;
  }
  #child(name: string): string { return this.#path + __blade_id("facet", name); }
  #key(method: string, args: unknown[]): string {
    this.#gate.check();
    if (args.length === 0) throw new TypeError(`Failed to execute '${method}' on 'DurableObjectFacets': parameter 1 is not of type 'string'.`);
    return `${args[0]}`;
  }
  get(...args: [string, FacetStartup]) {
    const key = this.#key("get", args);
    const start = args[1];
    if (typeof start !== "function") throw new TypeError("Failed to execute 'get' on 'DurableObjectFacets': parameter 2 is not of type 'function'.");
    // A handle binds on its first call. Creating it starts no actor and does
    // not choose which of several callers supplies the startup options.
    let bound: FacetActor | undefined;
    const bind = (): FacetActor => {
      if (bound) return bound;
      let actor = this.#actors.get(key);
      if (!actor) {
        actor = new FacetActor(this.#gate, this.#id, this.#child(key), start, () => { this.#actors.delete(key); });
        this.#actors.set(key, actor);
      }
      return bound = actor;
    };
    return _rpcProxy({
      fetch: (input: string | Request, init?: RequestInit) => {
        const actor = bind();
        return actor.call(() => actor.fetch(input, init));
      },
    }, (method, args) => {
      const actor = bind();
      return actor.call(() => actor.rpc(method, args));
    });
  }
  abort(...args: [string, unknown]): void {
    const key = this.#key("abort", args);
    if (args.length < 2) throw new TypeError("Failed to execute 'abort' on 'DurableObjectFacets': parameter 2 is not of type 'Value'.");
    this.#actors.get(key)?.abort(args[1]);
  }
  delete(...args: [string]): void {
    const key = this.#key("delete", args);
    __blade_facet(this.#child(key), "delete");
    this.#actors.get(key)?.abort(new Error("Facet was deleted."));
  }
}
