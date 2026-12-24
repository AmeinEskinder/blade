// The web's names that the VM or `web.ts` has already.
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
const _navigator = { userAgent: "Cloudflare-Workers", language: "en" };

_defineGlobals({
  TextEncoder, TextDecoder, URL, URLSearchParams, Headers, Body, SubtleCrypto, WebAssembly, reportError, structuredClone: _structuredClone, atob, btoa,
});
