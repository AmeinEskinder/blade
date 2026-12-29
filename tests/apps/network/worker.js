import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { connect } from "cloudflare:sockets";

const bytes = (s) => new TextEncoder().encode(s);
const equal = (got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(JSON.stringify({ got, want }));
};
const refused = async (fn) => {
  try { await fn(); } catch (e) { return e.message; }
  throw new Error("unexpected success");
};

export class Echo extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(() => scheduler.wait(10));
  }
  async connect(socket) {
    const { localAddress } = await socket.opened;
    const writer = socket.writable.getWriter();
    if (localAddress === "fail.test:1") throw new Error("echo failed");
    if (localAddress === "idle.test:1") return socket.closed;
    if (localAddress === "cancel.test:1") {
      this.cancelClosed = socket.closed.then(() => true);
      await socket.readable.cancel();
      return socket.closed;
    }
    for await (const chunk of socket.readable) await writer.write(chunk);
    await writer.write(bytes(this.ctx.id.name + "/" + localAddress));
    await writer.close();
  }
  waitForCancel() { return this.cancelClosed; }
}
export class NoHandler extends DurableObject {}

export class Local extends WorkerEntrypoint {
  async connect(socket) {
    const { localAddress } = await socket.opened;
    await socket.writable.getWriter().write(bytes(this.ctx.props.label + "/" + localAddress));
  }
}

async function bindingTests(env, test) {
  const stub = env.ECHO.getByName("echo");
  await test("stub.connect streams through several credit windows and a half-close", async () => {
    const socket = stub.connect("echo.test:321", { allowHalfOpen: true });
    const read = new Response(socket.readable).text();
    const writer = socket.writable.getWriter();
    const text = "0123456789".repeat(90000);
    // The first piece may arrive before the handler's input gate opens.
    await writer.write(bytes(text));
    await writer.close();
    equal(await socket.opened, { remoteAddress: "echo.test:321" });
    equal(await read === text + "echo/echo.test:321", true);
    await socket.closed;
    await socket.close();
  });
  await test("close releases a writer waiting for credit", async () => {
    const socket = stub.connect("idle.test:1");
    await socket.opened;
    const write = socket.writable.getWriter().write(new Uint8Array(512 * 1024));
    const error = refused(() => write);
    await scheduler.wait(10);
    await socket.close();
    equal(await error, "The socket is closed");
    await socket.closed;
  });
  await test("both binding sockets close when the handler cancels reading first", async () => {
    const socket = stub.connect("cancel.test:1", { allowHalfOpen: true });
    await socket.opened;
    // A write larger than the credit window can only fail once the peer cancels.
    const writer = socket.writable.getWriter();
    equal(await refused(() => writer.write(new Uint8Array(512 * 1024))), "The socket is closed");
    await socket.readable.cancel();
    await socket.closed;
    equal(await stub.waitForCancel(), true);
  });
  await test("service.connect has its props and address", async () => {
    const socket = env.LOCAL.connect({ hostname: "service.test", port: 4321 });
    equal(await new Response(socket.readable).text(), "local/service.test:4321");
    await socket.closed;
  });
  await test("a missing handler rejects both promises", async () => {
    const socket = env.NONE.getByName("missing").connect("a:1");
    const error = "proxy request failed, cannot connect to the specified address";
    equal(await refused(() => socket.opened), error);
    equal(await refused(() => socket.closed), error);
  });
  await test("handler failures end the response stream", async () => {
    const socket = stub.connect("fail.test:1");
    await socket.opened;
    equal(await refused(() => socket.closed), "echo failed");
    equal(await refused(() => socket.readable.getReader().read()), "echo failed");
  });
  await test("immediate TLS and STARTTLS are refused", async () => {
    equal(await refused(() => stub.connect("a:1", { secureTransport: "on" })), "Incoming CONNECT with TLS not supported");
    const socket = stub.connect("a:1", { secureTransport: "starttls" });
    await socket.opened;
    equal(await refused(() => socket.startTls().opened), "startTls() is not supported on this connection.");
    await socket.closed;
  });
}

async function poolTests(env, test, base) {
  const read = async (path, init) => (await fetch(base + path, init)).text();
  await test("one connection for sized, chunked and empty replies", async () => {
    equal(await read("/id"), "1");
    equal(await read("/chunk"), "1");
    equal(await read("/empty"), "");
    equal(await read("/id"), "1");
  });
  await test("the operator endpoint has its own connection", async () => {
    equal((await env.AI.run("test", {})).id, "2");
    equal(await read("/id"), "1");
    equal((await env.AI.run("test", {})).id, "2");
  });
  for (const path of ["close", "old", "extra", "stale"]) {
    await test("new connection after " + path, async () => {
      const id = await read("/id");
      equal(await read("/" + path), id);
      equal(await read("/id") !== id, true);
    });
  }
  await test("the request can close its connection", async () => {
    const id = await read("/id", { headers: { Connection: "close" } });
    equal(await read("/id") !== id, true);
  });
  await test("a buffered POST gets one fresh try before the first byte", async () => {
    const id = await read("/id");
    const [next, count, body] = (await read("/retry", { method: "POST", body: "payload" })).split("/");
    equal([next !== id, count, body], [true, "2", "payload"]);
  });
  await test("no retry after a partial or interim head", async () => {
    for (const path of ["partial", "interim"]) {
      await read("/id");
      await refused(() => read("/" + path));
    }
    equal(await read("/counts"), "1/1");
  });
  await test("a failed decoder retires the connection", async () => {
    const id = await read("/id");
    await refused(() => read("/malformed"));
    equal(await read("/id") !== id, true);
  });
  await test("a live upload is sent once", async () => {
    const body = new ReadableStream({ start(c) { c.enqueue(bytes("upload")); c.close(); } });
    await refused(() => read("/upload", { method: "POST", body }));
    equal(await read("/uploads"), "1");
  });
  await test("cancelling mid-body closes the socket", async () => {
    const response = await fetch(base + "/cancel");
    const id = response.headers.get("x-connection");
    const reader = response.body.getReader();
    await reader.read();
    await reader.cancel();
    equal(await read("/id") !== id, true);
    for (let i = 0; i < 50; i++) {
      if (await read("/closed/" + id) === "true") return;
      await scheduler.wait(10);
    }
    throw new Error("cancelled socket still open");
  });
}

const exchange = (url) => new Promise((resolve, reject) => {
  const ws = new WebSocket(url, ["chat", "blade"]);
  equal(ws.readyState, WebSocket.CONNECTING);
  equal(ws.url, url.replace(/^http/, "ws"));
  let accepted = false;
  try { ws.accept(); accepted = true; } catch (e) { equal(e.name, "TypeError"); }
  equal(accepted, false);
  const seen = [];
  ws.onopen = () => {
    seen.push(ws.readyState, ws.protocol);
    ws.binaryType = "blob";
    ws.send(new Uint8Array([5]));
  };
  ws.onmessage = ({ data }) => {
    if (data instanceof Blob) {
      seen.push(data.size);
      ws.binaryType = "arraybuffer";
      ws.send(new Uint8Array([7, 9]));
    } else {
      seen.push(data instanceof ArrayBuffer, ...new Uint8Array(data));
      ws.close(1000, "done");
    }
  };
  ws.onerror = (event) => reject(new Error(event.message));
  ws.onclose = (event) => resolve([...seen, ws.readyState, event.code, event.reason, event.wasClean]);
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/up") return new Response("ok");
    const checks = {};
    const test = async (label, run) => {
      try { await run(); checks[label] = "ok"; } catch (e) { checks[label] = String(e); }
    };
    if (url.pathname === "/pool") {
      await poolTests(env, test, "http://127.0.0.1:" + url.searchParams.get("port"));
      return Response.json(checks);
    }
    if (url.pathname === "/") {
      await bindingTests(env, test);
      return Response.json(checks);
    }
    const { http, https, tcp, http4, tcp4 } = JSON.parse(url.searchParams.get("ports"));
    if (url.pathname === "/restricted") {
      const base = `http://[::1]:${http}`;
      await test("an explicit port permits the first hop only", async () => {
        equal(await (await fetch(base + "/")).text(), `[::1]:${http}`);
        await refused(() => fetch(base + "/cross-port"));
      });
      await test("WebSockets use the same port rules", async () => {
        equal(await exchange(base + "/echo"), [1, "blade", 1, true, 7, 9, 3, 1000, "done", true]);
        await refused(() => exchange(`wss://[::1]:${https}/echo`));
      });
      return Response.json(checks);
    }
    if (url.pathname === "/denied") {
      // Both families have live listeners. A connection refusal cannot hide a missed check.
      for (const [host, webPort, tcpPort] of [["[::1]", http, tcp], ["[::ffff:127.0.0.1]", http4, tcp4]]) {
        await test("fetch refuses " + host, () => refused(() => fetch(`http://${host}:${webPort}/`)));
        await test("TCP refuses " + host, () => refused(() => connect(`${host}:${tcpPort}`).opened));
        await test("WebSocket refuses " + host, async () => {
          const events = await new Promise((resolve) => {
            const ws = new WebSocket(`ws://${host}:${webPort}/echo`);
            const got = [];
            ws.onopen = () => resolve("opened");
            ws.onerror = () => got.push("error");
            ws.onclose = (e) => resolve([...got, e.code, e.wasClean]);
          });
          equal(events, ["error", 1006, false]);
        });
      }
      return Response.json(checks);
    }
    await test("bufferedAmount counts sends until the turn ends", async () => {
      const ws = new WebSocket(`ws://[::1]:${http}/echo`);
      const seen = [];
      await new Promise((resolve, reject) => {
        ws.onerror = reject;
        ws.onopen = async () => {
          ws.send("x");
          await Promise.resolve();
          seen.push(ws.bufferedAmount);
        };
        ws.onmessage = async ({ data }) => {
          seen.push(ws.bufferedAmount);
          if (data === "x") {
            ws.send("yz");
            await Promise.resolve();
            seen.push(ws.bufferedAmount);
          } else {
            ws.close();
            resolve();
          }
        };
      });
      equal(seen, [1, 0, 2, 0]);
    });
    for (const [scheme, port] of [["http", http], ["https", https]]) {
      const base = `${scheme}://[::1]:${port}`;
      await test(scheme + " literal and Host header", async () => {
        equal(await (await fetch(base + "/redirect")).text(), `[::1]:${port}`);
      });
      for (const prefix of [base, base.replace(/^http/, "ws")]) {
        await test(prefix, async () => equal(await exchange(prefix + "/echo"), [1, "blade", 1, true, 7, 9, 3, 1000, "done", true]));
      }
    }
    await test("fetch falls back to IPv6", async () => {
      equal(await (await fetch(`http://localhost:${http}/`)).text(), "localhost:" + http);
    });
    for (const host of ["[::1]", "localhost"]) {
      await test("TCP " + host, async () => {
        const socket = connect(`${host}:${tcp}`);
        await socket.opened;
        await socket.writable.getWriter().write(bytes("hello"));
        equal(await new Response(socket.readable).text(), "hello");
        await socket.closed;
      });
    }
    return Response.json(checks);
  },
};
