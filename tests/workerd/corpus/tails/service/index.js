import { channel } from "node:diagnostics_channel";

const events = channel("orders");
export default {
  fetch(req, env, ctx) {
    console.info("received", { count: 2 });
    const data = { amount: 7 };
    events.publish({ date: new Date(500), bytes: new Uint8Array([1, 2]) });
    events.publish(data);
    data.amount = 8;
    const subscriber = msg => console.warn("order", msg.amount);
    events.subscribe(subscriber);
    events.publish(data);
    events.unsubscribe(subscriber);
    if (req.url.endsWith("/error")) throw new TypeError("rejected");
    ctx.waitUntil(scheduler.wait(15).then(() => console.log("finished")));
    return new Response("accepted", { status: 201 });
  },
};
