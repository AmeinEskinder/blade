import { DurableObject } from "cloudflare:workers";

export class Counter extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Lives only in memory. It survives hibernation, but not a crash.
    this.seen = 0;
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS hits(id INTEGER PRIMARY KEY, at INTEGER NOT NULL)");
  }

  increment() {
    this.seen++;
    this.ctx.storage.sql.exec("INSERT INTO hits(at) VALUES (?)", Date.now());
    return this.stats();
  }

  stats() {
    const { stored } = this.ctx.storage.sql.exec("SELECT count(*) AS stored FROM hits").one();
    return { stored, inMemory: this.seen, alarms: this.ctx.storage.kv.get("alarms") ?? 0 };
  }

  async fetch(request) {
    const action = new URL(request.url).pathname.split("/")[1];
    if (action === "alarm") {
      await this.ctx.storage.setAlarm(Date.now() + 1000);
      return new Response("alarm set\n");
    }
    // Writes, then never returns: the write must not survive.
    if (action === "half") {
      this.ctx.storage.sql.exec("INSERT INTO hits(at) VALUES (0)");
      for (;;) {}
    }
    return new Response("not found\n", { status: 404 });
  }

  async alarm() {
    const { kv } = this.ctx.storage;
    kv.put("alarms", (kv.get("alarms") ?? 0) + 1);
  }
}
