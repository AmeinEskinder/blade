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
  arm() { this.ctx.storage.kv.put("armed", 1); }
  takeArmed() {
    const armed = this.ctx.storage.kv.get("armed") ?? null;
    this.ctx.storage.kv.delete("armed");
    return armed;
  }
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
    if (payload.kind === "failorder") {
      const rollback = async ({ output, ctx, error }) => { await counter.undo([ctx.step.name, output ?? null, error.message]); };
      await step.do("r1", () => counter.add(), { rollback });
      await step.do("r2", async () => { throw new NonRetryableError("boom"); }, { rollback });
    }
    if (payload.kind === "exhaustrollback") {
      const rollback = async () => { await counter.undo("tried"); throw new Error("still down"); };
      await step.do("s", () => counter.add(), { rollback, rollbackConfig: { retries: { limit: 2, delay: 10 } } });
      throw new Error("fail it");
    }
    if (payload.kind === "stoprollback") {
      const ok = async ({ output, ctx, error }) => { await counter.undo([ctx.step.count, output, error.message]); };
      await step.do("s1", () => counter.add(), { rollback: ok });
      await step.do("s2", () => counter.add(), { rollback: async ({ error }) => { await counter.undo(["s2", error.message]); throw new NonRetryableError("stuck"); } });
      return step.do("s3", async () => { throw new NonRetryableError("halt"); });
    }
    if (payload.kind === "retryrb") {
      const rollback = async ({ output }) => {
        const seen = await counter.log();
        await counter.undo(["try", output]);
        if (seen.length === 0) throw new Error("flaky");
      };
      await step.do("keeper", () => counter.add(), { rollback, rollbackConfig: { retries: { limit: 5, delay: "20 seconds" } } });
      return step.do("ender", async () => { throw new NonRetryableError("done"); });
    }
    if (payload.kind === "orphan") {
      const opts = (await counter.takeArmed()) ? { rollback: async ({ output }) => { await counter.undo(["orphan", output]); } } : undefined;
      await step.do("r1", () => counter.add(), opts);
      return step.waitForEvent("hold", { type: "hold" });
    }
    if (payload.kind === "hangrb") {
      await step.do("r1", async () => {
        await counter.add();
        throw new Error("retry later");
      }, { rollback: async ({ output }) => { await counter.undo(["hanging", output ?? null]); } });
      return step.waitForEvent("hold", { type: "hold" });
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
        await job.terminate({ rollback: true });
        equal(await env.COUNTS.getByName(job.id).log(), [[2, 2, "Workflow terminated"], [1, 1, "Workflow terminated"]]);
      });
      await check("a retrying rollback resumes after the crash", async () => {
        const job = await env.JOBS.get("retryrb");
        let status = await job.status();
        for (let i = 0; i < 40 && status.status !== "errored"; i++) {
          await scheduler.wait(1000);
          status = await job.status();
        }
        equal(status.status, "errored");
        equal([status.rollback.outcome, status.rollback.error], ["complete", null]);
        equal(await env.COUNTS.getByName(job.id).log(), [["try", 1], ["try", 1]]);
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
          await until(job, "waiting");
          await job.terminate({ rollback: true });
        }
        const done = await until(job, kind === "terminate" ? "terminated" : "errored");
        const msg = kind === "terminate" ? "Workflow terminated" : "permanent";
        const counter = env.COUNTS.getByName(job.id);
        equal(await counter.log(), [[2, 2, msg], [1, 1, msg]]);
        equal(await counter.calls(), 2);
        equal([done.rollback.outcome, done.rollback.error], ["complete", null]);
      }
    });
    await check("terminate without options skips rollback", async () => {
      const job = await create("terminate");
      await until(job, "waiting");
      await job.terminate();
      equal(await env.COUNTS.getByName(job.id).log(), []);
      equal((await until(job, "terminated")).rollback ?? null, null);
    });
    await check("rollback runs failed steps first in reverse start order", async () => {
      const job = await create("failorder");
      const done = await until(job, "errored");
      equal(await env.COUNTS.getByName(job.id).log(), [["r2", null, "boom"], ["r1", 1, "boom"]]);
      equal([done.rollback.outcome, done.rollback.error], ["complete", null]);
    });
    await check("a rollback that keeps failing runs once and as often again as its limit says", async () => {
      const job = await create("exhaustrollback");
      const done = await until(job, "errored");
      equal([done.rollback.outcome, done.rollback.error.message], ["failed", "still down"]);
      equal((await env.COUNTS.getByName(job.id).log()).length, 3);
    });
    await check("a permanently failed rollback stops the remaining handlers", async () => {
      const job = await create("stoprollback");
      const done = await until(job, "errored");
      equal([done.error.name, done.error.message], ["NonRetryableError", "halt"]);
      equal(await env.COUNTS.getByName(job.id).log(), [["s2", "halt"]]);
      equal([done.rollback.outcome, done.rollback.error.name, done.rollback.error.message],
        ["failed", "NonRetryableError", "stuck"]);
    });
    await check("an unfinished step takes part without running its callback again", async () => {
      const job = await create("hangrb");
      await until(job, "waiting");
      await job.terminate({ rollback: true });
      const done = await until(job, "terminated");
      equal(await env.COUNTS.getByName(job.id).log(), [["hanging", null]]);
      equal(await calls(job), 1);
      equal([done.rollback.outcome, done.rollback.error], ["complete", null]);
    });
    await check("a missing rollback handler fails the rollback", async () => {
      try { await (await env.JOBS.get("orphan")).delete(); } catch {}
      await env.COUNTS.getByName("orphan").arm();
      const [made] = await env.JOBS.createBatch([{ id: "orphan", params: { kind: "orphan" } }]);
      const job = made ?? await env.JOBS.get("orphan");
      if (made) {
        await until(job, "waiting");
        await job.terminate({ rollback: true });
      }
      const done = await until(job, "terminated");
      equal(await env.COUNTS.getByName(job.id).log(), []);
      equal(done.rollback.outcome, "failed");
      if (!String(done.rollback.error?.message).includes("no rollback handler")) {
        throw new Error("missing handler error: " + JSON.stringify(done.rollback));
      }
    });
    await check("partial restart and replayable status subscriptions", async () => {
      const job = await create("partial");
      const subscription = await job.subscribe({ filter: ["workflow_completed"] });
      const first = (await subscription.next()).value;
      equal([first.instanceId, first.type, first.output], [job.id, "workflow_completed", [1, 2]]);
      await job.restart({ from: { name: "second" } });
      equal((await until(job, "complete")).output, [1, 3]);
      const next = await job.subscribe({ cursor: first.eventId, filter: ["workflow_completed"] });
      equal((await next.next()).value.output, [1, 3]);
      next[Symbol.dispose]();
      equal((await next.next()).done, true);
      let rejected = false;
      try { await job.restart({ from: { name: "missing" } }); } catch { rejected = true; }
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
      await until(created ?? await env.JOBS.get("compensate"), "waiting");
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
    await check("a retrying rollback waits out a crash", async () => {
      const [created] = await env.JOBS.createBatch([{ id: "retryrb", params: { kind: "retryrb" } }]);
      const job = created ?? await env.JOBS.get("retryrb");
      const counter = env.COUNTS.getByName(job.id);
      for (let i = 0; i < 100 && (await counter.log()).length < 1; i++) await scheduler.wait(100);
      equal((await counter.log()).length >= 1, true);
    });
    return Response.json(results);
  },
};
