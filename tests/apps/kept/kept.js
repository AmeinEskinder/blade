// Values that an object makes in one call, and tests in a later one, after it was saved and loaded in between.
const tree = () => { const top = { kids: [] }; top.kids.push({ up: top }); top.self = top; Object.assign(top, { again: top }); top.list = [top].fill(top); return top; };
const at = new Date(Date.UTC(2026, 6, 4, 15, 5, 9, 7));
/// Some spaces are narrow, or no place for a line to end, which nobody sees here.
const says = (text, expected) => text.replace(/[\u00a0\u200f\u202f]/g, (c) => c === "\u200f" ? "" : " ") === expected ? true : `${JSON.stringify(text)} instead of ${JSON.stringify(expected)}`;
const throws = (type, f) => { try { f(); return false; } catch (e) { return e instanceof type; } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const disposable = (log, name, error) => ({ name, [Symbol.dispose]() { log.push(name); if (error) throw error; } });
class Counter {
  #n = 0;
  static of(n) { const c = new Counter(); c.#n = n; return c; }
  static is(o) { return #n in o; }
  #step() { return ++this.#n; }
  step() { return this.#step(); }
  add(n) { this.#n += n; return () => this.#n; }
}
// The way the OpenAI and Anthropic clients answer: a promise that starts its work when somebody waits for it.
class Lazy extends Promise {
  constructor(make) { super((resolve) => resolve(null)); this.make = make; }
  static get [Symbol.species]() { return Promise; }
  then(done, failed) { return Promise.resolve(this.make()).then(done, failed); }
}
const TypedArray = Object.getPrototypeOf(Uint8Array);

export const kept = {
  "array": { make: () => [1, 2], test: (v) => v.join() === "1,2" },
  "template": {
    make: () => { const t = (s) => s; return t`kept${1} frozen`; },
    test: (v) => Object.isFrozen(v) && Object.isFrozen(v.raw) && v[0] === "kept" && v[1] === " frozen" && v.raw[0] === "kept",
  },
  "weakref": {
    make: () => { const o = { x: 1 }; return { w: new WeakRef(o), o }; },
    test: (v) => v.w.deref() === v.o,
  },
  "weakref of a dead object": {
    make: async () => {
      const refs = Array.from({ length: 50 }, (_, n) => new WeakRef({ n }));
      await new Promise((r) => setTimeout(r, 1));
      let junk = [];
      for (let i = 0; i < 300000; i++) { junk.push({ i }); if (junk.length > 1000) junk = []; }
      if (!refs.some((r) => r.deref() === undefined)) throw new Error("nothing was collected");
      return refs;
    },
    test: (v) => v.length === 50 && v.every((r, n) => r.deref() === undefined || r.deref().n === n),
  },
  "finreg": {
    make: () => { const r = new FinalizationRegistry(() => {}); const o = {}; const t = {}; r.register(o, "held", t); return { r, t, o }; },
    test: (v) => v.r.unregister(v.t) === true,
  },
  "regexp": {
    make: () => new RegExp("[a\\q{bc}]+", "v"),
    test: (v) => v.test("abc") && v.flags === "v",
  },
  "objects in a circle": { make: tree, test: (top) => top.kids[0].up === top && top.self.list[0] === top },
  "instance": { make: () => new (class Point { x = 1; get double() { return this.x * 2; } })(), test: (v) => v.double === 2 },
  "fn instance": { make: () => { function F() { this.x = 5; } F.prototype.get = function () { return this.x * 2; }; return new F(); }, test: (v) => v.x === 5 && v.get() === 10 },
  "array subclass": { make: () => { class A extends Array {} return new A(1, 2, 3); }, test: (v) => v.length === 3 && Array.isArray(v) && v[0] === 1 && v.map((x) => x * 2).length === 3 },
  "map subclass": { make: () => { class M extends Map {} const m = new M(); m.set("k", "v"); return m; }, test: (v) => v.get("k") === "v" && v.size === 1 },
  "proto object": { make: () => ({ __proto__: { x: 1 }, y: 2 }), test: (v) => v.x === 1 && v.y === 2 },
  "captured stack": { make: () => { const o = { v: 42 }; Error.captureStackTrace(o); return o; }, test: (v) => v.v === 42 && typeof v.stack === "string" },
  "formats": {
    make: () => ({ number: new Intl.NumberFormat("de", { style: "currency", currency: "EUR" }), date: new Intl.DateTimeFormat("pl", { dateStyle: "long", timeZone: "Europe/Warsaw" }).format, collator: new Intl.Collator("sv") }),
    test: ({ number, date, collator }) => says([number.format(1.5), date(at), ["ö", "z", "å"].sort(collator.compare).join("")].join("  "), "1,50 €  4 lipca 2026  zåö"),
  },
  "proxy": { make: () => new Proxy({ a: 1 }, {}), test: (v) => v.a === 1 },
  "proxy with a state": {
    make: () => {
      let n = 0;
      return new Proxy({ n: 0 }, { get: (t, k) => { n += 1; return n; } });
    },
    test: (v) => {
      const a = v.a;
      return typeof a === "number" && v.b === a + 1;
    },
  },
  "revoked proxy": {
    make: () => {
      const r = Proxy.revocable({ a: 1 }, {});
      r.revoke();
      return { p: r.proxy };
    },
    test: (v) => {
      try {
        v.p.a;
      } catch (e) { return e instanceof TypeError; }
      return false;
    },
  },
  "Symbol.iterator as a key": { make: () => ({ *[Symbol.iterator]() { yield 1; } }), test: (v) => [...v][0] === 1 },
  "symbol-keyed value": { make: () => ({ [Symbol.for("kept-sym")]: 41, plain: "p" }), test: (v) => v[Symbol.for("kept-sym")] === 41 && v.plain === "p" },
  "registry identity": { make: () => Symbol.for("kept-key"), test: (v) => v === Symbol.for("kept-key") && Symbol.keyFor(v) === "kept-key" },
  "private members": { make: () => { const c = Counter.of(7); return { c, add: c.add(1), frozen: Object.freeze(Counter.of(3)) }; }, test: ({ c, add, frozen }) => c.step() === 9 && add() === 9 && frozen.step() === 4 && Counter.is(c) && !Counter.is({ c }) },
  "array with accessors": { make: () => { const a = [1, 2, 3]; Object.defineProperty(a, 1, { get() { return this[0] * 10; }, enumerable: true }); Object.defineProperty(a, "length", { writable: false }); return a; }, test: (a) => a.length === 3 && a.join() === "1,10,3" && throws(TypeError, () => a.push(4)) },
  "disposables": { make: () => { const log = []; const stack = new DisposableStack(); stack.use(disposable(log, "a")); stack.defer(() => log.push("d")); return { log, stack }; }, test: ({ log, stack }) => { stack.dispose(); return stack.disposed && same(log, ["d", "a"]); } },
  "a generator inside using": { make: () => { const log = []; const it = (function* () { using a = disposable(log, "a"); yield 1; yield 2; })(); it.next(); return { it, log }; }, test: ({ it, log }) => it.next().value === 2 && log.length === 0 && it.next().done && same(log, ["a"]) },
  "compiled patterns": {
    make: () => [/^\p{Lu}\p{Ll}+$/u, /^[\p{L}--[a-z]]+$/v],
    test: ([word, notAscii]) => word.test("Żółw") && !word.test("żółw") && notAscii.test("Żó") && !notAscii.test("Żółw"),
  },
  "strings that were normalized": {
    make: () => ({ composed: "Z\u0307o\u0301\u0142w".normalize(), upper: "straße".toUpperCase() }),
    test: ({ composed, upper }) => composed === "Żółw" && composed.normalize("NFD").length === 6 && upper === "STRASSE",
  },
  "own names on globalThis": { make: () => { globalThis.keptName = { n: 1 }; return globalThis.keptName; }, test: (value) => keptName === value && ++keptName.n >= 2 },
  "changed built-ins": {
    make: () => {
      const { last, twice } = { last() { return this[this.length - 1]; }, twice: (n) => n * 2 };
      Object.defineProperty(Array.prototype, "last", { value: last, configurable: true });
      Object.defineProperty(Object.prototype, "asList", { get() { return [this]; }, configurable: true });
      Math.twice = twice;
      Object.setPrototypeOf(Math, { inherited: 5 });
      Object.freeze(Reflect);
      const from = Uint8Array.prototype.at;
      Uint8Array.prototype.at = function (i) { return from.call(this, i) + 100; };
      delete Number.prototype.toExponential;
      return Math;
    },
    test: (math) => math === Math && [1, 2].last() === 2 && ({ a: 1 }).asList[0].a === 1 && Math.twice(2) === 4 && Math.inherited === 5 &&
      Object.isFrozen(Reflect) && new Uint8Array([7]).at(0) === 107 && (1).toExponential === undefined && Object.keys([]).length === 0,
  },
  "subclass of Promise": { make: () => [new Lazy(() => 7)], test: async ([value]) => value instanceof Lazy && await value === 7 },
  "an async function": { make: () => ({ run: async () => 5 }), test: async ({ run }) => run.constructor === (async () => {}).constructor && await run() === 5 },
  "wrapper": { make: () => Object("ab"), test: (value) => value + "c" === "abc" && Object(value) === value },
  "subclass of a typed array": { make: () => Uint8Array.of(1, 2).subarray(1), test: (value) => value[0] === 2 && Object.getPrototypeOf(value.constructor) === TypedArray },
  "a name beside equal text": {
    make: () => { const text = ["us", "er77"].join(""), o = {}; o[["user", "77"].join("")] = 1; o["😀"[0]] = 2; return { text, o }; },
    test: ({ text, o }) => o[text] === 1 && o[["u", "ser77"].join("")] === 1 && o["\ud83dx"[0]] === 2 && delete o[text] && Object.keys(o).length === 1,
  },
  "grown strings": {
    make: () => {
      let a = "";
      for (let i = 0; i < 300; i++) a += "x";
      const aAlias = a;
      let u = "p".repeat(100);
      for (let i = 0; i < 300; i++) u += "ż";
      const uAlias = u;
      return { a, aAlias, u, uAlias };
    },
    test: (v) => {
      let a2 = v.a;
      for (let i = 0; i < 300; i++) a2 += "y";
      let u2 = v.u;
      for (let i = 0; i < 300; i++) u2 += "ę";
      return v.aAlias.length === 300 && v.aAlias[299] === "x" &&
        a2.length === 600 && a2[299] === "x" && a2[300] === "y" && a2[599] === "y" &&
        v.uAlias.length === 400 && v.uAlias[99] === "p" && v.uAlias[100] === "ż" &&
        u2.length === 700 && u2[399] === "ż" && u2[400] === "ę" && u2[699] === "ę" &&
        v.a === v.aAlias && v.u === v.uAlias;
    },
  },
};
