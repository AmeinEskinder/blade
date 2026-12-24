// Checks for `node:diagnostics_channel`: pub/sub and tracing brackets.
import dc, { Channel, channel, hasSubscribers, subscribe, unsubscribe, tracingChannel } from "node:diagnostics_channel";
import { assert, eq, same, throws } from "./helpers.js";

export const checks = [
  ["channels", () => {
    const c = channel("test:one");
    assert(c instanceof Channel);
    assert(channel("test:one") === c);
    eq(hasSubscribers("test:one"), false);
    const seen = [];
    const listener = (m) => seen.push(m);
    subscribe("test:one", listener);
    eq(hasSubscribers("test:one"), true);
    c.publish("hello");
    same(seen, ["hello"]);
    unsubscribe("test:one", listener);
    eq(hasSubscribers("test:one"), false);
    assert(typeof dc.channel === "function");
  }],
  ["tracing channels", async () => {
    const t = tracingChannel("dc-work");
    assert(typeof t === "object");
    assert(t.start instanceof Channel);
    assert(t.end instanceof Channel);
    const events = [];
    t.start.subscribe((m) => events.push(["start", m]));
    t.start.publish({ n: 1 });
    same(events, [["start", { n: 1 }]]);
    assert(hasSubscribers("tracing:dc-work:start"));
  }]
];

export const meta = () => ({});
