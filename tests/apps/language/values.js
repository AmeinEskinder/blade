// What packages expect of plain values: names of the global object, promises, wrappers, typed arrays, dates, patterns.
globalThis.fromGlobal = 1;

// The way the OpenAI and Anthropic clients answer: a promise that starts its work when somebody waits for it.
class Lazy extends Promise {
  constructor(make) { super((resolve) => resolve(null)); this.make = make; }
  static get [Symbol.species]() { return Promise; }
  then(done, failed) { return Promise.resolve(this.make()).then(done, failed); }
}
const named = (name, act) => { try { act(); return false; } catch (e) { return e.name === name; } };
const TypedArray = Object.getPrototypeOf(Uint8Array);

export const checks = {
  "defineProperty on globalThis changes the bare name": () => {
    const own = encodeURI;
    let n = 0;
    Object.defineProperty(globalThis, "encodeURI", { get: () => ++n, configurable: true });
    const got = [encodeURI, encodeURI, globalThis.encodeURI];
    Object.defineProperty(globalThis, "encodeURI", { value: own, writable: true, configurable: true });
    return got.join() === "1,2,3" && encodeURI === own;
  },
  "a property of globalThis is a name": () => { globalThis.later = 5; const seen = later; delete globalThis.later; return seen === 5 && fromGlobal === 1 && typeof later === "undefined"; },
  "a missing name throws": () => named("ReferenceError", () => missingName),
  "a global can be replaced": () => {
    const real = globalThis.fetch;
    globalThis.fetch = () => "mine";
    try { return fetch() === "mine"; } finally { globalThis.fetch = real; }
  },
  "a local name wins": () => { globalThis.near = 1; const seen = ((near) => near)(2); delete globalThis.near; return seen === 2; },
  "globalThis is an object": () => globalThis.Array === Array && "fetch" in globalThis && globalThis.globalThis === globalThis,

  "promise as an object": () => { const p = Promise.resolve(1); p.tag = "x"; return p.tag === "x" && Object.keys(p).join() === "tag" && JSON.stringify({ p: Promise.resolve(1) }) === '{"p":{}}'; },
  "promise: missing property": () => Promise.resolve(1).value === undefined && !("value" in Promise.resolve(1)),
  "await uses a subclass's then": async () => await new Lazy(() => 7) === 7,
  "resolve uses a subclass's then": async () => await new Promise((resolve) => resolve(new Lazy(() => 8))) === 8,
  "combinators use a subclass's then": async () => {
    const lazy = () => new Lazy(() => 9);
    const [all, [settled], any, race] = await Promise.all([Promise.all([lazy()]), Promise.allSettled([lazy()]), Promise.any([lazy()]), Promise.race([lazy()])]);
    return all[0] === 9 && settled.value === 9 && any === 9 && race === 9;
  },
  "for await uses a subclass's then": async () => { for await (const value of [new Lazy(() => 3)]) return value === 3; },
  "a plain promise's own then": async () => {
    const p = Promise.resolve(1);
    p.then = (done) => done(2);
    return await p === 1 && await new Promise((resolve) => resolve(p)) === 2 && (await Promise.all([p]))[0] === 2;
  },

  "wrapper: a primitive is not itself": () => [1, "a", true, Symbol.iterator, 1n].every((v) => Object(v) !== v && typeof Object(v) === "object") && Object(checks) === checks,
  "wrapper: text": () => { const s = Object("ab"); return s + "c" === "abc" && s.length === 2 && s[1] === "b" && [...s].join() === "a,b" && Object.hasOwn(s, "length") && Object.hasOwn(s, 0) && !Object.hasOwn(s, 2) && Object.keys(s).join() === "0,1"; },
  "wrapper: number, boolean": () => new Number(4) + 1 === 5 && JSON.stringify([new Number(4), new String("a"), new Boolean(false)]) === '[4,"a",false]' && !!new Boolean(false),
  "wrapper: tag and valueOf": () => Object.prototype.toString.call(Object("a")) === "[object String]" && Object(Symbol.iterator).valueOf() === Symbol.iterator && Object(5n) + 1n === 6n,

  "typed arrays have one parent": () => TypedArray.name === "TypedArray" && Object.getPrototypeOf(Float64Array) === TypedArray && Uint8Array.prototype instanceof TypedArray,
  "typed array: parent's methods": () => TypedArray.prototype.map.call(new Uint8Array([1, 2]), (v) => v * 2).join() === "2,4" && !Object.hasOwn(Uint8Array.prototype, "map"),
  "typed array: parent refuses others": () => named("TypeError", () => TypedArray.prototype.map.call([1], (v) => v)) && named("TypeError", () => new TypedArray()),
  "typed array: tag": () => Object.getOwnPropertyDescriptor(TypedArray.prototype, Symbol.toStringTag).get.call(new Int8Array()) === "Int8Array" && new Int8Array()[Symbol.toStringTag] === "Int8Array",
  "typed array: subclass": () => { class Mine extends Uint8Array { sum() { return this.reduce((a, b) => a + b, 0); } } const m = Mine.from([1, 2]); return m instanceof Mine && m.sum() === 3 && Mine.of(5).sum() === 5; },

  "date as text": () => new Date(0).toString() === "Thu Jan 01 1970 00:00:00 GMT+0000 (Coordinated Universal Time)" && String(new Date(NaN)) === "Invalid Date" && typeof Date() === "string",
  "date text can be read again": () => Date.parse(new Date(86400000).toString()) === 86400000,
  "month first": () => ["Jan 2, 1970", "Fri Jan 02 1970", "January 2 1970 00:00 GMT", "Fri, 02 Jan 1970 01:00:00 +0100"].every((text) => Date.parse(text) === 86400000) && Number.isNaN(Date.parse("hello")),
  "dates that only V8's rules allow": () => ["1/2/1970, 12:00:00 AM", "1/2/70 0:00\u202fam", "Fri, 2-Jan-1970 (a comment) 00:00:00.000", "Jan. 1 1970 19:00 EST", "1970-01-02 02:00 +02:00", "2 January 1970", "1970-1-2"].every((text) => Date.parse(text) === 86400000) &&
    ["1/2/1970 13:00 PM", "Jan 32 1970", "1970-01-02T00:00 ", "2 Jan 1970 foo", "13/1/1970"].every((text) => Number.isNaN(Date.parse(text))),
  "escape and unescape": () => escape("ä b€/x") === "%E4%20b%u20AC/x" && unescape("%E4%20b%u20AC%zz") === "ä b€%zz",
  "code from text is refused": () => named("EvalError", () => eval("1")) && named("EvalError", () => new Function("return 1")) && named("EvalError", () => Function("a", "return a")()),
  "a function's prototype can be replaced": () => { function Old() {} Old.prototype = { hi: () => 1 }; Object.setPrototypeOf(Old, class Base {}); Old.prototype = { hi: () => 2 }; return new Old().hi() === 2; },
  "a function becomes text": () => (function plain() {}) + "" !== "" && typeof ({} + (() => 1)) === "string" && Number.isNaN(+function () {}),
  "a function says its kind": () => {
    const kinds = [async () => {}, function* () {}, async function* () {}];
    const names = ["AsyncFunction", "GeneratorFunction", "AsyncGeneratorFunction"];
    const [Async] = kinds.map((f) => f.constructor);
    return kinds.every((f, i) => f.constructor.name === names[i] && f[Symbol.toStringTag] === names[i] && f instanceof f.constructor && f instanceof Function) &&
      !((() => {}) instanceof Async) && !(kinds[1] instanceof Async) && (() => {}).constructor === Function && Object.getPrototypeOf(Async) === Function &&
      Object.getPrototypeOf(Async.prototype) === Function.prototype && kinds[0].call.length === 1 && named("EvalError", () => new Async("return 1"));
  },
  "native functions have a name and length": () => Array.prototype.push.name === "push" && parseInt.length === 2 && Math.max.name === "max",

  "pattern: class with a dash": () => /^[\w-\.]+$/.test("a-b.c") && !/^[\w-\.]+$/.test("a+b"),
  "pattern: long list": () => { const words = Array.from({ length: 3000 }, (_, i) => "word" + i); const r = new RegExp("^(?:" + words.join("|") + ")$"); return r.test("word2999") && !r.test("word3000"); },
  "pattern: a wrong one throws where it runs": () => named("SyntaxError", () => new RegExp("(")),

  "pattern: one match after the other in text that is not ASCII": () => {
    const text = "ż😀a ".repeat(300), at = [...text.matchAll(/a/g)].map((m) => m.index), sticky = /[ż😀a ]/uy, all = [];
    for (let m; (m = sticky.exec(text));) all.push(m[0]);
    const back = /a/g; back.lastIndex = 1000; const late = back.exec(text).index; back.lastIndex = 0;
    return at.length === 300 && at.every((index, i) => index === i * 5 + 3) && all.join("") === text && late === 1003 && back.exec(text).index === 3 &&
      text.replace(/😀/g, (m, index) => index % 5).startsWith("ż1a ż1a ");
  },

  "a name with half a surrogate pair": () => {
    const half = "😀"[0], count = {}, { "\ud83d": one, ...rest } = { "\ud83d": 1, "\ude00"() { return 2; }, a: 3 };
    for (const unit of "😀a😀".split("")) count[unit] = (count[unit] ?? 0) + 1;
    class C { static "\ud83d" = 4; }
    return Object.values(count).join() === "2,2,1" && one === 1 && Object.keys(rest).length === 2 && rest["😀"[1]]() === 2 && C[half] === 4 &&
      JSON.parse('{"\\ud83d":5}')[half] === 5 && half in { [half]: 1 } && !("\ufffd" in { [half]: 1 });
  },
  "for-in leaves out a name that is gone": () => {
    const seen = [], o = { b: 1, 5: 1, 17: 1, c: 1, d: 1 };
    for (const name in o) { seen.push(name); delete o[17]; delete o.d; o.late = 1; }
    return seen.join() === "5,b,c";
  },
  "a numeric name that is not enumerable": () => {
    const o = Object.defineProperty({ a: 1 }, 7, { get: () => 8, configurable: true }), seen = [];
    for (const name in o) seen.push(name);
    return Object.keys(o).join() + seen.join() + JSON.stringify({ ...o }) === 'aa{"a":1}' && o[7] === 8 && Object.getOwnPropertyNames(o).join() === "7,a";
  },
  "a computed name before a rest runs once": () => {
    let i = 0; const log = [], { [(log.push("x"), i++)]: first, [{ toString: () => (log.push("y"), "1") }]: second, ...rest } = ["a", "b", "c"];
    return first === "a" && second === "b" && i === 1 && log.join() === "x,y" && Object.keys(rest).join() === "2";
  },

  "string concat: shapes and immutability": async () => {
    let s1 = ""; for (let i = 0; i < 500; i++) s1 += "x";
    const parts = []; for (let i = 0; i < 200; i++) parts.push("ab" + (i & 7));
    let s2 = ""; for (const p of parts) s2 += p;
    const o = { s: "" }; for (let i = 0; i < 500; i++) o.s += "x";
    let s4 = ""; for (let i = 0; i < 100; i++) s4 += "0123456789";
    let s5 = ""; for (let i = 0; i < 100; i++) s5 += i + ",";
    let s6 = ""; for (let i = 0; i < 100; i++) s6 = `${s6}${i},`;
    let s7 = ""; for (let i = 0; i < 500; i++) s7 += "ż";
    const nested = { b: { c: "" } }; for (let i = 0; i < 200; i++) nested.b.c += "x";
    const arr = [""]; for (let i = 0; i < 200; i++) arr[0] += "x";
    let closed = ""; const push = () => { closed += "x"; }; for (let i = 0; i < 200; i++) push();
    const self = { s: "", run() { for (let i = 0; i < 200; i++) this.s += "x"; } }; self.run();
    let s8 = ""; for (let i = 0; i < 200; i++) s8 = s8 + "a" + "b";
    let s9 = ""; for (let i = 0; i < 200; i++) s9 = s9 + ((i & 1) ? "x" : "ę");
    let s10 = ""; const f = () => Promise.resolve("z"); for (let i = 0; i < 50; i++) s10 += await f();
    let s11 = "a".repeat(2000); const s11Before = s11; for (let i = 0; i < 200; i++) s11 += "ż";
    let s12 = ""; for (let i = 0; i < 100; i++) s12 = "x" + s12;
    return s1.length === 500 && s2.length === 600 && o.s === s1 && s4.length === 1000 &&
      s5 === s6 && s7.length === 500 && s7[0] === "ż" && s7[499] === "ż" &&
      nested.b.c.length === 200 && arr[0].length === 200 && closed.length === 200 && self.s.length === 200 &&
      s8.length === 400 && s9.length === 200 && s9[0] === "ę" && s9[1] === "x" &&
      s10.length === 50 && s11Before.length === 2000 && s11Before[1999] === "a" &&
      s11.length === 2200 && s11[1999] === "a" && s11[2000] === "ż" && s12.length === 100;
  },
  "string concat: aliases, keys, maps, exceptions, generators, unicode": () => {
    let s = "";
    const aliases = [];
    const map = new Map();
    const wm = new WeakMap();
    const obj = {};
    const tok = {};
    for (let i = 0; i < 200; i++) {
      s += (i % 5 === 0) ? "ż" : "a";
      if (i === 50 || i === 150) {
        aliases.push(s);
        map.set(s, i);
        obj[s] = i;
        wm.set(tok, s);
      }
      if (s.length !== i + 1) return false;
      if (s.charCodeAt(i) !== ((i % 5 === 0) ? 0x017c : 0x61)) return false;
    }
    let genOut = "";
    function* g() { let t = ""; for (let i = 0; i < 20; i++) { t += "é"; yield t; } }
    const seen = [...g()];
    genOut = seen[19];
    let caught = "";
    try {
      let t = "init";
      for (let i = 0; i < 10; i++) { t += "x"; if (i === 4) { caught = t; throw new Error("boom"); } }
    } catch {}
    let pair = "a".repeat(100) + "\ud800";
    const loneBefore = pair.isWellFormed();
    pair += "\udc00";
    const joinedOk = pair.isWellFormed();
    const cut = pair.slice(0, 101);
    let dbl = "ż".repeat(50);
    const dblBefore = dbl;
    dbl += dbl;
    const reOk = /ż+/.test(s) && /aż/.test(s) && !/qqq/.test(s);
    const jsonOk = JSON.parse(JSON.stringify(aliases[0])) === aliases[0];
    return aliases[0].length === 51 && aliases[1].length === 151 &&
      map.get(aliases[0]) === 50 && map.get(aliases[1]) === 150 &&
      obj[aliases[0]] === 50 && obj[aliases[1]] === 150 &&
      wm.get(tok) === aliases[1] &&
      seen[0] === "é" && seen[19].length === 20 && genOut === seen[19] &&
      caught === "initxxxxx" && !loneBefore && joinedOk && !cut.isWellFormed() &&
      dblBefore.length === 50 && dbl.length === 100 && dbl.slice(50) === dblBefore &&
      reOk && jsonOk;
  },
};

export const kept = {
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
