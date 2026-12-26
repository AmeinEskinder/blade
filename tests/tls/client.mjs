import assert from "node:assert/strict";
import { once } from "node:events";
import { copyFileSync, readFileSync } from "node:fs";
import { randomBytes, X509Certificate } from "node:crypto";
import { connect, constants } from "node:http2";
import { connect as tls } from "node:tls";
import { setTimeout as sleep } from "node:timers/promises";

const [port, keeper, dir] = process.argv.slice(2);
const url = "https://127.0.0.1:" + port;
const options = { host: "127.0.0.1", port, servername: "localhost", rejectUnauthorized: false };
const client = connect(url, { ...options, settings: { initialWindowSize: 16384 } });
client.setTimeout(15000, () => client.destroy(new Error("HTTP/2 stalled")));
await once(client, "connect");
assert.equal(client.alpnProtocol, "h2");
assert.equal(client.socket.getProtocol(), "TLSv1.3");
const socket = client.socket;
await new Promise((resolve, reject) => client.ping((error) => error ? reject(error) : resolve()));

async function response(stream) {
  const [headers] = await once(stream, "response");
  assert.equal(headers[":status"], 200);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return [headers, Buffer.concat(chunks)];
}

async function get(path) {
  const [, body] = await response(client.request({ ":authority": "127.0.0.1:" + port, ":path": path }));
  return body.toString();
}

function post(token) {
  return client.request({ ":method": "POST", ":path": "/echo", "x-token": token });
}

// Leave one stream short of credit while the other 34 complete, all on the same connection.
const stalled = post("paused");
const paused = randomBytes(768 * 1024);
const stalledHeaders = once(stalled, "response");
stalled.end(paused);
await stalledHeaders;
const tasks = Array.from({ length: 32 }, () => get("/count"));
const echoed = ["one", "two"].map(async (token) => {
  const bytes = randomBytes(1024 * 1024 + 97);
  const stream = post(token);
  const answer = response(stream);
  stream.end(bytes);
  const [headers, body] = await answer;
  assert.equal(headers["x-token"], token);
  assert.deepEqual(body, bytes);
});
const counts = await Promise.all(tasks);
assert.deepEqual(counts.map(Number).sort((a, b) => a - b), Array.from({ length: 32 }, (_, i) => i + 1));
await Promise.all(echoed);
const received = [];
for await (const chunk of stalled) received.push(chunk);
assert.deepEqual(Buffer.concat(received), paused);
assert.equal(client.socket, socket);
assert.equal(await get("/path?q=1"), url + "/path?q=1");
const cancelled = client.request({ ":method": "POST", ":path": "/slow" });
cancelled.close(constants.NGHTTP2_CANCEL);
assert.equal(await get("/after-reset"), url + "/after-reset");
console.log("ok    TLS 1.3 h2 multiplexing, Durable Objects, stream credit and reset");

async function halfClose(request) {
  const connection = tls({ ...options, ALPNProtocols: ["http/1.1"] });
  connection.setTimeout(5000, () => connection.destroy(new Error("TLS half-close stalled")));
  await once(connection, "secureConnect");
  connection.end(request);
  const chunks = [];
  for await (const chunk of connection) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}

const http = await halfClose("GET /half HTTP/1.1\r\nHost: 127.0.0.1:" + port + "\r\n\r\n");
assert.match(http, /^HTTP\/1\.1 200 /);
assert.equal(http.split("\r\n\r\n")[1], url + "/half");
assert.equal(await halfClose("GET /partial HTTP/1.1\r\n"), "");
console.log("ok    TLS half-close drains a complete request and closes an incomplete one");

const ws = new WebSocket("wss://127.0.0.1:" + port + "/ws");
await once(ws, "open");
const reply = once(ws, "message");
ws.send("hello");
assert.equal((await reply)[0].data, url + "/ws hello");
ws.close();
await once(ws, "close");
console.log("ok    wss HTTP/1.1 upgrade");

async function fingerprint() {
  const connection = tls({ ...options, ALPNProtocols: ["http/1.1", "h2"] });
  try {
    await once(connection, "secureConnect");
    assert.equal(connection.alpnProtocol, "h2");
    return connection.getPeerCertificate().fingerprint256;
  } finally { connection.destroy(); }
}

async function reload(message) {
  process.kill(Number(keeper), "SIGHUP");
  for (let i = 0; i < 80; i++) {
    if (readFileSync(dir + "/log", "utf8").includes(message)) return;
    await sleep(50);
  }
  assert.fail("keeper did not report " + message);
}

const original = socket.getPeerCertificate().fingerprint256;
copyFileSync(dir + "/next.key", dir + "/current.key");
await reload("TLS reload failed");
assert.equal(await fingerprint(), original);
// Keep the echo open across rotation. The first echoed byte proves the Worker is serving it.
const slow = client.request({ ":method": "POST", ":path": "/slow" });
slow.write("a");
const [headers] = await once(slow, "response");
assert.equal(headers[":status"], 200);
const chunks = slow[Symbol.asyncIterator]();
assert.equal((await chunks.next()).value.toString(), "a");
copyFileSync(dir + "/next.crt", dir + "/current.crt");
await reload("TLS certificate reloaded");
const next = new X509Certificate(readFileSync(dir + "/next.crt")).fingerprint256;
assert.notEqual(next, original);
for (let i = 0; i < 40 && await fingerprint() !== next; i++) await sleep(50);
assert.equal(await fingerprint(), next);
slow.end("b");
assert.equal((await chunks.next()).value.toString(), "b");
assert.equal((await chunks.next()).done, true);
assert.equal(await get("/after"), url + "/after");
assert.equal(client.socket, socket);
client.close();
console.log("ok    failed rotation keeps old certificate, successful rotation preserves active h2");
