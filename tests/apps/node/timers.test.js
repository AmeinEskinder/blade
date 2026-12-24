// Checks for `node:timers`: handles, firing, and the promises subpath.
import timers, { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, clearImmediate } from "node:timers";
const { Timeout, enroll, unenroll, active } = timers;
import { setTimeout as sleep, setImmediate as soon, setInterval as every } from "node:timers/promises";
import { assert, eq, same, throws } from "./helpers.js";

export const checks = [
  ["timeout handles", async () => {
    const t = setTimeout(() => {}, 1000);
    if (typeof Timeout === "function") assert(t instanceof Timeout);
    assert(typeof t.ref() === "object");
    eq(t.hasRef(), true);
    assert(typeof t.unref() === "object");
    eq(t.hasRef(), false);
    assert(typeof Number(t) === "number");
    t.close();
    clearTimeout(t);
    const i = setImmediate(() => {});
    assert(typeof i === "object" && (typeof i.close === "function" || typeof i.unref === "function"));
    clearImmediate(i);
    clearTimeout(undefined);
    if (typeof enroll === "function") await throws(() => enroll({}), Error);
    if (typeof unenroll === "function") unenroll({});
    if (typeof active === "function") eq(active({}), undefined);
  }],
  ["timers fire", async () => {
    let n = 0;
    await new Promise((resolve) => setTimeout(() => { n++; resolve(); }, 5));
    eq(n, 1);
    const seen = [];
    const t = setInterval(() => {
      seen.push(1);
      if (seen.length === 2) clearInterval(t);
    }, 5);
    await new Promise((resolve) => setTimeout(resolve, 50));
    eq(seen.length, 2);
    let imm = false;
    setImmediate(() => { imm = true; });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert(imm);
    const r = setTimeout(() => { throw new Error("cancelled"); }, 5);
    r.refresh();
    clearTimeout(r);
  }],
  ["promises", async () => {
    const start = Date.now();
    eq(await sleep(10, "wake"), "wake");
    assert(Date.now() - start >= 5);
    eq(await soon("now"), "now");
    const ac = new AbortController();
    ac.abort(new Error("stop"));
    await throws(() => sleep(50, "x", { signal: ac.signal }), Error, "The operation was aborted");
    const collected = [];
    for await (const v of every(5, "tick")) {
      collected.push(v);
      if (collected.length === 2) break;
    }
    same(collected, ["tick", "tick"]);
    assert(typeof timers.promises === "object");
  }]
];

export const meta = () => ({});
