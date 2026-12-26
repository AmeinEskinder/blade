import { DurableObject, RpcTarget, WorkerEntrypoint } from "cloudflare:workers";

class Session extends RpcTarget {
  value = 0;
  add(n) { return this.value += n; }
  get count() { return this.value; }
}

export class Log extends DurableObject {
  open() { return new Session(); }
  echo(value) { return value; }
  async progress(fn) { return [await fn(1), await fn(2), await fn(3)]; }
  async add() {
    const n = (await this.ctx.storage.get("n") ?? 0) + 1;
    await this.ctx.storage.put("n", n);
    return n;
  }
  async fetch() { return Response.json([this.env.WHO, this.ctx.id.name, await this.ctx.storage.get("n"), this.ctx.props]); }
}

export class Admin extends WorkerEntrypoint {
  open() { return new Session(); }
  async use(log) { return [await log.add(), await (await log.fetch("https://log/")).json()]; }
  async merge(a, b) { return new Response(await new Response(a).text() + await new Response(b).text()).body; }
  queue(batch) {
    if (this.ctx.props.role === batch.messages[0].body) batch.messages[0].ack();
    batch.retryAll({ delaySeconds: 2 });
  }
  role() { return this.ctx.props.role; }
  fetch() { return Response.json(this.ctx.props); }
}

export default {
  fetch(_, env, ctx) { return Response.json([env.WHO, ctx.props]); },
  queue(batch, env, ctx) {
    if (env.WHO === batch.queue && ctx.props.role === batch.messages[0].body) batch.ackAll();
  },
};
