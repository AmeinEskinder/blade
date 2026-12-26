import fs from "node:fs";
import { Buffer } from "node:buffer";
import http from "node:http";
import { httpServerHandler } from "cloudflare:node";

function code(fn) {
  try { fn(); return null; } catch (e) { return e.code; }
}

let previous;
function files() {
  const absent = !fs.existsSync("/tmp/state");
  const held = previous === undefined ? null : fs.fstatSync(previous).size;
  if (previous !== undefined) fs.closeSync(previous);
  fs.writeFileSync("/tmp/state", "hello");
  previous = fs.openSync("/tmp/state", "r");
  fs.symlinkSync("/bundle/index.js", "/tmp/script");
  const devices = fs.readdirSync("/dev").map(name => {
    const fd = fs.openSync("/dev/" + name, "r");
    const buf = Buffer.alloc(8, 255);
    const count = fs.readSync(fd, buf, 0, buf.length, 0);
    const char = fs.fstatSync(fd).isCharacterDevice();
    fs.closeSync(fd);
    return [name, char, count, name === "random" ? null : buf.toString("hex")];
  });
  return Response.json({
    absent, held, devices, root: fs.readdirSync("/"), bundle: fs.readdirSync("/bundle"),
    relative: fs.realpathSync("index.js"), source: fs.readFileSync("/tmp/script", "utf8").includes("httpServerHandler"),
    modes: ["/", "/tmp", "/bundle/index.js", "/tmp/state"].map(p => fs.statSync(p).mode),
    errors: [
      code(() => fs.readFileSync("/etc/passwd")), code(() => fs.readFileSync("/dev/urandom")),
      code(() => fs.writeFileSync("/tmp/script", "oops")), code(() => fs.mkdirSync("/bundle/sub")),
      code(() => fs.writeFileSync("/dev/full", "x")), code(() => fs.readlinkSync("/tmp/state")),
      code(() => fs.unlinkSync("/tmp")), code(() => fs.fstatSync(99999)),
    ],
  });
}

const server = http.createServer((req, res) => {
  res.setHeader("x-http", req.httpVersion);
  res.writeHead(200, { "content-type": "text/plain" });
  res.write(req.method + " " + req.url + " " + req.headers["x-name"] + ":");
  req.on("data", chunk => res.write(chunk));
  req.on("end", () => res.end("!"));
});
server.listen(8080);
const bridge = httpServerHandler({ port: 8080 });

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path === "/fs") return files();
    if (path === "/get") {
      return new Promise((resolve, reject) => {
        http.get(env.HELPER + "/target", response => {
          const chunks = [];
          response.on("data", chunk => chunks.push(chunk));
          response.on("error", reject);
          response.on("end", () => resolve(Response.json([response.statusCode, response.headers["x-helper"], Buffer.concat(chunks).toString()])));
        }).on("error", reject);
      });
    }
    return bridge.fetch(request, env, ctx);
  },
};
