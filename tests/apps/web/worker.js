// GET / runs every check and answers {"group: name": "ok" or what went wrong}.
import { DurableObject } from "cloudflare:workers";
import { checks as cloneChecks } from "./clone.test.js";
import { checks as streamsChecks } from "./streams.test.js";
import { checks as webChecks } from "./web.test.js";

export class Web extends DurableObject {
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
    const groups = [["clone", cloneChecks], ["streams", streamsChecks], ["web", webChecks]];
    for (const [group, checks] of groups) {
      for (const [name, fn] of checks) {
        try {
          await fn(web);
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
