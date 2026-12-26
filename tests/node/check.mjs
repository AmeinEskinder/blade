#!/usr/bin/env node
// Runs the node test files on three runtimes and compares them: the same checks on real Node,
// on the pinned workerd, and on the repo's blade binary. Expectations are workerd's where Node
// and workerd differ. Usage: node tests/node/check.mjs [--update] [blade|workerd|node]
//
// Exit 0 when every check answers "ok" on all three and every meta value agrees (blade against
// workerd exactly; Node against workerd except the allowlisted identity values).

import { brotliCompressSync, brotliDecompressSync, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { spawn } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { strict as assert } from "node:assert";
import { client, echo } from "../apps/node/http.test.js";
import { createConnection } from "node:net";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const apps = join(repo, "tests", "apps", "node");
// Not the one in .bin: that starts this one, which would outlive it.
const workerdBin = join(repo, "tests", "workerd", "node_modules", "@cloudflare", `workerd-linux-${process.arch === "x64" ? "64" : process.arch}`, "bin", "workerd");
const bladeBin = join(repo, "bin", "blade");
const env = { ...process.env, WORKERD_ESBUILD: join(repo, "tests", "npm", "node_modules", ".bin", "esbuild") };
const bootDeadlineMs = 15_000;

const servers = new Set();
const children = new Set();
const dirs = new Set();

function waitListening(addr) {
  const [host, port] = addr.split(":");
  const deadline = Date.now() + bootDeadlineMs;
  return new Promise((resolvePromise, reject) => {
    const attempt = () => {
      const socket = createConnection(Number(port), host);
      socket.once("connect", () => {
        socket.destroy();
        resolvePromise();
      });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() > deadline) reject(new Error(`no listener on ${addr}`));
        else setTimeout(attempt, 50);
      });
    };
    attempt();
  });
}

// Only an instance config can give workerd a second, loopback-only origin.
// Keep the same files, compatibility options and bindings as the Blade fixture.
async function configure(dir, origin) {
  const config = JSON.parse(await readFile(join(dir, "wrangler.json"), "utf8"));
  config.vars.HELPER = origin;
  await writeFile(join(dir, "wrangler.json"), JSON.stringify(config));
  const names = [config.main, ...(await readdir(dir)).filter(n => n.endsWith(".js") && n !== config.main)];
  const modules = names.map(name => `(name = "${name}", esModule = embed "${name}")`);
  const bindings = Object.entries(config.vars).map(([name, value]) => `(name = "${name}", text = ${JSON.stringify(String(value))})`);
  await writeFile(join(dir, "workerd.capnp"), `using Workerd = import "/workerd/workerd.capnp";
    const config :Workerd.Config = (
      services = [
        (name = "main", worker = (
          modules = [${modules}], compatibilityDate = "${config.compatibility_date}",
          compatibilityFlags = ${JSON.stringify(config.compatibility_flags)},
          bindings = [${bindings}], globalOutbound = "loopback"
        )),
        (name = "loopback", network = (allow = ["127.0.0.1/32"]))
      ], sockets = [(name = "http", service = "main")]
    );`);
}

async function bootWorkerd(dir) {
  const child = spawn(workerdBin, ["serve", "workerd.capnp", "-s", "http=127.0.0.1:0", "--control-fd", "3", "--experimental"], {
    cwd: dir, env, stdio: ["ignore", "ignore", "pipe", "pipe"],
  });
  children.add(child);
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const port = await new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => reject(new Error(`workerd boot timed out:\n${stderr}`)), bootDeadlineMs);
    let output = "";
    child.stdio[3].setEncoding("utf8").on("data", chunk => {
      output += chunk;
      const match = /"port"\s*:\s*(\d+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolvePromise(Number(match[1]));
      }
    });
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`workerd exited ${code}:\n${stderr}`)));
  });
  await waitListening(`127.0.0.1:${port}`);
  return { addr: `127.0.0.1:${port}`, stop: () => { child.kill("SIGKILL"); children.delete(child); } };
}

async function bootBlade(dir, port) {
  const child = spawn(bladeBin, ["serve", ".", "--port", String(port), "--data", join(dir, "data"), "--cells", "1", "--allow-fetch", "127.0.0.1"], {
    cwd: dir, stdio: ["ignore", "ignore", "pipe"],
  });
  children.add(child);
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  child.once("exit", (code) => {
    if (code !== 0 && code !== null) console.error(`blade exited ${code}:\n${stderr}`);
  });
  await waitListening(`127.0.0.1:${port}`);
  return { addr: `127.0.0.1:${port}`, stop: () => { child.kill("SIGKILL"); children.delete(child); } };
}

async function cleanUp() {
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
  servers.clear();
  await Promise.all([...children].map((child) => {
    child.kill("SIGKILL");
    return new Promise((done) => (child.exitCode === null && child.signalCode === null ? child.once("exit", done) : done()));
  }));
  children.clear();
  await Promise.all([...dirs].map((dir) => rm(dir, { recursive: true, force: true })));
  dirs.clear();
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => cleanUp().then(() => process.exit(130)));
}

const only = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : null;

// The blade and workerd fixtures always answer {"group: name": "ok" or the failure}, and /meta
// answers the values compared directly.
async function fetchJson(addr, path) {
  const response = await fetch(`http://${addr}/${path}`);
  if (!response.ok) throw new Error(`GET /${path} -> ${response.status}`);
  return response.json();
}

// Encoders choose different matches. Cross the streams instead of comparing their bytes.
async function brotli(addr) {
  const post = async (path, body) => {
    const response = await fetch(`http://${addr}/${path}`, { method: "POST", body });
    if (!response.ok) throw new Error(`Brotli ${path} returned ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  };
  const words = Buffer.from("international information and development. ".repeat(4800));
  for (const data of [Buffer.alloc(0), Buffer.of(255), words, randomBytes(130001), Buffer.concat([words, randomBytes(2000), words])]) {
    for (const api of ["", "web-"]) {
      const packed = await post(api + "pack", data);
      if (!brotliDecompressSync(packed).equals(data)) throw new Error(`Node could not read ${api}pack output`);
      if (data === words && packed.length >= data.length / 2) throw new Error(`${api}pack did not compress text`);
      for (const quality of [0, 5, 11]) {
        const bytes = brotliCompressSync(data, { params: { 1: quality } });
        if (!(await post(api + "unpack", bytes)).equals(data)) throw new Error(`${api}unpack quality ${quality} failed`);
      }
    }
  }
}

async function interop(addr, blade) {
  const post = async (path, body) => {
    const response = await fetch(`http://${addr}/${path}`, { method: "POST", body });
    if (!response.ok) throw new Error(`${path} returned ${response.status} ${await response.text()}`);
    return response;
  };
  const text = Buffer.from("An independent Zstandard stream. ".repeat(12000));
  for (const data of [Buffer.alloc(0), Buffer.alloc(300000, 65), randomBytes(130001), text, Buffer.concat([text, randomBytes(8000), text])]) {
    const packed = Buffer.from(await (await post("zstd-pack", data)).arrayBuffer());
    if (!zstdDecompressSync(packed).equals(data)) throw new Error("Node could not read a Zstandard frame");
    if (data === text && packed.length >= data.length / 2) throw new Error("Zstandard failed to compress text");
    if (blade && !(packed[4] & 4)) throw new Error("BLADE frame lacks a content checksum");
    for (const level of [1, 9]) {
      const frame = zstdCompressSync(data, { params: { 100: level, 201: 1 } });
      const plain = Buffer.from(await (await post("zstd-unpack", frame)).arrayBuffer());
      if (!plain.equals(data)) throw new Error(`Zstandard level ${level} failed`);
    }
  }
  const cases = [
    ["rsa", { modulusLength: 2048 }, "sha256"], ["ed25519", {}, null],
    ["ec", { namedCurve: "prime256v1" }, "sha256"], ["ec", { namedCurve: "secp384r1" }, "sha384"],
    ...["sha256", "sha384", "sha512"].map((alg) => ["ec", { namedCurve: "secp521r1" }, alg]),
  ];
  // The pinned workerd rejects generateKeyPairSync("rsa-pss").
  if (blade) cases.push(["rsa-pss", { modulusLength: 2048, hashAlgorithm: "sha256", saltLength: 32 }, "sha256"]);
  for (const [kind, options, algorithm] of cases) {
    const { privateKey, publicKey } = generateKeyPairSync(kind, options);
    const message = randomBytes(32).toString("hex");
    const response = await post("signature", JSON.stringify({
      kind, options, algorithm, message,
      signature: sign(algorithm, Buffer.from(message), privateKey).toString("base64"),
      spki: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    }));
    const { spki, signature } = await response.json();
    const key = createPublicKey({ format: "der", type: "spki", key: Buffer.from(spki, "base64") });
    if (!verify(algorithm, Buffer.from(message), key, Buffer.from(signature, "base64"))) throw new Error(`Node rejected ${kind} ${algorithm}`);
  }
}

async function listen(handler) {
  const server = createServer(handler);
  servers.add(server);
  await new Promise((resolve, reject) => server.on("error", reject).listen(0, "127.0.0.1", resolve));
  return "127.0.0.1:" + server.address().port;
}

async function bridge(addr) {
  const body = "data+é".repeat(180000);
  const response = await fetch(`http://${addr}/bridge?x=1`, {
    method: "POST", headers: { "x-echo": "start" }, body, signal: AbortSignal.timeout(30000),
  });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("x-method"), "POST");
  assert.equal(response.headers.get("x-path"), "/bridge?x=1");
  assert.equal(response.headers.get("x-remove"), null);
  const text = await response.text();
  if (text !== "start:" + body + "!") throw new Error("HTTP bridge corrupted or truncated the streamed response");
}

async function workerChecks(addr) {
  await bridge(addr);
  assert.equal(await fetchJson(addr, "client"), "ok");
  await Promise.all(["a", "b", "c"].map(async token => {
    assert.equal(await fetchJson(addr, "isolate?" + token), "?" + token);
  }));
}

async function main() {
  // Node runs the check files directly; seed the vars the wrangler files set.
  process.env.FOO = "bar";
  process.env.NUM = "3";
  process.env.EMPTY = "";
  const files = ["assert", "buffer", "constants", "crypto", "diagnostics_channel", "events", "fs", "http", "os", "path", "process", "punycode", "querystring", "stream", "string_decoder", "timers", "url", "util", "zlib"];
  const nodeResults = {};
  const nodeMeta = {};
  for (const name of files) {
    const mod = await import(`../apps/node/${name}.test.js`);
    for (const [check, fn] of mod.checks) {
      try {
        await fn();
        nodeResults[`${name}: ${check}`] = "ok";
      } catch (e) {
        nodeResults[`${name}: ${check}`] = String((e && e.stack) || e);
      }
    }
    nodeMeta[name] = await mod.meta();
  }

  const dir = await mkdtemp(join(tmpdir(), "blade-node-"));
  dirs.add(dir);
  await cp(apps, dir, { recursive: true });

  const helper = await listen(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    res.setHeader("x-helper", "ok");
    res.write(req.method + " " + req.url);
    if (req.method === "POST") res.write(" " + req.headers["x-token"] + " " + Buffer.concat(chunks).toString());
    res.end();
  });
  await client("http://" + helper);
  await bridge(await listen(echo));
  await configure(dir, "http://" + helper);

  const workerd = await bootWorkerd(dir);
  await workerChecks(workerd.addr);
  const workerdResults = await fetchJson(workerd.addr, "");
  const workerdMeta = await fetchJson(workerd.addr, "meta");
  await brotli(workerd.addr);
  await interop(workerd.addr, false);
  workerd.stop();

  const blade = await bootBlade(dir, 8971);
  await workerChecks(blade.addr);
  assert.equal(await fetchJson(blade.addr, "denied"), "ok");
  assert.equal(await fetchJson(blade.addr, "limits"), "ok");
  const bladeResults = await fetchJson(blade.addr, "");
  const bladeMeta = await fetchJson(blade.addr, "meta");
  await brotli(blade.addr);
  await interop(blade.addr, true);
  blade.stop();

  let failed = 0;
  const names = [...new Set([...Object.keys(nodeResults), ...Object.keys(workerdResults), ...Object.keys(bladeResults)])].sort();
  for (const name of names) {
    if (only && !name.startsWith(only)) continue;
    const n = nodeResults[name];
    const w = workerdResults[name];
    const b = bladeResults[name];
    const bad = [];
    if (n !== "ok") bad.push(`node: ${String(n).split("\n")[0]}`);
    if (w !== "ok") bad.push(`workerd: ${String(w).split("\n")[0]}`);
    if (b !== "ok") bad.push(`blade: ${String(b).split("\n")[0]}`);
    if (bad.length > 0) {
      failed++;
      console.log(`FAIL ${name}\n  ${bad.join("\n  ")}`);
    }
  }
  // Meta: blade must equal workerd exactly. Node may differ only in identity values.
  const loose = new Set(["process.version", "process.node", "process.versions", "process.cwd", "buffer.kMaxLength", "buffer.poolSize", "buffer.inspectMax", "assert.loose", "assert.strictIs", "assert.message", "crypto.heap", "crypto.constantsKeys", "crypto.fillView", "crypto.hashes", "crypto.ciphers", "crypto.curves", "util.promisifyCustom", "util.predicates", "os.release", "os.version", "os.hostname", "os.tmpdir", "os.user", "os.ifaces", "os.cpuCount", "process.title", "process.argv"]);
  // In these workerd is wrong, and Node is the one to follow.
  for (const key of ["compose", "Duplex.from"]) workerdMeta.stream[key] = nodeMeta.stream[key];
  workerdMeta.events.asyncId = nodeMeta.events.asyncId;
  workerdMeta.crypto.fillView = nodeMeta.crypto.fillView;
  for (const group of Object.keys(workerdMeta).sort()) {
    if (only && group !== only) continue;
    const w = JSON.stringify(workerdMeta[group]);
    const b = JSON.stringify(bladeMeta[group]);
    const n = JSON.stringify(nodeMeta[group]);
    const report = (name, theirs) => {
      failed++;
      const of = { [name]: JSON.parse(theirs), workerd: JSON.parse(w) };
      for (const key of Object.keys({ ...of[name], ...of.workerd })) {
        const [a, c] = [JSON.stringify(of[name][key]), JSON.stringify(of.workerd[key])];
        if (a !== c && !(name === "node" && loose.has(`${group}.${key}`))) console.log(`META-DIFF ${group}.${key}:\n  ${name}=${a}\n  workerd=${c}`);
      }
    };
    const strip = (json, keys) => {
      const o = JSON.parse(json);
      for (const k of keys) delete o[k];
      return JSON.stringify(o);
    };
    // The texts of a failed assertion are Node's own.
    const texts = group === "assert" ? ["message", "strictIs"] : [];
    if (strip(b, texts) !== strip(w, texts)) report("blade", b);
    if (strip(n, [...loose].filter((k) => k.startsWith(group + ".")).map((k) => k.slice(group.length + 1))) !== strip(w, [...loose].filter((k) => k.startsWith(group + ".")).map((k) => k.slice(group.length + 1)))) {
      report("node", n);
    }
  }
  await cleanUp();
  if (failed > 0) {
    console.log(`${failed} differences`);
    process.exit(1);
  }
  console.log(`all ${names.length} checks agree on node, workerd and blade`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  cleanUp().then(() => process.exit(2));
});
