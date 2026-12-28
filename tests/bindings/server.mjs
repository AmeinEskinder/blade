import https from "node:https";
import http from "node:http";
import { readFileSync, writeFileSync } from "node:fs";

const [dir, port] = process.argv.slice(2);
const read = name => readFileSync(dir + "/" + name);
const tls = {
  key: read("srv.key"), cert: read("srv.pem"), ca: read("ca.pem"),
  minVersion: "TLSv1.3", requestCert: true,
};
const peer = (req, res) => {
  res.end(req.socket.getProtocol() + ":" + (req.socket.getPeerCertificate().subject?.CN ?? "none"));
};
https.createServer({ ...tls, rejectUnauthorized: true }, peer).listen(Number(port), "127.0.0.1");
// Only P-256 signatures are acceptable here. The configured P-384 client must decline.
https.createServer({ ...tls, sigalgs: "ecdsa_secp256r1_sha256", rejectUnauthorized: false }, peer)
  .listen(Number(port) + 2, "127.0.0.1");
http.createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const { from, to, raw } = JSON.parse(body);
  writeFileSync(dir + "/received", [req.url, from, to, Buffer.from(raw, "base64").toString().split("\r\n\r\n")[1]].join(":"));
  res.end();
}).listen(Number(port) + 1, "127.0.0.1", () => writeFileSync(dir + "/ready", ""));
