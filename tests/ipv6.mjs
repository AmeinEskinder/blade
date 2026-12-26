import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { attachWebSocketPeer } from "./ws-peer.mjs";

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
