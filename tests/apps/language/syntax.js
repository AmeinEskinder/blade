// Newer syntax, and corners of the old: private members, static blocks, `using`, names of functions, `finally`.
const throws = (type, f) => { try { f(); return false; } catch (e) { return e instanceof type; } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const disposable = (log, name, error) => ({ name, [Symbol.dispose]() { log.push(name); if (error) throw error; } });

class Counter {
  static #made = 0;
  static log = [];
  static { Counter.log.push("block", this === Counter, Counter.#made); }
  static of(n) { const c = new Counter(); c.#n = n; return c; }
  static is(o) { return #n in o; }
  static get made() { return Counter.#made; }
  #n = 0;
  #step() { return ++this.#n; }
  get #twice() { return this.#n * 2; }
  set #twice(v) { this.#n = v / 2; }
  constructor() { Counter.#made++; }
  step() { return this.#step(); }
  double() { this.#twice = this.#twice * 2; return this.#n; }
  swap(other) { [this.#n, other.#n] = [other.#n, this.#n]; return this; }
  maybe(o) { return o?.#n; }
  add(n) { this.#n += n; this.#n ??= 1; return () => this.#n; }
}

export const checks = {
  "private field and method": () => { const c = new Counter(); return c.step() === 1 && c.step() === 2 && Object.keys(c).length === 0 && JSON.stringify(c) === "{}" && Reflect.ownKeys(c).length === 0; },
  "private accessor": () => Counter.of(4).double() === 8,
  "private in patterns": () => { const a = Counter.of(1), b = Counter.of(2); a.swap(b); return a.maybe(a) === 2 && a.maybe(b) === 1 && a.maybe(null) === undefined; },
  "private assignment operators": () => Counter.of(1).add(4)() === 5,
  "private brand": () => Counter.is(new Counter()) && !Counter.is({}) && throws(TypeError, () => Counter.prototype.step.call({})) && throws(TypeError, () => Counter.is(1)),
  "private method is read-only": () => { class C { #m() {} set() { this.#m = 1; } } return throws(TypeError, () => new C().set()); },
  "private of a frozen object": () => { const c = Object.freeze(Counter.of(1)); return c.step() === 2; },
  "private is per class": () => { const make = () => class { #x = 1; static has(o) { return #x in o; } }; const A = make(), B = make(); return A.has(new A()) && !A.has(new B()); },
  "private through a proxy": () => throws(TypeError, () => new Proxy(new Counter(), {}).step()),
  "private in a subclass": () => { class D extends Counter { #n = "own"; get own() { return this.#n; } } const d = new D(); return d.step() === 1 && d.own === "own"; },
  "static block": () => same(Counter.log, ["block", true, 0]) && Counter.made > 0,
  "static blocks run in order": () => { const log = []; class C { static a = log.push("a"); static { log.push("b"); } static c = log.push("c"); static { var a = 5; log.push(a); } } return same(log, ["a", "b", "c", 5]) && C.a === 1; },
  "function names": () => { const { a = () => {}, b: { c } = { c: () => {} } } = {}; let d; d = function () {}; let e; e ??= class {}; const o = { f: () => {}, ["g" + 1]: () => {} }; class K { h = () => {}; static i = function () {}; } return same([a.name, c.name, d.name, e.name, o.f.name, o.g1.name, new K().h.name, K.i.name], ["a", "c", "d", "e", "f", "g1", "h", "i"]); },
  "function length": () => { const f = ({ a }, [b], c = 1, d) => 1; return f.length === 2 && (([a]) => a).length === 1 && ((...a) => a).length === 0; },
  "names can be set": () => { const f = () => {}; class C { m() {} } for (const g of [f, C, C.prototype.m, Array.prototype.map]) { const old = g.name; Object.defineProperty(g, "name", { value: "zz" }); if (g.name !== "zz") return false; Object.defineProperty(g, "name", { value: old }); } return true; },
  "computed accessors": () => { const k = "x", s = Symbol("s"); const o = { get [k]() { return this.v; }, set [k](v) { this.v = v * 2; }, get [s]() { return "s"; }, set [s](v) { this.w = v; } }; o.x = 4; o[s] = 1; return o.x === 8 && o[s] === "s" && o.w === 1 && Object.getOwnPropertyDescriptor(o, s).set.name === "set [s]"; },
  "arguments in defaults": () => { function f(a = arguments.length, b = () => arguments[1]) { return [a, typeof b]; } class C { *m(a = arguments.length) { yield a; } } return same([f(undefined, undefined, 3), [...new C().m(undefined, 2)]], [[3, "function"], [2]]); },
  "finally sees its own scope": () => { const log = []; const run = (how) => { l: for (const i of [1, 2]) { const u = "out" + i; try { { const u = "in" + i; try { if (how === "return" && i === 2) return; continue l; } finally { log.push(u); } } } finally { const f = () => u; log.push(u, f()); } } }; run("continue"); run("return"); return same(log, ["in1", "out1", "out1", "in2", "out2", "out2", "in1", "out1", "out1", "in2", "out2", "out2"]); },
  "yield and a new line": () => { const g = function* () { yield
    1; }; return same([...g()], [null]) && [...g()][0] === undefined; },
  "do while without a semicolon": () => { let n = 0; do n++; while (n < 3) n += 10; return n === 13; },
  "in inside a for head": () => { let n = 0; for (let i = true ? "a" in { a: 1 } : 0; i; i = false) n++; return n === 1; },
  "for in and hidden keys": () => { const o = Object.create({ a: 1, b: 2 }, { a: { value: 3, enumerable: false } }); const keys = []; for (const k in o) keys.push(k); return same(keys, ["b"]); },
  "undeclared names": () => throws(ReferenceError, () => { undeclaredName = 1; }) && throws(ReferenceError, () => undeclaredName) && typeof undeclaredName === "undefined",
  "globals can be written": () => { globalThis.fresh = 1; fresh = 2; fresh += 1; fresh++; const got = globalThis.fresh; delete globalThis.fresh; return got === 4 && throws(TypeError, () => { undefined = 1; }); },
  "globals are own properties": () => ["Iterator", "Map", "URL", "DisposableStack", "SuppressedError"].every((k) => k in globalThis && !Object.keys(globalThis).includes(k)),
  "using": () => { const log = []; const f = () => { using a = disposable(log, 1), b = disposable(log, 2); using c = null; log.push(a.name + b.name); return c; }; return f() === null && same(log, [3, 2, 1]); },
  "using in loops": () => { const log = []; for (using x of [disposable(log, 1), disposable(log, 2), disposable(log, 3)]) { if (x.name === 1) continue; log.push("b" + x.name); break; } for (using y = disposable(log, "y"); log.length < 6;) log.push("i"); return same(log, [1, "b2", 2, "i", "i", "i", "y"]); },
  "using in generators": () => { const log = []; const g = function* () { using a = disposable(log, "a"); yield 1; yield 2; }; const it = g(); it.next(); it.return(); [...g()]; return same(log, ["a", "a"]); },
  "using keeps every error": () => { const log = []; try { using a = disposable(log, 1, "A"), b = disposable(log, 2, "B"); throw "C"; } catch (e) { return e instanceof SuppressedError && e.error === "A" && e.suppressed.error === "B" && e.suppressed.suppressed === "C" && same(log, [2, 1]); } return false; },
  "using needs a disposable": () => throws(TypeError, () => { using a = {}; }) && throws(TypeError, () => { using a = 1; }),
  "using is still a name": () => { const using = [5]; return using [0] === 5 && using
  [0] === 5; },
  "await using": async () => { const log = []; { await using a = { async [Symbol.asyncDispose]() { log.push("s"); await 0; log.push("e"); } }; await using b = disposable(log, "b"); await using c = null; log.push("body"); } log.push("after"); return same(log, ["body", "b", "s", "e", "after"]); },
  "await using in loops": async () => { const log = []; for (await using x of [disposable(log, 1), disposable(log, 2)]) log.push("l" + x.name); for await (using y of [Promise.resolve(disposable(log, 3))]) log.push("l" + y.name); return same(log, ["l1", 1, "l2", 2, "l3", 3]); },
  "DisposableStack": () => { const log = []; const stack = new DisposableStack(); stack.use(disposable(log, "a")); stack.adopt(3, (v) => log.push(v)); stack.defer(() => log.push("d")); const moved = stack.move(); moved.dispose(); moved.dispose(); return stack.disposed && moved.disposed && same(log, ["d", 3, "a"]) && throws(ReferenceError, () => stack.defer(() => {})); },
  "AsyncDisposableStack": async () => { const log = []; { await using stack = new AsyncDisposableStack(); stack.defer(async () => { await 0; log.push(1); }); stack.use(disposable(log, 2)); } return same(log, [2, 1]); },
  "new line and accessors of arrays": () => { const a = [1, 2]; Object.defineProperty(a, 1, { get: () => 7, configurable: true, enumerable: true }); Object.defineProperty(a, "length", { writable: false }); return a[1] === 7 && a.map((x) => x).join() === "1,7" && throws(TypeError, () => a.push(1)) && throws(TypeError, () => { a.length = 0; }) && Array.isArray(a); },
  "async arrows after a line break": async () => { const f = (g) => g(2); return await f(
    async x => x + 1) === 3; },
  "JSON.parse of an object": () => JSON.parse({ toString: () => "[1]" })[0] === 1 && throws(SyntaxError, () => JSON.parse({ a: 1 })),
  "Reflect answers false": () => { const o = Object.freeze({ a: 1 }); return !Reflect.set(o, "a", 2) && !Reflect.deleteProperty(o, "a") && !Reflect.defineProperty(o, "b", { value: 1 }) && throws(TypeError, () => { o.a = 2; }) && Reflect.set({}, "a", 1); },
};

export const kept = {
  "private members": { make: () => { const c = Counter.of(7); return { c, add: c.add(1), frozen: Object.freeze(Counter.of(3)) }; }, test: ({ c, add, frozen }) => c.step() === 9 && add() === 9 && frozen.step() === 4 && Counter.is(c) && !Counter.is({ c }) },
  "array with accessors": { make: () => { const a = [1, 2, 3]; Object.defineProperty(a, 1, { get() { return this[0] * 10; }, enumerable: true }); Object.defineProperty(a, "length", { writable: false }); return a; }, test: (a) => a.length === 3 && a.join() === "1,10,3" && throws(TypeError, () => a.push(4)) },
  "disposables": { make: () => { const log = []; const stack = new DisposableStack(); stack.use(disposable(log, "a")); stack.defer(() => log.push("d")); return { log, stack }; }, test: ({ log, stack }) => { stack.dispose(); return stack.disposed && same(log, ["d", "a"]); } },
  "a generator inside using": { make: () => { const log = []; const it = (function* () { using a = disposable(log, "a"); yield 1; yield 2; })(); it.next(); return { it, log }; }, test: ({ it, log }) => it.next().value === 2 && log.length === 0 && it.next().done && same(log, ["a"]) },
};
