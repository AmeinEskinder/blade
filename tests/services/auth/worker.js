import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

export class Vault extends DurableObject {
  async record(action) {
    const count = ((await this.ctx.storage.get("count")) ?? 0) + 1;
    await this.ctx.storage.put("count", count);
    await this.ctx.storage.put("last", action);
    return count;
  }
}

export class Admin extends WorkerEntrypoint {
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
  async scheduled(controller, env) {
    await env.SHARED.put("last-cron", `${controller.cron}:${controller.scheduledTime}`);
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/who") {
      return Response.json({ role: env.ROLE, secret: env.SECRET });
    }
    if (url.pathname === "/echo-stream") {
      return new Response(request.body, { headers: { "x-from": env.ROLE } });
    }
    return new Response("not found", { status: 404 });
  },
};
