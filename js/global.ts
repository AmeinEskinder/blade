// `globalThis`: the VM has names but no object that holds them. A name that a program adds here is
// found only through this object.
const _GLOBALS = {
  Object, Function, Array, Number, Boolean, String, Symbol, BigInt, Math, JSON, Reflect, Date, RegExp,
  Map, Set, WeakMap, WeakSet, WeakRef, FinalizationRegistry, Promise, Proxy,
  Error, AggregateError, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError,
  ArrayBuffer, DataView, Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array,
  Float32Array, Float64Array, BigInt64Array, BigUint64Array,
  parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent, encodeURI, decodeURI,
  NaN, Infinity, undefined,
  TextEncoder, TextDecoder, URL, URLSearchParams, Headers, structuredClone, atob, btoa,
};
const _navigator = { userAgent: "Cloudflare-Workers", language: "en" };

const _globalThis: Record<string, unknown> = {};
const _defineGlobals = (names: Record<string, unknown>): void => {
  for (const [name, value] of Object.entries(names)) {
    Object.defineProperty(_globalThis, name, { value, writable: true, configurable: true, enumerable: false });
  }
};
_defineGlobals(_GLOBALS);
