import { WorkerEntrypoint } from "cloudflare:workers";

export class Local extends WorkerEntrypoint {
  read() { return this.ctx.props; }
  fetch() { return Response.json(this.ctx.props); }
}

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/redirect-")) {
      const run = async (target, method = "GET", redirect = "follow", stream = false) => {
        try {
          const body = method === "GET" || method === "HEAD" ? null : stream ? new Response("payload").body : "payload";
          const req = new Request("https://auth/" + target, { redirect, method, body, headers: { "x-test": "present", authorization: "token" } });
          const res = await env.AUTH.fetch(req);
          return [res.status, res.url, res.redirected, res.headers.get("location"), await res.text()];
        } catch (e) { return [e.name, e.message]; }
      };
      const kind = path.slice(10);
      if (kind === "loop") return Response.json([await run("hop/20"), await run("hop/21")]);
      if (kind === "stream") {
        const results = [];
        for (const code of [301, 302, 303, 307, 308]) results.push(await run("go/" + code, "POST", "follow", true));
        return Response.json(results);
      }
      if (kind === "location") return Response.json([await run("cross#initial"), await run("bad"), await run("none"), await run("none", "GET", "error")]);
      if (kind === "manual" || kind === "error") return Response.json(await run("go/302", "GET", kind));
      return Response.json([await run("go/" + kind, "POST"), await run("go/" + kind, "PUT")]);
    }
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
    if (path === "/connect" || path === "/connect-tls") {
      const out = [];
      const message = (e) => [e.name, e.message];
      for (const stub of [env.LOG.getByName("log"), env.ADMIN]) {
        for (const secureTransport of path === "/connect" ? ["off"] : ["on", "starttls"]) {
          try {
            const plain = stub.connect({ hostname: "echo.test", port: 4321 }, { secureTransport });
            await plain.opened;
            const socket = secureTransport === "starttls" ? plain.startTls() : plain;
            await socket.opened;
            const writer = socket.writable.getWriter();
            await writer.write(new Uint8Array([37]));
            out.push([socket.constructor.name, await socket.opened, JSON.parse(await new Response(socket.readable).text())]);
            await socket.closed;
          } catch (e) { out.push(message(e)); }
        }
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
