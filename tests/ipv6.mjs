import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { attachWebSocketPeer } from "./ws-peer.mjs";

if (process.argv[2] === "--probe") {
  const listener = net.createServer();
  try {
    listener.listen(0, "::1");
    await once(listener, "listening");
  } catch (error) {
    if (!["EAFNOSUPPORT", "EADDRNOTAVAIL"].includes(error.code)) throw error;
    console.log("skip  IPv6 loopback is disabled");
    process.exit(77);
  }
  listener.close();
  process.exit(0);
}

if (process.argv[2] === "--inbound") {
  const origin = process.argv[3];
  const ws = new WebSocket(origin.replace(/^http/, "ws") + "/ws");
  ws.addEventListener("error", (event) => { throw event.error; });
  await once(ws, "open");
  const reply = once(ws, "message");
  ws.send("hello");
  assert.equal((await reply)[0].data, origin + "/ws hello");
  ws.close();
  await once(ws, "close");
  console.log("ok    IPv6 WebSocket over " + origin);
  process.exit(0);
}

const serve = (req, res) => {
  if (req.url === "/redirect") res.writeHead(302, { location: "/" }).end();
  else if (req.url === "/cross-port") res.writeHead(302, { location: `https://[::1]:${secure.address().port}/` }).end();
  else res.end(req.headers.host);
};
const listen = (server, host = "::1") => new Promise((resolve) => {
  server.listen(0, host, () => resolve(server.address().port));
});
const plain = http.createServer(serve);
const secure = https.createServer({ cert: fs.readFileSync(process.argv[2]), key: fs.readFileSync(process.argv[3]) }, serve);
attachWebSocketPeer(plain);
attachWebSocketPeer(secure);
const echo = () => net.createServer((socket) => socket.once("data", (chunk) => socket.end(chunk)));
const mapped = http.createServer(serve);
attachWebSocketPeer(mapped);
console.log(JSON.stringify({
  http: await listen(plain), https: await listen(secure), tcp: await listen(echo()),
  http4: await listen(mapped, "127.0.0.1"), tcp4: await listen(echo(), "127.0.0.1"),
}));
