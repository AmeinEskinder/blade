// `node:assert`, after workerd's own: like Node's, except the loose legacy comparisons are
// strict, because that is what workerd does. Messages match Node's where they are stable;
// the code is always `ERR_ASSERTION`.
import { AssertionError, failWith } from "node:internal/assert";
import { deepEqual as _deepEqual, partialEqual } from "node:internal/equal";
import { inspect } from "node:util";
import { invalidArgType, AnyFn, Thunk } from "node:internal/errors";

export { AssertionError };

const _msgOf = (message: unknown): string | undefined => typeof message === "string" ? message : undefined;

export const ok = (value: unknown, message?: unknown): void => {
  if (!value) {
    if (message === undefined) {
      throw new AssertionError({
        actual: value, expected: true, operator: "==", message: "No value argument passed to `assert.ok()`",
      });
    }
    failWith(value, true, "==", ok, message);
  }
};

export const fail = (message?: unknown): never => {
  throw new AssertionError({ message: _msgOf(message) ?? "Failed", operator: "fail" });
};

export const equal = (actual: unknown, expected: unknown, message?: unknown): void => {
  if (!Object.is(actual, expected)) failWith(actual, expected, "strictEqual", equal, message);
};

export const notEqual = (actual: unknown, expected: unknown, message?: unknown): void => {
  if (Object.is(actual, expected)) failWith(actual, expected, "notStrictEqual", notEqual, message);
};

export const strictEqual = (actual: unknown, expected: unknown, message?: unknown): void => {
  if (!Object.is(actual, expected)) failWith(actual, expected, "strictEqual", strictEqual, message);
};

export const notStrictEqual = (actual: unknown, expected: unknown, message?: unknown): void => {
  if (Object.is(actual, expected)) failWith(actual, expected, "notStrictEqual", notStrictEqual, message);
};

export const deepEqual = (actual: unknown, expected: unknown, message?: unknown): void => {
  if (!_deepEqual(actual, expected, false)) failWith(actual, expected, "deepStrictEqual", deepEqual, message);
};

export const notDeepEqual = (actual: unknown, expected: unknown, message?: unknown): void => {
  if (_deepEqual(actual, expected, false)) failWith(actual, expected, "notDeepStrictEqual", notDeepEqual, message);
};

export const deepStrictEqual = (actual: unknown, expected: unknown, message?: unknown): void => {
  if (!_deepEqual(actual, expected, false)) failWith(actual, expected, "deepStrictEqual", deepStrictEqual, message);
};

export const notDeepStrictEqual = (actual: unknown, expected: unknown, message?: unknown): void => {
  if (_deepEqual(actual, expected, false)) failWith(actual, expected, "notDeepStrictEqual", notDeepStrictEqual, message);
};

export const partialDeepStrictEqual = (actual: unknown, expected: unknown, message?: unknown): void => {
  if (!partialEqual(actual, expected)) {
    throw new AssertionError({
      actual, expected, operator: "partialDeepStrictEqual",
      message: _msgOf(message) ?? "Expected values to be partially deep-equal:\n\n" + inspect(actual) + "\n\nshould contain:\n\n" + inspect(expected) + "\n",
    });
  }
};

export const ifError = (value: unknown): void => {
  if (value !== null && value !== undefined) {
    if (value instanceof Error) throw value;
    throw new AssertionError({
      actual: value, expected: null, operator: "ifError",
      message: typeof value === "string" ? value : "ifError got unwanted exception: " + inspect(value),
    });
  }
};

const _matchValue = (value: unknown, expected: RegExp | ((v: unknown) => boolean) | object | string, operator: string, fn: unknown): void => {
  if (expected instanceof RegExp) {
    if (typeof value !== "string" || !expected.test(value)) {
      throw new AssertionError({
        actual: value, expected, operator,
        message: "The input did not match the regular expression " + String(expected) + ". Input:\n\n" + inspect(value) + "\n",
      });
    }
    return;
  }
  if (typeof expected === "function") {
    let matched = false;
    try { matched = (expected as unknown as AnyFn)(value) === true; } catch { matched = false; }
    if (!matched) failWith(value, expected, operator, fn, undefined);
    return;
  }
  if (value !== null && typeof value === "object" && typeof expected === "object") {
    try {
      deepStrictEqual(value, expected);
      return;
    } catch { /* falls through to fail below */ }
  }
  if (!Object.is(value, expected)) failWith(value, expected, operator, fn, undefined);
};

export const match = (value: unknown, expected: unknown, message?: unknown): void => {
  if (!(expected instanceof RegExp)) throw invalidArgType("expected", "an instance of RegExp", expected);
  if (typeof value !== "string" || !expected.test(value)) {
    throw new AssertionError({
      actual: value, expected, operator: "match",
      message: _msgOf(message) ?? "The input did not match the regular expression " + String(expected) + ". Input:\n\n" + inspect(value) + "\n",
    });
  }
};

export const doesNotMatch = (value: unknown, expected: unknown, message?: unknown): void => {
  if (!(expected instanceof RegExp)) throw invalidArgType("expected", "an instance of RegExp", expected);
  if (typeof value === "string" && expected.test(value)) {
    throw new AssertionError({
      actual: value, expected, operator: "doesNotMatch",
      message: _msgOf(message) ?? "The input was expected to not match the regular expression " + String(expected) + ". Input:\n\n" + inspect(value) + "\n",
    });
  }
};

interface ThrowsValidation {
  message?: unknown;
  name?: unknown;
  code?: unknown;
  actual?: unknown;
  expected?: unknown;
  operator?: unknown;
}

const _validateError = (error: unknown, expected: RegExp | (new (...args: never[]) => Error) | ((e: unknown) => boolean) | ThrowsValidation, operator: string, fn: unknown): void => {
  if (expected instanceof RegExp) {
    if (!(error instanceof Error) || !expected.test((error as Error).message)) {
      failWith(error, expected, operator, fn, undefined);
    }
    return;
  }
  if (typeof expected === "function" && (expected as { prototype?: unknown }).prototype instanceof Error) {
    if (!(error instanceof (expected as new (...args: never[]) => Error))) failWith(error, expected, operator, fn, undefined);
    return;
  }
  if (typeof expected === "function") {
    let matched = false;
    try { matched = (expected as unknown as AnyFn)(error) === true; } catch { matched = false; }
    if (!matched) failWith(error, expected, operator, fn, undefined);
    return;
  }
  if (expected !== null && typeof expected === "object") {
    const want = expected as ThrowsValidation;
    for (const key of ["name", "code", "actual", "expected", "operator", "message"] as const) {
      if (want[key] !== undefined) _matchValue((error as Record<string, unknown>)[key], want[key] as RegExp | ((v: unknown) => boolean) | object | string, operator, fn);
    }
    return;
  }
  throw invalidArgType("expected", "a constructor, RegExp, function, or object", expected);
};

const _runThrows = (
  fn: unknown, expected: unknown, operator: string, caller: unknown, async: boolean, message?: unknown,
): Promise<unknown> | unknown => {
  if (typeof fn !== "function" && (fn === null || typeof fn !== "object" || typeof (fn as Promise<unknown>).then !== "function")) {
    throw invalidArgType("fn", "of type function", fn);
  }
  const run = (typeof fn === "function" ? fn : () => fn) as unknown as Thunk;
  const text = typeof message === "string" ? message : undefined;
  const check = (thrown: boolean, error: unknown): unknown => {
    if (!thrown) {
      throw new AssertionError({
        actual: undefined, expected, operator,
        message: text ?? "Missing expected " + (async ? "rejection" : "exception") + ".",
      });
    }
    if (expected !== undefined) _validateError(error, expected as RegExp | ((e: unknown) => boolean) | ThrowsValidation, operator, caller);
    return undefined;
  };
  if (!async) {
    let thrown = false;
    let error: unknown;
    try { run(); } catch (e) { thrown = true; error = e; }
    return check(thrown, error);
  }
  return Promise.resolve(run()).then(
    () => check(false, undefined),
    (error: unknown) => check(true, error),
  );
};

export const throws = (fn: unknown, expected?: unknown, message?: unknown): void => {
  if (typeof expected === "string") {
    _runThrows(fn, undefined, "throws", throws, false, expected);
    return;
  }
  if (expected !== undefined && (expected === null || (typeof expected !== "object" && typeof expected !== "function"))) {
    throw invalidArgType("expected", "a constructor, RegExp, function, or object", expected);
  }
  _runThrows(fn, expected, "throws", throws, false, message);
};

export const doesNotThrow = (fn: unknown, ...args: unknown[]): void => {
  if (typeof fn !== "function") throw invalidArgType("fn", "of type function", fn);
  if (args.length > 0 && typeof args[0] !== "string") throw invalidArgType("expected", "a string message", args[0]);
  try {
    (fn as unknown as Thunk)();
  } catch (error) {
    throw new AssertionError({
      actual: error, expected: undefined, operator: "doesNotThrow",
      message: typeof args[0] === "string" ? args[0] : "Got unwanted exception:\n" + inspect(error) + "\n",
    });
  }
};

export const rejects = (fn: unknown, expected?: unknown, message?: unknown): Promise<void> => {
  if (typeof expected === "string") return _runThrows(fn, undefined, "rejects", rejects, true, expected) as Promise<void>;
  return _runThrows(fn, expected, "rejects", rejects, true, message) as Promise<void>;
};

export const doesNotReject = (fn: unknown, ...args: unknown[]): Promise<void> => {
  if (typeof fn !== "function") throw invalidArgType("fn", "of type function", fn);
  if (args.length > 0 && typeof args[0] !== "string") throw invalidArgType("expected", "a string message", args[0]);
  return Promise.resolve((fn as unknown as Thunk)()).then(
    () => undefined,
    (error: unknown) => {
      throw new AssertionError({
        actual: error, expected: undefined, operator: "doesNotReject",
        message: typeof args[0] === "string" ? args[0] : "Got unwanted rejection:\n" + inspect(error) + "\n",
      });
    },
  );
};

export class Assert {
  constructor() { /* the strict assertion class behind `assert.strict` */ }
  strictEqual = strictEqual;
  notStrictEqual = notStrictEqual;
}

const _strict = {
  AssertionError, Assert, deepEqual: deepStrictEqual, deepStrictEqual, doesNotMatch, doesNotReject, doesNotThrow,
  equal: strictEqual, fail, ifError, match, notDeepEqual: notDeepStrictEqual, notDeepStrictEqual,
  notEqual: notStrictEqual, notStrictEqual, ok, partialDeepStrictEqual, rejects, strictEqual, throws,
};
(_strict as Record<string, unknown>).strict = _strict;
export const strict = _strict;

const _namespace = {
  AssertionError, Assert, deepEqual, deepStrictEqual, doesNotMatch, doesNotReject, doesNotThrow,
  equal, fail, ifError, match, notDeepEqual, notDeepStrictEqual, notEqual, notStrictEqual,
  ok, partialDeepStrictEqual, rejects, strict, strictEqual, throws,
};

Object.assign(ok, _namespace);
export default ok;
