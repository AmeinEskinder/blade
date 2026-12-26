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
  async nested() {
    return this.ctx.facets.get("x/y", () => ({ class: this.ctx.exports.Child })).add("nested");
  }
}

export class Parent extends DurableObject {
  child(name) { return this.ctx.facets.get(name, () => ({ class: this.ctx.exports.Child })); }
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
    try { void env.LOADER; result.loader = "unexpected access"; }
    catch (error) { result.loader = compare(error.message, "Worker Loader bindings are not supported by BLADE."); }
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
    return Response.json(result);
  },
};
