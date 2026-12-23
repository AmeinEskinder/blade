/// The structured-clone codec for RPC arguments, results and stored values. The payload is
/// JSON; plain JSON data encodes as itself so stored values stay readable. Anything JSON cannot
/// hold travels in a {"$": tag, ...} node, and a plain object that would look like such a node is
/// wrapped in {"$": "obj", "v": ...}, so data that resembles the encoding round-trips. Values seen
/// twice share one {"$": "def", "id", "v"} node and refer to it with {"$": "ref", "id"}, which is
/// also how cycles through Maps come back as cycles.

/// Every tag _encode emits. A {"$": string} with any other string is plain data.
const _cloneTags = {
  undef: 1, nan: 1, inf: 1, ninf: 1, negzero: 1, big: 1, date: 1, re: 1,
  map: 1, set: 1, err: 1, ab: 1, i8: 1, u8: 1, u8c: 1, i16: 1, u16: 1,
  i32: 1, u32: 1, f32: 1, f64: 1, bi64: 1, bu64: 1, dv: 1,
  arr: 1, obj: 1, ref: 1, def: 1, hole: 1,
};

/// Error subclasses rebuilt by name.
const _cloneErrors = { Error, TypeError, RangeError, SyntaxError, ReferenceError, EvalError, URIError, AggregateError };

/// Typed array constructors by tag.
const _cloneCtors = {
  i8: Int8Array, u8: Uint8Array, u8c: Uint8ClampedArray, i16: Int16Array, u16: Uint16Array,
  i32: Int32Array, u32: Uint32Array, f32: Float32Array, f64: Float64Array,
  bi64: BigInt64Array, bu64: BigUint64Array,
};

const _cloneFail = (path, what) => { throw new TypeError("Cannot clone " + what + " at " + path); };

/// Extends a clone path: `$.a[2].b`.
const _clonePath = (path, key) => {
  if (typeof key === "number") return path + "[" + key + "]";
  if (typeof key === "string" && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) return path + "." + key;
  return path + "[" + JSON.stringify(key) + "]";
};

/// Whether `k` is a canonical array index below `length`.
const _cloneIndex = (k, length) => {
  if (typeof k !== "string" || k === "" || k.length > 10) return false;
  const n = +k;
  return String(n) === k && n >= 0 && n < length && Math.floor(n) === n;
};

/// Assigns an own property without ever touching a prototype: a hostile "__proto__"
/// key becomes plain data, like JSON.parse makes it.
const _cloneOwn = (o, k, v) => {
  if (k === "__proto__") {
    Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
  } else {
    o[k] = v;
  }
};

/// The short tag for a typed array view, or null.
const _cloneView = (v) => {
  if (v instanceof Int8Array) return "i8";
  if (v instanceof Uint8Array) return "u8";
  if (v instanceof Uint8ClampedArray) return "u8c";
  if (v instanceof Int16Array) return "i16";
  if (v instanceof Uint16Array) return "u16";
  if (v instanceof Int32Array) return "i32";
  if (v instanceof Uint32Array) return "u32";
  if (v instanceof Float32Array) return "f32";
  if (v instanceof Float64Array) return "f64";
  if (v instanceof BigInt64Array) return "bi64";
  if (v instanceof BigUint64Array) return "bu64";
  return null;
};

/// Encodes `value` as a JSON string.
const _encode = (value) => {
  // First pass: count every reachable object, so shared and cyclic values get def/ref nodes.
  const counts = new Map();
  const count = (v) => {
    if (v === null || typeof v !== "object") return;
    const n = counts.get(v);
    if (n !== undefined) {
      counts.set(v, n + 1);
      return;
    }
    counts.set(v, 1);
    if (Array.isArray(v) || Object.prototype.toString.call(v) === "[object Arguments]") {
      for (let i = 0; i < v.length; i++) if (i in v) count(v[i]);
      for (const k of Object.keys(v)) if (!_cloneIndex(k, v.length)) count(v[k]);
    } else if (v instanceof Map) {
      for (const [k, x] of v) {
        count(k);
        count(x);
      }
    } else if (v instanceof Set) {
      for (const x of v) count(x);
    } else if (v instanceof Error) {
      if ("cause" in v) count(v.cause);
      for (const k of Object.keys(v)) if (k !== "cause") count(v[k]);
    } else if (v instanceof Date || v instanceof RegExp || v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
      // Leaves: only bytes, which carry no references.
    } else if (v instanceof Promise || v instanceof WeakMap || v instanceof WeakSet) {
      // Leaves: _encode names and rejects them with a path.
    } else {
      for (const k of Object.keys(v)) count(v[k]);
    }
  };
  count(value);
  const ids = new Map();
  let next = 0;
  const enc = (v, path) => {
    if (v === undefined) return { $: "undef" };
    if (v === null) return null;
    const t = typeof v;
    if (t === "string" || t === "boolean") return v;
    if (t === "number") {
      if (v !== v) return { $: "nan" };
      if (v === Infinity) return { $: "inf" };
      if (v === -Infinity) return { $: "ninf" };
      if (Object.is(v, -0)) return { $: "negzero" };
      return v;
    }
    if (t === "bigint") return { $: "big", v: String(v) };
    if (t === "symbol") _cloneFail(path, "symbol");
    if (t === "function") _cloneFail(path, "function" + (typeof v.name === "string" && v.name !== "" ? " " + v.name : ""));
    if (counts.get(v) > 1) {
      const known = ids.get(v);
      if (known !== undefined) return { $: "ref", id: known };
      const id = next++;
      ids.set(v, id);
      return { $: "def", id, v: encContent(v, path) };
    }
    return encContent(v, path);
  };
  const encContent = (v, path) => {
    if (v instanceof Date) {
      const ms = v.getTime();
      return { $: "date", v: ms !== ms ? null : ms };
    }
    if (v instanceof RegExp) return { $: "re", s: v.source, f: v.flags, l: v.lastIndex };
    if (v instanceof Map) {
      const out = [];
      let i = 0;
      for (const [k, x] of v) {
        const kp = typeof k === "string" ? _clonePath(path, k) : path + "[" + i + "]";
        out.push([enc(k, kp), enc(x, kp)]);
        i++;
      }
      return { $: "map", v: out };
    }
    if (v instanceof Set) {
      const out = [];
      let i = 0;
      for (const x of v) out.push(enc(x, path + "[" + i + "]")), i++;
      return { $: "set", v: out };
    }
    if (v instanceof Error) {
      const n = typeof v.name === "string" ? v.name : "Error";
      const m = v.message === undefined ? "" : typeof v.message === "string" ? v.message : String(v.message);
      const node = { $: "err", n, m };
      if ("cause" in v) node.c = enc(v.cause, _clonePath(path, "cause"));
      // AggregateError's list is not always enumerable, so it travels on its own key.
      const isAgg = v instanceof AggregateError;
      if (isAgg) node.e = enc(v.errors, _clonePath(path, "errors"));
      let p = null;
      for (const k of Object.keys(v)) {
        if (k === "message" || k === "name" || k === "stack" || k === "cause") continue;
        if (k === "errors" && isAgg) continue;
        if (p === null) p = {};
        _cloneOwn(p, k, enc(v[k], _clonePath(path, k)));
      }
      if (p !== null) node.p = p;
      return node;
    }
    if (v instanceof ArrayBuffer) return { $: "ab", v: new Uint8Array(v).toBase64() };
    if (v instanceof DataView) return { $: "dv", v: new Uint8Array(v.buffer, v.byteOffset, v.byteLength).toBase64() };
    const tag = _cloneView(v);
    if (tag !== null) return { $: tag, v: new Uint8Array(v.buffer, v.byteOffset, v.byteLength).toBase64() };
    if (v instanceof Promise) _cloneFail(path, "promise");
    if (v instanceof WeakMap) _cloneFail(path, "WeakMap");
    if (v instanceof WeakSet) _cloneFail(path, "WeakSet");
    if (Array.isArray(v) || Object.prototype.toString.call(v) === "[object Arguments]") {
      const items = [];
      let plain = true;
      for (let i = 0; i < v.length; i++) {
        if (i in v) items.push(enc(v[i], path + "[" + i + "]"));
        else {
          items.push({ $: "hole" });
          plain = false;
        }
      }
      let extra = null;
      for (const k of Object.keys(v)) {
        if (_cloneIndex(k, v.length)) continue;
        if (extra === null) {
          extra = {};
          plain = false;
        }
        _cloneOwn(extra, k, enc(v[k], _clonePath(path, k)));
      }
      if (!plain) {
        const node = { $: "arr", v: items };
        if (extra !== null) node.p = extra;
        return node;
      }
      return items;
    }
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) {
      let name = "";
      try {
        const c = v.constructor;
        if (c && typeof c.name === "string") name = c.name;
      } catch (e) {
        name = "";
      }
      _cloneFail(path, "class " + (name || "instance"));
    }
    const o = {};
    for (const k of Object.keys(v)) _cloneOwn(o, k, enc(v[k], _clonePath(path, k)));
    if (typeof v.$ === "string" && _cloneTags[v.$] === 1) return { $: "obj", v: o };
    if (proto === null) return { $: "obj", v: o, n: 1 };
    return o;
  };
  return JSON.stringify(enc(value, "$"));
};

/// Decodes a string _encode wrote. Forged input never does worse than throw a TypeError,
/// and decoded objects never share a prototype with the input: "__proto__" stays plain data.
const _decode = (text) => {
  let root;
  try {
    root = JSON.parse(text);
  } catch (e) {
    throw new TypeError("Invalid clone data: not JSON");
  }
  const defs = [];
  const bad = (path) => { throw new TypeError("Invalid clone data at " + path); };
  const need = (ok, path) => { if (!ok) bad(path); };
  /// Fresh bytes from a base64 string, in an exactly-sized buffer.
  const bytes = (s, path) => {
    need(typeof s === "string", path);
    const u = Uint8Array.fromBase64(s);
    const b = new ArrayBuffer(u.length);
    const out = new Uint8Array(b);
    out.set(u);
    return out;
  };
  const fillProps = (o, src, path) => {
    for (const k of Object.keys(src)) _cloneOwn(o, k, dec(src[k], _clonePath(path, k)));
  };
  const fillArr = (a, node, path) => {
    need(Array.isArray(node.v), path);
    for (let i = 0; i < node.v.length; i++) {
      const item = node.v[i];
      if (item !== null && typeof item === "object" && !Array.isArray(item) && item.$ === "hole") continue;
      a[i] = dec(item, path + "[" + i + "]");
    }
    // Trailing holes do not extend the length on their own.
    a.length = node.v.length;
    if (node.p !== undefined) {
      need(node.p !== null && typeof node.p === "object" && !Array.isArray(node.p), path);
      fillProps(a, node.p, path);
    }
  };
  const fillMap = (m, node, path) => {
    need(Array.isArray(node.v), path);
    for (let i = 0; i < node.v.length; i++) {
      const e = node.v[i];
      need(Array.isArray(e) && e.length === 2, path);
      m.set(dec(e[0], path + "[" + i + "]"), dec(e[1], path + "[" + i + "]"));
    }
  };
  const fillSet = (s, node, path) => {
    need(Array.isArray(node.v), path);
    for (let i = 0; i < node.v.length; i++) s.add(dec(node.v[i], path + "[" + i + "]"));
  };
  const fillErr = (e, node, path) => {
    if (Object.hasOwn(node, "c")) e.cause = dec(node.c, _clonePath(path, "cause"));
    if (node.p !== undefined) {
      need(node.p !== null && typeof node.p === "object" && !Array.isArray(node.p), path);
      fillProps(e, node.p, path);
    }
  };
  const makeErr = (node, path) => {
    need(typeof node.n === "string", path);
    const m = typeof node.m === "string" ? node.m : "";
    const known = Object.hasOwn(_cloneErrors, node.n) ? _cloneErrors[node.n] : null;
    const e = known === null ? new Error(m) : known === AggregateError ? new AggregateError([], m) : new known(m);
    if (known === null && node.n !== "Error") e.name = node.n;
    return e;
  };
  const decTag = (node, tag, path) => {
    switch (tag) {
      case "undef": return undefined;
      case "nan": return NaN;
      case "inf": return Infinity;
      case "ninf": return -Infinity;
      case "negzero": return -0;
      case "hole": bad(path);
      case "big":
        need(typeof node.v === "string" && /^-?[0-9]+$/.test(node.v), path);
        return BigInt(node.v);
      case "date":
        if (node.v === null) return new Date(NaN);
        need(typeof node.v === "number", path);
        return new Date(node.v);
      case "re":
        need(typeof node.s === "string" && typeof node.f === "string" &&
          typeof node.l === "number" && node.l >= 0 && Math.floor(node.l) === node.l, path);
        // A bad pattern or flag throws here, which is still only a throw.
        const r = new RegExp(node.s, node.f);
        r.lastIndex = node.l;
        return r;
      case "ab": return bytes(node.v, path).buffer;
      case "dv": return new DataView(bytes(node.v, path).buffer);
      case "map": {
        const m = new Map();
        fillMap(m, node, path);
        return m;
      }
      case "set": {
        const s = new Set();
        fillSet(s, node, path);
        return s;
      }
      case "err": {
        const e = makeErr(node, path);
        if (e instanceof AggregateError && node.e !== undefined) {
          e.errors = dec(node.e, _clonePath(path, "errors"));
        }
        fillErr(e, node, path);
        return e;
      }
      case "arr": {
        const a = [];
        fillArr(a, node, path);
        return a;
      }
      case "obj": {
        need(node.v !== null && typeof node.v === "object" && !Array.isArray(node.v), path);
        const o = node.n ? Object.create(null) : {};
        fillProps(o, node.v, path);
        return o;
      }
      case "ref": {
        const id = node.id;
        need(typeof id === "number" && id >= 0 && Math.floor(id) === id && id < defs.length && id in defs, path);
        return defs[id];
      }
      case "def": {
        const id = node.id;
        need(typeof id === "number" && id >= 0 && Math.floor(id) === id && !(id in defs), path);
        need(node.v !== null && typeof node.v === "object", path);
        return decDef(node.v, id, path);
      }
      default: {
        // A typed array tag: an unknown constructor name is plain data elsewhere, but here
        // the "$" already committed to a tag, so it is malformed.
        need(Object.hasOwn(_cloneCtors, tag), path);
        return new (_cloneCtors[tag])(bytes(node.v, path).buffer);
      }
    }
  };
  // Decodes a def body, registering a placeholder first so cycles come back as cycles.
  const decDef = (content, id, path) => {
    let tag = null;
    if (!Array.isArray(content) && content !== null && typeof content === "object" &&
      Object.hasOwn(content, "$") && typeof content.$ === "string" && _cloneTags[content.$] === 1) {
      tag = content.$;
    }
    if (tag === null) {
      if (Array.isArray(content)) {
        const a = [];
        defs[id] = a;
        for (let i = 0; i < content.length; i++) a.push(dec(content[i], path + "[" + i + "]"));
        return a;
      }
      const o = {};
      defs[id] = o;
      fillProps(o, content, path);
      return o;
    }
    if (tag === "arr") {
      const a = [];
      defs[id] = a;
      fillArr(a, content, path);
      return a;
    }
    if (tag === "obj") {
      need(content.v !== null && typeof content.v === "object" && !Array.isArray(content.v), path);
      const o = content.n ? Object.create(null) : {};
      defs[id] = o;
      fillProps(o, content.v, path);
      return o;
    }
    if (tag === "map") {
      const m = new Map();
      defs[id] = m;
      fillMap(m, content, path);
      return m;
    }
    if (tag === "set") {
      const s = new Set();
      defs[id] = s;
      fillSet(s, content, path);
      return s;
    }
    if (tag === "err") {
      const e = makeErr(content, path);
      defs[id] = e;
      if (e instanceof AggregateError && content.e !== undefined) {
        e.errors = dec(content.e, _clonePath(path, "errors"));
      }
      fillErr(e, content, path);
      return e;
    }
    const r = decTag(content, tag, path);
    defs[id] = r;
    return r;
  };
  const dec = (node, path) => {
    if (node === null || typeof node !== "object") {
      if (node === null || typeof node === "string" || typeof node === "boolean" || typeof node === "number") return node;
      bad(path);
    }
    if (Array.isArray(node)) {
      const out = [];
      for (let i = 0; i < node.length; i++) out.push(dec(node[i], path + "[" + i + "]"));
      return out;
    }
    if (Object.hasOwn(node, "$") && typeof node.$ === "string" && _cloneTags[node.$] === 1) {
      return decTag(node, node.$, path);
    }
    const out = {};
    fillProps(out, node, path);
    return out;
  };
  return dec(root, "$");
};
