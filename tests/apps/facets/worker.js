import { DurableObject } from "cloudflare:workers";

export class Child extends DurableObject {
  runs = 0;
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      await Promise.resolve();
      ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, label TEXT)");
    });
  }
  async add(label) {
    const { sql, kv } = this.ctx.storage;
    sql.exec("INSERT INTO items (label) VALUES (?)", label);
    kv.put("count", (kv.get("count") ?? 0) + 1);
    this.runs++;
    return this.state();
  }
  state() {
    const { sql, kv } = this.ctx.storage;
    return [
      this.runs, kv.get("count") ?? 0,
      sql.exec("SELECT label FROM items ORDER BY id").toArray().map((row) => row.label),
      this.ctx.id.jurisdiction,
    ];
  }
  async arm(ms) {
    await this.ctx.storage.setAlarm(ms);
    return this.ctx.storage.getAlarm();
  }
  async cancel() {
    await this.ctx.storage.deleteAlarm();
    return this.ctx.storage.getAlarm();
  }
  async alarm() {
    const { storage } = this.ctx;
    storage.kv.put("fired", [await storage.getAlarm(), (storage.kv.get("fired")?.[1] ?? 0) + 1]);
  }
  fired() { return this.ctx.storage.kv.get("fired"); }
  async nested() {
    return this.ctx.facets.get("x/y", () => ({ class: this.ctx.exports.Child })).add("nested");
  }
}

export class Parent extends DurableObject {
  child(name) { return this.ctx.facets.get(name, () => ({ class: this.ctx.exports.Child })); }
  async cloneTree() {
    const { facets } = this.ctx;
    facets.delete("source");
    facets.delete("destination");
    const a = this.child("source");
    await a.add("original");
    await a.nested();
    const stale = this.child("destination");
    await stale.add("old");
    facets.clone("source", "destination");
    let revoked = false;
    try { await stale.state(); } catch { revoked = true; }
    const b = this.child("destination");
    const before = await b.state();
    const nested = await b.nested();
    await b.add("copy");
    return [revoked, before, nested, await a.state(), await b.state()];
  }
  async alarms(ms) {
    const { storage, facets } = this.ctx;
    for (const name of ["alarm", "cancel", "copy"]) facets.delete(name);
    storage.kv.delete("root");
    await storage.setAlarm(ms + 65);
    const child = this.child("alarm");
    const time = await child.arm(ms);
    const cancelled = this.child("cancel");
    await cancelled.arm(ms);
    facets.clone("alarm", "copy");
    facets.abort("alarm", new Error("restart"));
    return [time === ms, await storage.getAlarm() === ms + 65, await cancelled.cancel()];
  }
  async alarm() {
    this.ctx.storage.kv.put("root", await this.ctx.storage.getAlarm() === null);
  }
  async fired() {
    return [this.ctx.storage.kv.get("root"), await this.child("alarm").fired(),
      await this.child("copy").fired(), await this.child("cancel").fired() ?? null];
  }
  async coldAlarm() {
    this.ctx.facets.delete("cold");
    await this.child("cold").arm(Date.now() + 1500);
  }
  async coldFired() { return this.child("cold").fired(); }
  async keep() {
    this.ctx.storage.kv.put("count", 17);
    this.first = this.child("a");
    await this.first.add("one");
    await this.first.nested();
    return this.child("a/x/y").add("other");
  }
  async kept() {
    return [await this.first.add("two"), await this.child("a/x/y").state(), this.ctx.storage.kv.get("count")];
  }
  async recovered() {
    const before = await this.child("a").state();
    this.ctx.facets.delete("a");
    const fresh = this.child("a");
    return [before, await fresh.state(), await fresh.nested(), await this.child("a/x/y").state()];
  }
  async verify() {
    const { facets } = this.ctx;
    facets.delete("count");
    const stub = this.child("count");
    const value = await stub.add("first");
    facets.abort("count", new Error("reset"));
    const restarted = await this.child("count").state();
    facets.delete("count");
    return [value, restarted, await this.child("count").state(), this.ctx.id.jurisdiction];
  }
  async starters() {
    const { facets, exports } = this.ctx;
    const direct = facets.get("direct", () => ({ class: Child }));
    const local = facets.get("stub", () => ({ class: exports.Child.getByName("template") }));
    return [await direct.state(), await local.state()];
  }
}

const compare = (got, expected) =>
  JSON.stringify(got) === JSON.stringify(expected) ? "ok" : "got " + JSON.stringify(got);

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/up") return new Response();
    const ns = env.PARENT.jurisdiction("eu");
    const id = ns.idFromName("parent");
    const parent = ns.get(ns.idFromString(String(id)));
    const other = [1, 1, ["other"], "eu"];
    if (path === "/after-restart") {
      // Do not open the child until the alarm index has had time to wake it.
      await scheduler.wait(1800);
      return Response.json({ "facet alarm after a crash": compare(await parent.coldFired(), [null, 1]) });
    }
    if (path === "/keep") return Response.json({ keep: compare(await parent.keep(), other) });
    if (path === "/kept") return Response.json({
      "facet handle, memory and storage after hibernation": compare(await parent.kept(), [
        [2, 2, ["one", "two"], "eu"], other, 17,
      ]),
    });
    if (path === "/recover") return Response.json({
      "cold start, delete subtree and preserve sibling": compare(await parent.recovered(), [
        [0, 2, ["one", "two"], "eu"], [0, 0, [], "eu"],
        [1, 1, ["nested"], "eu"], [0, 1, ["other"], "eu"],
      ]),
    });
    const result = {};
    result["clone captures uncommitted SQL, KV and descendants and replaces stale handles"] = compare(await parent.cloneTree(), [
      true, [0, 1, ["original"], "eu"], [1, 2, ["nested", "nested"], "eu"],
      [1, 1, ["original"], "eu"], [1, 2, ["original", "copy"], "eu"],
    ]);
    result["independent root and facet alarms"] = compare(await parent.alarms(Date.now() + 80), [true, true, null]);
    let fired;
    for (let i = 0; i < 80; i++) {
      fired = await parent.fired();
      if (fired[0] && fired[1] && fired[2]) break;
      await scheduler.wait(20);
    }
    result["alarm handler after abort, clone and cancellation"] = compare(fired, [true, [null, 1], [null, 1], null]);
    for (const scope of ["eu", "fedramp", "fedramp-high", "us"]) {
      const scoped = env.PARENT.jurisdiction(scope);
      const named = scoped.idFromName("parent");
      const unique = scoped.newUniqueId();
      result[scope] = compare([
        scoped.getByName("parent").id.equals(named),
        named.equals(env.PARENT.idFromName("parent")),
        scoped.idFromString(String(named)).jurisdiction,
        env.PARENT.idFromString(String(unique)).jurisdiction,
        env.PARENT.newUniqueId({ jurisdiction: scope }).jurisdiction,
      ], [true, false, scope, scope, scope]);
    }
    result["scoped parent, abort and delete"] = compare(await parent.verify(), [
      [1, 1, ["first"], "eu"], [0, 1, ["first"], "eu"], [0, 0, [], "eu"], "eu",
    ]);
    result["class and local stub startup"] = compare(await parent.starters(), [
      [0, 0, [], "eu"], [0, 0, [], "eu"],
    ]);
    await parent.coldAlarm();
    return Response.json(result);
  },
};
