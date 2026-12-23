// Checks for _encode/_decode, through RPC and storage: arguments cross _encode on the
// way in and _decode on the way out, results the other way round, and kv rows hold the
// encoded form, which forge() writes without encoding.
import { assert, eq, same, throwsName } from "./helpers.js";

export const checks = [
  ["plain data stores as itself", async (web) => {
    for (const v of [null, true, false, 0, 42, -1.5, "", "hi", [], [1, "a", null], {}, { a: 1, b: [true] }]) {
      await web.store(v, "plain");
      eq(await web.raw("plain"), JSON.stringify(v));
      same(await web.store(v, "plain"), v);
    }
  }],

  ["undefined at the top, in objects and in arrays", async (web) => {
    eq(await web.echo(undefined), undefined);
    const o = await web.echo({ a: undefined, b: 1 });
    assert("a" in o, "key kept");
    eq(o.b, 1);
    same(o.a, undefined);
    const a = await web.echo([undefined]);
    eq(a.length, 1);
    assert(0 in a, "item kept");
    eq(await web.forge("u", '{"$":"undef"}'), undefined);
  }],

  ["holes stay holes", async (web) => {
    const d = await web.echo([1, , 3]);
    eq(d.length, 3);
    assert(0 in d && !(1 in d) && 2 in d, "hole kept");
    same(d[0], 1);
    same(d[2], 3);
  }],

  ["non-finite numbers and negative zero", async (web) => {
    const d = await web.echo({ a: NaN, b: Infinity, c: -Infinity, d: -0, e: 0 });
    assert(Number.isNaN(d.a), "nan");
    eq(d.b, Infinity);
    eq(d.c, -Infinity);
    assert(Object.is(d.d, -0), "negzero");
    assert(Object.is(d.e, 0) && 1 / d.e === Infinity, "zero stays");
    same(await web.echo(NaN), NaN);
    assert(Object.is(await web.echo(-0), -0), "top negzero");
  }],

  ["bigint", async (web) => {
    same(await web.echo(123n), 123n);
    same(await web.echo(-(2n ** 100n)), -(2n ** 100n));
    same(await web.echo({ big: 0n }), { big: 0n });
  }],

  ["dates", async (web) => {
    const d = await web.echo(new Date(1720000000000));
    assert(d instanceof Date, "date");
    eq(d.getTime(), 1720000000000);
    const bad = await web.echo(new Date(NaN));
    assert(bad instanceof Date && Number.isNaN(bad.getTime()), "invalid date");
  }],

  ["regexps", async (web) => {
    const d = await web.echo(/ab+c/gi);
    assert(d instanceof RegExp, "regexp");
    eq(d.source, "ab+c");
    eq(d.flags, "gi");
    eq(d.lastIndex, 0);
    const r = /x/g;
    r.lastIndex = 2;
    eq((await web.echo(r)).lastIndex, 2);
  }],

  ["maps and sets", async (web) => {
    const m = await web.echo(new Map([["a", 1], [2, { b: [true] }]]));
    assert(m instanceof Map, "map");
    same([...m.entries()], [["a", 1], [2, { b: [true] }]]);
    const s = await web.echo(new Set([1, "a", null]));
    assert(s instanceof Set, "set");
    same([...s], [1, "a", null]);
  }],

  ["errors keep name, message, cause and type", async (web) => {
    const d = await web.echo(new TypeError("bad", { cause: 42 }));
    assert(d instanceof TypeError, "type");
    assert(d instanceof Error, "error");
    eq(d.message, "bad");
    eq(d.cause, 42);
    assert(await web.echo(new RangeError("out")) instanceof RangeError, "range");
    assert(await web.echo(new SyntaxError("s")) instanceof SyntaxError, "syntax");
    const custom = await web.echo(Object.assign(new Error("x"), { code: "E1" }));
    eq(custom.message, "x");
    eq(custom.code, "E1");
    const agg = await web.echo(new AggregateError([1, 2], "many"));
    assert(agg instanceof AggregateError, "aggregate");
    eq(agg.message, "many");
    same(agg.errors, [1, 2]);
    const named = await web.echo(Object.assign(new Error("q"), { name: "Custom" }));
    eq(named.name, "Custom");
    eq(named.message, "q");
  }],

  ["buffers and every view", async (web) => {
    const ab = new ArrayBuffer(3);
    new Uint8Array(ab).set([0, 255, 10]);
    const buf = await web.echo(ab);
    assert(buf instanceof ArrayBuffer, "ab");
    same([...new Uint8Array(buf)], [0, 255, 10]);
    const kinds = [
      [Int8Array, [-5, 0, 5]], [Uint8Array, [0, 1, 255]], [Uint8ClampedArray, [0, 300]],
      [Int16Array, [-700, 700]], [Uint16Array, [0, 70000]], [Int32Array, [-70000, 70000]],
      [Uint32Array, [0, 4000000000]], [Float32Array, [0.5, -1.25]], [Float64Array, [0.1, -1e300]],
      [BigInt64Array, [1n, -2n]], [BigUint64Array, [0n, 3n]],
    ];
    for (const [C, vals] of kinds) {
      const d = await web.echo(new C(vals));
      assert(d instanceof C, "kind kept");
      same([...d], [...new C(vals)]);
    }
    const bytes = new Uint8Array([9, 8, 7, 6]);
    const dv = await web.echo(new DataView(bytes.buffer, 1, 2));
    assert(dv instanceof DataView, "dv");
    eq(dv.byteLength, 2);
    eq(dv.getUint8(0), 8);
    eq(dv.getUint8(1), 7);
  }],

  ["nested mixes", async (web) => {
    const v = {
      d: new Date(5), re: /z/, m: new Map([[1, new Set([NaN])]]),
      b: new Uint8Array([1]).buffer, n: -0, u: undefined,
    };
    const d = await web.echo(v);
    assert(d.d instanceof Date && d.d.getTime() === 5, "date");
    assert(d.m instanceof Map && d.m.get(1) instanceof Set, "map set");
    assert(Number.isNaN([...d.m.get(1)][0]), "nan in set");
    assert(d.b instanceof ArrayBuffer, "buffer");
    assert(Object.is(d.n, -0), "negzero");
    assert("u" in d, "undefined kept");
  }],

  ["shared references stay shared", async (web) => {
    const o = { x: 1 };
    const d = await web.echo([o, o, { o }]);
    assert(d[0] === d[1] && d[0] === d[2].o, "shared");
    const ab = new ArrayBuffer(2);
    const e = await web.echo([ab, ab]);
    assert(e[0] === e[1], "shared buffer");
    const m = new Map();
    m.set("k", o);
    const f = await web.echo([o, m]);
    assert(f[0] === f[1].get("k"), "shared across kinds");
  }],

  ["cycles through maps come back as cycles", async (web) => {
    const m = new Map();
    m.set("m", m);
    const d = await web.echo(m);
    assert(d instanceof Map && d.get("m") === d, "map cycle");
    const a = {};
    const mm = new Map();
    mm.set("a", a);
    a.mm = mm;
    const e = await web.echo(a);
    assert(e.mm instanceof Map && e.mm.get("a") === e, "mediated cycle");
  }],

  ["what looks like the encoding round-trips as data", async (web) => {
    for (const v of [
      { $: "undef" }, { $: "map", v: [] }, { $: "def", id: 0, v: 1 }, { $: "ref", id: 5 },
      { a: { $: "hole" } }, { $: "bogus-tag" }, { $: 42 }, { $: null },
    ]) {
      same(await web.echo(v), v);
    }
    const m = await web.echo(new Map([[["$"], [{ $: "map" }]]]));
    const entries = [...m.entries()];
    same(entries[0][0], ["$"]);
    same(entries[0][1], [{ $: "map" }]);
  }],

  ["uncloneables name what and where", async (web) => {
    // RPC arguments travel as one array, so every path starts with the argument index.
    const e1 = await throwsName(() => web.echo({ a: [0, 1, { b: () => {} }] }), "TypeError", "$[0].a[2].b");
    assert(e1.message.indexOf("function") >= 0, "names functions");
    // Only the well-known symbols exist; one of them stands in for any symbol value.
    await throwsName(() => web.echo({ s: Symbol.iterator }), "TypeError", "$[0].s");
    await throwsName(() => web.echo({ p: Promise.resolve() }), "TypeError", "$[0].p");
    class Foo {
      constructor() {
        this.x = 1;
      }
    }
    const e4 = await throwsName(() => web.echo({ f: new Foo() }), "TypeError", "$[0].f");
    assert(e4.message.indexOf("Foo") >= 0, "names the class");
    await throwsName(() => web.echo([new Map([[1, new Set([() => {}])]])]), "TypeError", "$[0][0][0]");
    await throwsName(() => web.makeFn(), "TypeError", "$");
  }],

  ["hostile input never does worse than throw", async (web) => {
    for (const s of [
      "{", "", "[1,]", '{"$":"map"}', '{"$":"ref","id":9}', '{"$":"def","id":0}',
      '{"$":"date","v":"x"}', '{"$":"big","v":"1.5"}', '{"$":"re","s":"(","f":"zzz"}',
      '{"$":"re","s":"(","f":"g","l":0}', '{"$":"err","n":42}', '{"$":"arr","v":{}}',
      '{"$":"u8","v":42}', '{"$":"def","id":1,"v":{"$":"ref","id":0}}', '{"$":"ref","id":-1}',
      '{"$":"map","v":[[1]]}', '[1,{"$":"hole"}]', '{"$":"hole"}',
    ]) {
      let threw = false;
      try {
        await web.forge("hostile-" + s.length + "-" + s.slice(2, 8), s);
      } catch (e) {
        threw = true;
        assert(e.name === "TypeError" || e.name === "SyntaxError", "a clone error, got " + e.name);
      }
      assert(threw, "throws for " + s);
    }
  }],

  ["unknown tags and extra keys stay plain data", async (web) => {
    same(await web.forge("u1", '{"$":"from-the-future"}'), { $: "from-the-future" });
    same(await web.forge("u2", '{"$":"undef","extra":[1,2]}'), undefined);
    same(await web.forge("u3", '{"$":42}'), { $: 42 });
    same(await web.forge("u4", '[1,{"$":"undef"}]'), [1, undefined]);
  }],

  ["no prototype is touched and none leaks", async (web) => {
    const d = await web.forge("p1", '{"__proto__":{"polluted":true},"a":1}');
    eq(d.a, 1);
    assert(Object.hasOwn(d, "__proto__"), "own data");
    same(d["__proto__"], { polluted: true });
    eq(await web.echo({}.polluted), undefined);
    assert({}.x === undefined, "still clean");
  }],

  ["matches structuredClone where both apply", async (web) => {
    for (const v of [
      null, 1, -0, "s", true, undefined, [1, [2]], { a: { b: 1 } }, new Date(9), /r/g,
      new Map([["k", "v"]]), new Set([1]), new Error("e"), new Uint8Array([7]).buffer,
    ]) {
      same(await web.echo(v), structuredClone(v));
    }
  }],

  ["null prototypes and arguments survive", async (web) => {
    const n = await web.echo(Object.assign(Object.create(null), { a: 1 }));
    assert(Object.getPrototypeOf(n) === null, "null proto");
    eq(n.a, 1);
    function f() {
      return web.echo(arguments);
    }
    const a = await f(1, "x");
    assert(Array.isArray(a), "arguments become an array");
    same([...a], [1, "x"]);
  }],
];
