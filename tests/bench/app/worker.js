import { DurableObject } from "cloudflare:workers";
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.seen = 0;
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY, who TEXT, body TEXT, at INTEGER)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS total(k INTEGER PRIMARY KEY, n INTEGER)");
  }
  ping() { return ++this.seen; }
  // One new row and one counter: what a chat message or an order costs.
  write() {
    const sql = this.ctx.storage.sql;
    sql.exec("INSERT INTO log(who, body, at) VALUES (?, ?, ?)", "ada", "a message of a common length, sixty-four bytes of text or so", Date.now());
    return sql.exec("INSERT INTO total VALUES (1, 1) ON CONFLICT(k) DO UPDATE SET n = n + 1 RETURNING n").one().n;
  }
  read() { return this.ctx.storage.sql.exec("SELECT id, who, body FROM log ORDER BY id DESC LIMIT 20").toArray().length; }
  // Plain JavaScript: parse, group, sort and print 500 records.
  compute() {
    const rows = JSON.parse(JSON.stringify(Array.from({ length: 500 }, (_, i) => ({ id: i, team: "t" + (i % 17), score: (i * 7919) % 1000 }))));
    const teams = new Map();
    for (const row of rows) teams.set(row.team, (teams.get(row.team) ?? 0) + row.score);
    rows.sort((a, b) => b.score - a.score || a.id - b.id);
    return JSON.stringify({ first: rows.slice(0, 10), teams: [...teams] }).length;
  }
  fetch() {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }
  webSocketMessage(ws, message) { ws.send(message); }
}
export default {
  async fetch(request, env) {
    const [, what, name] = new URL(request.url).pathname.split("/");
    if (what === "plain") return new Response("hello");
    const room = env.ROOM.get(env.ROOM.idFromName(name));
    if (what === "ws") return room.fetch(request);
    return new Response(String(await room[what]()));
  },
};
