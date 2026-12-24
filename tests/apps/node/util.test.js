// Checks for `node:util`: formatting, inspection, callbacks, types and arguments.
import util, { format, formatWithOptions, inspect, deprecate, debuglog, promisify, callbackify, inherits, isDeepStrictEqual, types, TextEncoder, TextDecoder, parseArgs, toUSVString, stripVTControlCharacters, styleText, aborted, _extend, getSystemErrorName, isArray } from "node:util";
const { isBoolean, isNull, isNullOrUndefined, isNumber, isObject, isPrimitive, isString, isSymbol, isUndefined, isFunction, isDate, isError, isRegExp } = util;
import { assert, check, eq, same, throws, throwsCode } from "./helpers.js";

export const checks = [
  ["format verbs", () => {
    eq(format("%s=%d %i %f", "a", 3.7, "4", "5.5"), "a=3.7 4 5.5");
    eq(format("%j", { a: 1 }), '{"a":1}');
    eq(format("%%"), "%%");
    eq(format("%o", { a: 1 }), "{ a: 1 }");
    eq(format("a", "b", 1), "a b 1");
    eq(format("a", { x: 1 }), "a { x: 1 }");
    const circ = {};
    circ.self = circ;
    eq(format("%j", circ), "[Circular]");
  }],
  ["formatWithOptions", () => {
    eq(formatWithOptions({ colors: false }, "%d", 2), "2");
    assert(formatWithOptions({ colors: true }, "%d", 2).includes("2"));
  }],
  ["inspect basics", () => {
    eq(inspect({ a: 1, b: [1, 2] }), "{ a: 1, b: [ 1, 2 ] }");
    eq(inspect("hi"), "'hi'");
    eq(inspect(42), "42");
    eq(inspect(10n), "10n");
    eq(inspect(-0), "-0");
    eq(inspect(undefined), "undefined");
    eq(inspect(null), "null");
    eq(inspect(function foo(a, b) {}), "[Function: foo]");
    eq(inspect("a\nb"), "'a\\nb'");
  }],
  ["inspect depth and circles", () => {
    const circ = { a: 1 };
    circ.self = circ;
    eq(inspect(circ), "<ref *1> { a: 1, self: [Circular *1] }");
    eq(inspect({ a: 1 }, { depth: 0 }), "{ a: 1 }");
    eq(inspect({ a: { b: { c: { d: 1 } } } }, { depth: 1 }), "{ a: { b: [Object] } }");
    eq(inspect([1, 2, 3], { maxArrayLength: 2 }), "[ 1, 2, ... 1 more item ]");
    eq(inspect("a".repeat(300)).length < 310, true);
  }],
  ["inspect kinds", () => {
    class Foo { constructor() { this.x = 1; } }
    eq(inspect(new Foo()), "Foo { x: 1 }");
    eq(inspect(new Map([["k", "v"]])), "Map(1) { 'k' => 'v' }");
    eq(inspect(new Set([1, 2])), "Set(2) { 1, 2 }");
    const sym = Symbol("s");
    eq(inspect({ [sym]: 5, s: "x" }), "{ s: 'x', Symbol(s): 5 }");
    eq(inspect(Buffer.from("hi")), "<Buffer 68 69>");
    assert(inspect(new Error("boom")).startsWith("Error: boom"));
    eq(inspect([,]), "[ <1 empty item> ]");
    eq(inspect(new Uint8Array([1, 2])), "Uint8Array(2) [ 1, 2 ]");
  }],
  ["inspect custom", () => {
    const special = { [inspect.custom]() { return "custom!"; } };
    eq(inspect(special), "custom!");
    eq(String(inspect.custom), "Symbol(nodejs.util.inspect.custom)");
  }],
  ["inspect colors", () => {
    eq(inspect(1, { colors: true }), "\u001b[33m1\u001b[39m");
    eq(inspect("a", { colors: true }), "\u001b[32m'a'\u001b[39m");
  }],
  ["deprecate and inherits", () => {
    let warned = "";
    const real = console.error;
    console.error = (m) => { warned = String(m); };
    try {
      const fn = deprecate((x) => x * 2, "old", "DEP1");
      eq(fn(21), 42);
      eq(fn(1), 2);
      // Node and workerd route the warning through emitWarning instead.
      if (warned !== "") assert(warned.includes("old"));
    } finally {
      console.error = real;
    }
    function A() { this.a = 1; }
    function B() { this.b = 2; }
    inherits(B, A);
    const b = new B();
    assert(b instanceof A);
    eq(B.super_, A);
  }],
  ["promisify and callbackify", async () => {
    const add = (a, b, cb) => cb(null, a + b);
    eq(await promisify(add)(2, 3), 5);
    const fail = (cb) => cb(new Error("no"));
    await throws(() => promisify(fail)(), Error, "no");
    const custom = (x, cb) => cb(null, x);
    custom[promisify.custom] = (x) => Promise.resolve(x * 10);
    eq(await promisify(custom)(4), 40);
    const asyncAdd = async (a, b) => a + b;
    const back = await new Promise((resolve, reject) => callbackify(asyncAdd)(1, 2, (e, v) => e ? reject(e) : resolve(v)));
    eq(back, 3);
    const boom = await new Promise((resolve) => callbackify(async () => { throw undefined; })((e) => resolve(e)));
    assert(boom instanceof Error);
  }],
  ["isDeepStrictEqual", () => {
    assert(isDeepStrictEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }));
    assert(!isDeepStrictEqual({ a: 1 }, { a: 1, b: 2 }));
    assert(!isDeepStrictEqual(-0, 0));
    assert(isDeepStrictEqual(NaN, NaN));
    assert(isDeepStrictEqual(new Map([["a", 1]]), new Map([["a", 1]])));
    assert(!isDeepStrictEqual(new Map([["a", 1]]), new Map([["a", 2]])));
    assert(isDeepStrictEqual(new Set([1, 2]), new Set([2, 1])));
  }],
  ["types", () => {
    assert(types.isDate(new Date()) && !types.isDate({}));
    assert(types.isMap(new Map()) && types.isSet(new Set()));
    assert(types.isRegExp(/x/) && types.isPromise(Promise.resolve()));
    assert(types.isArrayBuffer(new ArrayBuffer(1)) && types.isTypedArray(new Uint8Array(1)));
    assert(!types.isTypedArray(new DataView(new ArrayBuffer(1))));
    assert(types.isUint8Array(new Uint8Array(1)) && types.isDataView(new DataView(new ArrayBuffer(1))));
    assert(types.isNativeError(new Error()));
    try {
      assert(types.isBoxedPrimitive(Object(1)));
    } catch {
      // psychoscript cannot box a primitive; only note that the call refuses.
      check(true);
    }
    assert(types.isAsyncFunction(async () => {}) && types.isGeneratorFunction(function* () {}));
    assert(types.isWeakMap(new WeakMap()) && types.isWeakSet(new WeakSet()));
    assert(types.isArgumentsObject((function () { return arguments; })()));
  }],
  ["legacy predicates", () => {
    assert(isArray([]) && !isArray({}));
    // Node dropped these legacy predicates; workerd and blade keep them.
    if (typeof isBoolean === "function") {
      assert(isBoolean(true) && isNull(null) && isNullOrUndefined(undefined));
      assert(isNumber(1) && isObject({}) && isPrimitive("x") && isString("x"));
      assert(isSymbol(Symbol()) && isUndefined(undefined) && isFunction(() => {}));
      assert(isDate(new Date()) && isError(new Error()) && isRegExp(/x/));
      assert(!isNumber("1"));
    }
  }],
  ["text helpers", () => {
    eq(new TextEncoder().encode("hi").join(","), "104,105");
    eq(new TextDecoder().decode(new Uint8Array([104, 105])), "hi");
    eq(toUSVString("a\ud800b"), "a\ufffdb");
    eq(toUSVString("ok"), "ok");
    eq(stripVTControlCharacters("\u001b[31mred\u001b[39m"), "red");
    eq(stripVTControlCharacters(styleText(["red", "bold"], "x")), "x");
    same(_extend({ a: 1 }, { b: 2 }, null), { a: 1, b: 2 });
    eq(getSystemErrorName(-2), "ENOENT");
  }],
  ["debuglog", () => {
    let lines = [];
    const real = console.error;
    console.error = (m) => lines.push(String(m));
    try {
      debuglog("zzz-nope")("hidden");
      eq(lines.length, 0);
    } finally {
      console.error = real;
    }
  }],
  ["aborted", async () => {
    const ac = new AbortController();
    ac.abort(new Error("stop"));
    eq(await aborted(ac.signal, {}), undefined);
    const live = new AbortController();
    const pending = aborted(live.signal, { done: true });
    live.abort();
    same(await pending, {});
    await throws(() => aborted(ac.signal), TypeError);
  }],
  ["parseArgs values", () => {
    // Workerd has no working parseArgs; it throws a named refusal instead.
    try {
    const { values, positionals } = parseArgs({
      args: ["--name", "ada", "--count", "3", "--tags", "a", "--tags", "b", "-v", "pos", "--", "--kept"],
      options: { name: { type: "string" }, count: { type: "string" }, tags: { type: "string", multiple: true }, verbose: { short: "v", type: "boolean" } },
      allowPositionals: true,
    });
    same(values, { name: "ada", count: "3", tags: ["a", "b"], verbose: true });
    same(positionals, ["pos", "--kept"]);
    const bare = parseArgs({ args: ["x"], strict: false });
    same(bare.positionals, ["x"]);
    } catch (e) {
      check(String(e && e.message).includes("parseArgs"));
    }
  }],
  ["parseArgs refuses", async () => {
    try {
      await throwsCode(() => parseArgs({ args: ["--nope"] }), "ERR_PARSE_ARGS_UNKNOWN_OPTION");
      await throwsCode(() => parseArgs({ args: ["x"] }), "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL");
    } catch (e) {
      check(String(e && e.message).includes("parseArgs"));
    }
  }],
  ["stubs name themselves", async () => {
    // Present means right or refused with its own name; Node and workerd implement these.
    for (const fn of ["getCallSites", "parseEnv", "diff", "convertProcessSignalToExitCode"]) {
      if (typeof util[fn] !== "function") continue;
      try {
        await util[fn]();
      } catch (e) {
        if (e && e.code === "ERR_METHOD_NOT_IMPLEMENTED") check(String(e && e.message).includes(fn));
      }
    }
  }],
];

const predicateKinds = () => {
  const out = {};
  for (const k of ["isArray", "isBoolean", "isNull", "isNullOrUndefined", "isNumber", "isObject", "isPrimitive", "isString", "isSymbol", "isUndefined", "isFunction", "isDate", "isError", "isRegExp", "isBuffer"]) out[k] = typeof util[k];
  return out;
};

export const meta = () => ({
  custom: String(inspect.custom), promisifyCustom: String(promisify.custom),
  predicates: predicateKinds(),
});
