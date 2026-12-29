// For tests/fleet.py: `/METHOD/NAME/ARGUMENT` calls an object, from whichever node is asked.
import { DurableObject, RpcTarget } from "cloudflare:workers";

class Session extends RpcTarget {
  #n = 0;
  step(n) { return this.#n += n; }
}

export class Thing extends DurableObject {
  open() { return new Session(); }
  transform(stream) {
    return stream.pipeThrough(new TransformStream({
      transform(chunk, controller) { controller.enqueue(chunk.fill(42)); },
    }));
  }
  async use(other, fn) { return [other.name, await other.list(), await fn(2), await fn(3)]; }

  constructor(ctx, env) {
    super(ctx, env);
    this.memory = 0;
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS log(n INTEGER PRIMARY KEY, what TEXT)");
  }

  add(what) {
    this.memory++;
    this.ctx.storage.sql.exec("INSERT INTO log(what) VALUES (?)", what);
    return this.count();
  }

  count() { return this.ctx.storage.sql.exec("SELECT count(*) AS n FROM log").one().n; }
  list() { return this.ctx.storage.sql.exec("SELECT what FROM log ORDER BY n").toArray().map((row) => row.what).join(); }
  mark() { return this.ctx.storage.getCurrentBookmark(); }
  restore(token) { return this.ctx.storage.onNextSessionRestoreBookmark(token); }
  reset() { this.ctx.abort(); }
  remember() { return this.memory; }
  increment() { return ++this.memory; }
  async later() {
    const value = this.count();
    this.waiting = true;
    await scheduler.wait(1000);
    return value;
  }
  pending() { return this.waiting; }

  // Writes and deletes much more than it keeps.
  churn(rounds) {
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS bulk(k INTEGER PRIMARY KEY, v BLOB)");
    for (let i = 0; i < 20; i++) this.ctx.storage.sql.exec("INSERT OR REPLACE INTO bulk VALUES (?, randomblob(3000))", (Number(rounds) * 7 + i) % 40);
    return this.ctx.storage.sql.exec("SELECT count(*) AS n FROM bulk").one().n;
  }

  fill(batch) {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS pages(k INTEGER PRIMARY KEY, label TEXT, v BLOB)");
    for (let i = 0; i < 256; i++) {
      const k = 256 * Number(batch) + i;
      sql.exec("INSERT INTO pages VALUES (?, ?, randomblob(3000))", k, "row" + k);
    }
    return "ok";
  }

  total() {
    return this.ctx.storage.sql.exec("SELECT sum(length(v)) AS n FROM pages").one().n;
  }

  row(k) {
    return this.ctx.storage.sql.exec("SELECT label FROM pages WHERE k = ?", Number(k)).one().label;
  }

  change(k) {
    this.ctx.storage.sql.exec("UPDATE pages SET label = 'changed' WHERE k = ?", Number(k));
    return this.row(k);
  }

  // Answers only after several events that write, each of which has to be in the bucket first.
  async steps(count) {
    for (let i = 0; i < Number(count); i++) {
      this.add("step");
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    return this.count();
  }

  async wake(delay) { await this.ctx.storage.setAlarm(Date.now() + Number(delay)); return "set"; }
  alarm() { this.add("alarm"); }

  async fetch(request) {
    if (request.headers.get("upgrade") === "websocket") {
      const { 0: client, 1: server } = new WebSocketPair();
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    return new Response(request.body, { headers: { "x-memory": String(this.memory) } });
  }

  webSocketMessage(socket, message) { socket.send(message + " " + this.add(message)); }
}

export default {
  async fetch(request, env) {
    const [, method, name, argument = ""] = new URL(request.url).pathname.split("/");
    if (method === "up") return new Response("up");
    if (method === "put") { await env.KV.put(name, argument); return new Response("put"); }
    if (method === "get") return new Response(await env.KV.get(name));
    if (method === "upload") { await env.FILES.put(name, request.body); return new Response("uploaded"); }
    if (method === "download") return new Response((await env.FILES.get(name)).body);
    const thing = env.THING.getByName(name);
    if (method === "fetch") return thing.fetch(request);
    if (method === "slowly") {
      const answer = await thing.fetch(request);
      await scheduler.wait(100);
      return answer;
    }
    if (method === "transform") return new Response(await thing.transform(request.body));
    if (method === "session") {
      let n = 0;
      using session = await thing.open();
      const used = await thing.use(env.THING.getByName("one"), (step) => n += step);
      return Response.json([await session.step(3), await session.step(7), used, n]);
    }
    return new Response(String(await thing[method](argument)));
  },
};
