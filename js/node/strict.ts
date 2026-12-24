// `node:assert/strict`, after Node's own: the strict spelling, where even `equal` is `===`.
import {
  AssertionError, Assert, deepStrictEqual, doesNotMatch, doesNotReject, doesNotThrow, fail, ifError,
  match, notDeepStrictEqual, notStrictEqual, ok, partialDeepStrictEqual, rejects, strictEqual, throws,
} from "node:assert";

const strictEqualAsEqual = (actual: unknown, expected: unknown, message?: unknown): void => {
  strictEqual(actual, expected, message);
};
const notStrictEqualAsNotEqual = (actual: unknown, expected: unknown, message?: unknown): void => {
  notStrictEqual(actual, expected, message);
};
const deepStrictEqualAsDeepEqual = (actual: unknown, expected: unknown, message?: unknown): void => {
  deepStrictEqual(actual, expected, message);
};
const notDeepStrictEqualAsNotDeepEqual = (actual: unknown, expected: unknown, message?: unknown): void => {
  notDeepStrictEqual(actual, expected, message);
};

const _namespace = {
  AssertionError, Assert, deepEqual: deepStrictEqualAsDeepEqual, deepStrictEqual, doesNotMatch, doesNotReject,
  doesNotThrow, equal: strictEqualAsEqual, fail, ifError, match, notDeepEqual: notDeepStrictEqualAsNotDeepEqual,
  notDeepStrictEqual, notEqual: notStrictEqualAsNotEqual, notStrictEqual, ok, partialDeepStrictEqual,
  rejects, strictEqual, throws,
};
(_namespace as Record<string, unknown>).strict = _namespace;
export const strict = _namespace;

export {
  AssertionError, Assert, deepStrictEqual, doesNotMatch, doesNotReject, doesNotThrow, fail, ifError,
  match, notDeepStrictEqual, notStrictEqual, ok, partialDeepStrictEqual, rejects, strictEqual, throws,
};
export const deepEqual = deepStrictEqualAsDeepEqual;
export const equal = strictEqualAsEqual;
export const notDeepEqual = notDeepStrictEqualAsNotDeepEqual;
export const notEqual = notStrictEqualAsNotEqual;

const _default = (..._args: unknown[]): void => {};
Object.defineProperty(_default, "name", { value: "strict" });
Object.assign(_default, _namespace);
export default _default;
