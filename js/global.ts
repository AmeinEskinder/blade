// `globalThis`: the VM looks here for every name it does not know, so a program can add names and replace these.
declare const __ps_global: Record<string, unknown>;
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

const _globalThis = __ps_global;
const _defineGlobals = (names: Record<string, unknown>): void => {
  for (const [name, value] of Object.entries(names)) {
    _globalThis[name] = value; // Also for a bare name that the VM has a value for.
    Object.defineProperty(_globalThis, name, { enumerable: false });
  }
};
_defineGlobals(_GLOBALS);
