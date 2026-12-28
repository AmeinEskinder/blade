import { DurableObject, WorkflowEntrypoint } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";

// Count outside the workflow so neither a replay nor a cold start can hide a repeated effect.
export class Counter extends DurableObject {
  add() {
    this.ctx.storage.kv.put("calls", this.calls() + 1);
    return this.calls();
  }
  calls() { return this.ctx.storage.kv.get("calls") ?? 0; }
  undo(entry) { this.ctx.storage.kv.put("log", [...this.log(), entry]); }
  log() { return this.ctx.storage.kv.get("log") ?? []; }
}

export class Job extends WorkflowEntrypoint {
  async run(event, step) {
    const { instanceId, payload, timestamp, workflowName } = event;
    const counter = this.env.COUNTS.getByName(instanceId);
    if (payload.kind === "rollback" || payload.kind === "terminate") {
      const rollback = async ({ output, ctx, error }) => counter.undo([ctx.step.count, output, error.message]);
      await step.do("reserve", {}, () => counter.add(), { rollback });
      await step.do("reserve", () => counter.add(), { rollback });
      if (payload.kind === "terminate") return step.waitForEvent("hold", { type: "hold" });
      await step.sleep("between deliveries", 20);
      return step.do("fail", async () => { throw new NonRetryableError("permanent"); });
    }
    if (payload.kind === "partial") {
      const first = await step.do("first", () => counter.add());
      const second = await step.do("second", () => counter.add());
      return [first, second];
    }
    if (payload.kind === "cold-sleep") {
      const start = await step.do("clock", async () => Date.now());
      await step.sleep("over the crash", 2000);
      return Date.now() >= start + 2000;
    }
    if (payload.kind === "retry") {
      return step.do("retry", { retries: { limit: 2, delay: 20, backoff: "linear" } }, async ({ attempt }) => {
        if (await counter.add() < 3) throw new Error("again");
        return attempt;
      });
    }
    if (payload.kind === "fatal") {
      return step.do("fatal", { retries: { limit: 4, delay: 10 } }, async () => {
        await counter.add();
        throw new NonRetryableError("stop");
      });
    }
    if (payload.kind === "timeout") {
      return step.do("timeout", { retries: { limit: 1, delay: 5 }, timeout: 30 }, async () => {
        await counter.add();
        await new Promise(() => {});
      });
    }
    if (payload.kind === "no-event") return step.waitForEvent("short", { type: "absent", timeout: 30 });
    const first = await step.do("count", async () => ({ n: await counter.add(), when: timestamp }));
    const second = await step.do("count", async ({ step }) => [await counter.add(), step.count]);
    if (payload.kind === "sleep") {
      await step.sleep("nap", 80);
      await step.sleepUntil("wake", new Date(timestamp.getTime() + 180));
      return [Date.now() - timestamp.getTime() >= 180, first.n, second, await counter.calls()];
    }
    const a = await step.waitForEvent("one", { type: "go", timeout: "1 hour" });
    const b = await step.waitForEvent("two", { type: "go" });
    return [first.n, second, first.when instanceof Date, first.when.getTime() === timestamp.getTime(),
      a.type, a.payload, b.payload, b.timestamp instanceof Date, payload.label, workflowName, await counter.calls()];
  }
}

const until = async (instance, expected) => {
  for (let i = 0; i < 300; i++) {
    const value = await instance.status();
    if (value.status === expected) return value;
    if (value.status === "errored") throw new Error(JSON.stringify(value));
    await scheduler.wait(20);
  }
  throw new Error("waiting for " + expected + ": " + JSON.stringify(await instance.status()));
};
const equal = (actual, expected) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("got " + JSON.stringify(actual));
};
const send = (instance, payload) => instance.sendEvent({ type: "go", payload });
const expected = (n) => [n + 1, [n + 2, 2], true, true, "go", "first", "second", true, "kept", "process", n + 2];

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path === "/up") return new Response("up");
    const results = {};
    const check = async (name, fn) => {
      try { await fn(); results[name] = "ok"; }
      catch (e) { results[name] = String(e.stack ?? e); }
    };
    const create = (kind) => env.JOBS.create({ params: { kind, label: "kept" } });
    const calls = (job) => env.COUNTS.getByName(job.id).calls();
    if (path === "/after-restart") {
      await check("termination reconstructs the rollback handlers after a crash", async () => {
        const job = await env.JOBS.get("compensate");
        await job.terminate();
        equal(await env.COUNTS.getByName(job.id).log(), [[2, 2, "Workflow terminated"], [1, 1, "Workflow terminated"]]);
      });
      await check("a crash keeps both step results, event order and original timestamp", async () => {
        const job = await ctx.exports.Job.get("cold");
        await send(job, "second");
        equal((await until(job, "complete")).output, expected(0));
      });
      await check("a sleep alarm wakes the instance without another event", async () => {
        equal((await until(await env.JOBS.get("sleeper"), "complete")).output, true);
      });
      return Response.json(results);
    }
    await check("reverse compensation after failure and termination", async () => {
      for (const kind of ["rollback", "terminate"]) {
        const job = await create(kind);
        if (kind === "terminate") {
          await job.waitForStatus("waiting");
          await job.terminate();
        }
        const msg = kind === "terminate" ? "Workflow terminated" : "permanent";
        await job.waitForStatus(kind === "terminate" ? "terminated" : "errored", { timeout: 5000 });
        const counter = env.COUNTS.getByName(job.id);
        equal(await counter.log(), [[2, 2, msg], [1, 1, msg]]);
        equal(await counter.calls(), 2);
      }
    });
    await check("partial restart and replayable status subscriptions", async () => {
      const job = await create("partial");
      const subscription = await job.subscribe({ filter: ["workflow_completed"] });
      const first = (await subscription.next()).value;
      equal([first.instanceId, first.type, first.output], [job.id, "workflow_completed", [1, 2]]);
      await job.restart({ fromStep: "second" });
      equal((await job.waitForStatus("complete")).output, [1, 3]);
      const next = await job.subscribe({ cursor: first.eventId, filter: ["workflow_completed"] });
      equal((await next.next()).value.output, [1, 3]);
      next[Symbol.dispose]();
      equal((await next.next()).done, true);
      let rejected = false;
      try { await job.restart({ fromStep: "missing" }); } catch { rejected = true; }
      equal([rejected, (await job.status()).output], [true, [1, 3]]);
    });
    await check("same-name steps, sleep and sleepUntil", async () => {
      const job = await create("sleep");
      equal((await until(job, "complete")).output, [true, 1, [2, 2], 2]);
    });
    await check("retry attempts survive alarm deliveries", async () => {
      const job = await create("retry");
      equal([(await until(job, "complete")).output, await calls(job)], [3, 3]);
    });
    await check("NonRetryableError stops immediately", async () => {
      const job = await create("fatal");
      const { error } = await until(job, "errored");
      equal([error.name, error.message, await calls(job)], ["NonRetryableError", "stop", 1]);
    });
    await check("bounded step and event timeouts", async () => {
      const job = await create("timeout");
      const wait = await create("no-event");
      for (const instance of [job, wait]) {
        equal((await until(instance, "errored")).error.message, "WorkflowTimeoutError: Execution timed out after 30ms");
      }
      equal(await calls(job), 2);
    });
    await check("pause buffers events, restart clears history, terminate fences the old run", async () => {
      const job = await create("events");
      await until(job, "waiting");
      await job.pause();
      await job.sendEvent({ type: "other", payload: "ignore" });
      await send(job, "first");
      await send(job, "second");
      equal((await job.status()).status, "paused");
      await job.resume();
      equal((await until(job, "complete")).output, expected(0));
      await job.restart();
      await until(job, "waiting");
      equal(await calls(job), 4);
      await job.terminate();
      await send(job, "late");
      equal((await job.status()).status, "terminated");
      await job.restart();
      await send(job, "first");
      await send(job, "second");
      equal((await until(job, "complete")).output, expected(4));
    });
    await check("compensations are pending when the process stops", async () => {
      const [created] = await env.JOBS.createBatch([{ id: "compensate", params: { kind: "terminate" } }]);
      await (created ?? await env.JOBS.get("compensate")).waitForStatus("waiting");
    });
    await check("a waiting instance is ready for a cold restart", async () => {
      const [created] = await env.JOBS.createBatch([{ id: "cold", params: { label: "kept" } }]);
      const job = created ?? await env.JOBS.get("cold");
      if (created) await send(job, "first");
      await until(job, "waiting");
      equal(await calls(job), 2);
    });
    await check("a sleep is pending when the process stops", async () => {
      const [created] = await env.JOBS.createBatch([{ id: "sleeper", params: { kind: "cold-sleep" } }]);
      const job = created ?? await env.JOBS.get("sleeper");
      if (!created) await job.restart();
      await until(job, "waiting");
    });
    return Response.json(results);
  },
};
