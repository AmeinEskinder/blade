---
title: Workflows
description: Steps that survive restarts, with retries, sleeps and events.
group: Use
order: 6
---

Name the class in `wrangler.json`:

```json
{ "workflows": [{ "name": "orders", "binding": "ORDERS", "class_name": "Order" }] }
```

Export it from the main module. For a class in a different Worker,
add its `script_name` to the binding and give its directory with `--service`.

```js
import { WorkflowEntrypoint } from "cloudflare:workers";

export class Order extends WorkflowEntrypoint {
  async run(event, step) {
    const order = await step.do("record", async () => {
      await this.env.KV.put(event.instanceId, JSON.stringify(event.payload));
      return event.instanceId;
    });
    const payment = await step.waitForEvent("payment", { type: "paid", timeout: "1 day" });
    await step.sleep("settle", "5 minutes");
    return { order, receipt: payment.payload };
  }
}
```

Start an instance with `await env.ORDERS.create({ id, params })`. Omit `id` for a UUID. A later request can
get the same instance with `await env.ORDERS.get(id)`, call `await instance.sendEvent({ type: "paid", payload })`
and read `await instance.status()`. Events can arrive before the wait or while paused. The binding also has
`createBatch([...])` and `deleteBatch(ids)`.

`pause()` and `resume()` keep completed steps. `terminate()` ends the run and `restart()` starts over with the
original input. After a sleep, a retry or a process restart, BLADE calls `run` again and returns saved results
by step name and occurrence. Keep external effects inside `step.do` and make them idempotent. A crash after an
effect but before its result is saved can repeat the effect. Use `NonRetryableError` from `cloudflare:workflows`
to stop retries. Durations take milliseconds or strings like `"5 minutes"`. `step.sleepUntil` takes a Date or
a timestamp in milliseconds.

## Recovering from a failure

Register a rollback when a later failure should undo a completed step.

```js
await step.do("reserve", {}, async () => {
  await this.env.KV.put(event.instanceId, "reserved");
  return event.instanceId;
}, {
  rollback: async ({ output }) => { await this.env.KV.delete(output); },
});
```

A permanent uncaught failure or `terminate({ rollback: true })` runs registered handlers in reverse
step-start order, including steps that started but never finished — their output is `undefined`. A plain
`terminate()` skips rollback entirely. A handler that fails is tried again as a step is, or by the `retries` and
`timeout` of a `rollbackConfig` beside `rollback`, also after a restart. The first handler that fails for good stops
the rollback, and the status at the end has `rollback: { outcome, error }`. A handler receives
`{ ctx, output, error, stepName }`; make each one idempotent because a crash after an external effect can
repeat it. Keep the same step names and registration order on replay.

Use `await instance.restart({ from: { name: "payment" } })` to repeat payment and all later steps with
the original input. Earlier steps return their saved results. For a repeated name, use
`restart({ from: { name: "charge", count: 2, type: "do" } })`. Counts start at one. A missing step
rejects the request without changing the instance. Restart clears queued events.

## Watching an instance

Poll `await instance.status()` for the current state, or subscribe to replay transitions and wait for
the next one.

```js
const changes = await instance.subscribe({ filter: ["workflow_completed", "workflow_errored"] });
try {
  const { value, done } = await changes.next();
  if (!done) console.log(value.type, value.eventId);
} finally {
  changes[Symbol.dispose]();
}
```

Pass the last `eventId` as `cursor` to resume after it. Subscriptions cover workflow status changes.
They finish after the terminal event.
