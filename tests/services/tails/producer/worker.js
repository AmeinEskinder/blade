import { WorkerEntrypoint, waitUntil } from "cloudflare:workers";
import { channel } from "node:diagnostics_channel";

const events = channel("test.orders");
export default class extends WorkerEntrypoint {
  hello(name) { console.log(name); return "hello " + name; }
  queue(batch) { console.log(batch.messages[0].body); }
  scheduled(controller) { console.log(controller.cron); }
  async fetch(req) {
    const name = new URL(req.url).pathname.slice(1);
    console.info(name, { n: 1 });
    events.publish({ name });
    if (name === "error") throw new RangeError("bad order");
    if (name === "cpu") {
      await scheduler.wait(5);
      for (;;) {}
    }
    if (name === "memory") {
      // Fill the 64 MiB heap before the CPU limit, even on a busy machine.
      const retained = [];
      for (let i = 0; i < 80; i++) retained.push(new Uint8Array(1024 * 1024));
    }
    if (name === "cancel") await new Promise(() => {});
    if (name === "many") for (let i = 0; i < 160; i++) console.log(i);
    if (name === "reject") this.ctx.waitUntil(Promise.reject(new Error("background")));
    if (name === "ok" || name === "other") {
      this.ctx.waitUntil(scheduler.wait(name === "ok" ? 100 : 5).then(() => {
        waitUntil(scheduler.wait(10).then(() => console.log("done", name)));
      }));
    }
    return new Response(name);
  }
}
