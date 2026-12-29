// Minimal push-webhook receiver for tests/e2e/artifacts.sh: appends one JSON line per
// delivery (signature headers plus the raw body) to $work/hooks.log and answers 200.
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";

const [work, port] = process.argv.slice(2);
createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    appendFileSync(`${work}/hooks.log`, JSON.stringify({
      signature: req.headers["x-artifacts-signature"] ?? null,
      delivery: req.headers["x-artifacts-delivery"] ?? null,
      body: Buffer.concat(chunks).toString(),
    }) + "\n");
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
}).listen(Number(port));
