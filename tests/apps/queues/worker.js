// The consumer notes every message under its tag, then does what its `order` says.
import { DurableObject } from "cloudflare:workers";

export class Seen extends DurableObject {
  add(value) { const all = this.all(); all.push(value); this.ctx.storage.kv.put("all", all); return all.length; }
  all() { return this.ctx.storage.kv.get("all") ?? []; }
}

const until = async (env, tag, n) => {
  for (let i = 0; i < 300; i++) {
    const seen = await env.SEEN.getByName(tag).all();
    if (seen.length >= n) return seen;
    await scheduler.wait(50);
  }
  return await env.SEEN.getByName(tag).all();
};
const equal = (got, want) => JSON.stringify(got) === JSON.stringify(want) ? "ok" : "got " + JSON.stringify(got);
const refused = async (run, type) => { try { await run(); } catch (e) { return e instanceof type; } return false; };

const checks = {
  async "json, text, bytes and v8"(env, tag) {
    await env.JOBS.send({ tag, value: [1, null, "x"] });
    await env.JOBS.send(tag + " text", { contentType: "text" });
    await env.JOBS.send(new TextEncoder().encode(tag), { contentType: "bytes" });
    await env.JOBS.send(new Map([["tag", tag]]), { contentType: "v8" });
    const seen = await until(env, tag, 4);
    return equal(seen.map((m) => m.kind).sort(), ["ArrayBuffer", "Map", "Object", "String"]);
  },
  async "messages carry an id, a time and their attempt"(env, tag) {
    const before = Date.now();
    await env.JOBS.send({ tag });
    const [m] = await until(env, tag, 1);
    return equal([m.queue, /^[0-9a-f]{32}$/.test(m.id), m.sent >= before && m.sent <= Date.now(), m.attempts], ["jobs", true, true, 1]);
  },
  async "a full batch goes at once, the rest after the timeout"(env, tag) {
    await env.JOBS.sendBatch(Array.from({ length: 12 }, (_, i) => ({ body: { tag, i } })));
    const seen = await until(env, tag, 12);
    return equal([seen.length, new Set(seen.map((m) => m.body.i)).size, Math.max(...seen.map((m) => m.batch))], [12, 12, 5]);
  },
  async "retry() and its delay"(env, tag) {
    const start = Date.now();
    await env.JOBS.send({ tag, order: "retry once" });
    const seen = await until(env, tag, 2);
    return equal([seen.map((m) => m.attempts), Date.now() - start >= 1000, seen[0].id === seen[1].id], [[1, 2], true, true]);
  },
  async "a handler that throws retries, then the message goes to the dead letter queue"(env, tag) {
    await env.JOBS.send({ tag, order: "throw" });
    const seen = await until(env, tag, 4);
    return equal(seen.map((m) => [m.queue, m.attempts]), [["jobs", 1], ["jobs", 2], ["jobs", 3], ["dead", 1]]);
  },
  async "ack() stands even if the handler throws"(env, tag) {
    await env.JOBS.send({ tag, order: "ack and throw" });
    await until(env, tag, 1);
    await scheduler.wait(1500);
    return equal((await until(env, tag, 1)).length, 1);
  },
  async "waitUntil() that rejects retries"(env, tag) {
    await env.JOBS.send({ tag, order: "reject later" });
    return equal((await until(env, tag, 2)).map((m) => m.attempts), [1, 2]);
  },
  async "delaySeconds"(env, tag) {
    const start = Date.now();
    await env.JOBS.send({ tag }, { delaySeconds: 1 });
    await until(env, tag, 1);
    return equal(Date.now() - start >= 1000, true);
  },
  async "a queue nobody reads takes messages"(env) { await env.UNREAD.send("kept"); return "ok"; },
  async "what a queue refuses"(env) {
    const { JOBS } = env;
    return equal(await Promise.all([
      refused(() => JOBS.send("x".repeat(131072)), RangeError),
      refused(() => JOBS.sendBatch(Array(101).fill({ body: 1 })), RangeError),
      refused(() => JOBS.sendBatch(Array(3).fill({ body: "x".repeat(100000) })), RangeError),
      refused(() => JOBS.send("x", { contentType: "yaml" }), TypeError),
      refused(() => JOBS.send(5, { contentType: "text" }), TypeError),
      refused(() => JOBS.send(undefined), TypeError),
      refused(() => JOBS.send("x", { delaySeconds: -1 }), RangeError),
    ]), Array(7).fill(true));
  },
};

const tagOf = (body) => {
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(body);
  if (body instanceof Map) return body.get("tag");
  return typeof body === "string" ? body.split(" ")[0] : body.tag;
};

export default {
  async queue(batch, env, ctx) {
    for (const m of batch.messages) {
      const kind = Object.prototype.toString.call(m.body).slice(8, -1);
      await env.SEEN.getByName(tagOf(m.body)).add({
        queue: batch.queue, batch: batch.messages.length, id: m.id, sent: m.timestamp.getTime(), attempts: m.attempts, kind, body: m.body,
      });
    }
    // Only the message with an order fails, whatever else is in its batch.
    const ordered = batch.queue === "dead" ? [] : batch.messages.filter((m) => m.body.order);
    if (ordered.length === 0) return;
    for (const m of batch.messages) if (!ordered.includes(m)) m.ack();
    for (const m of ordered) {
      if (m.attempts > 1 && m.body.order !== "throw") m.ack();
      else if (m.body.order === "retry once") m.retry({ delaySeconds: 1 });
      else if (m.body.order === "ack and throw") m.ack();
      else if (m.body.order === "reject later") ctx.waitUntil(Promise.reject(new Error("later")));
    }
    if (ordered.some((m) => m.body.order.includes("throw"))) throw new Error("as ordered");
  },

  async fetch(request, env) {
    if (new URL(request.url).pathname === "/after-restart") {
      return Response.json({ "a message outlives a crash": equal((await until(env, "restart", 1)).length > 0, true) });
    }
    const run = crypto.randomUUID();
    const results = await Promise.all(Object.entries(checks).map(async ([name, check], i) => {
      try { return [name, await check(env, run + i)]; } catch (e) { return [name, String(e.stack)]; }
    }));
    await env.JOBS.send({ tag: "restart" }, { delaySeconds: 2 });
    return Response.json(Object.fromEntries(results));
  },
};
