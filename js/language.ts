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
  Map, Set, WeakMap, WeakSet, WeakRef, FinalizationRegistry, Promise, Proxy,
  Error, AggregateError, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError,
  ArrayBuffer, DataView, Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array,
  Float32Array, Float64Array, BigInt64Array, BigUint64Array,
  parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent, encodeURI, decodeURI,
  NaN, Infinity, undefined, globalThis: _globalThis,
});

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
