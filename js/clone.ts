// Structured clone for RPC arguments, results and stored values, as JSON text. Plain data is its
// own encoding, so what is on disk stays readable. An object with a "$" key is a node that stands
// for something JSON cannot say; plain data with such a key is wrapped in one itself.

const _viewClasses: Record<string, new (buffer: ArrayBuffer) => ArrayBufferView> = {
  Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array,
  Float32Array, Float64Array, BigInt64Array, BigUint64Array, DataView,
};
const _errorClasses: Record<string, (message?: string) => Error> = {
  Error, TypeError, RangeError, SyntaxError, ReferenceError, EvalError, URIError,
  AggregateError: function (message?: string): Error { return new AggregateError([], message); },
};

const _classOf = (v: object): string => Object.prototype.toString.call(v).slice(8, -1);
// What an error carries besides its name, message and stack.
const _errorDetails = (e: Error): string[] => {
  const keys = Object.keys(e).filter((k) => k !== "name" && k !== "message" && k !== "stack");
  for (const k of ["cause", "errors"]) if ((e as unknown as Record<string, unknown>)[k] !== undefined && !keys.includes(k)) keys.push(k);
  return keys;
};
const _isPlain = (v: object): boolean => { const p = Object.getPrototypeOf(v); return p === Object.prototype || p === null; };

const _encode = (value: unknown): string => {
  if (typeof value === "string") return JSON.stringify(value);
  // Whether an object is referred to more than once. Those get a number for the others to name.
  const shared = new Map<object, boolean>();
  const visit = (v: unknown): void => {
    if (v === null || typeof v !== "object") return;
    if (shared.has(v)) { shared.set(v, true); return; }
    shared.set(v, false);
    if (Array.isArray(v) || v instanceof Set) for (const x of v) visit(x);
    else if (v instanceof Map) for (const [k, x] of v) { visit(k); visit(x); }
    else if (v instanceof Error && !(v instanceof DOMException)) for (const k of _errorDetails(v)) visit((v as unknown as Record<string, unknown>)[k]);
    else if (_isPlain(v)) for (const k of Object.keys(v)) visit((v as unknown as Record<string, unknown>)[k]);
  };
  visit(value);

  const numbers = new Map<object, number>();
  // Where the walk is, for the message of a value that cannot be cloned.
  const path: (string | number)[] = [];
  const refuse = (what: string): never => {
    const at = path.map((k) => typeof k === "number" ? "[" + k + "]" : "." + k).join("");
    throw new TypeError("Cannot clone " + what + " at $" + at);
  };
  const child = (v: unknown, key: string | number): unknown => { path.push(key); const node = encode(v); path.pop(); return node; };
  const encode = (v: unknown): unknown => {
    if (v === null || typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "number") return Number.isFinite(v) && !Object.is(v, -0) ? v : { $: "number", v: Object.is(v, -0) ? "-0" : String(v) };
    if (v === undefined) return { $: "undefined" };
    if (typeof v === "bigint") return { $: "bigint", v: String(v) };
    if (typeof v !== "object") return refuse("a " + typeof v);
    if (!shared.get(v)) return content(v);
    if (numbers.has(v)) return { $: "ref", id: numbers.get(v) };
    const id = numbers.size;
    numbers.set(v, id);
    return { $: "def", id, v: content(v) };
  };
  const content = (v: object): unknown => {
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      for (let i = 0; i < v.length; i++) out.push(i in v ? child(v[i], i) : { $: "hole" });
      return out;
    }
    if (v instanceof Date) return { $: "Date", v: v.getTime() };
    if (v instanceof RegExp) return { $: "RegExp", v: [v.source, v.flags] };
    if (v instanceof Map) return { $: "Map", v: [...v].map(([k, x], i) => [child(k, i), child(x, i)]) };
    if (v instanceof Set) return { $: "Set", v: [...v].map(child) };
    if (v instanceof ArrayBuffer) return { $: "ArrayBuffer", v: new Uint8Array(v).toBase64() };
    if (ArrayBuffer.isView(v)) return { $: _classOf(v), v: _view(v).toBase64() };
    if (v instanceof DOMException) return { $: "DOMException", v: [v.name, v.message] };
    if (v instanceof Error) return { $: "Error", v: [String(v.name), String(v.message), entries(v, _errorDetails(v))] };
    if (!_isPlain(v)) return refuse("a " + (((v as { constructor?: unknown }).constructor as { name?: unknown } | undefined)?.name || _classOf(v)));
    const out = entries(v, Object.keys(v));
    return Object.hasOwn(v, "$") ? { $: "object", v: out } : out;
  };
  // fromEntries keeps a "__proto__" key as data.
  const entries = (v: object, keys: string[]): Record<string, unknown> => Object.fromEntries(keys.map((k) => [k, child((v as Record<string, unknown>)[k], k)]));
  return JSON.stringify(encode(value));
};

// `text` may be anything a program wrote where only the runtime should: it can make this throw,
// or give the program a strange value of its own.
const _decode = (text: string): unknown => {
  const defs = new Map<unknown, unknown>();
  const bytes = (v: string): ArrayBuffer => Uint8Array.fromBase64(v).slice().buffer;
  // `keep` runs as soon as the value exists, before what it contains: it may contain itself.
  const decode = (node: unknown, keep: (made: unknown) => void = () => {}): unknown => {
    if (node === null || typeof node !== "object") return node;
    if (Array.isArray(node)) {
      const out: unknown[] = [];
      keep(out);
      node.forEach((x, i) => { if ((x as { $?: unknown } | null | undefined)?.$ !== "hole") out[i] = decode(x); });
      out.length = node.length;
      return out;
    }
    if (!Object.hasOwn(node, "$")) return plain(node, keep);
    const { $: kind, v } = node as { $?: unknown; v?: unknown };
    if (kind === "object") return plain(v as Record<string, unknown>, keep);
    if (kind === "def") return decode(v, (made) => { defs.set((node as { id?: unknown }).id, made); });
    if (kind === "ref" && defs.has((node as { id?: unknown }).id)) return defs.get((node as { id?: unknown }).id);
    if (kind === "undefined") return undefined;
    if (kind === "number") return Number(v);
    if (kind === "bigint") return BigInt(v as string);
    const made = kind === "Date" ? new Date(v as number ?? NaN)
      : kind === "RegExp" ? new RegExp((v as [string, string])[0], (v as [string, string])[1])
      : kind === "Map" ? new Map<unknown, unknown>()
      : kind === "Set" ? new Set<unknown>()
      : kind === "ArrayBuffer" ? bytes(v as string)
      : kind === "DOMException" ? new DOMException((v as [string, string])[1], (v as [string, string])[0])
      : kind === "Error" ? _makeError((v as [string, string])[0], (v as [string, string])[1])
      : Object.hasOwn(_viewClasses, kind as string) ? new _viewClasses[kind as string](bytes(v as string)) : undefined;
    if (made === undefined) throw new TypeError("Malformed structured clone data");
    keep(made);
    if (kind === "Map") for (const [k, x] of v as [unknown, unknown][]) (made as Map<unknown, unknown>).set(decode(k), decode(x));
    if (kind === "Set") for (const x of v as unknown[]) (made as Set<unknown>).add(decode(x));
    if (kind === "Error") fill(made as unknown as Record<string, unknown>, (v as unknown[])[2] as Record<string, unknown>);
    return made;
  };
  const plain = (node: object, keep: (made: unknown) => void): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    keep(out);
    return fill(out, node as Record<string, unknown>);
  };
  const fill = (out: Record<string, unknown>, node: object): Record<string, unknown> => {
    for (const k of Object.keys(node)) {
      const value = decode((node as Record<string, unknown>)[k]);
      if (k === "__proto__") Object.defineProperty(out, k, { value, enumerable: true, writable: true, configurable: true });
      else out[k] = value;
    }
    return out;
  };
  return decode(JSON.parse(text));
};

const _makeError = (name: string, message?: string): Error => {
  const error = Object.hasOwn(_errorClasses, name) ? _errorClasses[name](message) : new Error(message);
  if (error.name !== name) error.name = name;
  return error;
};
