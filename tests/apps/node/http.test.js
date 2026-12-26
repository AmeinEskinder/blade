import http, { Agent, IncomingMessage, Server, ServerResponse, createServer } from "node:http";
import https from "node:https";
import { Buffer } from "node:buffer";
import { assert, eq, throwsCode } from "./helpers.js";

export const checks = [
  ["agents and servers", () => {
    assert(process.getBuiltinModule("http").request === http.request);
    assert(http.globalAgent instanceof Agent);
    assert(https.globalAgent instanceof https.Agent);
    const agent = new Agent({ keepAlive: true, maxSockets: 3 });
    assert(agent.keepAlive);
    eq(agent.maxSockets, 3);
    agent.destroy();
    const server = createServer(() => {});
    assert(server instanceof Server && !server.listening);
    eq(server.address(), null);
  }],
  ["header validation", async () => {
    http.validateHeaderName("x-ok");
    http.validateHeaderValue("x-ok", "one");
    await throwsCode(() => http.validateHeaderName("bad name"), "ERR_INVALID_HTTP_TOKEN");
    await throwsCode(() => http.validateHeaderValue("x-test", "x\r\ny"), "ERR_INVALID_CHAR");
  }],
];

export const meta = () => ({
  methods: http.METHODS.filter(m => ["GET", "HEAD", "OPTIONS", "POST", "PUT", "DELETE", "PATCH"].includes(m)).sort(),
  codes: [100, 200, 201, 204, 301, 404, 418, 503].map(n => http.STATUS_CODES[n]),
  agents: [http.globalAgent.protocol, http.globalAgent.defaultPort, https.globalAgent.protocol, https.globalAgent.defaultPort],
  exports: [http.get, http.request, https.get, https.request, http.ClientRequest, IncomingMessage, ServerResponse].map(f => typeof f),
});

// Used both by a real Node server and by the Worker httpServerHandler.
export function echo(req, res) {
  assert(req instanceof IncomingMessage && res instanceof ServerResponse);
  res.setHeader("X-Remove", "gone");
  res.removeHeader("x-remove");
  res.setHeader("X-Method", req.method);
  res.writeHead(201, { "content-type": "text/plain", "x-path": req.url });
  res.write(req.headers["x-echo"] + ":");
  req.on("data", chunk => res.write(chunk));
  req.on("end", () => res.end("!"));
}

// Make real requests to a second, loopback-only origin supplied by the runner.
export async function client(origin) {
  function send(post) {
    return new Promise((resolve, reject) => {
      const receive = (response) => {
        const chunks = [];
        response.on("error", reject);
        response.on("data", data => chunks.push(data));
        response.on("end", () => resolve([response instanceof IncomingMessage, response.statusCode, response.headers["x-helper"], Buffer.concat(chunks).toString()]));
      };
      const url = new URL("/target?q=yes", origin);
      const req = post ? http.request(url, { method: "POST" }, receive) : http.get(url.href, receive);
      req.on("error", reject);
      assert(req instanceof http.ClientRequest);
      if (post) {
        req.setHeader("X-Token", "ok");
        eq(req.getHeader("x-token"), "ok");
        req.write("hello ");
        req.end("world");
      }
    });
  }
  eq(await send(false), [true, 200, "ok", "GET /target?q=yes"]);
  eq(await send(true), [true, 200, "ok", "POST /target?q=yes ok hello world"]);
  return "ok";
}

// The runner allows only 127.0.0.1. Both protocols must surface egress refusal.
export async function denied() {
  for (const api of [http, https]) {
    const error = await new Promise((resolve, reject) => {
      api.get({ hostname: "localhost", port: 1 }, () => reject(new Error("unexpected connection"))).on("error", resolve);
    });
    assert(/allow|denied|forbidden/i.test(error.message), error.message);
  }
  return "ok";
}
