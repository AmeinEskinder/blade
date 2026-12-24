// Checks for `node:events`: order, once, errors, helpers and the async iterators.
import eventsDefault, { EventEmitter, EventEmitterAsyncResource, errorMonitor, captureRejectionSymbol, defaultMaxListeners, getMaxListeners, setMaxListeners, listenerCount, getEventListeners, once, on, addAbortListener, usingDomains, captureRejections } from "node:events";
import { inherits } from "node:util";
import { assert, eq, same, throws, throwsCode } from "./helpers.js";

export const checks = [
  ["on and emit order", () => {
    const ee = new EventEmitter();
    const seen = [];
    ee.on("x", (v) => seen.push(["a", v]));
    ee.prependListener("x", (v) => seen.push(["first", v]));
    ee.emit("x", 1);
    same(seen, [["first", 1], ["a", 1]]);
    assert(ee.emit("x", 2) === true);
    assert(ee.emit("missing") === false);
  }],
  ["once fires once", () => {
    const ee = new EventEmitter();
    let n = 0;
    ee.once("x", () => n++);
    ee.emit("x");
    ee.emit("x");
    eq(n, 1);
    ee.prependOnceListener("y", () => n++);
    ee.emit("y");
    ee.emit("y");
    eq(n, 2);
  }],
  ["off and removeAllListeners", () => {
    const ee = new EventEmitter();
    let n = 0;
    const fn = () => n++;
    ee.on("x", fn);
    ee.off("x", fn);
    ee.emit("x");
    eq(n, 0);
    ee.on("x", fn);
    ee.on("y", fn);
    ee.removeAllListeners("x");
    ee.emit("x");
    ee.emit("y");
    eq(n, 1);
    ee.removeAllListeners();
    ee.emit("y");
    eq(n, 1);
  }],
  ["unhandled error throws", async () => {
    const ee = new EventEmitter();
    await throws(() => ee.emit("error", new Error("bad")), Error, "bad");
    await throws(() => ee.emit("error", "plain"), undefined, "plain");
  }],
  ["errorMonitor sees without throwing", () => {
    const ee = new EventEmitter();
    const seen = [];
    ee.on(errorMonitor, (e) => seen.push(e.message));
    assert(ee.listenerCount(errorMonitor) === 1);
    let threw = null;
    try { ee.emit("error", new Error("watched")); } catch (e) { threw = e; }
    assert(threw && threw.message === "watched");
    same(seen, ["watched"]);
  }],
  ["newListener and removeListener", () => {
    const ee = new EventEmitter();
    const added = [];
    const removed = [];
    ee.on("newListener", (name) => added.push(String(name)));
    ee.on("removeListener", (name) => removed.push(String(name)));
    const fn = () => {};
    ee.on("x", fn);
    ee.removeListener("x", fn);
    eq(added, ["removeListener", "x"]);
    eq(removed, ["x"]);
  }],
  ["listeners and counts", () => {
    const ee = new EventEmitter();
    const a = () => {};
    const b = () => {};
    ee.on("x", a);
    ee.on("x", b);
    eq(ee.listeners("x"), [a, b]);
    eq(ee.listenerCount("x"), 2);
    eq(ee.listenerCount("x", a), 1);
    eq(listenerCount(ee, "x"), 2);
    same(ee.eventNames(), ["x"]);
    same(getEventListeners(ee, "x"), [a, b]);
    const raw = ee.rawListeners("x");
    eq(raw.length, 2);
    ee.once("y", a);
    eq(ee.rawListeners("y")[0].listener, a);
    eq(listenerCount(ee, "y"), 1);
  }],
  ["max listeners", () => {
    const ee = new EventEmitter();
    eq(ee.getMaxListeners(), 10);
    eq(defaultMaxListeners, 10);
    ee.setMaxListeners(2);
    eq(ee.getMaxListeners(), 2);
    eq(getMaxListeners(ee), 2);
    setMaxListeners(3, ee);
    eq(ee.getMaxListeners(), 3);
    assert(ee.setMaxListeners(0) === ee);
  }],
  ["capture flags and symbols", () => {
    eq(String(errorMonitor), "Symbol(events.errorMonitor)");
    eq(String(captureRejectionSymbol), "Symbol(nodejs.rejection)");
    assert(usingDomains === false);
    assert(captureRejections === false);
    assert(EventEmitter.captureRejections === false);
  }],
  ["once helper resolves and rejects", async () => {
    const ee = new EventEmitter();
    const got = once(ee, "data");
    ee.emit("data", 1, 2);
    same(await got, [1, 2]);
    const failing = new EventEmitter();
    const waiting = once(failing, "data");
    failing.emit("error", new Error("nope"));
    await throws(() => waiting, Error, "nope");
    const ac = new AbortController();
    ac.abort(new Error("stop"));
    await throws(() => once(new EventEmitter(), "data", { signal: ac.signal }), Error, "The operation was aborted");
  }],
  ["on helper iterates", async () => {
    const ee = new EventEmitter();
    const seen = [];
    const done = (async () => {
      for await (const args of on(ee, "tick")) {
        seen.push(args);
        if (seen.length === 2) break;
      }
    })();
    ee.emit("tick", "a");
    ee.emit("tick", "b");
    await done;
    same(seen, [["a"], ["b"]]);
  }],
  ["addAbortListener", async () => {
    const ac = new AbortController();
    let n = 0;
    const off = addAbortListener(ac.signal, () => n++);
    assert(typeof off === "object");
    assert(typeof off[Symbol.dispose] === "function");
    ac.abort();
    eq(n, 1);
    const gated = new AbortController();
    let m = 0;
    const stop = addAbortListener(gated.signal, () => m++);
    stop[Symbol.dispose]();
    gated.abort();
    eq(m, 0);
  }],
  ["async resource emits", () => {
    const r = new EventEmitterAsyncResource({ name: "t" });
    let n = 0;
    r.on("x", () => n++);
    r.emit("x");
    eq(n, 1);
  }],
  ["captureRejections", async () => {
    const ee = new EventEmitter({ captureRejections: true });
    const seen = [];
    ee[captureRejectionSymbol] = (e) => seen.push(e.message);
    ee.on("x", async () => { throw new Error("async boom"); });
    ee.emit("x");
    await new Promise((r) => setTimeout(r, 5));
    same(seen, ["async boom"]);
  }],
  ["listeners get the emitter as this", () => {
    const ee = new EventEmitter();
    const seen = [];
    ee.on("x", function () { seen.push(this === ee); });
    ee.once("x", function () { seen.push(this === ee); });
    ee.emit("x");
    same(seen, [true, true]);
  }],
  ["without new", () => {
    function Old() { EventEmitter.call(this); }
    inherits(Old, EventEmitter);
    const ee = new Old();
    let n = 0;
    ee.on("x", (by) => (n += by));
    ee.emit("x", 2);
    eq(n, 2);
    assert(ee instanceof EventEmitter);
  }],
  ["the constructor never ran", () => {
    let n = 0;
    const mixed = Object.assign({}, EventEmitter.prototype);
    mixed.on("x", () => n++);
    mixed.emit("x");
    const bare = Object.create(EventEmitter.prototype);
    bare.removeAllListeners();
    bare.on("x", () => n++).emit("x");
    eq(n, 2);
  }],
];

export const meta = () => ({
  defaultMaxListeners, errorMonitor: String(errorMonitor), capture: String(captureRejectionSymbol),
  defaultIsEE: eventsDefault === EventEmitter,
  asyncId: typeof new EventEmitterAsyncResource({ name: "m" }).asyncId,
});
