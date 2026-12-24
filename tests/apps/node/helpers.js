// Shared check helpers for the node runtime tests. Each check throws on failure;
// worker.js answers {"group: name": "ok" or the thrown message}.

export const check = (c, m) => {
  if (!c) throw new Error(m ? "check failed: " + m : "check failed");
};

export const assert = (c, m) => {
  if (!c) throw new Error(m ? "assert failed: " + m : "assert failed");
};

export const eq = (a, b) => {
  const x = JSON.stringify(a);
  const y = JSON.stringify(b);
  if (x !== y) throw new Error("got " + x + " want " + y);
};

export const same = (a, b) => {
  if (!_same(a, b, [], [])) throw new Error("mismatch: got " + _show(a) + " want " + _show(b));
};

// The rejection itself must be an instance of `kind` with `part` in its message.
export const throws = async (fn, kind, part) => {
  let e = null;
  let threw = false;
  try {
    await fn();
  } catch (err) {
    e = err;
    threw = true;
  }
  if (!threw) throw new Error("did not throw");
  if (kind !== undefined && !(e instanceof kind)) {
    throw new Error("wrong kind: " + (e && e.constructor && e.constructor.name) + ": " + (e && e.message));
  }
  if (part !== undefined && !String(e && e.message).includes(part)) throw new Error("wrong message: " + (e && e.message));
  return e;
};

// The rejection must carry the error `name` (RPC errors are plain Errors with a name).
export const throwsName = async (fn, name, part) => {
  let e = null;
  let threw = false;
  try {
    await fn();
  } catch (err) {
    e = err;
    threw = true;
  }
  if (!threw) throw new Error("did not throw");
  if (name !== undefined && (!e || e.name !== name)) {
    throw new Error("wrong name: " + (e && e.name) + ": " + (e && e.message));
  }
  if (part !== undefined && !String(e && e.message).includes(part)) throw new Error("wrong message: " + (e && e.message));
  return e;
};

// The rejection must carry the error `code` that Node and workerd report.
export const throwsCode = async (fn, code, part) => {
  const e = await throws(fn);
  if (e.code !== code) throw new Error("wrong code: " + e.code + ": " + e.message);
  if (part !== undefined && !String(e.message).includes(part)) throw new Error("wrong message: " + e.message);
  return e;
};

export const _show = (v) => {
  try {
    const s = JSON.stringify(v);
    return typeof s === "string" ? s : String(v);
  } catch (e) {
    return String(v);
  }
};

export const _same = (a, b, pa, pb) => {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const i = pa.indexOf(a);
  if (i >= 0) return pb[i] === b;
  pa.push(a);
  pb.push(b);
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime());
  }
  if (a instanceof RegExp || b instanceof RegExp) {
    return a instanceof RegExp && b instanceof RegExp && a.source === b.source &&
      a.flags === b.flags && a.lastIndex === b.lastIndex;
  }
  if (a instanceof ArrayBuffer || b instanceof ArrayBuffer) {
    if (!(a instanceof ArrayBuffer) || !(b instanceof ArrayBuffer) || a.byteLength !== b.byteLength) return false;
    const x = new Uint8Array(a);
    const y = new Uint8Array(b);
    for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return false;
    return true;
  }
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b)) return false;
    if (a instanceof DataView || b instanceof DataView) {
      if (!(a instanceof DataView) || !(b instanceof DataView) || a.byteLength !== b.byteLength) return false;
      for (let k = 0; k < a.byteLength; k++) if (a.getUint8(k) !== b.getUint8(k)) return false;
      return true;
    }
    if (a.constructor !== b.constructor || a.length !== b.length) return false;
    for (let k = 0; k < a.length; k++) if (!Object.is(a[k], b[k])) return false;
    return true;
  }
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) return false;
    for (const [k, v] of a) {
      if (!b.has(k) || !_same(v, b.get(k), pa, pb)) return false;
    }
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) return false;
    for (const v of a) if (!b.has(v)) return false;
    return true;
  }
  if (a instanceof Error || b instanceof Error) {
    if (!(a instanceof Error) || !(b instanceof Error)) return false;
    if (a.name !== b.name || a.message !== b.message) return false;
    const ka = Object.keys(a).filter((k) => k !== "stack");
    const kb = Object.keys(b).filter((k) => k !== "stack");
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      if (!Object.hasOwn(b, k) || !_same(a[k], b[k], pa, pb)) return false;
    }
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.hasOwn(b, k) || !_same(a[k], b[k], pa, pb)) return false;
  }
  return true;
};
