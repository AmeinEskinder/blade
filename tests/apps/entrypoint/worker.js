// A worker that is a class, what it imports, and the names that every program sees.
import { DurableObject, RpcTarget, WorkerEntrypoint, env, waitUntil } from "cloudflare:workers";

const early = env.WORD;

export class Thing extends DurableObject {
  sameEnv() { return env === this.env && env.WORD === "hi"; }
  async callNamed(x) { return await this.env.NAMED.double(x); }
}

export class Named extends WorkerEntrypoint {
  calls = 0;
  async double(x) {
    this.calls++;
    return [x * 2, this.calls, this.env.WORD];
  }
  async fetch(request) {
    return new Response("named:" + new URL(request.url).pathname);
  }
}

export default class extends WorkerEntrypoint {
  count = 0;

  async greet(who) {
    return `${this.env.WORD} ${who}`;
  }

  async fetch(request, ...more) {
    const url = new URL(request.url);
    if (url.pathname === "/self") return new Response("self:" + this.env.WORD);
    this.count++;
    globalThis.mine = 1;
    let waited = false;
    waitUntil(Promise.resolve().then(() => { waited = true; }));
    await this.env.KV.put("k", "v");
    const [doubled, namedCalls, namedWord] = await this.env.NAMED.double(21);
    const checks = {
      "gets its event alone": more.length === 0 && request instanceof Request,
      "is new for every event": this.count === 1,
      "env can be imported": early === "hi" && this.env.WORD === "hi",
      "bindings of an imported env": await env.KV.get("k") === "v",
      "env in an object": await env.OBJECT.getByName("x").sameEnv(),
      "self service fetch": await (await this.env.SELF.fetch("http://self/self")).text() === "self:hi",
      "self service rpc": await this.env.SELF.greet("blade") === "hi blade",
      "named entrypoint fetch and rpc": doubled === 42 && namedCalls === 1 && namedWord === "hi"
        && await (await this.env.NAMED.fetch("http://named/ping")).text() === "named:/ping",
      "object calls service entrypoint": (await env.OBJECT.getByName("x").callNamed(5))[0] === 10,
      "service binding is not thenable": (await Promise.resolve(this.env.NAMED)) === this.env.NAMED,
      "waitUntil can be imported": waited,
      "RpcTarget can be extended": new (class extends RpcTarget { a() { return 1; } })().a() === 1,
      "globalThis has the globals": globalThis.fetch === fetch && globalThis.Object === Object && self === globalThis,
      "globalThis keeps what is added": globalThis.mine === 1 && Object.keys(globalThis).join() === "mine",
      "navigator": navigator.userAgent === "Cloudflare-Workers",
    };
    return Response.json(Object.fromEntries(Object.entries(checks).map(([name, ok]) => [name, ok ? "ok" : "wrong"])));
  }
}
