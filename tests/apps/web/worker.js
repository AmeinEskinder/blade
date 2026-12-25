// GET / runs every check and answers {"group: name": "ok" or what went wrong}.
import { DurableObject } from "cloudflare:workers";
import { checks as cloneChecks } from "./clone.test.js";
import { same } from "./helpers.js";
import { checks as streamsChecks } from "./streams.test.js";
import { checks as webChecks } from "./web.test.js";

// Made once, before there is any VM. Each copy of the program has streams of its own.
const early = { zip: new CompressionStream("gzip"), unzip: new DecompressionStream("gzip"), empty: new CompressionStream("gzip") };
let used;
const useEarly = (text) => used ??= (async () => {
  const out = new Response(early.zip.readable.pipeThrough(early.unzip)).text();
  const writer = early.zip.writable.getWriter();
  await writer.write(new TextEncoder().encode(text));
  await writer.close();
  const empty = new Response(early.empty.readable).bytes();
  await early.empty.writable.close();
  return [await out, (await empty).length];
})();
const earlyChecks = [["of a VM's own", async (web) => {
  same(await Promise.all([useEarly("worker"), web.early("object")]), [["worker", 20], ["object", 20]]);
}]];

export class Web extends DurableObject {
  early(text) {
    return useEarly(text);
  }
  // RPC round-trips every value through _encode and _decode in both directions.
  async echo(v) {
    return v;
  }
  // Storage round-trips through the encoded rows.
  async store(v, key) {
    this.ctx.storage.kv.put(key, v);
    return this.ctx.storage.kv.get(key);
  }
  // The stored row itself, without decoding.
  async raw(key) {
    return __blade_kv("get", key);
  }
  // A forged row: text that never went through _encode.
  async forge(key, text) {
    __blade_kv("put", key, text);
    return this.ctx.storage.kv.get(key);
  }
  // An RPC result _encode cannot write.
  async makeFn() {
    return () => {};
  }
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname.slice(1);
    if (path !== "") return new Response("not found", { status: 404 });
    const results = {};
    const web = env.WEB.getByName("web");
    const groups = [["clone", cloneChecks], ["streams", streamsChecks], ["web", webChecks], ["streams of the top level", earlyChecks]];
    for (const [group, checks] of groups) {
      for (const [name, fn] of checks) {
        try {
          results[group + ": " + name] = await Promise.race([fn(web).then(() => "ok"), scheduler.wait(3000).then(() => "never ends")]);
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
