// `GET /` runs every check and answers `{name: "ok" or what went wrong}`. The other paths are for
// tests/e2e.sh, which stops programs and processes from outside.
import { DurableObject } from "cloudflare:workers";

const refused = (what, run) => {
  try { run(); } catch (e) { return null; }
  return what + " was allowed";
};
const equal = (what, got, want) => JSON.stringify(got) === JSON.stringify(want) ? null : what + ": got " + JSON.stringify(got);

const atTopLevel = [Date.now(), performance.now()];
const topLevelFetch = fetch("http://localhost").catch((e) => e.message.includes("global scope"));
for (const run of [() => setTimeout(() => {}, 1), () => crypto.randomUUID()]) {
  try { atTopLevel.push(run()); } catch (e) { atTopLevel.push(e.message.includes("global scope")); }
}
let copies = 0;

export class Other extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => { this.ready = (await ctx.storage.get("ready")) ?? "first"; });
  }
  async echo(v) { return { v, ready: this.ready, name: this.ctx.id.name }; }
  async fail() { this.ctx.storage.kv.put("before", 1); throw new RangeError("told you"); }
  async before() { return this.ctx.storage.kv.get("before"); }
  async callBack(name) { return await this.env.PROBE.getByName(name).ping(); }
  async interleave() {
    const log = [];
    const step = async (ms) => { log.push("in " + ms); await scheduler.wait(ms); log.push("out " + ms); };
    await Promise.all([step(30), step(20), step(10)]);
    return { log };
  }
  later() {
    this.ctx.waitUntil((async () => { await scheduler.wait(20); this.ctx.storage.kv.put("done", true); })());
    return "now";
  }
  done() { return this.ctx.storage.kv.get("done") ?? null; }
  remember(n) { this.sum = (this.sum ?? 0) + n; return this.sum; }
  async fetch(request) {
    const b = await request.bytes();
    return new Response(b.reverse(), { status: 201, headers: { "x-method": request.method } });
  }
}

export class Slow extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      await scheduler.wait(20);
      if (ctx.id.name === "broken") throw new Error("not today");
      this.open = true;
    });
  }
  ready() { return this.open === true; }
}

export class Probe extends DurableObject {
  ping() { return "pong"; }

  sql() {
    const { sql } = this.ctx.storage;
    sql.exec("CREATE TABLE IF NOT EXISTS t(i INTEGER, r REAL, s TEXT, b BLOB, n TEXT)");
    sql.exec("DELETE FROM t");
    const w = sql.exec("INSERT INTO t VALUES (?, ?, ?, ?, ?)", 7, 1.5, "it's \u{1F980}", new Uint8Array([0, 255, 10]), null);
    const row = sql.exec("SELECT * FROM t").one();
    const big = sql.exec("SELECT ? AS s", "x".repeat(200000)).one().s.length;
    const dup = sql.exec("SELECT 1 AS a, 2 AS a").toArray();
    const proto = sql.exec('SELECT 1 AS "__proto__"').one();
    const blob = sql.exec("SELECT zeroblob(3) AS b").one().b;
    const blobRaw = sql.exec("SELECT x'00ff' AS b").raw().next().value[0];
    const nextRow = sql.exec("SELECT 42 AS answer").next().value;
    return [
      equal("rowsWritten", w.rowsWritten, 1),
      equal("row", [row.i, row.r, row.s, [...new Uint8Array(row.b)], row.n], [7, 1.5, "it's \u{1F980}", [0, 255, 10], null]),
      equal("raw", [...sql.exec("SELECT i, r FROM t").raw()], [[7, 1.5]]),
      equal("200 KB answer", big, 200000),
      equal("a duplicate column keeps the last value", [dup, Object.keys(dup[0])], [[{ a: 2 }], ["a"]]),
      equal("a __proto__ column is an own property", [Object.hasOwn(proto, "__proto__"), proto["__proto__"], Object.getPrototypeOf(proto) === Object.prototype], [true, 1, true]),
      equal("a blob reads as bytes", [blob instanceof ArrayBuffer, [...new Uint8Array(blob)]], [true, [0, 0, 0]]),
      equal("a blob reads as bytes raw", [blobRaw instanceof ArrayBuffer, [...new Uint8Array(blobRaw)]], [true, [0, 255]]),
      equal("next reads one row", nextRow, { answer: 42 }),
      refused("a missing parameter", () => sql.exec("SELECT ?")),
      refused("one() on no rows", () => sql.exec("SELECT 1 WHERE 0").one()),
    ];
  }

  // An event may end before a cursor does. The next one can write, and read on.
  async cursors() {
    const { sql } = this.ctx.storage, next = () => new Promise((done) => setTimeout(done, 1));
    sql.exec("DROP TABLE IF EXISTS c; CREATE TABLE c(i)");
    for (let i = 0; i < 5; i++) sql.exec("INSERT INTO c VALUES (?)", i);
    const open = sql.exec("SELECT i FROM c ORDER BY i"), left = sql.exec("SELECT i FROM c");
    const wide = sql.exec("SELECT hex(zeroblob(9999)) FROM c, c d, c e, c f, c g");
    for (const _ of left) break;
    for (const _ of wide) break;
    const seen = [open.next().value.i];
    await next();
    sql.exec("DELETE FROM c WHERE i > 2");
    seen.push(open.next().value.i);
    await next();
    const all = sql.exec("SELECT i FROM c").raw();
    seen.push(...open.toArray().map((row) => row.i), open.next().done, all.next().value[0]);
    sql.exec("INSERT INTO c VALUES (9)");
    return [equal("rows", seen, [0, 1, 2, 3, 4, true, 0]), equal("rows seen while writing", [...all].flat(), [1, 2, 9]),
      refused("what is too large to keep", () => wide.toArray())];
  }

  kv() {
    const { kv } = this.ctx.storage;
    for (const k of ["a", "b/1", "b/2", "b/3", "c"]) kv.put(k, { k });
    return [
      equal("get", kv.get("b/2"), { k: "b/2" }),
      equal("missing", kv.get("nope") === undefined, true),
      equal("prefix", [...kv.list({ prefix: "b/" }).keys()], ["b/1", "b/2", "b/3"]),
      equal("reverse limit", [...kv.list({ reverse: true, limit: 2 }).keys()], ["c", "b/3"]),
      equal("range", [...kv.list({ start: "b/1", end: "b/3" }).keys()], ["b/1", "b/2"]),
      equal("delete", [kv.delete("a"), kv.delete("a")], [true, false]),
    ];
  }

  async transactions() {
    const { storage } = this.ctx;
    storage.kv.put("t", 1);
    const e = refused("a failed transaction", () => storage.transactionSync(() => { storage.kv.put("t", 2); throw new Error("no"); }));
    storage.transactionSync(() => storage.kv.put("u", 3));
    storage.sql.exec("CREATE TABLE IF NOT EXISTS gone(x)");
    const kept = [storage.kv.get("t"), storage.kv.get("u")];
    await storage.deleteAll();
    return [e, equal("values", kept, [1, 3]), equal("after deleteAll", storage.kv.get("u") === undefined, true),
      refused("a dropped table", () => storage.sql.exec("SELECT * FROM gone"))];
  }

  async alarms() {
    const { storage } = this.ctx;
    await storage.setAlarm(9e12);
    const set = await storage.getAlarm();
    await storage.deleteAlarm();
    return [equal("set", set, 9e12), equal("deleted", await storage.getAlarm(), null)];
  }

  // The engine's own table holds the VM snapshot: writing it would forge trusted state.
  escapeSql() {
    const { sql } = this.ctx.storage;
    return [
      "SELECT * FROM _blade_meta", 'UPDATE "_BLADE_meta" SET snapshot = NULL', "DROP TABLE [_blade_kv]",
      "ATTACH '/data/alarms.sqlite' AS a", "VACUUM INTO '/data/x'", "PRAGMA synchronous=OFF", "COMMIT", "ROLLBACK", "BEGIN",
      "/**/PRAGMA synchronous=OFF", "SELECT 1; COMMIT", "SELECT 1; PRAGMA synchronous=OFF", "", ";",
      "CREATE TRIGGER x AFTER INSERT ON _blade_kv BEGIN SELECT 1; END",
    ].map((q) => refused(q, () => sql.exec(q)));
  }

  escapeVm() {
    return [
      equal("globals", [typeof process, typeof Bun, refused("require fs", () => { const r = require; r("fs"); }), typeof Proxy],
        ["undefined", "undefined", null, "function"]),
      refused("eval()", () => eval("1")),
      refused("Function()", () => Function("return 1")()),
      refused("a function's constructor", () => (() => {}).constructor("return 1")()),
      refused("random overflow", () => __bless_random(1e9)),
      refused("unknown kv op", () => __blade_kv("nope")),
      refused("a non-array", () => __blade_sql("SELECT 1", "x")),
      refused("bad alarm", () => __blade_alarm("set", "soon")),
    ];
  }

  // The engine must refuse these. Nothing answers a frame the runtime did not send, so e2e.sh also
  // looks for files that should not be there.
  forgedFrames() {
    const id = "0".repeat(64);
    const forge = (head) => { __blade_send("[]", JSON.stringify(head)); return null; };
    return [
      ...["../../etc/passwd", "a".repeat(63) + "/", "A".repeat(64), ""].map((obj) =>
        forge({ t: "req", id: 900001, to: { cls: "Probe", obj }, kind: "rpc", method: "ping" })),
      ...["../Probe", "Nope", "$KV", "@"].map((cls) => forge({ t: "req", id: 900002, to: { cls, obj: id }, kind: "rpc", method: "ping" })),
      forge({ t: "req", id: 900003, to: "worker", kind: "event", method: "queue" }),
      forge({ t: "req", id: 900004 }), forge({ t: "req", id: 900005, to: 7, kind: [], body: "x" }),
      ...[1, 2].map(() => forge({ t: "req", id: 900006, to: { cls: "Other", obj: id }, kind: "http", url: 1, method: {}, headers: 5, body: 77 })),
      ...Array.from({ length: 8 }, () => { __blade_send(new Uint8Array(65536), JSON.stringify({ t: "data", sid: 77 })); return null; }),
      forge({ t: "end", sid: 77, error: {} }),
      forge({ t: "res", id: 1 }), forge({ t: "data", sid: 1 }), forge({ t: "credit", sid: -1, bytes: 1e300 }),
      forge({ t: "ws-msg", ws: "Other/" + id + "/1", text: true }), forge({ t: "ready" }), forge([]), forge(null),
      refused("a frame that is not JSON", () => __blade_send("", "{")),
      refused("a 2 MiB frame", () => __blade_send("x".repeat(2097152), "{}")),
    ];
  }

  random() {
    const a = crypto.getRandomValues(new Uint8Array(32)).toHex();
    const b = crypto.getRandomValues(new Uint8Array(32)).toHex();
    return [equal("distinct", a !== b, true), equal("uuid", /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(crypto.randomUUID()), true)];
  }

  async plain() {
    const stub = this.env.PLAIN.get(this.env.PLAIN.newUniqueId());
    const first = await (await stub.fetch("http://do/a")).json();
    const second = await (await stub.fetch("http://do/b")).json();
    return [
      equal("fetch", [first, second], [{ count: 1, path: "/a" }, { count: 2, path: "/b" }]),
      equal("no RPC methods on a plain class", typeof stub.hidden, "function"),
      refused("a plain method as RPC", () => stub.hidden()),
    ];
  }

  async calls(self) {
    const other = this.env.OTHER.getByName("o");
    const caught = await other.fail().then(() => "nothing", (e) => e.name + " " + e.message);
    const both = await Promise.all([other.echo(1), this.env.OTHER.getByName("p").echo([2])]);
    const res = await other.fetch("http://do/x", { method: "POST", body: new Uint8Array([1, 2, 250]) });
    const long = "\u00e9".repeat(3000000);
    const echoed = await other.echo(long);
    return [
      equal("error", caught, "RangeError told you"),
      equal("a write before a throw stays", await other.before(), 1),
      equal("parallel", both, [{ v: 1, ready: "first", name: "o" }, { v: [2], ready: "first", name: "p" }]),
      equal("fetch", [res.status, res.headers.get("x-method"), [...await res.bytes()]], [201, "POST", [250, 2, 1]]),
      equal("a call cycle", await other.callBack(self), "pong"),
      equal("6 MB there and back", echoed.v === long, true),
      refused("a handler as a method", () => other.alarm()),
    ];
  }

  async interleaving() {
    const { log } = await this.env.OTHER.getByName("i").interleave();
    return [equal("order", log, ["in 30", "in 20", "in 10", "out 10", "out 20", "out 30"])];
  }

  async clocks() {
    const [from, perf] = [Date.now(), performance.now()];
    for (let i = 0; i < 200_000; i++);
    const [spun, later] = [Date.now() - from, performance.now() - perf];
    await scheduler.wait(20);
    const waited = Date.now() - from;
    return [equal("while busy", [spun, later], [0, 0]), waited >= 20 && waited < 5000 ? null : "waited " + waited,
      Math.abs(new Date() - Date.parse(new Date().toUTCString())) < 1000 ? null : "Date is off"];
  }

  // It ran once, before any object: nobody's changes to it are seen by others.
  async topLevel(what) {
    if (what === "count") return [++copies, Math.random()];
    const [a, b] = [await this.env.PROBE.getByName("a").topLevel("count"), await this.env.PROBE.getByName("b").topLevel("count")];
    return [equal("no I/O", [...atTopLevel, await topLevelFetch], [0, 0, true, true, true]), equal("copies", a[0], b[0]), a[1] === b[1] ? "equal randomness" : null];
  }

  async timers() {
    const seen = [];
    const cleared = setTimeout(() => seen.push("cleared"), 1);
    clearTimeout(cleared);
    setTimeout((a, b) => seen.push(a + b), 2, "with ", "arguments");
    const every = setInterval(() => { seen.push("tick"); if (seen.length >= 5) clearInterval(every); }, 3);
    await scheduler.wait(40);
    return [equal("fired", seen, ["with arguments", "tick", "tick", "tick", "tick"])];
  }

  // The VM collects between turns: what only a resolver, a generator or the code refers to must stay.
  async garbage() {
    const seen = [];
    const wakers = [];
    const nap = () => new Promise((resolve) => { wakers.push(resolve); });
    const waiting = async function* () { for (let i = 0; ; i++) { await nap(); yield i; } };
    (async () => { seen.push("await " + await nap()); })();
    (async () => { for await (const i of waiting()) seen.push("yield " + i); })();
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 50; i++) new Uint8Array(200000).fill(1);
      await scheduler.wait(1);
      for (const wake of wakers.splice(0)) wake(round);
      await scheduler.wait(1);
    }
    const literals = ["é", "\u{1f600}", `ő${1}`, /ü/.source].map((s) => s.length);
    // Three times the memory a program may have, each piece captured for a moment.
    const captured = [];
    for (let i = 0; i < 200; i++) {
      const piece = new Uint8Array(1000000);
      captured[0] = () => piece.length;
      if (i % 50 === 0) await scheduler.wait(1);
    }
    // A collection comes during every one of these callbacks.
    const litter = (value) => { for (let i = 0; i < 20000; i++) ({ i }); return value; };
    const during = [
      [...Uint8Array.from({ length: 3 }, (_, i) => litter(i))],
      Array.from("aé", (c) => litter({ c })),
      "xy".replace(/./g, (c) => litter(c + "é")),
      Object.groupBy([1, 2], (x) => litter("k" + x)),
      [3, 1, 2].reduce((all, x) => litter([...all, x]), []),
      JSON.parse('[1,{"a":2}]', (key, value) => litter(typeof value === "number" ? { value } : value)),
      (function () { litter(); return arguments[0]; })({ a: 1 }),
    ];
    return [
      equal("resumed", seen, ["await 0", "yield 0", "yield 1"]), equal("literals", literals, [1, 2, 2, 1]), equal("captured", captured[0](), 1000000),
      equal("callbacks", during, [[0, 1, 2], [{ c: "a" }, { c: "é" }], "xéyé", { k1: [1], k2: [2] }, [3, 1, 2], [{ value: 1 }, { a: { value: 2 } }], { a: 1 }]),
    ];
  }

  async waitUntil() {
    const other = this.env.OTHER.getByName("w" + crypto.randomUUID());
    const answer = await other.later();
    const before = await other.done();
    await scheduler.wait(40);
    return [equal("answered first", [answer, before], ["now", null]), equal("then finished", await other.done(), true)];
  }

  async gates() {
    const slow = this.env.SLOW.getByName(crypto.randomUUID());
    const broken = this.env.SLOW.getByName("broken");
    const why = () => broken.ready().then(() => "opened", (e) => e.message);
    return [
      equal("events wait for the constructor", await Promise.all([slow.ready(), slow.ready()]), [true, true]),
      equal("a failed constructor", [await why(), await why()], ["not today", "not today"]),
    ];
  }

  async hibernation() {
    const other = this.env.OTHER.getByName("memory");
    return [equal("two calls share memory", [await other.remember(1), await other.remember(1)].map((n, i, all) => n - all[0]), [0, 1])];
  }

  hog() { const all = []; for (;;) all.push(new Array(1000).fill(all.length)); }
  slowSql() {
    const { sql } = this.ctx.storage;
    sql.exec("CREATE TABLE IF NOT EXISTS n(x)");
    for (let i = 0; i < 400; i++) sql.exec("INSERT INTO n VALUES (?)", i);
    return sql.exec("SELECT sum(a.x * b.x * c.x * d.x) AS s FROM n a, n b, n c, n d").one();
  }
  spin() { for (;;) {} }
  async poison() {
    this.ctx.storage.kv.put("poison", 0);
    await this.ctx.storage.setAlarm(Date.now());
    return [null];
  }
  poisoned() { return this.ctx.storage.kv.get("poison") ?? null; }
  // Both wait for another event of this object, with nothing else under way.
  waitForRequest() { return new Promise((done) => { this.done = done; }); }
  waitForAlarm() { this.ctx.storage.setAlarm(Date.now() + 100); return this.waitForRequest(); }
  wake(by) { this.done(by); }
  async alarm() {
    if (this.done) return this.wake("alarm");
    this.ctx.storage.kv.put("poison", 1);
    for (;;) {}
  }
}

export class Plain {
  // No DurableObject parent: fetch works, but no other method is callable.
  constructor(ctx, env) {
    this.ctx = ctx;
  }
  async fetch(request) {
    const count = ((await this.ctx.storage.get("n")) ?? 0) + 1;
    await this.ctx.storage.put("n", count);
    return Response.json({ count, path: new URL(request.url).pathname });
  }
  async hidden() { return "must not be reachable"; }
}

const CHECKS = ["sql", "cursors", "kv", "transactions", "alarms", "escapeSql", "escapeVm", "forgedFrames", "random", "plain", "calls",
  "interleaving", "clocks", "topLevel", "timers", "garbage", "waitUntil", "gates", "hibernation"];

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname.slice(1);
    const probe = env.PROBE.getByName("probe");
    if (path === "") {
      const results = {};
      for (const name of CHECKS) {
        const bad = await probe[name]("probe").then((all) => all.filter((x) => x !== null).join("; "), String);
        results[name] = bad === "" ? "ok" : bad;
      }
      results["worker storage"] = refused("storage", () => __blade_kv("get", "x")) ?? "ok";
      const forever = () => forever() + 1;
      results["endless recursion"] = refused("recursion", forever) ?? "ok";
      return Response.json(results);
    }
    if (path === "echo") {
      return new Response(request.body, { status: 202, headers: { "x-got": request.headers.get("x-sent") ?? "", "content-length": "999" } });
    }
    if (path === "throw") throw new Error("a secret");
    if (path === "waiting") {
      const waiting = env.PROBE.getByName("waiting");
      const first = waiting.waitForRequest();
      await waiting.wake("request");
      return Response.json([await first, await waiting.waitForAlarm()]);
    }
    if (path === "never") await new Promise(() => {});
    return Response.json(await probe[path]() ?? null);
  },
};
