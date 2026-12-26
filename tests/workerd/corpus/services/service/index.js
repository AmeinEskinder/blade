import { DurableObject, RpcTarget, WorkerEntrypoint } from "cloudflare:workers";

async function answer(socket, who) {
  const { localAddress } = await socket.opened;
  const { value } = await socket.readable.getReader().read();
  const writer = socket.writable.getWriter();
  await writer.write(new TextEncoder().encode(JSON.stringify([who, localAddress, socket.secureTransport, value[0]])));
  await writer.close();
}

class Session extends RpcTarget {
  value = 0;
  add(n) { return this.value += n; }
  get count() { return this.value; }
}

export class Log extends DurableObject {
  connect(socket) { return answer(socket, this.ctx.id.name); }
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
  connect(socket) { return answer(socket, this.ctx.props.role); }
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
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/cross") return Response.redirect("https://other/end#next");
    if (pathname === "/bad") return new Response(null, { status: 301, headers: { location: "https://[###" } });
    if (pathname === "/none") return new Response("no location", { status: 302 });
    if (pathname.startsWith("/hop/")) {
      const n = Number(pathname.slice(5));
      if (n) return new Response("hop", { status: 302, headers: { location: "./" + (n - 1) } });
    }
    if (pathname.startsWith("/go/")) {
      const status = Number(pathname.slice(4));
      return new Response("redirect", { status, headers: { location: "../end?q=ok" } });
    }
    if (pathname === "/end") return Response.json([request.method, await request.text(), request.headers.get("content-type"), request.headers.get("x-test"), request.headers.get("authorization"), ctx.props.role]);
    return Response.json([env.WHO, ctx.props]);
  },
  queue(batch, env, ctx) {
    if (env.WHO === batch.queue && ctx.props.role === batch.messages[0].body) batch.ackAll();
  },
};
