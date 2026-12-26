// What an app of Durable Objects does all day. A release build counts what runs here, see scripts/train.sh.
import { DurableObject } from "cloudflare:workers";

export class Room extends DurableObject {
  constructor(state, env) {
    super(state, env);
    state.storage.sql.exec("CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, author TEXT NOT NULL, body TEXT NOT NULL, sent INTEGER) STRICT");
    state.storage.sql.exec("CREATE INDEX IF NOT EXISTS by_author ON messages (author, sent)");
  }

  async send(author, body) {
    const sql = this.ctx.storage.sql;
    this.ctx.storage.transactionSync(() => {
      sql.exec("INSERT INTO messages (author, body, sent) VALUES (?, ?, ?)", author, body, Date.now());
      sql.exec("DELETE FROM messages WHERE id <= (SELECT max(id) FROM messages) - 200");
    });
    const total = (await this.ctx.storage.get("total") ?? 0) + 1;
    await this.ctx.storage.put({ total, last: { author, at: Date.now() } });
    if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Date.now() + 200);
    return total;
  }

  recent(author) {
    const rows = this.ctx.storage.sql.exec("SELECT id, author, body FROM messages WHERE author = ? ORDER BY sent DESC LIMIT 20", author).toArray();
    const { count } = this.ctx.storage.sql.exec("SELECT count(*) AS count FROM messages WHERE body LIKE '%hello%'").one();
    return { rows: rows.map(({ id, ...row }) => ({ ...row, key: `${author}/${id}` })), count };
  }

  async alarm() {
    const old = await this.ctx.storage.list({ prefix: "seen:", limit: 50 });
    for (const key of old.keys()) await this.ctx.storage.delete(key);
    await this.ctx.storage.put(`seen:${Date.now()}`, [...this.ctx.storage.sql.exec("SELECT DISTINCT author FROM messages")]);
  }

  async fetch(request) {
    if (request.headers.get("upgrade") !== "websocket") return Response.json(this.recent("ann"));
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(socket, message) {
    for (const other of this.ctx.getWebSockets()) other.send(JSON.stringify({ message, at: Date.now() }));
  }
}

const escape = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (title, items) => `<!doctype html><title>${escape(title)}</title><ul>${items.map((item) => `<li>${escape(item)}</li>`).join("")}</ul>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const [, kind, name = "lobby"] = url.pathname.split("/");
    const room = env.ROOMS.get(env.ROOMS.idFromName(name));
    switch (kind) {
      case "send": {
        const author = url.searchParams.get("author") ?? "ann";
        const body = request.method === "POST" ? (await request.json()).body : `hello ${crypto.randomUUID()}`;
        return Response.json({ total: await room.send(author, body) }, { headers: { "cache-control": "no-store" } });
      }
      case "recent": {
        const { rows, count } = await room.recent("ann");
        const text = page(`${count} of ${name}`, rows.map((row) => `${row.key}: ${row.body}`));
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
        return new Response(text, { headers: { "content-type": "text/html; charset=utf-8", etag: `"${digest.toHex?.() ?? digest[0]}"` } });
      }
      case "room": return room.fetch(request);
      case "stream": {
        const stream = new ReadableStream({ start(controller) { for (let i = 0; i < 20; i++) controller.enqueue(`line ${i}\n`); controller.close(); } });
        return new Response(stream.pipeThrough(new TextEncoderStream()));
      }
      default: return new Response("ok");
    }
  },
};
