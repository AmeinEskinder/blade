// Checks for web.js: microtasks, events, abort and the clock.
import { assert, eq, same, throws, _after } from "./helpers.js";

export const checks = [
  ["queueMicrotask runs after sync code", async () => {
    const order = [];
    order.push("sync");
    queueMicrotask(() => order.push("micro"));
    order.push("after");
    await Promise.resolve();
    await Promise.resolve();
    same(order, ["sync", "after", "micro"]);
    await throws(() => queueMicrotask("x"), TypeError);
  }],

  ["events carry type and init", async () => {
    const e = new Event("boom", { bubbles: true, cancelable: true });
    eq(e.type, "boom");
    assert(e.bubbles && e.cancelable && !e.composed, "flags");
    eq(e.target, null);
    eq(e.eventPhase, 0);
    eq(e.defaultPrevented, false);
    same(e.composedPath(), []);
    e.preventDefault();
    assert(e.defaultPrevented, "prevented");
    const plain = new Event("x");
    plain.preventDefault();
    assert(!plain.defaultPrevented, "not cancelable stays");
    await throws(() => new Event(), TypeError);
    eq(Event.AT_TARGET, 2);
  }],

  ["dispatch calls listeners in order with the target", async () => {
    const t = new EventTarget();
    const seen = [];
    t.addEventListener("x", function (e) {
      seen.push(["a", this === t, e.target === t, e.currentTarget === t]);
    });
    t.addEventListener("x", () => seen.push(["b"]));
    const e = new Event("x", { cancelable: true });
    assert(t.dispatchEvent(e) === true, "returns true");
    eq(seen.length, 2);
    assert(seen[0][1] && seen[0][2] && seen[0][3], "this and target");
    eq(e.target, t);
    eq(e.currentTarget, null);
    eq(e.eventPhase, 0);
  }],

  ["duplicates, capture and removal", async () => {
    const t = new EventTarget();
    let n = 0;
    const fn = () => n++;
    t.addEventListener("x", fn);
    t.addEventListener("x", fn);
    t.addEventListener("x", fn, true);
    t.dispatchEvent(new Event("x"));
    eq(n, 2);
    t.removeEventListener("x", fn);
    t.dispatchEvent(new Event("x"));
    eq(n, 3);
    t.removeEventListener("x", fn, true);
    t.dispatchEvent(new Event("x"));
    eq(n, 3);
    t.addEventListener("x", null);
    t.removeEventListener("x", null);
    t.dispatchEvent(new Event("x"));
    eq(n, 3);
  }],

  ["once fires a single time", async () => {
    const t = new EventTarget();
    let n = 0;
    t.addEventListener("x", () => n++, { once: true });
    t.dispatchEvent(new Event("x"));
    t.dispatchEvent(new Event("x"));
    eq(n, 1);
  }],

  ["handleEvent objects run with themselves", async () => {
    const t = new EventTarget();
    const obj = {
      got: null,
      handleEvent(e) {
        this.got = e.type;
      },
    };
    t.addEventListener("x", obj);
    t.dispatchEvent(new Event("x"));
    eq(obj.got, "x");
    await throws(() => t.addEventListener("x", 42), TypeError);
  }],

  ["a throwing listener does not stop the rest", async () => {
    const t = new EventTarget();
    const seen = [];
    t.addEventListener("x", () => {
      throw new Error("listener down");
    });
    t.addEventListener("x", () => seen.push("second"));
    assert(t.dispatchEvent(new Event("x")) === true, "dispatch returns true");
    eq(seen, ["second"]);
  }],

  ["stopImmediatePropagation skips the rest", async () => {
    const t = new EventTarget();
    const seen = [];
    t.addEventListener("x", (e) => {
      seen.push(1);
      e.stopImmediatePropagation();
    });
    t.addEventListener("x", () => seen.push(2));
    t.dispatchEvent(new Event("x"));
    same(seen, [1]);
  }],

  ["preventDefault flips the dispatch result", async () => {
    const t = new EventTarget();
    t.addEventListener("x", (e) => e.preventDefault());
    assert(t.dispatchEvent(new Event("x", { cancelable: true })) === false, "false when prevented");
    assert(t.dispatchEvent(new Event("x")) === true, "true when not cancelable");
  }],

  ["signal option unsubscribes", async () => {
    const t = new EventTarget();
    const ctl = new AbortController();
    let n = 0;
    t.addEventListener("x", () => n++, { signal: ctl.signal });
    t.dispatchEvent(new Event("x"));
    ctl.abort();
    t.dispatchEvent(new Event("x"));
    eq(n, 1);
    const ctl2 = new AbortController();
    ctl2.abort();
    t.addEventListener("y", () => n++, { signal: ctl2.signal });
    t.dispatchEvent(new Event("y"));
    eq(n, 1);
    await throws(() => t.addEventListener("y", () => {}, { signal: {} }), TypeError);
  }],

  ["custom and message events", async () => {
    const c = new CustomEvent("c", { detail: { a: 1 } });
    eq(c.type, "c");
    same(c.detail, { a: 1 });
    const m = new MessageEvent("message", { data: "hi", origin: "https://x" });
    eq(m.data, "hi");
    eq(m.origin, "https://x");
    eq(m.lastEventId, "");
    const cl = new CloseEvent("close", { code: 1000, reason: "bye", wasClean: true });
    eq(cl.code, 1000);
    eq(cl.reason, "bye");
    assert(cl.wasClean, "clean");
    const er = new ErrorEvent("error", { message: "m", filename: "f", lineno: 3, colno: 4, error: 7 });
    eq(er.message, "m");
    eq(er.filename, "f");
    eq(er.lineno, 3);
    eq(er.colno, 4);
    eq(er.error, 7);
  }],

  ["DOMException names and legacy codes", async () => {
    const a = new DOMException("halted", "AbortError");
    eq(a.name, "AbortError");
    eq(a.message, "halted");
    eq(a.code, 20);
    assert(a instanceof Error, "an error");
    eq(new DOMException("t", "TimeoutError").code, 23);
    eq(new DOMException("d", "DataCloneError").code, 25);
    eq(new DOMException("s", "SyntaxError").code, 12);
    eq(DOMException.ABORT_ERR, 20);
    eq(DOMException.prototype.ABORT_ERR, 20);
    eq(new DOMException().name, "Error");
  }],

  ["abort controller and signal", async () => {
    const ctl = new AbortController();
    const s = ctl.signal;
    assert(!s.aborted, "not aborted");
    eq(s.reason, undefined);
    let fired = 0;
    s.addEventListener("abort", () => fired++, { once: true });
    let handlerRan = 0;
    s.onabort = () => handlerRan++;
    ctl.abort("why");
    assert(s.aborted, "aborted");
    eq(s.reason, "why");
    eq(fired, 1);
    eq(handlerRan, 1);
    ctl.abort("again");
    eq(s.reason, "why");
    eq(fired, 1);
    // throwIfAborted throws the raw reason, not an Error.
    let r = "no throw";
    try {
      s.throwIfAborted();
    } catch (e) {
      r = e;
    }
    eq(r, "why");
    const ctl0 = new AbortController();
    ctl0.abort();
    await throws(() => ctl0.signal.throwIfAborted(), DOMException);
    const ctl2 = new AbortController();
    let n2 = 0;
    ctl2.signal.onabort = () => n2++;
    ctl2.signal.onabort = () => {
      n2 += 10;
    };
    ctl2.abort();
    eq(n2, 10);
    const ctl3 = new AbortController();
    ctl3.abort();
    assert(ctl3.signal.reason instanceof DOMException, "default reason");
    eq(ctl3.signal.reason.name, "AbortError");
  }],

  ["AbortSignal.abort and any", async () => {
    const s = AbortSignal.abort("pre");
    assert(s.aborted, "aborted");
    eq(s.reason, "pre");
    const a = new AbortController();
    const b = new AbortController();
    const any = AbortSignal.any([a.signal, b.signal]);
    assert(!any.aborted, "waits");
    a.abort("first");
    assert(any.aborted, "follows");
    eq(any.reason, "first");
    b.abort("second");
    eq(any.reason, "first");
    const c = new AbortController();
    c.abort("early");
    const any2 = AbortSignal.any([c.signal]);
    assert(any2.aborted && any2.reason === "early", "already aborted");
    const none = AbortSignal.any([]);
    assert(!none.aborted, "empty never aborts");
    await throws(() => AbortSignal.any([{}]), TypeError);
  }],

  ["AbortSignal.timeout aborts with TimeoutError", async () => {
    const s = AbortSignal.timeout(10);
    assert(!s.aborted, "not yet");
    let fired = false;
    s.addEventListener("abort", () => {
      fired = true;
    });
    await _after(50);
    assert(s.aborted && fired, "aborted");
    eq(s.reason.name, "TimeoutError");
    eq(s.reason.code, 23);
  }],

  ["performance anchors at load", async () => {
    assert(typeof performance.timeOrigin === "number", "origin");
    assert(Math.abs(performance.timeOrigin - Date.now()) < 60000, "near now");
    const a = performance.now();
    assert(typeof a === "number" && a >= 0, "now");
    await _after(5);
    assert(performance.now() >= a, "non-decreasing");
  }],
];
