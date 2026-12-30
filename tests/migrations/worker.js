import { DurableObject } from "cloudflare:workers";

export class Room extends DurableObject {
  awake = 0;
  async fetch(request) {
    const store = this.ctx.storage;
    if (new URL(request.url).pathname === "/write") {
      store.sql.exec("CREATE TABLE names(value TEXT)");
      store.sql.exec("INSERT INTO names VALUES ('sql')");
      await store.put("key", "kv");
      await store.setAlarm(Date.now() + 300000);
      this.awake++;
    } else if (new URL(request.url).pathname === "/change") {
      await store.put("key", "on peers");
    }
    const value = store.sql.exec("SELECT value FROM names").one().value;
    return Response.json([String(this.ctx.id), value, await store.get("key"), await store.getAlarm(), this.awake]);
  }
  async alarm() { await this.ctx.storage.put("key", "fired"); }
}

export default {
  fetch(request, env) {
    if (new URL(request.url).pathname === "/up") return new Response(env.VERSION);
    return env.ROOMS.getByName("one").fetch(request);
  }
};
