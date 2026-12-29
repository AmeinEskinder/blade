import { DurableObject } from "cloudflare:workers";
import net from "node:net";
import { Buffer } from "node:buffer";
import process from "node:process";

const word = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const message = (tag, body) => Buffer.concat([Buffer.from(tag), word(body.length + 4), body]);

// Use identical v3 messages over a binding socket and node:net. Reads can split any field.
async function query(db, sql, node) {
  const url = new URL(db.connectionString);
  const sock = node ? net.connect(Number(url.port), url.hostname) : db.connect();
  const writer = node ? null : sock.writable.getWriter();
  const inputStream = node ? new ReadableStream({
    start(controller) {
      sock.on("data", (chunk) => controller.enqueue(chunk));
      sock.on("end", () => controller.close());
      sock.on("error", (err) => controller.error(err));
    },
  }) : sock.readable;
  const reader = inputStream.getReader();
  if (!node && !(await sock.opened).remoteAddress.startsWith(db.host)) throw Error("real address");
  const send = async (data) => {
    if (node) await new Promise((resolve, reject) => sock.write(data, (err) => err ? reject(err) : resolve()));
    else await writer.write(data);
  };
  let input = Buffer.alloc(0);
  const read = async (n) => {
    while (input.length < n) {
      const { done, value } = await reader.read();
      if (done) throw Error("early EOF");
      input = Buffer.concat([input, value]);
    }
    const result = input.subarray(0, n);
    input = input.subarray(n);
    return result;
  };
  const packet = async () => {
    const head = await read(5);
    return [String.fromCharCode(head[0]), await read(head.readUInt32BE(1) - 4)];
  };
  try {
    const params = Buffer.from("user\0" + db.user + "\0database\0" + db.database + "\0\0");
    await send(word(params.length + 8));
    await send(Buffer.concat([word(196608), params]));
    const [type, auth] = await packet();
    if (type !== "R" || auth.readUInt32BE(0) !== 3) throw Error("expected password request");
    await send(message("p", Buffer.from(url.password + "\0")));
    let row = "";
    for (;;) {
      const [tag, body] = await packet();
      if (tag === "Z") break;
      if (tag === "K" || tag === "E" || tag === "R" && body.readUInt32BE(0) !== 0) throw Error("unexpected login");
    }
    const q = message("Q", Buffer.from(sql + "\0"));
    await send(q.subarray(0, 3));
    await send(q.subarray(3));
    for (;;) {
      const [tag, body] = await packet();
      if (tag === "D") row = body.subarray(6).toString();
      if (tag === "Z") {
        if (node) await send(message("X", Buffer.alloc(0)));
        return row + body.toString();
      }
    }
  } finally {
    if (node) sock.end();
    else await sock.close();
  }
}

export class State extends DurableObject {
  remember() {
    this.url ??= this.env.DB.connectionString;
    return this.url;
  }
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const db = path.startsWith("/tls") ? env.TLS : path === "/md5" ? env.MD5 : env.DB;
    if (path === "/up") return new Response("ok");
    if (path === "/remember") return new Response(await env.STATE.getByName("one").remember());
    if (path === "/forge") return env.UNBOUND.fetch("https://" + db.host);
    if (path === "/local") return new Response(env.LOCAL.port + "/" + env.LOCAL.database);
    if (path === "/mysql") {
      const url = new URL(env.MYSQL.connectionString);
      if (url.protocol !== "mysql:" || url.port !== "3306" || !url.hostname.endsWith(".hyperdrive.local")) throw Error("MySQL address");
      const socket = env.MYSQL.connect();
      await socket.writable.getWriter().write(Buffer.from("ping"));
      return new Response(socket.readable);
    }
    if (path === "/info") {
      const url = new URL(db.connectionString);
      return Response.json([db.host.endsWith(".hyperdrive.local"), db.port, db.database, db.ip.split(".")[0] >= 240,
        db.host === url.hostname && db.password === url.password && db.user === url.username,
        env["BLADE_HYPERDRIVE_hd-1"], process.env["BLADE_HYPERDRIVE_hd-1"], db.password]);
    }
    const sql = path === "/dirty" ? "BEGIN" : path === "/failed" ? "FAIL" : "SELECT 1";
    return new Response(await query(db, sql, path.endsWith("net")));
  },
};
