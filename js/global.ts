// `globalThis`: the VM looks here for every name it does not know, so a program can add names and replace these.
declare const __ps_global: Record<string, unknown>;
const _rawStructuredClone = structuredClone;
const _rejectUncloneable = (value: unknown, seen: Set<object>): void => {
  if (value === null || typeof value !== "object") return;
  if (_keyMaterials.has(value as CryptoKey)) {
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
  // Every key of `crypto.subtle` was made by `_newKey`, so without one there is nothing to look for.
  if (_hasKeys) _rejectUncloneable(value, new Set());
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
  TextEncoder, TextDecoder, URL, URLSearchParams, Headers, Body, SubtleCrypto, reportError, structuredClone: _structuredClone, atob, btoa,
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
