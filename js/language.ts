// The names of the language itself, and `globalThis`: the VM looks there for every name it does not know, so a program
// can add names and replace these. `tests/test262` runs its programs behind this file alone.
declare const __ps_global: Record<string, unknown>;
const _globalThis = __ps_global;
const _defineGlobals = (names: Record<string, unknown>): void => {
  for (const [name, value] of Object.entries(names)) {
    _globalThis[name] = value; // Also for a bare name that the VM has a value for.
    Object.defineProperty(_globalThis, name, { enumerable: false });
  }
};
_defineGlobals({
  Object, Function, Array, Number, Boolean, String, Symbol, BigInt, Math, JSON, Reflect, Date, RegExp,
  Map, Set, WeakMap, WeakSet, WeakRef, FinalizationRegistry, Promise, Proxy, Iterator,
  Error, AggregateError, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError,
  ArrayBuffer, DataView, Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array,
  Float32Array, Float64Array, BigInt64Array, BigUint64Array,
  parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent, encodeURI, decodeURI,
  NaN, Infinity, undefined, globalThis: _globalThis,
});
for (const name of ["NaN", "Infinity", "undefined"]) Object.defineProperty(_globalThis, name, { writable: false, configurable: false });

// `using` and what goes with it.
const _SuppressedError = class SuppressedError extends Error {
  declare error: unknown;
  declare suppressed: unknown;
  constructor(error: unknown, suppressed: unknown, message?: string) {
    super(message);
    Object.defineProperty(this, "error", { value: error, writable: true, configurable: true });
    Object.defineProperty(this, "suppressed", { value: suppressed, writable: true, configurable: true });
  }
};
Object.defineProperty(_SuppressedError.prototype, "name", { value: "SuppressedError", writable: true, configurable: true });
Object.defineProperty(_SuppressedError.prototype, "message", { value: "", writable: true, configurable: true });

type _Dispose = () => unknown;
/** The method that disposes of `value`; of an async stack also a synchronous one, whose result nobody waits for. */
const _disposer = (value: unknown, async: boolean): _Dispose => {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") throw new TypeError(`${String(value)} is not an object`);
  const holder = value as { [Symbol.dispose]?: unknown; [Symbol.asyncDispose]?: unknown };
  let method = async ? holder[Symbol.asyncDispose] : holder[Symbol.dispose];
  const sync = async && (method === undefined || method === null);
  if (sync) method = holder[Symbol.dispose];
  if (typeof method !== "function") throw new TypeError(`Symbol.${async ? "asyncDispose" : "dispose"} is not a function`);
  return sync ? () => { Reflect.apply(method, value, []); } : () => Reflect.apply(method, value, []) as unknown;
};
type _Function = (...args: unknown[]) => unknown;
const _callable = (fn: unknown): _Function => {
  if (typeof fn !== "function") throw new TypeError(`${String(fn)} is not a function`);
  return fn as _Function;
};
const _moved = "Cannot use a disposed stack";

const _DisposableStack = class DisposableStack {
  #resources: _Dispose[] | undefined = [];
  get disposed(): boolean { return this.#resources === undefined; }
  #open(): _Dispose[] {
    if (this.#resources === undefined) throw new ReferenceError(_moved);
    return this.#resources;
  }
  use<T>(value: T): T {
    const resources = this.#open();
    if (value !== null && value !== undefined) resources.push(_disposer(value, false));
    return value;
  }
  adopt<T>(value: T, onDispose: (value: T) => void): T {
    const resources = this.#open(), run = _callable(onDispose);
    resources.push(() => run(value));
    return value;
  }
  defer(onDispose: () => void): void {
    const resources = this.#open(), run = _callable(onDispose);
    resources.push(() => run());
  }
  move(): DisposableStack {
    const resources = this.#open(), to = new DisposableStack();
    to.#resources = resources;
    this.#resources = undefined;
    return to;
  }
  dispose(): void {
    const resources = this.#resources;
    this.#resources = undefined;
    let failed = false, error: unknown;
    while (resources !== undefined && resources.length > 0) {
      try { resources.pop()!(); } catch (e) {
        error = failed ? new _SuppressedError(e, error) : e;
        failed = true;
      }
    }
    if (failed) throw error;
  }
  declare [Symbol.dispose]: () => void;
};

const _AsyncDisposableStack = class AsyncDisposableStack {
  // `undefined` for a `use(null)`, which only makes the stack wait.
  #resources: (_Dispose | undefined)[] | undefined = [];
  get disposed(): boolean { return this.#resources === undefined; }
  #open(): (_Dispose | undefined)[] {
    if (this.#resources === undefined) throw new ReferenceError(_moved);
    return this.#resources;
  }
  use<T>(value: T): T {
    this.#open().push(value === null || value === undefined ? undefined : _disposer(value, true));
    return value;
  }
  adopt<T>(value: T, onDispose: (value: T) => unknown): T {
    const resources = this.#open(), run = _callable(onDispose);
    resources.push(() => run(value));
    return value;
  }
  defer(onDispose: () => unknown): void {
    const resources = this.#open(), run = _callable(onDispose);
    resources.push(() => run());
  }
  move(): AsyncDisposableStack {
    const resources = this.#open(), to = new AsyncDisposableStack();
    to.#resources = resources;
    this.#resources = undefined;
    return to;
  }
  async disposeAsync(): Promise<void> {
    const resources = this.#resources;
    this.#resources = undefined;
    let failed = false, error: unknown;
    while (resources !== undefined && resources.length > 0) {
      try { await resources.pop()?.(); } catch (e) {
        error = failed ? new _SuppressedError(e, error) : e;
        failed = true;
      }
    }
    if (failed) throw error;
  }
  declare [Symbol.asyncDispose]: () => Promise<void>;
};
for (const [stack, symbol, method] of [[_DisposableStack, Symbol.dispose, "dispose"], [_AsyncDisposableStack, Symbol.asyncDispose, "disposeAsync"]] as const) {
  const proto = stack.prototype as unknown as Record<PropertyKey, unknown>;
  Object.defineProperty(proto, symbol, { value: proto[method], writable: true, configurable: true });
  Object.defineProperty(proto, Symbol.toStringTag, { value: stack.name, configurable: true });
}
_defineGlobals({ SuppressedError: _SuppressedError, DisposableStack: _DisposableStack, AsyncDisposableStack: _AsyncDisposableStack });

// The old way to define accessors, which packages still use.
const _accessor = (o: object, key: PropertyKey, kind: "get" | "set"): unknown => {
  for (let at: object | null = o; at !== null; at = Object.getPrototypeOf(at) as object | null) {
    const found = Object.getOwnPropertyDescriptor(at, key);
    if (found) return found[kind];
  }
  return undefined;
};
for (const [name, value] of Object.entries({
  __defineGetter__(this: object, key: PropertyKey, get: () => unknown) { Object.defineProperty(this, key, { get, enumerable: true, configurable: true }); },
  __defineSetter__(this: object, key: PropertyKey, set: (v: unknown) => void) { Object.defineProperty(this, key, { set, enumerable: true, configurable: true }); },
  __lookupGetter__(this: object, key: PropertyKey) { return _accessor(this, key, "get"); },
  __lookupSetter__(this: object, key: PropertyKey) { return _accessor(this, key, "set"); },
})) Object.defineProperty(Object.prototype, name, { value, writable: true, configurable: true });
