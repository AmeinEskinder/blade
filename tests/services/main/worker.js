import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

export class Order extends DurableObject {
  async verifyThroughService(token) {
    return await this.env.ADMIN.verify(token);
  }
  connect() { this.ping(); }
  ping() {
    this.ctx.storage.kv.put("pings", (this.ctx.storage.kv.get("pings") ?? 0) + 1);
  }
  pings() {
    return this.ctx.storage.kv.get("pings") ?? 0;
  }
}

export class Who extends WorkerEntrypoint {
  who() { return [this.env.ROLE, this.ctx.props.name]; }
}

export default class extends WorkerEntrypoint {
  async callback(who) {
    return `${this.env.ROLE}:ack:${who}`;
  }

  async fetch(request) {
    if (new URL(request.url).pathname === "/pipeline") return Response.json(await this.env.ADMIN.open().step()[0]);
    if (new URL(request.url).pathname === "/sibling") {
      const admin = this.env.ADMIN;
      return Response.json(await admin.verify(admin.issue("alice", new Uint8Array()).user));
    }
    if (new URL(request.url).pathname === "/stored") return this.env.REMOTE.getByName("records").fetch("http://auth/");
    if (new URL(request.url).pathname === "/keep") return Response.json(await this.env.ADMIN.keep(this.env.REMOTE.getByName("passed")) ?? null);
    if (new URL(request.url).pathname === "/kept") return Response.json(await this.env.ADMIN.kept());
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

    await check("a cache shared with the service", async () => {
      await caches.default.put("https://shared.test/service", new Response("from main"));
      const answer = await this.env.AUTH.fetch("http://auth/cache");
      if (await answer.text() !== "from main") throw new Error("the service missed");
    });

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
      const third = await this.env.AUDIT.getByName("audit").record("direct");
      if (third !== second.count + 1) throw new Error("two copies of the audit log");
      if (first.count < 1 || second.count !== first.count + 1 || second.callback !== "gateway:ack:auth") {
        throw new Error("bad service object state: " + JSON.stringify({ first, second }));
      }
    });

    await check("an object bound only here belongs to auth", async () => {
      const id = this.env.REMOTE.idFromName("records");
      const stub = this.env.REMOTE.getByName("records");
      if (!id.equals(stub.id) || stub.name !== "records" || stub.then || stub.toJSON) throw new Error("bad stub");
      const n = await stub.add();
      const data = await (await this.env.REMOTE.get(id).fetch("http://auth/")).json();
      if (JSON.stringify(data) !== JSON.stringify(["auth", "records", n, {}])) throw new Error(JSON.stringify(data));
      for (const method of ["alarm", "webSocketMessage", "missing"]) {
        try { await stub[method](); } catch (e) { if (e instanceof TypeError) continue; throw e; }
        throw new Error(method + " was allowed");
      }
    });

    await check("a remote class without RPC still answers fetch", async () => {
      const stub = this.env.PLAIN.getByName("x");
      if (await (await stub.fetch("http://auth/")).text() !== "plain") throw new Error("bad fetch");
      try { await stub.read(); } catch (e) {
        if (e instanceof TypeError && e.message.includes("does not support RPC")) return;
        throw e;
      }
      throw new Error("plain RPC was allowed");
    });

    await check("each call gets its own props", async () => {
      const read = async () => (await this.env.AUTH.fetch("http://auth/props")).json();
      const named = async () => (await this.env.ADMIN.fetch("http://auth/")).json();
      const got = await Promise.all([read(), this.env.ADMIN.role(), named(), read(), this.env.ADMIN.loopback()]);
      const reader = ["auth", "reader", "changed"], admin = ["auth", "admin", "changed"];
      const want = [reader, admin, admin, reader, ["guest", "guest", null, "admin"]];
      if (JSON.stringify(got) !== JSON.stringify(want) || JSON.stringify(this.ctx.props) !== "{}") throw new Error(JSON.stringify(got));
    });

    await check("auth consumes the gateway's queue", async () => {
      const job = crypto.randomUUID();
      await this.env.JOBS.send(job);
      for (let i = 0; i < 100; i++) {
        if (await this.env.SHARED.get("job") === JSON.stringify(["auth", "jobs", job, {}])) return;
        await scheduler.wait(20);
      }
      throw new Error("job never arrived");
    });

    await check("main Durable Object calls service RPC", async () => {
      const stub = this.env.ORDER.getByName("ord-1");
      const out = await stub.verifyThroughService("tok-9");
      if (out !== "valid:tok-9:s3cr3t") throw new Error("got " + out);
    });

    await check("service cannot reach an unbound object", async () => {
      const stub = this.env.ORDER.getByName("ord-1");
      const before = await stub.pings();
      await this.env.AUTH.fetch("http://auth/probe-unbound?id=" + stub.id);
      await scheduler.wait(100);
      if (await stub.pings() !== before) throw new Error("auth reached Order without a binding");
    });

    await check("a delegated stub grants connect to its receiver", async () => {
      const got = await this.env.ADMIN.connectThrough(this.env.REMOTE.getByName("gift"));
      if (got !== "gift:echo.test:99") throw new Error(got);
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

    await check("service RPC transforms 3 MiB as it arrives", async () => {
      let i = 0;
      const body = new ReadableStream({
        type: "bytes",
        pull(c) { if (i === 48) c.close(); else c.enqueue(new Uint8Array(65536).fill(i++)); },
      });
      const back = await this.env.ADMIN.transform(body);
      let count = 0;
      for await (const part of back) {
        if (part.length !== 65536 || part[0] !== ++count || part[65535] !== count) throw new Error("bad piece");
      }
      if (count !== 48) throw new Error("short stream");
    });

    await check("stubs, callbacks and sessions cross Workers", async () => {
      const obj = this.env.REMOTE.getByName("passed");
      const local = this.ctx.exports.Who({ props: { name: "guest" } });
      const calls = [];
      const [name, id, n, data, who] = await this.env.ADMIN.use(obj, local, (step) => calls.push(step));
      const returned = await this.env.ADMIN.binding();
      using session = await returned.open();
      const got = [name, id, data, who, calls, await session.step(), await session.step()];
      const want = ["passed", String(obj.id), ["auth", "passed", n, {}], ["gateway", "guest"], [1, 2], ["returned", 1], ["returned", 2]];
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(JSON.stringify(got));
    });

    await check("scheduled via service binding", async () => {
      await this.env.AUTH.scheduled({ cron: "*/5 * * * *", scheduledTime: 1700000000000 });
      const last = await this.env.SHARED.get("last-cron");
      if (last !== "*/5 * * * *:1700000000000:reader") throw new Error("got " + last);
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
