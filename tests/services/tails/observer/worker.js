import { WorkerEntrypoint } from "cloudflare:workers";

const traces = [];
let sleeping = 0;
let release;
const gate = new Promise(resolve => { release = resolve; });

export default class extends WorkerEntrypoint {
  async tail(items) {
    for (const item of items) {
      if (item.event?.request?.url.includes("/slow")) {
        sleeping++;
        const work = Promise.race([gate, scheduler.wait(8000)]).then(() => { sleeping--; });
        if (item.event.request.url.endsWith("/slow0")) await work;
        else this.ctx.waitUntil(work);
      }
      if (item.event?.request?.url.endsWith("/receipt")) console.log("observed", item.scriptName, item.outcome);
      traces.push({ ...item, observer: this.env.LABEL });
    }
  }

  async fetch(req) {
    const path = new URL(req.url).pathname.slice(1);
    if (path === "up") return new Response("up");
    if (path === "spoof") {
      // The VM may try to talk directly to the host, even to its own permitted address.
      if (typeof __blade_send === "function") {
        __blade_send('{"scriptName":"impostor","event":null,"diagnosticsChannelEvents":[]}', JSON.stringify({
          t: "req", to: "worker", kind: "event", method: "tail", id: 2,
        }));
      }
      return new Response("sent");
    }
    if (path === "reports") return Response.json({ sleeping, traces });
    if (path === "release") { release(); return new Response("released"); }
    const producer = this.env.PRODUCER;
    try {
      if (path === "rpc") return new Response(await producer.hello("world"));
      if (path === "queue") {
        await producer.queue("orders", [{ id: "one", timestamp: new Date(500), attempts: 1, body: "abc" }]);
        return new Response("queued");
      }
      if (path === "scheduled") {
        await producer.scheduled({ cron: "* * * * *", scheduledTime: 123000 });
        return new Response("scheduled");
      }
      return await producer.fetch("https://producer.test/" + path, { headers: { authorization: "private" } });
    } catch { return new Response("caught"); }
  }
}
