// Runs every node check and answers {"group: name": "ok" or what went wrong}.
// "/meta" answers the values the runner compares across runtimes instead.
import { brotliCompressSync, brotliDecompressSync, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { Buffer } from "node:buffer";
import { checks as assertChecks, meta as assertMeta } from "./assert.test.js";
import { checks as bufferChecks, meta as bufferMeta } from "./buffer.test.js";
import { checks as constantsChecks, meta as constantsMeta } from "./constants.test.js";
import { checks as cryptoChecks, meta as cryptoMeta } from "./crypto.test.js";
import { checks as diagnosticsChecks, meta as diagnosticsMeta } from "./diagnostics_channel.test.js";
import { checks as eventsChecks, meta as eventsMeta } from "./events.test.js";
import { checks as fsChecks, meta as fsMeta, limits, isolate } from "./fs.test.js";
import { checks as httpChecks, meta as httpMeta, echo, client, denied } from "./http.test.js";
import { createServer } from "node:http";
import { httpServerHandler } from "cloudflare:node";
import { checks as osChecks, meta as osMeta } from "./os.test.js";
import { checks as pathChecks, meta as pathMeta } from "./path.test.js";
import { checks as processChecks, meta as processMeta } from "./process.test.js";
import { checks as punycodeChecks, meta as punycodeMeta } from "./punycode.test.js";
import { checks as querystringChecks, meta as querystringMeta } from "./querystring.test.js";
import { checks as streamChecks, meta as streamMeta } from "./stream.test.js";
import { checks as decoderChecks, meta as decoderMeta } from "./string_decoder.test.js";
import { checks as timersChecks, meta as timersMeta } from "./timers.test.js";
import { checks as urlChecks, meta as urlMeta } from "./url.test.js";
import { checks as utilChecks, meta as utilMeta } from "./util.test.js";
import { checks as zlibChecks, meta as zlibMeta } from "./zlib.test.js";

const groups = [
  ["assert", assertChecks, assertMeta],
  ["buffer", bufferChecks, bufferMeta],
  ["constants", constantsChecks, constantsMeta],
  ["crypto", cryptoChecks, cryptoMeta],
  ["diagnostics_channel", diagnosticsChecks, diagnosticsMeta],
  ["events", eventsChecks, eventsMeta],
  ["fs", fsChecks, fsMeta],
  ["http", httpChecks, httpMeta],
  ["os", osChecks, osMeta],
  ["path", pathChecks, pathMeta],
  ["process", processChecks, processMeta],
  ["punycode", punycodeChecks, punycodeMeta],
  ["querystring", querystringChecks, querystringMeta],
  ["stream", streamChecks, streamMeta],
  ["string_decoder", decoderChecks, decoderMeta],
  ["timers", timersChecks, timersMeta],
  ["url", urlChecks, urlMeta],
  ["util", utilChecks, utilMeta],
  ["zlib", zlibChecks, zlibMeta],
];

const bridge = httpServerHandler(createServer(echo));

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname.slice(1);
    if (path === "bridge") return bridge.fetch(request, env, ctx);
    if (path === "client") return Response.json(await client(env.HELPER));
    if (path === "denied") return Response.json(await denied());
    if (path === "limits") return Response.json(await limits());
    if (path === "isolate") return Response.json(await isolate(new URL(request.url).search));
    if (path === "web-pack" || path === "web-unpack") {
      const codec = path === "web-pack" ? new CompressionStream("brotli") : new DecompressionStream("brotli");
      const body = request.body ?? new Response(new Uint8Array()).body;
      return new Response(body.pipeThrough(codec));
    }
    if (path === "pack" || path === "unpack") {
      const input = new Uint8Array(await request.arrayBuffer());
      return new Response(path === "pack" ? brotliCompressSync(input) : brotliDecompressSync(input));
    }
    if (path === "zstd-pack" || path === "zstd-unpack") {
      const input = new Uint8Array(await request.arrayBuffer());
      return new Response(path === "zstd-pack" ? zstdCompressSync(input) : zstdDecompressSync(input));
    }
    if (path === "signature") {
      const { kind, options, algorithm, message, signature, spki } = await request.json();
      const key = createPublicKey({ format: "der", type: "spki", key: Buffer.from(spki, "base64") });
      const bytes = Buffer.from(message);
      if (!verify(algorithm, bytes, key, Buffer.from(signature, "base64"))) return new Response("bad signature for " + kind + " " + algorithm + " " + JSON.stringify(options), { status: 400 });
      const { privateKey, publicKey } = generateKeyPairSync(kind, options);
      const secret = createPrivateKey(privateKey.export({ format: "pem", type: "pkcs8" }));
      return Response.json({
        spki: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
        signature: sign(algorithm, bytes, secret).toString("base64"),
      });
    }
    if (path === "meta") {
      const meta = {};
      for (const [group, , report] of groups) {
        try {
          meta[group] = await report();
        } catch (e) {
          meta[group] = "THREW " + String((e && e.message) || e);
        }
      }
      return Response.json(meta);
    }
    if (path !== "") return new Response("not found", { status: 404 });
    const results = {};
    for (const [group, checks] of groups) {
      for (const [name, fn] of checks) {
        try {
          await fn();
          results[group + ": " + name] = "ok";
        } catch (e) {
          results[group + ": " + name] = String((e && e.stack) || e);
        }
      }
      // A fresh turn for the next group, so no turn spends its whole second here.
      await scheduler.wait(0);
    }
    return Response.json(results);
  },
};
