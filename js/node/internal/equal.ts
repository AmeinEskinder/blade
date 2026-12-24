// The structural comparison behind `deepStrictEqual` and `partialDeepStrictEqual`.
// A leaf on purpose: `node:util` needs it, and `node:internal/assert` builds messages with
// `node:util`'s inspect, so the comparison itself cannot live there without a module cycle.
const _isPrimitive = (v: unknown): boolean => v === null || (typeof v !== "object" && typeof v !== "function");

/// SameValue for primitives: `-0` and `+0` differ, `NaN` equals itself.
const _sameValue = (a: unknown, b: unknown): boolean => Object.is(a, b);

const _viewBytes = (v: ArrayBufferView): Uint8Array => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

/// The structural comparison behind `deepStrictEqual`: `loose` is the legacy `deepEqual`.
export const deepEqual = (actual: unknown, expected: unknown, loose: boolean): boolean => {
  const seen: Array<[unknown, unknown]> = [];
  return _equal(actual, expected, loose, seen);
};

const _equal = (a: unknown, expected: unknown, loose: boolean, seen: Array<[unknown, unknown]>): boolean => {
  if (_sameValue(a, expected)) return true;
  if (_isPrimitive(a) || _isPrimitive(expected)) {
    // Legacy `deepEqual` compares primitives with `==`, but keeps `-0` apart from `+0`.
    if (loose && typeof a === typeof expected) return (a as number) == (expected as number);
    if (loose && (typeof a === "number" || typeof a === "string" || typeof expected === "number" || typeof expected === "string")) {
      return a == expected;
    }
    return false;
  }
  for (const [x, y] of seen) if (x === a && y === expected) return true;
  seen.push([a, expected]);
  const ctor = (a as object).constructor;
  if (!loose && ctor !== (expected as object).constructor) return false;
  if (a instanceof Date || expected instanceof Date) {
    return a instanceof Date && expected instanceof Date && _sameValue(a.getTime(), (expected as Date).getTime());
  }
  if (a instanceof RegExp || expected instanceof RegExp) {
    return a instanceof RegExp && expected instanceof RegExp && a.source === (expected as RegExp).source && a.flags === (expected as RegExp).flags;
  }
  if (a instanceof Error || expected instanceof Error) {
    if (!(a instanceof Error) || !(expected instanceof Error)) return false;
    if (a.name !== (expected as Error).name || a.message !== (expected as Error).message) return false;
    return _equalProps(a, expected as Error, loose, seen, ["stack"]);
  }
  if (typeof a === "bigint" || typeof expected === "bigint") return false;
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(expected)) {
    if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(expected)) return false;
    if (a.constructor !== (expected as object).constructor) return false;
    const x = _viewBytes(a as ArrayBufferView);
    const y = _viewBytes(expected as ArrayBufferView);
    if (x.length !== y.length) return false;
    return x.every((byte, i) => byte === y[i]);
  }
  if (a instanceof ArrayBuffer || expected instanceof ArrayBuffer) {
    if (!(a instanceof ArrayBuffer) || !(expected instanceof ArrayBuffer) || a.byteLength !== (expected as ArrayBuffer).byteLength) return false;
    const x = new Uint8Array(a);
    const y = new Uint8Array(expected as ArrayBuffer);
    return x.every((byte, i) => byte === y[i]);
  }
  if (a instanceof Map || expected instanceof Map) {
    if (!(a instanceof Map) || !(expected instanceof Map) || a.size !== (expected as Map<unknown, unknown>).size) return false;
    return _equalMaps(a as Map<unknown, unknown>, expected as Map<unknown, unknown>, loose, seen);
  }
  if (a instanceof Set || expected instanceof Set) {
    if (!(a instanceof Set) || !(expected instanceof Set) || a.size !== (expected as Set<unknown>).size) return false;
    const rest: unknown[] = [...(expected as Set<unknown>)];
    outer: for (const item of a as Set<unknown>) {
      for (let i = 0; i < rest.length; i++) {
        if (_equal(item, rest[i], loose, seen)) { rest.splice(i, 1); continue outer; }
      }
      return false;
    }
    return true;
  }
  if (Array.isArray(a) || Array.isArray(expected)) {
    if (!Array.isArray(a) || !Array.isArray(expected) || a.length !== expected.length) return false;
    return _equalProps(a, expected, loose, seen, []);
  }
  if (a !== null && expected !== null && typeof a === "object" && typeof expected === "object" && a.constructor === Object && expected.constructor === Object) {
    return _equalProps(a, expected, loose, seen, ["__proto__"]);
  }
  return _equalProps(a as object, expected as object, loose, seen, ["__proto__"]);
};

const _keysOf = (v: object): Array<string | symbol> => [...Object.keys(v), ...Object.getOwnPropertySymbols(v).filter((s) => Object.getOwnPropertyDescriptor(v, s)?.enumerable)];

const _equalProps = (a: object, expected: object, loose: boolean, seen: Array<[unknown, unknown]>, skip: string[]): boolean => {
  const aKeys = _keysOf(a).filter((k) => typeof k === "symbol" || !skip.includes(k));
  const eKeys = _keysOf(expected).filter((k) => typeof k === "symbol" || !skip.includes(k));
  if (aKeys.length !== eKeys.length) return false;
  for (const key of aKeys) {
    if (!eKeys.includes(key)) return false;
    if (!_equal((a as Record<string | symbol, unknown>)[key], (expected as Record<string | symbol, unknown>)[key], loose, seen)) return false;
  }
  return true;
};

const _equalMaps = (a: Map<unknown, unknown>, expected: Map<unknown, unknown>, loose: boolean, seen: Array<[unknown, unknown]>): boolean => {
  const rest: Array<[unknown, unknown]> = [...expected];
  outer: for (const [key, value] of a) {
    for (let i = 0; i < rest.length; i++) {
      if (_equal(key, rest[i][0], loose, seen) && _equal(value, rest[i][1], loose, seen)) { rest.splice(i, 1); continue outer; }
    }
    return false;
  }
  return true;
};

/// Whether `actual` holds at least the shape of `expected`, for `partialDeepStrictEqual`.
export const partialEqual = (actual: unknown, expected: unknown): boolean => {
  const seen: Array<[unknown, unknown]> = [];
  return _partial(actual, expected, seen);
};

const _partial = (a: unknown, expected: unknown, seen: Array<[unknown, unknown]>): boolean => {
  if (_sameValue(a, expected)) return true;
  if (_isPrimitive(a) || _isPrimitive(expected)) return false;
  for (const [x, y] of seen) if (x === a && y === expected) return true;
  seen.push([a, expected]);
  if ((a as object).constructor !== (expected as object).constructor) return false;
  if (a instanceof Date || expected instanceof Date) {
    return a instanceof Date && expected instanceof Date && _sameValue(a.getTime(), (expected as Date).getTime());
  }
  if (a instanceof RegExp || expected instanceof RegExp) {
    return a instanceof RegExp && expected instanceof RegExp && a.source === (expected as RegExp).source && a.flags === (expected as RegExp).flags;
  }
  if (a instanceof Error || expected instanceof Error) {
    if (!(a instanceof Error) || !(expected instanceof Error)) return false;
    if (a.name !== (expected as Error).name || a.message !== (expected as Error).message) return false;
    return _partialProps(a, expected as Error, seen);
  }
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(expected) || a instanceof ArrayBuffer || expected instanceof ArrayBuffer) {
    return _equal(a, expected, false, []);
  }
  if (a instanceof Map || expected instanceof Map) {
    if (!(a instanceof Map) || !(expected instanceof Map)) return false;
    const got = a as Map<unknown, unknown>;
    const want = expected as Map<unknown, unknown>;
    outer: for (const [key, value] of want) {
      for (const [gotKey, gotValue] of got) {
        if (_equal(key, gotKey, false, seen) && _partial(gotValue, value, seen)) continue outer;
      }
      return false;
    }
    return true;
  }
  if (a instanceof Set || expected instanceof Set) {
    if (!(a instanceof Set) || !(expected instanceof Set)) return false;
    const got: unknown[] = [...(a as Set<unknown>)];
    outer: for (const item of expected as Set<unknown>) {
      for (let i = 0; i < got.length; i++) {
        if (_partial(got[i], item, seen)) { got.splice(i, 1); continue outer; }
      }
      return false;
    }
    return true;
  }
  if (Array.isArray(a) || Array.isArray(expected)) {
    if (!Array.isArray(a) || !Array.isArray(expected) || a.length < expected.length) return false;
    for (let i = 0; i < expected.length; i++) if (!_partial(a[i], expected[i], seen)) return false;
    return true;
  }
  return _partialProps(a as object, expected as object, seen);
};

const _partialProps = (a: object, expected: object, seen: Array<[unknown, unknown]>): boolean => {
  const aProps = a as Record<string | symbol, unknown>;
  const eProps = expected as Record<string | symbol, unknown>;
  for (const key of _keysOf(expected)) {
    if (!(typeof key === "symbol" ? Object.getOwnPropertySymbols(a).includes(key) : Object.hasOwn(a, key))) return false;
    if (!_partial(aProps[key], eProps[key], seen)) return false;
  }
  return true;
};
