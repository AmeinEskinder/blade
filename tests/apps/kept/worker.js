// Values of the language that an object keeps, and what BLADE forbids. The language itself is tested in Bless.
import { DurableObject } from "cloudflare:workers";
import { kept } from "./kept.js";

const run = async (test) => {
  try {
    const got = await test();
    return got === true ? "ok" : "got " + String(got);
  } catch (e) {
    return String(e?.stack ?? e);
  }
};
const all = async (test) => {
  const results = {};
  for (const [name, entry] of Object.entries(kept)) {
    await new Promise((done) => setTimeout(done)); // Together they take longer than one turn may.
    results[name] = await run(() => test(entry, name));
  }
  return results;
};

const isRefused = (make) => { try { make(); return false; } catch (e) { return e.name === "EvalError"; } };
const Async = (async () => {}).constructor;
const checks = {
  "code from text is refused": () => [() => eval("1"), () => new Function("return 1"), () => Function("a", "return a")(), () => new Async("return 1")].every(isRefused),
};

export class Keeper extends DurableObject {
  values = {};
  async keep() { return await all(async ({ make }, name) => { this.values[name] = await make(); return true; }); }
  async test() { return await all(({ test }, name) => test(this.values[name])); }
}

export default {
  async fetch(request, env) {
    const keeper = env.KEEPER.getByName("keeper"), { pathname } = new URL(request.url);
    if (pathname === "/up") return new Response();
    if (pathname === "/kept") return Response.json(await keeper.test());
    const results = await keeper.keep();
    for (const [name, check] of Object.entries(checks)) results[name] = await run(check);
    return Response.json(results);
  },
};
