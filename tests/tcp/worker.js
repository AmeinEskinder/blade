import { connect } from "cloudflare:sockets";
import net from "node:net";
import tls from "node:tls";

const enc = new TextEncoder();
const dec = new TextDecoder();

// Must fail at top level with workerd's global scope error.
let topLevel = "no error";
try {
  connect("127.0.0.1:1");
} catch (e) {
  topLevel = e.name + ": " + e.message;
}

const eq = (got, want) => JSON.stringify(got) === JSON.stringify(want) ? "ok" : "got " + JSON.stringify(got) + " want " + JSON.stringify(want);
const catchSync = (fn) => { try { fn(); return "no error"; } catch (e) { return e.name + ": " + e.message; } };
const catchAsync = async (fn) => { try { await fn(); return "no error"; } catch (e) { return e.name + ": " + e.message; } };

const readAll = async (readable) => {
  const reader = readable.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
};

const readN = async (reader, n) => {
  const out = new Uint8Array(n);
  let at = 0;
  while (at < n) {
    const { done, value } = await reader.read();
    if (done) break;
    const take = Math.min(value.length, n - at);
    out.set(value.subarray(0, take), at);
    at += take;
  }
  return out.subarray(0, at);
};

export class SocketHolder {
  constructor(ctx) {
    this.ctx = ctx;
    this.sock = null;
  }
  async fetch(request) {
    const u = new URL(request.url);
    if (u.pathname === "/open") {
      const port = Number(u.searchParams.get("port"));
      this.sock = connect({ hostname: "127.0.0.1", port });
      await this.sock.opened;
      return new Response("open");
    }
    if (u.pathname === "/ping") {
      return new Response(this.sock !== null ? "kept" : "lost");
    }
    if (u.pathname === "/close") {
      if (this.sock !== null) { await this.sock.close(); this.sock = null; }
      return new Response("closed");
    }
    return new Response("unknown", { status: 404 });
  }
}

export default {
  async fetch(request, env) {
    const u = new URL(request.url);
    const ports = u.searchParams.get("ports") ? JSON.parse(u.searchParams.get("ports")) : {};

    if (u.pathname === "/do/open" || u.pathname === "/do/ping" || u.pathname === "/do/close") {
      const stub = env.HOLDER.get(env.HOLDER.idFromName("one"));
      return stub.fetch("http://do" + u.pathname.slice(3) + u.search);
    }

    if (u.pathname === "/denied") {
      const port = Number(u.searchParams.get("port"));
      const msg = await catchAsync(async () => {
        const s = connect({ hostname: "127.0.0.1", port });
        await s.opened;
      });
      return new Response(msg);
    }

    if (u.pathname === "/tls-fail") {
      const msg = await catchAsync(async () => {
        const s = connect({ hostname: "127.0.0.1", port: ports.tls }, { secureTransport: "on" });
        await s.opened;
      });
      return new Response(msg);
    }

    if (u.pathname === "/tls-ok") {
      const s = connect({ hostname: "127.0.0.1", port: ports.tls }, { secureTransport: "on" });
      await s.opened;
      const w = s.writable.getWriter();
      const r = s.readable.getReader();
      await w.write(enc.encode("secret-hello"));
      const back = dec.decode(await readN(r, 12));
      await s.close();
      return Response.json({
        echo: eq(back, "secret-hello"),
        sec: eq(s.secureTransport, "on"),
        proto: eq(s.protocol, "tcp"),
      });
    }

    if (u.pathname === "/tls-bad-host") {
      const s = connect({ hostname: "127.0.0.1", port: ports.startTls }, { secureTransport: "starttls" });
      await s.opened;
      const w = s.writable.getWriter();
      const r = s.readable.getReader();
      await w.write(enc.encode("STARTTLS\n"));
      const okLine = dec.decode(await readN(r, 3));
      w.releaseLock();
      r.releaseLock();
      const ts = s.startTls({ expectedServerHostname: "wrong.example.com" });
      const err = await catchAsync(async () => { await ts.opened; });
      await ts.close().catch(() => {});
      return Response.json({ okLine: eq(okLine, "OK\n"), failed: eq(err.startsWith("Error: TLS"), true) });
    }

    if (u.pathname === "/starttls") {
      const s = connect({ hostname: "127.0.0.1", port: ports.startTls }, { secureTransport: "starttls" });
      await s.opened;
      const w = s.writable.getWriter();
      const r = s.readable.getReader();
      await w.write(enc.encode("STARTTLS\n"));
      const okLine = dec.decode(await readN(r, 3));
      w.releaseLock();
      r.releaseLock();
      const ts = s.startTls({ expectedServerHostname: "localhost" });
      await ts.opened;
      const tw = ts.writable.getWriter();
      const tr = ts.readable.getReader();
      await tw.write(enc.encode("after-upgrade"));
      const back = dec.decode(await readN(tr, 13));
      const upgraded = ts.upgraded;
      await ts.close();
      return Response.json({ okLine: eq(okLine, "OK\n"), back: eq(back, "after-upgrade"), upgraded: eq(upgraded, true) });
    }

    if (u.pathname === "/node-tls") {
      // Direct TLS via node:tls
      const direct = await new Promise((resolve, reject) => {
        const s = tls.connect({ host: "127.0.0.1", port: ports.tls, servername: "localhost" }, () => {
          s.write("node-tls-hi");
        });
        s.on("data", (d) => {
          s.end();
          resolve(d.toString());
        });
        s.on("error", reject);
      });
      // STARTTLS upgrade of an existing net.Socket via node:tls
      const upgraded = await new Promise((resolve, reject) => {
        const raw = net.connect({ host: "127.0.0.1", port: ports.startTls }, () => {
          raw.write("STARTTLS\n");
        });
        raw.once("data", (d) => {
          if (d.toString() !== "OK\n") return reject(new Error("bad banner: " + d.toString()));
          const ts = tls.connect({ socket: raw, servername: "localhost" }, () => {
            ts.write("upgraded-node-tls");
          });
          ts.on("data", (td) => {
            ts.end();
            resolve(td.toString());
          });
          ts.on("error", reject);
        });
        raw.on("error", reject);
      });
      return Response.json({ direct: eq(direct, "node-tls-hi"), upgraded: eq(upgraded, "upgraded-node-tls") });
    }

    // Core checks
    const results = {};
    results["global scope refused"] = eq(topLevel.startsWith("Error: Disallowed operation called within global scope."), true);
    results["bad address empty"] = eq(catchSync(() => connect("")), "TypeError: Specified address is missing hostname.");
    results["bad address no port"] = eq(catchSync(() => connect("example.com")), "TypeError: Specified address is missing port.");
    results["bad port range"] = eq(catchSync(() => connect({ hostname: "127.0.0.1", port: 70000 })), "TypeError: Value out of range. Must be less than or equal to 65535.");
    results["bad port neg"] = eq(catchSync(() => connect({ hostname: "127.0.0.1", port: -1 })), "TypeError: The value cannot be converted because it is negative and this API expects a positive number.");
    results["bad port nan"] = eq(catchSync(() => connect({ hostname: "127.0.0.1", port: NaN })), "TypeError: The value cannot be converted because it is not an integer.");
    results["bad secureTransport"] = eq(catchSync(() => connect("127.0.0.1:80", { secureTransport: "bogus" })), "TypeError: Unsupported value in secureTransport socket option: bogus");
    results["startTls on off"] = eq(catchSync(() => {
      const s = connect("127.0.0.1:" + ports.echo, { secureTransport: "off" });
      s.opened.catch(() => {}); s.closed.catch(() => {});
      const r = s.startTls();
      s.close().catch(() => {});
      return r;
    }), "TypeError: The `secureTransport` socket option must be set to 'starttls' for startTls to be used.");
    results["startTls on on"] = eq(catchSync(() => {
      const s = connect("127.0.0.1:" + ports.echo, { secureTransport: "on" });
      s.opened.catch(() => {}); s.closed.catch(() => {});
      const r = s.startTls();
      s.close().catch(() => {});
      return r;
    }), "TypeError: Cannot startTls on a TLS socket.");
    results["startTls twice"] = eq(catchSync(() => {
      const s = connect("127.0.0.1:" + ports.echo, { secureTransport: "starttls" });
      s.opened.catch(() => {}); s.closed.catch(() => {});
      const s2 = s.startTls();
      s2.opened.catch(() => {}); s2.closed.catch(() => {});
      try { s.startTls(); } finally { s2.close().catch(() => {}); }
    }), "TypeError: startTls has already been called on this socket, or the socket was transferred over RPC.");

    results["refused port"] = eq(await catchAsync(async () => {
      const s = connect("127.0.0.1:1");
      await s.opened;
    }), "Error: proxy request failed, cannot connect to the specified address");

    // String address echo
    {
      const s = connect("127.0.0.1:" + ports.echo);
      const info = await s.opened;
      const w = s.writable.getWriter();
      const r = s.readable.getReader();
      await w.write(enc.encode("hello tcp"));
      const back = dec.decode(await readN(r, 9));
      await s.close();
      await s.closed;
      results["cf echo"] = eq([info.remoteAddress, back, s.secureTransport, s.protocol], ["127.0.0.1:" + ports.echo, "hello tcp", "off", "tcp"]);
    }

    // Half-close
    {
      const s = connect({ hostname: "127.0.0.1", port: ports.half }, { allowHalfOpen: true });
      await s.opened;
      const w = s.writable.getWriter();
      await w.write(enc.encode("1234567"));
      await w.close();
      const back = dec.decode(await readAll(s.readable));
      await s.closed;
      results["cf half-close"] = eq(back, "eof:7");
    }

    // Slow reader / large write (512 KiB > 256 KiB credit!)
    {
      const s = connect({ hostname: "127.0.0.1", port: ports.slowRead }, { allowHalfOpen: true });
      await s.opened;
      const w = s.writable.getWriter();
      const chunk = new Uint8Array(65536);
      for (let i = 0; i < 8; i++) await w.write(chunk);
      await w.close();
      const back = dec.decode(await readAll(s.readable));
      await s.closed;
      results["cf backpressure write"] = eq(back, "got:524288");
    }

    // Big read (1 MiB > 256 KiB credit!)
    {
      const s = connect({ hostname: "127.0.0.1", port: ports.bigSend });
      await s.opened;
      const data = await readAll(s.readable);
      let bad = 0;
      for (let i = 0; i < data.length; i++) if (data[i] !== (i & 0xff)) bad++;
      await s.close();
      results["cf backpressure read"] = eq([data.length, bad], [1048576, 0]);
    }

    // Reset
    {
      const s = connect({ hostname: "127.0.0.1", port: ports.reset });
      await s.opened;
      const w = s.writable.getWriter();
      await w.write(enc.encode("RST"));
      const err = await catchAsync(() => s.readable.getReader().read());
      results["cf reset"] = eq(err, "Error: Network connection lost.");
    }

    // node:net helpers
    results["net isIP"] = eq([net.isIP("127.0.0.1"), net.isIP("::1"), net.isIP("nope"), net.isIPv4("1.2.3.4"), net.isIPv6("2001:db8::1")], [4, 6, 0, true, true]);
    {
      const bl = new net.BlockList();
      bl.addAddress("1.2.3.4", "ipv4");
      bl.addSubnet("10.0.0.0", 8, "ipv4");
      bl.addRange("192.168.1.1", "192.168.1.10", "ipv4");
      results["net BlockList"] = eq([
        bl.check("1.2.3.4"), bl.check("1.2.3.5"),
        bl.check("10.5.6.7"), bl.check("11.0.0.1"),
        bl.check("192.168.1.5"), bl.check("192.168.1.11"),
      ], [true, false, true, false, true, false]);
    }
    results["net createServer throws"] = eq(catchSync(() => net.createServer()), "Error: Not implemented");
    results["tls createServer throws"] = eq(catchSync(() => tls.createServer()), "Error: Not implemented");

    // node:net events & order & write-before-connect & arg forms
    {
      const evs = [];
      const ns = net.connect(ports.echo, "127.0.0.1");
      ns.write("early");
      ns.on("connect", () => evs.push(["connect", ns.readyState, ns.remoteAddress, ns.remotePort, ns.connecting]));
      ns.on("ready", () => evs.push("ready"));
      ns.on("data", (d) => { evs.push("data:" + d.toString()); ns.end(); });
      ns.on("finish", () => evs.push("finish"));
      ns.on("end", () => evs.push("end"));
      await new Promise((r) => ns.once("close", (hadErr) => { evs.push("close:" + hadErr); r(); }));
      results["net events"] = eq(evs, [["connect", "open", "127.0.0.1", ports.echo, false], "ready", "data:early", "finish", "end", "close:false"]);
    }

    // node:net setTimeout
    {
      const timedOut = await new Promise((resolve) => {
        const ns = net.createConnection({ port: ports.idle, host: "127.0.0.1" });
        ns.setTimeout(100, () => {
          ns.destroy();
          resolve(true);
        });
        ns.on("error", () => resolve(false));
      });
      results["net timeout"] = eq(timedOut, true);
    }

    // node:net refused
    {
      const err = await new Promise((resolve) => {
        const ns = net.connect({ port: 1, host: "127.0.0.1" });
        ns.on("error", (e) => resolve([e.code, e.message]));
      });
      results["net refused"] = eq(err, ["ECONNREFUSED", "connect ECONNREFUSED 127.0.0.1:1"]);
    }

    return Response.json(results);
  },
};
