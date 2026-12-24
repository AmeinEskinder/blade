import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

export class Order extends DurableObject {
  async verifyThroughService(token) {
    return await this.env.ADMIN.verify(token);
  }
}

export default class extends WorkerEntrypoint {
  async callback(who) {
    return `${this.env.ROLE}:ack:${who}`;
  }

  async fetch(request) {
    if (new URL(request.url).pathname !== "/") return new Response("not found", { status: 404 });
    const checks = {};
    const check = async (name, fn) => {
      try {
        await fn();
        checks[name] = "ok";
      } catch (e) {
        checks[name] = String((e && e.stack) || e);
      }
    };

    await check("isolated environments", async () => {
      const res = await this.env.AUTH.fetch("http://auth/who");
      const data = await res.json();
      if (data.role !== "auth" || data.secret !== "s3cr3t" || this.env.SECRET !== undefined) {
        throw new Error("unexpected env: " + JSON.stringify(data));
      }
    });

    await check("named entrypoint rpc and structured clone", async () => {
      const signed = await this.env.ADMIN.issue("alice", new Uint8Array([1, 2, 3]));
      if (signed.user !== "alice" || signed.secret !== "s3cr3t" || signed.bytes.join(",") !== "1,2,3") {
        throw new Error("bad rpc answer: " + JSON.stringify(signed));
      }
    });

    await check("service owns its own Durable Object and calls back", async () => {
      const first = await this.env.ADMIN.audit("login");
      const second = await this.env.ADMIN.audit("checkout");
      if (first.count < 1 || second.count !== first.count + 1 || second.callback !== "gateway:ack:auth") {
        throw new Error("bad service object state: " + JSON.stringify({ first, second }));
      }
    });

    await check("main Durable Object calls service RPC", async () => {
      const stub = this.env.ORDER.getByName("ord-1");
      const out = await stub.verifyThroughService("tok-9");
      if (out !== "valid:tok-9:s3cr3t") throw new Error("got " + out);
    });

    await check("shared KV across services", async () => {
      await this.env.SHARED.put("from-gateway", "yes");
      const seen = await this.env.ADMIN.readShared("from-gateway");
      if (seen !== "yes") throw new Error("got " + seen);
    });

    await check("streamed body over service fetch", async () => {
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        start(c) {
          for (let i = 0; i < 8; i++) c.enqueue(encoder.encode("chunk-" + i + ";"));
          c.close();
        },
      });
      const res = await this.env.AUTH.fetch("http://auth/echo-stream", { method: "POST", body });
      const text = await res.text();
      if (res.headers.get("x-from") !== "auth" || !text.startsWith("chunk-0;") || !text.endsWith("chunk-7;")) {
        throw new Error("bad stream response: " + text);
      }
    });

    await check("scheduled via service binding", async () => {
      await this.env.AUTH.scheduled({ cron: "*/5 * * * *", scheduledTime: 1700000000000 });
      const last = await this.env.SHARED.get("last-cron");
      if (last !== "*/5 * * * *:1700000000000") throw new Error("got " + last);
    });

    await check("unknown method and handler refusals", async () => {
      let missing = false;
      try { await this.env.ADMIN.nope(); } catch (e) { missing = e.name === "TypeError"; }
      let handler = false;
      try { await this.env.ADMIN.constructor(); } catch (e) { handler = e.name === "TypeError"; }
      if (!missing || !handler) throw new Error("expected TypeError refusals");
    });

    return Response.json(checks);
  }
}
