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

  ["performance is the time of day", async () => {
    eq(performance.timeOrigin, 0);
    eq(performance.now(), Date.now());
  }],
  // The official tests (tests/wpt) say more about these; here is what those leave out.
  ["a deep value cannot take the cell with it", async (web) => {
    let deep = [];
    for (let i = 0; i < 1500; i++) deep = i % 2 ? [deep] : { deep };
    let clone = structuredClone(deep), n = 0;
    while (clone.deep ?? clone[0]) { clone = clone.deep ?? clone[0]; n++; }
    eq(n, 1500);
    for (let i = 0; i < 100_000; i++) deep = [deep];
    await throws(() => structuredClone(deep), RangeError);
  }],
  ["a clone of what plain data is not", async () => {
    same(structuredClone({ get a() { return [1]; }, b: new (class { c = 2; })() }), { a: [1], b: { c: 2 } });
    const failure = structuredClone(new DOMException("why", "AbortError"));
    assert(failure instanceof DOMException && failure.code === 20, "a DOMException");
    const file = structuredClone(new File(["ab"], "a.txt", { type: "text/plain" }));
    same([file.name, file.type, await file.text()], ["a.txt", "text/plain", "ab"]);
    const buffer = new ArrayBuffer(4), view = new Uint8Array(buffer).fill(3);
    const { copy } = structuredClone({ copy: view }, { transfer: [buffer] });
    same([[...copy], view.length, buffer.detached], [[3, 3, 3, 3], 0, true]);
    await throws(() => structuredClone(new URL("http://a/")), DOMException, 'type "URL"');
  }],
  ["message channels", async () => {
    const { port1, port2 } = new MessageChannel(), seen = [];
    const done = new Promise((resolve) => {
      port2.onmessage = ({ data, ports }) => {
        seen.push(data);
        if (ports.length > 0) { ports[0].postMessage("through the port that came"); resolve(); }
      };
    });
    const own = new MessageChannel(), back = new Promise((resolve) => { own.port1.onmessage = ({ data }) => resolve(data); });
    port1.postMessage({ a: new Date(5) });
    port1.postMessage("port", [own.port2]);
    seen.push("posted");
    await done;
    same(seen, ["posted", { a: new Date(5) }, "port"]);
    eq(await back, "through the port that came");
  }],
  ["a digest of a stream", async () => {
    const stream = new crypto.DigestStream("SHA-256");
    await new Response("abc").body.pipeTo(stream);
    eq(new Uint8Array(await stream.digest).toHex(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    eq(String(stream.bytesWritten), "3");
  }],
  ["addresses that try to hide", async () => {
    for (const [given, host] of [["http://0x7f.1/", "127.0.0.1"], ["http://2130706433/", "127.0.0.1"], ["http://017700000001", "127.0.0.1"], ["http://%31%32%37.0.0.1", "127.0.0.1"],
      ["http://127。0。0。1", "127.0.0.1"], ["http://[0:0:0:0:0:ffff:127.0.0.1]", "[::ffff:7f00:1]"], ["http:\\\\user@evil.example\\@good.example/", "evil.example"], ["http://LOCALHOST./", "localhost."]]) {
      eq(new URL(given).hostname, host);
    }
  }],
];
