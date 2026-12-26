import { DurableObject, RpcTarget, WorkerEntrypoint } from "cloudflare:workers";

export class Vault extends DurableObject {
  async record(action) {
    const count = ((await this.ctx.storage.get("count")) ?? 0) + 1;
    await this.ctx.storage.put("count", count);
    await this.ctx.storage.put("last", action);
    return count;
  }
  // A stub of a class that only the other Worker binds.
  keep(stub) { this.stub = stub; }
  async kept() { return this.stub === undefined ? "no stub" : [(await this.stub.add()) > 0, this.stub.dup().name]; }
}

// These two classes are bound only in the other Worker.
export class Remote extends DurableObject {
  async connect(socket) {
    const { localAddress } = await socket.opened;
    await socket.writable.getWriter().write(new TextEncoder().encode(this.ctx.id.name + ":" + localAddress));
  }
  add() {
    const n = (this.ctx.storage.kv.get("n") ?? 0) + 1;
    this.ctx.storage.kv.put("n", n);
    return n;
  }
  fetch() {
    return Response.json([this.env.ROLE, this.ctx.id.name, this.ctx.storage.kv.get("n"), this.ctx.props]);
  }
  alarm() { throw new Error("alarm called"); }
  webSocketMessage() { throw new Error("webSocketMessage called"); }
}

export class Plain {
  fetch() { return new Response("plain"); }
  read() { return "private"; }
}

class Session extends RpcTarget {
  constructor(role) { super(); this.role = role; }
  n = 0;
  step() { return [this.role, ++this.n]; }
}

export class Admin extends WorkerEntrypoint {
  async connectThrough(stub) {
    return await new Response(stub.connect("echo.test:99").readable).text();
  }
  keep(stub) { return this.env.VAULT.getByName("kept").keep(stub); }
  kept() { return this.env.VAULT.getByName("kept").kept(); }
  open() { return new Session(this.ctx.props.role); }
  async use(stub, local, callback) {
    await callback(1);
    const n = await stub.add();
    await callback(2);
    return [stub.name, String(stub.id), n, await (await stub.fetch("http://auth/")).json(), await local.who()];
  }
  transform(stream) {
    return stream.pipeThrough(new TransformStream({
      transform(bytes, out) { out.enqueue(bytes.fill(bytes[0] + 1)); },
    }));
  }
  binding() { return this.ctx.exports.Admin({ props: { role: "returned" } }); }
  async role() {
    const role = this.ctx.props.role;
    this.ctx.props.role = "changed";
    await scheduler.wait(5);
    return [this.env.ROLE, role, this.ctx.props.role];
  }
  async fetch() { return Response.json(await this.role()); }
  async loopback() {
    const local = this.ctx.exports.Admin;
    const props = { role: new Map([["who", "guest"]]) };
    const guest = local({ props });
    props.role.set("who", "changed");
    const [first, second, direct] = await Promise.all([guest.role(), guest.role(), local.role()]);
    return [first[1].get("who"), second[1].get("who"), direct[1] ?? null, this.ctx.props.role];
  }
  async issue(user, bytes) {
    return { user, secret: this.env.SECRET, bytes: [...bytes] };
  }
  async verify(token) {
    return `valid:${token}:${this.env.SECRET}`;
  }
  async audit(action) {
    const count = await this.env.VAULT.getByName("audit").record(action);
    const callback = await this.env.GATEWAY.callback(this.env.ROLE);
    return { count, callback };
  }
  async readShared(key) {
    return await this.env.SHARED.get(key);
  }
}

export default {
  async queue(batch, env, ctx) {
    ctx.waitUntil(env.SHARED.put("job", JSON.stringify([env.ROLE, batch.queue, batch.messages[0].body, ctx.props])));
  },
  async scheduled(controller, env, ctx) {
    if (controller.cron === "* * * * *") {
      await env.SHARED.put("trigger", JSON.stringify([env.ROLE, controller.cron, controller.scheduledTime % 60000, ctx.props]));
    } else {
      await env.SHARED.put("last-cron", `${controller.cron}:${controller.scheduledTime}:${ctx.props.role}`);
    }
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/cache") return await caches.default.match("https://shared.test/service") ?? new Response("miss");
    if (url.pathname === "/props") {
      const role = ctx.props.role;
      ctx.props.role = "changed";
      await scheduler.wait(5);
      return Response.json([env.ROLE, role, ctx.props.role]);
    }
    if (url.pathname === "/who") {
      return Response.json({ role: env.ROLE, secret: env.SECRET });
    }
    if (url.pathname === "/probe-unbound") {
      // Nor can it give itself what a stub would.
      __blade_send("[]", JSON.stringify({ t: "req", id: 900002, to: "service:auth", kind: "rpc", entrypoint: "Admin", method: "kept", grants: ["class:Order"] }));
      await scheduler.wait(100);
      __blade_send("[]", JSON.stringify({ t: "req", id: 900001, to: { cls: "Order", obj: url.searchParams.get("id") }, kind: "rpc", method: "ping" }));
      __blade_send(null, JSON.stringify({ t: "req", id: 900003, to: { cls: "Order", obj: url.searchParams.get("id") }, kind: "connect", host: "x", port: 80, body: 900004 }));
      return new Response("sent");
    }
    if (url.pathname === "/echo-stream") {
      return new Response(request.body, { headers: { "x-from": env.ROLE } });
    }
    return new Response("not found", { status: 404 });
  },
};
