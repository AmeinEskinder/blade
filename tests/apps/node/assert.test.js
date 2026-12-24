// Checks for `node:assert`: messages, codes, operators and the strict spelling.
import assert, { AssertionError, deepEqual, deepStrictEqual, notDeepStrictEqual, strictEqual, notStrictEqual, equal, notEqual, ok, fail, ifError, match, doesNotMatch, throws, doesNotThrow, rejects, doesNotReject, strict, partialDeepStrictEqual } from "node:assert";
import strictOnly from "node:assert/strict";
import { assert as check, eq, same, throwsCode } from "./helpers.js";

export const checks = [
  ["strictEqual message", () => {
    try {
      strictEqual(1, 2);
      throw new Error("did not throw");
    } catch (e) {
      check(e instanceof AssertionError);
      eq(e.code, "ERR_ASSERTION");
      eq(e.actual, 1);
      eq(e.expected, 2);
      eq(e.operator, "strictEqual");
      assert(e.message.includes("strictly equal"));
    }
    strictEqual(NaN, NaN);
    strictEqual(-0, -0);
  }],
  ["notStrictEqual and equal", () => {
    notStrictEqual(1, 2);
    equal(1, 1);
    notEqual(1, "2");
    check(throwsCode(() => strictEqual(1, "1"), "ERR_ASSERTION"));
  }],
  ["ok, fail, ifError", async () => {
    await throwsCode(() => ok(), "ERR_ASSERTION");
    try { ok(); } catch (e) { eq(e.message, "No value argument passed to `assert.ok()`"); }
    await throwsCode(() => fail("custom"), "ERR_ASSERTION", "custom");
    ifError(null);
    ifError(undefined);
    await throwsCode(() => ifError(0), "ERR_ASSERTION", "ifError got unwanted exception: 0");
    await throws(() => ifError(new Error("x")), Error, "x");
  }],
  ["deepStrictEqual", () => {
    deepStrictEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] });
    check(throwsCode(() => deepStrictEqual({ a: 1 }, { a: 2 }), "ERR_ASSERTION", "deep-equal"));
    check(throwsCode(() => deepStrictEqual(-0, +0), "ERR_ASSERTION"));
    check(throwsCode(() => deepStrictEqual(new Map([["a", 1]]), new Map([["a", 2]])), "ERR_ASSERTION"));
    deepEqual({ a: 1 }, { a: 1 });
    check(throwsCode(() => deepEqual({ a: 1 }, { a: 2 }), "ERR_ASSERTION", "deep-equal"));
    check(throwsCode(() => notDeepStrictEqual({ a: 1 }, { a: 1 }), "ERR_ASSERTION"));
    partialDeepStrictEqual({ a: 1, b: 2 }, { a: 1 });
    check(throwsCode(() => partialDeepStrictEqual({ a: 1 }, { a: 1, b: 2 }), "ERR_ASSERTION"));
  }],
  ["throws forms", async () => {
    throws(() => { throw new Error("x"); }, { message: "x" });
    throws(() => { throw new Error("abc"); }, /b/);
    throws(() => { throw new TypeError("t"); }, TypeError);
    throws(() => { throw new Error("x"); }, (e) => e.message === "x");
    throws(() => { throw new Error("x"); }, "seen as message");
    await throwsCode(() => throws(() => {}, /x/), "ERR_ASSERTION", "Missing expected exception");
    doesNotThrow(() => 1);
    await throwsCode(() => doesNotThrow(() => { throw new Error("y"); }), "ERR_ASSERTION");
  }],
  ["rejects forms", async () => {
    await rejects(async () => { throw new Error("r"); }, /r/);
    await rejects(async () => { throw new Error("r"); }, "seen as message");
    await rejects(Promise.reject(new Error("p")));
    await doesNotReject(async () => 1);
    await throwsCode(() => rejects(async () => 1), "ERR_ASSERTION", "Missing expected rejection");
    await throwsCode(() => doesNotReject(async () => { throw new Error("q"); }), "ERR_ASSERTION");
  }],
  ["match", async () => {
    match("abcdef", /^abc/);
    await throwsCode(() => match("xyz", /^abc/), "ERR_ASSERTION");
    doesNotMatch("xyz", /^abc/);
    await throwsCode(() => doesNotMatch("abcdef", /^abc/), "ERR_ASSERTION");
  }],
  ["AssertionError shapes", () => {
    const e = new AssertionError({ message: "m", actual: 1, expected: 2 });
    eq([e.name, e.code, e.message, e.actual, e.expected, e.generatedMessage], ["AssertionError", "ERR_ASSERTION", "m", 1, 2, false]);
    const g = new AssertionError({ actual: 1, expected: 2, operator: "strictEqual" });
    check(g.generatedMessage === true);
    check(g.message.includes("strictly equal"));
    eq(typeof strictOnly, "function");
    check(strict.deepEqual === deepStrictEqual);
    check(strict.equal === strictEqual);
    eq(typeof assert.Assert, "function");
    check(new assert.Assert({}) instanceof Object);
  }],
];

export const strictMessage = () => {
  try { strictEqual(1, 2); } catch (e) { return e.message; }
  return "no-throw";
};

export const meta = () => ({ strictIs: strictOnly.deepEqual === strictOnly.deepStrictEqual, message: strictMessage(), defaultIsOk: assert === ok, strictDefault: typeof strictOnly, loose: looseProbe() });

const looseProbe = () => {
  const out = {};
  try { deepEqual({ a: 1 }, { a: "1" }); out.deep = "pass"; } catch { out.deep = "throw"; }
  try { equal(1, "1"); out.equal = "pass"; } catch { out.equal = "throw"; }
  try { notDeepEqual({ a: 1 }, { a: "1" }); out.notDeep = "pass"; } catch { out.notDeep = "throw"; }
  try { notEqual(1, "1"); out.notEqual = "pass"; } catch { out.notEqual = "throw"; }
  return out;
};
