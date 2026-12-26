import { WorkerEntrypoint } from "cloudflare:workers";

export class Local extends WorkerEntrypoint {
  read() { return this.ctx.props; }
  fetch() { return Response.json(this.ctx.props); }
}

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/rpc-")) {
      const stub = env.LOG.getByName("rpc");
      const attempt = async (fn) => {
        try { return await fn(); } catch (e) { return [e.name, e.message]; }
      };
      if (path === "/rpc-target") {
        const session = await stub.open();
        using other = await env.ADMIN.open();
        const out = [typeof session, await session.add(3), await session.count, await other.add(7), await other.count,
          await attempt(() => session.value), await attempt(() => session.missing())];
        session[Symbol.dispose]();
        out.push(await attempt(() => session.add(1)));
        return Response.json(out);
      }
      if (path === "/rpc-callback") {
        let n = 0;
        const got = await stub.progress((step) => n += step);
        using again = await stub.echo((x) => x + 5);
        return Response.json([got, n, await again(4), await env.ADMIN.use(stub)]);
      }
      if (path === "/rpc-streams") {
        const a = new Response("abc").body, b = new Response("def").body;
        const stream = await env.ADMIN.merge(a, b);
        return Response.json([a.locked, b.locked, await new Response(stream).text()]);
      }
      if (path === "/rpc-bodies") {
        const req = new Request("https://example.com/a", { method: "POST", redirect: "manual", headers: { x: "req" }, body: "sent" });
        const res = new Response("got", { status: 201, statusText: "Created", headers: { x: "res" } });
        const [a, b, empty] = await stub.echo([req, res, new Response(null, { status: 204 })]);
        return Response.json([req.bodyUsed, res.bodyUsed, a.url, a.method, a.redirect, a.headers.get("x"), await a.text(),
          b.status, b.statusText, b.headers.get("x"), await b.text(), empty.body === null]);
      }
      const stream = new Response("one").body, reader = stream.getReader();
      const locked = await attempt(() => stub.echo(stream));
      await reader.read();
      reader.releaseLock();
      return Response.json([locked, await attempt(() => stub.echo(stream))]);
    }
    if (path === "/connect") {
      const out = [];
      const message = (e) => [e.name, e.message];
      for (const stub of [env.LOG.getByName("log"), env.ADMIN]) {
        const socket = stub.connect({ hostname: "echo.test", port: 4321 });
        const writer = socket.writable.getWriter();
        await writer.write(new Uint8Array([37]));
        out.push([socket.constructor.name, await socket.opened, JSON.parse(await new Response(socket.readable).text())]);
        await socket.closed;
        try { stub.connect("echo.test:4321", { secureTransport: "on" }); } catch (e) { out.push(message(e)); }
        const upgrade = stub.connect("echo.test:4321", { secureTransport: "starttls" });
        await upgrade.opened;
        out.push(await upgrade.startTls().opened.catch(message));
      }
      const refused = env.AUTH.connect("echo.test:4321");
      out.push(await refused.opened.catch(message), await refused.closed.catch(message));
      return Response.json(out);
    }
    if (path === "/object") {
      const stub = env.LOG.getByName("log");
      const n = await stub.add();
      return Response.json([stub.id.equals(env.LOG.idFromName("log")), stub.name, n, await (await stub.fetch("https://log/")).json()]);
    }
    if (path === "/queue") {
      const message = { id: "one", timestamp: new Date(123), attempts: 1, body: "reader" };
      return Response.json([await env.AUTH.queue("auth", [message]), await env.ADMIN.queue("auth", [{ ...message, body: "admin" }])]);
    }
    if (path === "/props") {
      return Response.json([ctx.props, await env.ADMIN.role(), await (await env.ADMIN.fetch("https://auth/")).json(),
        await (await env.AUTH.fetch("https://auth/")).json()]);
    }
    const local = ctx.exports.Local;
    const props = { user: { role: "guest" } };
    const guest = local({ props });
    props.user.role = "admin";
    const results = [typeof local, typeof guest, await local.read(), await guest.read(), await (await guest.fetch("https://local/")).json()];
    for (const options of [null, 1, { props: null }, { props: 1 }, { props: [2] }]) {
      try { results.push(await local(options).read()); } catch (e) { results.push([e.name, e.message]); }
    }
    return Response.json(results);
  },
};
