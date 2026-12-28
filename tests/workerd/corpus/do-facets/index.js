import { DurableObject } from "cloudflare:workers";

const attempt = async (fn) => {
  try { return { ok: await fn() }; }
  catch (error) { return { name: error.name, message: error.message }; }
};

export class Child extends DurableObject {
  runs = 0;
  alarm() { this.ctx.storage.kv.put("fired", true); }
  async schedule() {
    await this.ctx.storage.setAlarm(Date.now() + 60000);
    const set = typeof await this.ctx.storage.getAlarm() === "number";
    await this.ctx.storage.deleteAlarm();
    return [set, await this.ctx.storage.getAlarm()];
  }
  async bump() {
    const { sql, kv } = this.ctx.storage;
    sql.exec("CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY)");
    sql.exec("INSERT INTO items DEFAULT VALUES");
    kv.put("count", (kv.get("count") ?? 0) + 1);
    const id = this.ctx.id;
    return [
      typeof id === "string" ? id : id.name, ++this.runs,
      kv.get("count"), sql.exec("SELECT count(*) AS n FROM items").one().n,
    ];
  }
  fetch(request) { return new Response(request.redirect + ":" + this.runs); }
}

export class Parent extends DurableObject {
  async fetch(request) {
    const { facets, storage } = this.ctx;
    if (new URL(request.url).pathname === "/storage-arguments") {
      const kv = storage.kv;
      await storage.put("3", "three");
      return Response.json({
        get: await attempt(() => storage.get()),
        del: await attempt(() => storage.delete()),
        syncGet: await attempt(() => kv.get()),
        syncDel: await attempt(() => kv.delete()),
        syncPut: await attempt(() => kv.put("key")),
        number: await storage.get(3), array: [...await storage.get([3])],
        nested: await attempt(() => storage.put("nested", { url: new URL("https://a.com") })),
        after: await storage.get("nested") ?? null,
      });
    }
    const out = {};
    let starts = 0;
    const start = async () => {
      starts++;
      return { class: this.ctx.exports.Child };
    };
    const path = new URL(request.url).pathname;
    if (path === "/clone") {
      const source = facets.get("source", start);
      await source.bump();
      return Response.json(await attempt(async () => {
        facets.clone("source", "target");
        return [await facets.get("target", start).bump(), await source.bump()];
      }));
    }
    if (path === "/alarm") return Response.json(await attempt(() => facets.get("time", start).schedule()));
    const deferred = facets.get("one", () => { throw new Error("unused startup"); });
    const first = facets.get("one", start);
    const second = facets.get("one", start);
    out.before = starts;
    out.sameHandle = first === second;
    out.first = await first.bump();
    out.second = await second.bump();
    out.deferred = await (await deferred.fetch("https://facet.test/")).text();
    out.fetch = await (await second.fetch("https://facet.test/")).text();
    out.sibling = await facets.get("two", () => ({ class: this.ctx.exports.Child, id: "custom" })).bump();
    out.parent = storage.kv.get("count") ?? null;
    const unbound = facets.get("one", start);
    facets.abort("one", new TypeError("restart"));
    out.stale = await attempt(() => first.bump());
    const fresh = unbound;
    out.afterAbort = await fresh.bump();
    facets.delete("one");
    out.deleted = await attempt(() => fresh.bump());
    out.afterDelete = await facets.get("one", start).bump();
    out.starts = starts;
    out.invalid = await attempt(() => facets.get("bad", () => ({})).bump());
    out.badGet = await attempt(() => facets.get("missing"));
    out.badAbort = await attempt(() => facets.abort("missing"));
    out.badDelete = await attempt(() => facets.delete());
    return Response.json(out);
  }
}

export default {
  async fetch(request, env) {
    const ns = env.PARENT;
    if (new URL(request.url).pathname !== "/jurisdiction") return ns.getByName("parent").fetch(request);
    // Standalone workerd has no geographic placement. Compare its unscoped
    // namespace, id metadata and refusals. tests/apps/facets covers named scopes.
    const scoped = ns.jurisdiction();
    const id = scoped.idFromName("a");
    const roundTrip = scoped.idFromString(String(id));
    return Response.json({
      fresh: scoped !== ns && scoped !== ns.jurisdiction(),
      same: id.equals(ns.idFromName("a")) && roundTrip.equals(id),
      byName: scoped.getByName("a").id.equals(id),
      jurisdictions: [id.jurisdiction, roundTrip.jurisdiction, scoped.newUniqueId().jurisdiction],
      unknown: await attempt(() => ns.jurisdiction("unknown")),
      unique: await attempt(() => ns.newUniqueId({ jurisdiction: "unknown" })),
    });
  },
};
