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
