import text from "./query.sql";
import bytes from "./data.bin";
import lib from "./lib.common";
import { moduleName } from "./sub.mjs";

const check = (v) => v ? "ok" : "failed";
const child = `
import { connect } from "cloudflare:sockets";
import { env as globals } from "cloudflare:workers";
export default {
  async fetch(request, env) {
    const reject = async (fn) => { try { await fn(); return false; } catch { return true; } };
    return Response.json({
      keys: Object.keys(globals).sort(),
      msg: env.MSG,
      parent: globalThis.parentMarker ?? null,
      blocked: await reject(() => fetch("https://example.invalid/")),
      socket: await reject(() => connect("example.invalid:80")),
      service: await (await env.API.fetch("https://self.test/bound")).text(),
    });
  },
};`;

let creations = 0;
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/up") return new Response("up");
    if (path === "/bound") return new Response(env.SECRET);
    globalThis.parentMarker = true;
    const entry = env.LOADER.get("cached", async () => {
      creations++;
      return {
        compatibilityDate: "2026-12-14", mainModule: "child.js", modules: { "child.js": child },
        env: { MSG: "hello", API: env.SELF }, globalOutbound: null,
      };
    }).getEntrypoint();
    const get = () => entry.fetch("https://child.test/");
    const a = await (await get()).json();
    const before = creations;
    const b = await (await get()).json();
    const cached = creations === before && b.msg === a.msg;
    // Keep an entrypoint across enough loads to evict the original child.
    for (let i = 0; i < 9; i++) {
      const stub = env.LOADER.get("other-" + i, () => ({
        compatibilityDate: "2025-01-01",
        mainModule: "other.js",
        modules: { "other.js": "export default { fetch() { return new Response('ok'); } }" },
      })).getEntrypoint();
      if (await (await stub.fetch("https://child.test/")).text() !== "ok") throw new Error("load failed");
    }
    const reloaded = await (await get()).json();
    return Response.json({
      text: check(text === "SELECT 'café';\n"),
      data: check(bytes instanceof ArrayBuffer && String(new Uint8Array(bytes)) === "0,255,42,128"),
      cjs: check(lib.peer === 3 && lib.text === text && lib.filename === "/bundle/lib.common" && lib.dirname === "/bundle"),
      esm: check(moduleName === "/bundle/sub.mjs"),
      bindings: check(a.msg === "hello" && String(a.keys) === "API,MSG" && a.service === env.SECRET),
      isolation: check(a.parent === null && a.blocked && a.socket),
      cached: check(cached),
      eviction: check(creations === before + 1 && reloaded.msg === a.msg),
    });
  },
};
