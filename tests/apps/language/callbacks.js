// Built-ins that call back. The callbacks leave so much garbage that the collector runs in the middle of the built-in:
// what it has so far must survive, and what is garbage must go. Each check runs twice, with garbage and without.
const text = (v) => JSON.stringify(v, (k, x) => (x instanceof Map || x instanceof Set ? [...x] : typeof x === "bigint" ? `${x}n` : x));
let sink = 0;
const litter = (v) => { for (let i = 0; i < 12; i++) sink += [i, { v }, `s${i}`].length; return v; };
const alike = (f) => () => text(f(litter)) === text(f((v) => v));
const N = 3000, list = Array.from({ length: N }, (_, i) => i);
const each = function* (n, f) { for (let i = 0; i < n; i++) yield f(i); };
const big = BigInt64Array.from({ length: 800 }, (_, i) => BigInt((i * 7919) % 811));
const getters = (n, f) => { const o = {}; for (let i = 0; i < n; i++) Object.defineProperty(o, `k${i}`, { get: () => f(i), enumerable: true }); return o; };

/** Arrays this long are kept in another way at first. */
const LONG = 70_000, long = Array.from({ length: LONG }, (_, i) => i);
const commas = long.join();
const whole = (made) => made.length === LONG && made.join() === commas;

export const checks = {
  "map, filter": alike((g) => list.map((x) => g({ x })).filter((o) => g(o).x % 2)),
  "sort": alike((g) => list.map((x) => ({ x: (x * 7919) % N })).sort((a, b) => g(a).x - g(b).x)),
  "sort by objects": alike((g) => list.map((x) => (x * 7919) % N).sort((a, b) => ({ valueOf: () => g(a) - b }))),
  "toSorted of getters": alike((g) => { const o = { length: 900 }; for (let i = 0; i < 900; i++) Object.defineProperty(o, i, { get: () => g({ v: (i * 7) % 900 }) }); return Array.prototype.toSorted.call(o, (a, b) => g(a).v - g(b).v); }),
  "reduce, flatMap, from": alike((g) => [list.reduce((a, x) => g([x, a[1] + 1]), [0, 0]), list.reduceRight((a, x) => g([x, a[1] + 1]), [0, 0]), list.flatMap((x) => [g({ x }), x]), Array.from(list, (x) => g({ x })), Array.from(each(N, (x) => g({ x })), (x) => g([x]))]),
  "typed arrays": alike((g) => [[...big.slice().sort((a, b) => (g(a) < b ? -1 : a > b ? 1 : 0))], [...big.map((x) => g(x) * 3n)], big.reduce((a, x) => g(a) + x, 0n), [...big.filter((x) => g(x) % 2n)], [...BigInt64Array.from(big, (x) => g(x) + 1n)]]),
  "groupBy": alike((g) => [Map.groupBy(list, (x) => g(`k${x % 9}`)), Object.groupBy(list, (x) => g(`k${x % 9}`)), Map.groupBy(each(N, (i) => g({ i })), (o) => g(o).i % 5)]),
  "new Map, Set, fromEntries": alike((g) => [new Map(each(N, (x) => g([{ x }, { y: x }]))), new Set(each(N, (x) => g({ x }))), Object.fromEntries(each(N, (x) => g([`k${x}`, { x }])))]),
  "a Map with its own set": alike((g) => { class M extends Map { set(k, v) { return super.set(g(`q${k}`), { v }); } } return new M(list.map((x) => [x, x])); }),
  "replace": alike((g) => ["abc".repeat(N).replace(/b/g, (m, i) => g(`<${i}>`)), "abc".repeat(N).replaceAll("b", (m, i) => g(`<${i}>`))]),
  "JSON": alike((g) => [JSON.parse(JSON.stringify(list.map((x) => ({ x }))), (k, v) => (typeof v === "number" ? g({ v }) : v)), JSON.stringify(list, (k, v) => (typeof v === "number" ? g({ v: `${v}` }).v : v)), JSON.stringify(list.map((x) => ({ toJSON: () => g({ x }) })))]),
  "iterator helpers": alike((g) => [Iterator.from(list).map((x) => g({ x })).filter((o) => o.x % 3).flatMap((o) => [o, g([o])]).drop(5).take(2000).toArray(), list.values().reduce((a, x) => g([x, a[1] + 1]), [0, 0]), list.values().map((x) => g({ x })).find((o) => o.x === 2500)]),
  "set methods": alike((g) => [new Set(list).union({ size: N, has: () => false, keys: () => each(N, (i) => g(`z${i}`)) }), new Set(list).intersection({ size: 1e6, has: (x) => g({ x }).x % 2 === 0, keys: () => each(0, g) })]),
  "getters": alike((g) => { const o = getters(1500, (i) => g({ i })); return [Object.assign({}, o), { ...o }, Object.entries(o), Object.values(o), Object.defineProperties({}, getters(1500, (i) => g({ value: { i }, enumerable: true })))]; }),
  "text of objects": alike((g) => [list.map((x) => ({ toString: () => g(`j${x}`) })).join(), list.map((x) => `${{ toString: () => g(`t${x}`) }}|${{ toString: () => g(`u${x}`) }}`)]),

  "long map": () => whole(long.map((x) => x + 1).map((x) => x - 1)),
  "long map of a new array": () => whole(new Array(LONG).fill(1).map((x, i) => i)),
  "long map of holes": () => { const a = new Array(LONG); a[LONG - 1] = 1; const b = a.map((x) => x + 1); return b.length === LONG && !(0 in b) && b[LONG - 1] === 2; },
  "long copies": () => [long.slice(), long.filter(() => true), [...long], Array.from(long), long.concat(), long.toSorted((a, b) => a - b), long.toReversed().reverse(), long.flat(), long.values().toArray(), structuredClone(long), JSON.parse(JSON.stringify(long))].every(whole),

  "async generators that only their caller waits for": async () => {
    const work = () => { for (let k = 0; k < 300; k++) sink += k; new Uint8Array(1e6); };
    const kinds = [
      async function* () { await 0; work(); },
      async function* () { await 0; for (let k = 0; k < 300; k++) sink += k; new Uint8Array(1e6); },
      async function* () { for await (const [x = 3] of [[,]]) work(x); },
      async function* (i) { await 0; work(); yield i; },
    ];
    let done = 0, made = 0;
    for (const run of kinds) for (let round = 0; round < 10; round++) {
      for (let i = 0; i < 20; i++) { made++; run(i).next().then(() => done++); }
      for (let i = 0; i < 20 && done < made; i++) await new Promise((next) => setTimeout(next, 1));
    }
    return done === made || `${done} of ${made}`;
  },

  "extends Iterator": () => { class I extends Iterator { n = 0; next() { return { value: this.n++, done: this.n > 4 }; } } return new I().map((x) => x * 2).toArray().join() === "0,2,4,6" && new I() instanceof Iterator; },
  "extends WeakRef": () => { class W extends WeakRef { get x() { return this.deref().x; } } const o = { x: 1 }; return new W(o).x === 1; },
  "helpers close their source": () => { let closed = 0; const source = { __proto__: Iterator.prototype, next: () => ({ value: 1, done: false }), return: () => { closed++; return {}; } }; try { source.map(1); } catch { closed += 10; } try { source.take(-1); } catch { closed += 10; } source.some((x) => x === 1); return closed === 23; },

  "transfer": () => { const a = new Uint8Array([1, 2, 3]), from = a.buffer; const b = from.transfer(5), c = b.transferToFixedLength(2); return a.length === 0 && from.detached && b.detached && !c.detached && new Uint8Array(c).join() === "1,2"; },
  "a buffer that goes away": () => {
    // Every method of every view, while one of its arguments detaches the buffer.
    const views = [Uint8Array, Int16Array, Float64Array, BigInt64Array, DataView, Buffer]; // Node ends its process here, over the Buffer.
    let calls = 0;
    for (const View of views) {
      const make = () => (View === Buffer ? Buffer.from(new ArrayBuffer(64)) : new View(new ArrayBuffer(64)));
      const names = new Set();
      for (let o = Object.getPrototypeOf(make()); o !== Object.prototype; o = Object.getPrototypeOf(o)) for (const k of Reflect.ownKeys(o)) if (k !== "constructor") names.add(k);
      for (const name of names) for (let at = -1; at < 4; at++) for (const plain of [0, 1, 5n, "ff"]) {
        const view = make();
        const detach = () => { if (!view.buffer.detached) view.buffer.transfer(); };
        const args = [plain, plain, plain, plain];
        if (at < 0) detach(); else args[at] = calls % 2 ? { valueOf: () => (detach(), plain), toString: () => (detach(), "abab"), get length() { detach(); return 2; } } : () => (detach(), plain);
        calls++;
        try { view[name](...args); } catch {}
      }
      for (const write of [(v, t) => { v[0] = t; }, (v, t) => v.set([t, 1]), (v, t) => new TextEncoder().encodeInto(t, v), (v, t) => new View(v.buffer, t)]) {
        const view = make();
        try { write(view, { valueOf: () => (view.buffer.transfer(), 1), toString: () => (view.buffer.transfer(), "text") }); } catch {}
      }
    }
    return calls > 1000;
  },

  "calls: without an end through a getter, a conversion or nested JSON they are a RangeError": () => {
    const deep = (x) => { for (let i = 0; i < 200; i++) x = [x]; return x; };
    const getter = { get a() { return getter.a; } }, text = { toString: () => `${text}` };
    const json = () => JSON.stringify(deep({ toJSON: json })), parse = () => JSON.parse("[".repeat(900) + "]".repeat(900), parse);
    return [() => getter.a, () => `${text}`, json, parse].every((run) => { try { run(); return false; } catch (e) { return e instanceof RangeError; } });
  },

  "calls: a function has the text it was written with": () => String(function named(a) { return a + 1; }) === "function named(a) { return a + 1; }",

  "patterns: halves of a pair find the character": () => "a😀b".replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "_") === "a_b",
};

export const kept = {};
