// A worker that is a class, what it imports, and the names that every program sees.
import { DurableObject, RpcTarget, WorkerEntrypoint, env, waitUntil } from "cloudflare:workers";

const early = env.WORD;

export class Thing extends DurableObject {
  sameEnv() { return env === this.env && env.WORD === "hi"; }
}

export default class extends WorkerEntrypoint {
  count = 0;

  async fetch(request, ...more) {
    this.count++;
    globalThis.mine = 1;
    let waited = false;
    waitUntil(Promise.resolve().then(() => { waited = true; }));
    await this.env.KV.put("k", "v");
    const checks = {
      "gets its event alone": more.length === 0 && request instanceof Request,
      "is new for every event": this.count === 1,
      "env can be imported": early === "hi" && this.env.WORD === "hi",
      "bindings of an imported env": await env.KV.get("k") === "v",
      "env in an object": await env.OBJECT.getByName("x").sameEnv(),
      "waitUntil can be imported": waited,
      "RpcTarget can be extended": new (class extends RpcTarget { a() { return 1; } })().a() === 1,
      "globalThis has the globals": globalThis.fetch === fetch && globalThis.Object === Object && self === globalThis,
      "globalThis keeps what is added": globalThis.mine === 1 && Object.keys(globalThis).join() === "mine",
      "navigator": navigator.userAgent === "Cloudflare-Workers",
    };
    return Response.json(Object.fromEntries(Object.entries(checks).map(([name, ok]) => [name, ok ? "ok" : "wrong"])));
  }
}
