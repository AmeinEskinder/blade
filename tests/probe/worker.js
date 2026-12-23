// Each path answers `ok` or says what went wrong; tests/e2e.sh checks for `ok`.
import { DurableObject } from "cloudflare:workers";

const refused = (what, run) => {
  try { run(); } catch (e) { return null; }
  return what + " was allowed";
};
const equal = (what, got, want) => JSON.stringify(got) === JSON.stringify(want) ? null : what + ": got " + JSON.stringify(got);

export class Other extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => { this.ready = (await ctx.storage.get("ready")) ?? "first"; });
  }
  async echo(v) { return { v, ready: this.ready, name: this.ctx.id.name }; }
  async fail() { this.ctx.storage.kv.put("before", 1); throw new RangeError("told you"); }
  async before() { return this.ctx.storage.kv.get("before"); }
  async callBack(name) { return await this.env.PROBE.getByName(name).ping(); }
  bytes(request) { return request; }
  async fetch(request) {
    const b = await request.bytes();
    return new Response(b.reverse(), { status: 201, headers: { "x-method": request.method } });
  }
}

export class Probe extends DurableObject {
  ping() { return "pong"; }
  __secret() { return "leaked"; }

  sql() {
    const { sql } = this.ctx.storage;
    sql.exec("CREATE TABLE IF NOT EXISTS t(i INTEGER, r REAL, s TEXT, b BLOB, n TEXT)");
    sql.exec("DELETE FROM t");
    const w = sql.exec("INSERT INTO t VALUES (?, ?, ?, ?, ?)", 7, 1.5, "it's \u{1F980}", new Uint8Array([0, 255, 10]), null);
    const row = sql.exec("SELECT * FROM t").one();
    const big = sql.exec("SELECT ? AS s", "x".repeat(200000)).one().s.length;
    return [
      equal("rowsWritten", w.rowsWritten, 1),
      equal("row", [row.i, row.r, row.s, [...new Uint8Array(row.b)], row.n], [7, 1.5, "it's \u{1F980}", [0, 255, 10], null]),
      equal("raw", [...sql.exec("SELECT i, r FROM t").raw()], [[7, 1.5]]),
      equal("200 KB answer", big, 200000),
      refused("a missing parameter", () => sql.exec("SELECT ?")),
      refused("one() on no rows", () => sql.exec("SELECT 1 WHERE 0").one()),
    ];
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
      equal("globals", [typeof process, typeof Bun, refused("require fs", () => { const r = require; r("fs"); }), typeof eval, typeof Proxy],
        ["undefined", "undefined", null, "undefined", "undefined"]),
      refused("Function()", () => Function("return 1")()),
      refused("a function's constructor", () => (() => {}).constructor("return 1")()),
      refused("random overflow", () => __blade_random(1e9)),
      refused("unknown kv op", () => __blade_kv("nope")),
      refused("a non-array", () => __blade_sql("SELECT 1", "x")),
      refused("bad alarm", () => __blade_alarm("set", "soon")),
    ];
  }

  async escapeIds() {
    const out = [];
    for (const id of ["../../etc/passwd", "a".repeat(63) + "/", "A".repeat(64), ""]) {
      const r = await __blade_call("Probe", id, null, "ping", "[]");
      out.push(r.e ? null : "id " + id + " was allowed");
    }
    const id = "0".repeat(64);
    for (const [cls, method] of [["../Probe", "ping"], ["Nope", "ping"], ["Probe", "__boot"], ["Probe", "__secret"], ["Probe", "__alarm"], ["Probe", "constructor"], ["Probe", "alarm"]]) {
      const r = await __blade_call(cls, id, null, method, "[]");
      out.push(r.e ? null : cls + "." + method + " was allowed");
    }
    return out;
  }

  random() {
    const a = crypto.getRandomValues(new Uint8Array(32)).toHex();
    const b = crypto.getRandomValues(new Uint8Array(32)).toHex();
    return [equal("distinct", a !== b, true), equal("uuid", /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(crypto.randomUUID()), true)];
  }

  async calls(self) {
    const other = this.env.OTHER.getByName("o");
    const caught = await other.fail().then(() => "nothing", (e) => e.name + " " + e.message);
    const both = await Promise.all([other.echo(1), this.env.OTHER.getByName("p").echo([2])]);
    const res = await other.fetch("http://do/x", { method: "POST", body: new Uint8Array([1, 2, 250]) });
    const cycle = await other.callBack(self).then(() => "allowed", () => null);
    return [
      equal("error", caught, "RangeError told you"),
      equal("a write before a throw stays", await other.before(), 1),
      equal("parallel", both, [{ v: 1, ready: "first", name: "o" }, { v: [2], ready: "first", name: "p" }]),
      equal("fetch", [res.status, res.headers.get("x-method"), [...await res.bytes()]], [201, "POST", [250, 2, 1]]),
      equal("a call cycle", cycle, null),
    ];
  }

  hog() { const all = []; for (;;) all.push(new Array(1000).fill(all.length)); }
  slowSql() {
    const { sql } = this.ctx.storage;
    sql.exec("CREATE TABLE IF NOT EXISTS n(x)");
    for (let i = 0; i < 400; i++) sql.exec("INSERT INTO n VALUES (?)", i);
    return sql.exec("SELECT sum(a.x * b.x * c.x * d.x) AS s FROM n a, n b, n c, n d").one();
  }
  async poison() {
    this.ctx.storage.kv.put("poison", 0);
    await this.ctx.storage.setAlarm(Date.now());
    return [null];
  }
  poisoned() { return this.ctx.storage.kv.get("poison") ?? null; }
  async alarm() {
    this.ctx.storage.kv.put("poison", 1);
    for (;;) {}
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const test = url.pathname.slice(1);
    if (test === "echo") {
      return new Response(await request.bytes(), { status: 202, headers: { "x-got": request.headers.get("x-sent") ?? "", "content-length": "999", "x-bad": "ok" } });
    }
    if (test === "throw") throw new Error("a secret");
    if (test === "storage") return new Response(String(refused("worker storage", () => __blade_kv("get", "x")) ?? "ok"));
    if (test === "stack") { const f = () => f() + 1; return new Response(String(refused("endless recursion", f) ?? "ok")); }
    if (test === "never") await new Promise(() => {});
    const out = await env.PROBE.getByName("probe")[test]("probe");
    if (!Array.isArray(out)) return Response.json(out);
    const bad = out.filter((x) => x !== null);
    return new Response(bad.length === 0 ? "ok" : bad.join("\n"));
  },
};
