---
title: Tail Workers
description: A Worker that gets the logs and errors of another.
group: Use
order: 7
---

The `shop` Worker sends traces to `observer` with this entry in its `wrangler.json`.

```json
{ "name": "shop", "tail_consumers": [{ "service": "observer" }] }
```

Put `{ "name": "observer" }` in `observer/wrangler.json` and the handler below in `observer/worker.js`.
Run `blade serve shop --service observer`. Pass the same `--service observer` to `blade deploy`.
The directory selects the deployment, so an optional `environment` on a tail consumer is descriptive.
Every name must resolve, and cycles, including a Worker tailing itself, are refused at startup.

```js
export default {
  async tail(events, env, ctx) {
    for (const trace of events) {
      console.log(trace.scriptName, trace.outcome, trace.cpuTime, trace.wallTime);
    }
  }
};
```

A `WorkerEntrypoint` subclass can implement `tail(events)` too. A trace covers a fetch, scheduled event,
queue batch or RPC call, including work passed to `waitUntil`. It includes event metadata, console arguments,
uncaught exceptions and messages published on `node:diagnostics_channel`. Times are in milliseconds.
Sensitive request headers are redacted by default. A tail can call `event.request.getUnredacted()`, so
give this role only to a Worker you trust.

The response goes back without waiting for the tail. Delivery is best effort. Each cell tracks up to 128
invocations and 32 outstanding deliveries. Excess traces are dropped. A trace keeps up to 128 observations
and 64 KiB of their JSON, and sets `truncated` when it omits data.
