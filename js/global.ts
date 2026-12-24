// `globalThis`: the VM looks here for every name it does not know, so a program can add names and replace these.
declare const __ps_global: Record<string, unknown>;
const _rawStructuredClone = structuredClone;
const _rejectUncloneable = (value: unknown, seen: Set<object>): void => {
  if (value === null || typeof value !== "object") return;
  const wk = _wasmRaw.kind(value);
  if (wk === 1) throw new Error("Unable to deserialize cloned data.");
  if (wk === 2) throw new DOMException("#<Instance> could not be cloned.", "DataCloneError");
  if (wk === 3) throw new DOMException("#<Memory> could not be cloned.", "DataCloneError");
  if (wk === 4) throw new DOMException("#<Table> could not be cloned.", "DataCloneError");
  if (wk === 5) throw new DOMException("#<Global> could not be cloned.", "DataCloneError");
  if (_hasKeys && _keyMaterials.has(value as CryptoKey)) {
    throw new DOMException('Could not serialize object of type "CryptoKey". This type does not support serialization.', "DataCloneError");
  }
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) { for (const x of value) _rejectUncloneable(x, seen); return; }
  if (value instanceof Map) { for (const [k, x] of value) { _rejectUncloneable(k, seen); _rejectUncloneable(x, seen); } return; }
  if (value instanceof Set) { for (const x of value) _rejectUncloneable(x, seen); return; }
  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    for (const k of Object.keys(value)) _rejectUncloneable((value as Record<string, unknown>)[k], seen);
  }
};
const _structuredClone = <T>(value: T): T => {
  // Every key of `crypto.subtle` was made by `_newKey`, so without one there is nothing to look for, and the same
  // for what `WebAssembly` makes.
  if (_hasKeys || _hasWasm) _rejectUncloneable(value, new Set());
  return _rawStructuredClone(value);
};
const _GLOBALS = {
  Object, Function, Array, Number, Boolean, String, Symbol, BigInt, Math, JSON, Reflect, Date, RegExp,
  Map, Set, WeakMap, WeakSet, WeakRef, FinalizationRegistry, Promise, Proxy,
  Error, AggregateError, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError,
  ArrayBuffer, DataView, Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array,
  Float32Array, Float64Array, BigInt64Array, BigUint64Array,
  parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent, encodeURI, decodeURI,
  NaN, Infinity, undefined,
  TextEncoder, TextDecoder, URL, URLSearchParams, Headers, Body, SubtleCrypto, WebAssembly, reportError, structuredClone: _structuredClone, atob, btoa,
};
const _navigator = { userAgent: "Cloudflare-Workers", language: "en" };

const _globalThis = __ps_global;
const _defineGlobals = (names: Record<string, unknown>): void => {
  for (const [name, value] of Object.entries(names)) {
    _globalThis[name] = value; // Also for a bare name that the VM has a value for.
    Object.defineProperty(_globalThis, name, { enumerable: false });
  }
};
_defineGlobals(_GLOBALS);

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
