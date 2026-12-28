// Named sub-actors live in their parent's VM. A handle keeps the particular
// incarnation it was issued for, even after a later get() starts another.
const _deliverFacetAlarm = Symbol();
interface FacetRoute { name: string; id?: string | { hex: string; name?: string } }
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
  #route: FacetRoute[];
  #props: unknown;
  #ready: Promise<DurableObject | LoadedFacet> | undefined;
  #methods = new Set<string>();
  #pending = new Set<(reason: unknown) => void>();
  constructor(parent: ObjectGate, id: FacetId, path: string, route: FacetRoute[], start: FacetStartup, remove: () => void, props?: unknown) {
    this.#props = props;
    this.#gate = new ObjectGate((reason) => {
      remove();
      for (const reject of this.#pending) reject(reason);
      this.#pending.clear();
    }, parent);
    this.#id = id;
    this.#path = path;
    this.#start = start;
    this.#route = route;
  }
  abort(reason: unknown): void { this.#gate.break(reason instanceof Error ? reason : new Error(String(reason))); }
  call<T>(run: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.#pending.add(reject);
      run().then(resolve, reject).finally(() => { this.#pending.delete(reject); });
    });
  }
  async #boot(): Promise<DurableObject | LoadedFacet> {
    const start = this.#start;
    const options = await start();
    this.#gate.check();
    if (options == null) throw new TypeError("Cannot initialize StartupOptions with required members from an undefined or null value.");
    const id = options.id ?? this.#id;
    const loaded = options.class && typeof options.class === "object" ? _loadedClasses.get(options.class) : undefined;
    if (loaded) return new LoadedFacet(loaded, this.#path, id instanceof DurableObjectId ? id : String(id));
    const Class = _facetClass(options.class);
    const name = Object.keys(_app ?? {}).find((key) => _app?.[key] === Class) ?? "";
    const ownId = options.id === undefined ? undefined :
      id instanceof DurableObjectId ? { hex: id.toString(), name: id.name } : String(id);
    const route = [...this.#route, { name, id: ownId }];
    const ctx = new DurableObjectState(id instanceof DurableObjectId ? id : String(id), this.#gate, this.#path, route, () => {
      if (typeof Reflect.get(Class.prototype, "alarm") !== "function") throw new TypeError("Your Durable Object class must have an alarm() handler in order to call setAlarm()");
      if (route.some(entry => !entry.name)) throw new TypeError("A facet alarm requires exported Durable Object classes");
      return JSON.stringify(route);
    });
    if (this.#props && typeof this.#props === "object") ctx.props = { ...this.#props };
    const props = _facetProps.get(options.class as object);
    if (props !== undefined) Object.assign(ctx, { props: _decode(props) });
    this.#methods = new Set(_rpcNames(Class));
    return new Class(ctx, _env);
  }
  async #instance(): Promise<DurableObject | LoadedFacet> {
    this.#gate.check();
    const actor = await (this.#ready ??= this.#boot());
    while (this.#gate.blocked) await this.#gate.blocked;
    this.#gate.check();
    return actor;
  }
  async deliverAlarm(path: string, rest: FacetRoute[]): Promise<void> {
    const actor = await this.#instance();
    if (actor instanceof LoadedFacet) throw new Error("Cannot recover an ephemeral class");
    if (rest.length) return actor.ctx.facets[_deliverFacetAlarm](path, rest);
    if (!("alarm" in actor) || typeof actor.alarm !== "function") throw new Error("The facet has no alarm handler");
    await actor.alarm();
    this.#gate.check();
  }
  async rpc(method: string, args: unknown[]): Promise<unknown> {
    const copy = structuredClone(args);
    const actor = await this.#instance();
    if (actor instanceof LoadedFacet) return actor.rpc(method, copy);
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
  #route: FacetRoute[];
  #actors = new Map<string, FacetActor>();
  constructor(id: FacetId, path: string, gate: ObjectGate, route: FacetRoute[]) {
    this.#route = route;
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
  #actor(path: string, start: FacetStartup): FacetActor {
    let actor = this.#actors.get(path);
    if (!actor) {
      actor = new FacetActor(this.#gate, this.#id, path, this.#route, start, () => { this.#actors.delete(path); });
      this.#actors.set(path, actor);
    }
    return actor;
  }
  async [_deliverFacetAlarm](path: string, [first, ...rest]: FacetRoute[]): Promise<void> {
    const child = path.slice(0, this.#path.length + 64);
    const id = typeof first.id === "object" ? new DurableObjectId(first.id.hex, first.id.name) : first.id;
    const actor = this.#actor(child, () => ({ class: _exportedClass(first.name), id }));
    await actor.call(() => actor.deliverAlarm(path, rest));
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
      return bound = this.#actor(this.#child(key), start);
    };
    return _rpcProxy({
      fetch: (input: string | Request, init?: RequestInit) => {
        const actor = bind();
        return actor.call(() => actor.fetch(input, init));
      },
    }, (method) => (...args: unknown[]) => {
      const actor = bind();
      return actor.call(() => actor.rpc(method, args));
    });
  }
  abort(...args: [string, unknown]): void {
    const key = this.#key("abort", args);
    if (args.length < 2) throw new TypeError("Failed to execute 'abort' on 'DurableObjectFacets': parameter 2 is not of type 'Value'.");
    this.#reset(this.#child(key), args[1]);
  }
  #reset(path: string, reason: unknown): void {
    __blade_facet(path, "revoke");
    this.#actors.get(path)?.abort(reason);
  }
  clone(...args: [string, string]): void {
    const src = this.#key("clone", args);
    if (args.length < 2) throw new TypeError("Failed to execute 'clone' on 'DurableObjectFacets': parameter 2 is not of type 'string'.");
    const dst = this.#child(String(args[1]));
    __blade_facet(this.#child(src), "clone", dst);
    this.#reset(dst, new Error("Facet was replaced."));
  }
  delete(...args: [string]): void {
    const key = this.#key("delete", args);
    const path = this.#child(key);
    __blade_facet(path, "delete");
    this.#reset(path, new Error("Facet was deleted."));
  }
}
