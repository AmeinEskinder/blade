// `GET /` runs every check and answers `{name: "ok" or what went wrong}`. The other
// paths are for tests/e2e.sh: `/keep` stores a bound function and a snapshot in a live
// object, `/kept` proves they still see their store after the object hibernated,
// `/iso?tag=N` runs one isolated randomized chain, and `/fetch-echo` needs `--allow-fetch`.
import { AsyncLocalStorage, AsyncResource, default as asyncHooksDefault } from "node:async_hooks";
import { DurableObject } from "cloudflare:workers";
import { pure } from "./checks.js";

const als = new AsyncLocalStorage();

const is = (what, got, want) =>
  JSON.stringify(got) === JSON.stringify(want) ? null : what + ": got " + JSON.stringify(got);

const later = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

const rand = (seed) => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;

export class Keeper extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.seen = null;
    this.resolveSeen = null;
    this.resolveAlarm = null;
  }

  async echo(v) {
    return { v, store: als.getStore() };
  }

  // One event's store: concurrent events in this object must never see each other's.
  async event(tag, rounds) {
    return als.run({ tag }, async () => {
      const next = rand(tag * 2654435761);
      for (let i = 0; i < rounds; i++) {
        const pick = next();
        if (pick < 0.4) await i;
        else if (pick < 0.7) await this.ctx.storage.kv.put("k" + i, i);
        else await later(0, i);
        const got = als.getStore();
        if (!got || got.tag !== tag) return { tag, bad: "step " + i + " saw " + JSON.stringify(got) };
      }
      return { tag, ok: true };
    });
  }

  // Storage calls and their answers keep the calling context.
  async stored(tag) {
    return als.run(tag, async () => {
      const { kv, sql } = this.ctx.storage;
      await kv.put("store", tag);
      sql.exec("CREATE TABLE IF NOT EXISTS t(k TEXT)");
      sql.exec("DELETE FROM t");
      sql.exec("INSERT INTO t VALUES (?)", tag);
      await later(1, null);
      const back = [await kv.get("store"), sql.exec("SELECT k FROM t").one().k, als.getStore()];
      return is("stored", back, [tag, tag, tag]);
    });
  }

  async gate(tag) {
    return this.ctx.blockConcurrencyWhile(async () =>
      als.run(tag, async () => {
        await later(5, null);
        return is("gate", als.getStore(), tag);
      }));
  }

  // The alarm goes off in a later event, which starts with the empty context. The check
  // reads what the handler recorded: awaiting across the alarm does not work (it fails
  // the same way without any async context), so nothing here suspends on the alarm.
  async arm() {
    await this.ctx.storage.setAlarm(Date.now() + 20);
    return "armed";
  }

  async alarm() {
    await this.ctx.storage.kv.put("alarmSaw", als.getStore() === undefined ? "empty" : JSON.stringify(als.getStore()));
    await this.ctx.storage.deleteAlarm();
  }

  async alarmSaw() {
    return await this.ctx.storage.kv.get("alarmSaw");
  }

  // Holds a bound function and a snapshot across hibernation: `/keep` stores them,
  // `/kept` calls them after the stop and start in between.
  async keep() {
    return als.run("keeper", async () => {
      const gate = new Promise((resolve) => {
        this.resolveKeep = resolve;
      });
      gate.then((v) => {
        this.keptValue = als.getStore() + ":" + v;
      });
      const cap = AsyncLocalStorage.snapshot();
      this.held = AsyncLocalStorage.bind(() => als.getStore());
      this.snapped = (fn, ...args) => cap(fn, ...args);
      this.wake = () => {
        this.resolveKeep("up");
        return gate.then(() => this.keptValue);
      };
      return this.held() === "keeper";
    });
  }

  async kept() {
    if (this.held() !== "keeper") return "bound function saw " + JSON.stringify(this.held());
    if (this.snapped(() => als.getStore()) !== "keeper") return "snapshot saw wrong";
    return (await this.wake()) === "keeper:up" ? null : "reaction saw " + JSON.stringify(this.keptValue);
  }
}

const bindingChecks = {
  // workerd-only edges of AsyncResource: Node validates these differently.
  async resourceEdges() {
    const bad = [];
    try {
      new AsyncResource("t", { triggerAsyncId: 1 });
      bad.push("triggerAsyncId option was allowed");
    } catch (e) {
      if (!/triggerAsyncId/.test(e.message)) bad.push("triggerAsyncId threw " + e.message);
    }
    try {
      new AsyncResource("t", 42);
      bad.push("numeric options were allowed");
    } catch (e) {
      if (!(e instanceof TypeError)) bad.push("numeric options threw " + e);
    }
    if (new AsyncResource(42).asyncId() !== 0) bad.push("numeric type id is not zero");
    try {
      new AsyncResource(Symbol("s"));
      bad.push("symbol type was allowed");
    } catch (e) {
      if (!(e instanceof TypeError)) bad.push("symbol type threw " + e);
    }
    try {
      AsyncResource.prototype.bind.call({}, () => {});
      bad.push("bind on a plain object was allowed");
    } catch (e) {
      if (!(e instanceof TypeError)) bad.push("bind on plain threw " + e);
    }
    try {
      AsyncResource.prototype.asyncId.call({});
      bad.push("asyncId on a plain object was allowed");
    } catch (e) {
      if (!(e instanceof TypeError)) bad.push("asyncId on plain threw " + e);
    }
    const res = new AsyncResource("t");
    if (res.emitDestroy() !== undefined) bad.push("emitDestroy answers");
    if (res.asyncId() !== 0 || res.triggerAsyncId() !== 0) bad.push("ids are not zero");
    return bad.join("; ") || null;
  },

  async moduleEdges() {
    if (typeof asyncHooksDefault !== "object" || typeof asyncHooksDefault.AsyncLocalStorage !== "function") {
      return "no default export";
    }
    return null;
  },

  async workerdOnly() {
    const bad = [];
    try {
      als.enterWith("x");
      bad.push("enterWith was allowed");
    } catch (e) {
      if (e.message !== "asyncLocalStorage.enterWith() is not implemented") bad.push("enterWith threw " + e.message);
    }
    try {
      als.disable();
      bad.push("disable was allowed");
    } catch (e) {
      if (e.message !== "asyncLocalStorage.disable() is not implemented") bad.push("disable threw " + e.message);
    }
    return bad.join("; ") || null;
  },

  // Each callback runs in the context of what led to it, as in workerd: of the operation that finds the stream idle,
  // else of the one that the stream is still working on, or of whoever made it.
  async streams() {
    const trace = async (settled) => {
      const seen = [], see = (what) => { seen.push(`${what}:${als.getStore()}`); };
      const [ts, rs, ws] = als.run("make", () => [
        new TransformStream({ start() { see("start"); }, transform(chunk, c) { see("transform"); c.enqueue(chunk); }, flush() { see("flush"); } }),
        new ReadableStream({ pull(c) { see("pull"); c.enqueue("y"); }, cancel() { see("cancel"); } }, { highWaterMark: 0 }),
        new WritableStream({ write() { see("write"); }, close() { see("close"); } }),
      ]);
      if (settled) await scheduler.wait(5);
      const into = ts.writable.getWriter(), from = ts.readable.getReader(), reader = rs.getReader(), writer = ws.getWriter();
      als.run("t1", () => into.write("x"));
      als.run("t2", () => into.write("x"));
      await from.read();
      await from.read();
      als.run("tc", () => into.close());
      await from.read();
      await als.run("r1", () => reader.read());
      await Promise.all([als.run("r2", () => reader.read()), als.run("r3", () => reader.read())]);
      await als.run("rc", () => reader.cancel());
      als.run("w1", () => writer.write(1));
      als.run("w2", () => writer.write(1));
      await als.run("wc", () => writer.close());
      return seen;
    };
    const rest = ["pull:r1", "pull:r2", "pull:r2", "cancel:rc", "write:w1", "write:w1", "close:w1"];
    return is("fresh", await trace(false), ["start:make", "transform:make", "transform:make", "flush:make", ...rest])
      ?? is("settled", await trace(true), ["start:make", "transform:t1", "transform:t1", "flush:t1", ...rest]);
  },

  // waitUntil work keeps the context of the event that scheduled it.
  async wait(ctx) {
    ctx.waitUntil(
      als.run("wu", async () => {
        await later(20, null);
        globalThis.__wuSeen = als.getStore();
      }),
    );
    await later(40, null);
    return is("waitUntil", globalThis.__wuSeen, "wu");
  },

  // An RPC is its own event: the caller's store never reaches the handler, which runs
  // with the empty context unless it installs its own.
  async rpc(env) {
    const keeper = env.KEEPER.getByName("rpc");
    const back = await als.run("caller", async () => keeper.echo("hi"));
    const evens = await Promise.all([keeper.event("e1", 30), keeper.event("e2", 30)]);
    return [
      is("rpc", [back.v, back.store], ["hi", undefined]),
      is("events", evens, [{ tag: "e1", ok: true }, { tag: "e2", ok: true }]),
      is("stored", await keeper.stored("box"), null),
      is("gate", await keeper.gate("door"), null),
      is("alarm", await keeper.arm().then(() => later(300, null)).then(() => keeper.alarmSaw()), "empty"),
    ].filter((x) => x !== null).join("; ") || null;
  },

  // Hostile input: deep nesting must fail cleanly, a huge store must work, and the
  // cell must serve the next request.
  async hostile() {
    let deep;
    try {
      const nest = (n) => als.run(n, () => (n === 0 ? als.getStore() : nest(n - 1)));
      deep = nest(1000000);
      deep = "no throw, depth held " + (Array.isArray(deep) ? deep.length : typeof deep);
    } catch (e) {
      deep = e && e.name === "RangeError" ? "RangeError" : "threw " + (e && e.name);
    }
    const huge = "x".repeat(10 * 1024 * 1024);
    const back = als.run(huge, () => als.getStore());
    const kept = back === huge && back.length === huge.length ? "held" : "lost";
    let many = 0;
    for (let i = 0; i < 20000; i++) als.run(i, () => als.getStore());
    many = als.getStore() === undefined ? "clean" : "leaked";
    return is("hostile", [deep === "RangeError" || (typeof deep === "string" && deep.startsWith("no throw")), kept, many], [true, "held", "clean"]);
  },
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.slice(1);
    if (path === "iso") {
      const tag = Number(url.searchParams.get("tag"));
      return Response.json(
        await als.run({ tag }, async () => {
          const next = rand(tag * 2654435761 + 1);
          for (let i = 0; i < 25; i++) {
            const pick = next();
            if (pick < 0.35) await i;
            else if (pick < 0.55) await Promise.resolve(i).then((x) => x);
            else if (pick < 0.7) await later(Math.floor(next() * 4), i);
            else if (pick < 0.85) await env.KEEPER.getByName("iso").event("d" + tag + "." + i, 3);
            else await Promise.all([i, i + 1, i + 2]);
            const got = als.getStore();
            if (!got || got.tag !== tag) return { tag, bad: "step " + i + " saw " + JSON.stringify(got) };
          }
          return { tag, ok: true };
        }),
      );
    }
    if (path === "fetch-echo") {
      const port = url.searchParams.get("port");
      const back = await als.run("fetch", async () => {
        const res = await fetch("http://127.0.0.1:" + port + "/ctx");
        const text = await res.text();
        return als.getStore() + "|" + text;
      });
      return Response.json({ back });
    }
    if (path === "ws-ctx") {
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      server.addEventListener("message", ({ data }) => {
        server.send("seen:" + (als.getStore() === undefined ? "empty" : JSON.stringify(als.getStore())));
      });
      return als.run("ws-outer", async () => new Response(null, { status: 101, webSocket: client }));
    }
    if (path === "keep") return Response.json({ keep: ((await env.KEEPER.getByName("keeper").keep()) && "ok") || "keep failed" });
    if (path === "kept") return Response.json({ kept: (await env.KEEPER.getByName("keeper").kept()) ?? "ok" });
    if (path === "") {
      const results = await pure(asyncHooksDefault);
      for (const [name, fn] of Object.entries(bindingChecks)) {
        try {
          const bad = name === "wait" ? await fn(ctx) : name === "rpc" ? await fn(env) : await fn();
          results[name] = bad ?? "ok";
        } catch (e) {
          results[name] = String((e && e.stack) || e);
        }
      }
      return Response.json(results);
    }
    return Response.json(null);
  },
};
