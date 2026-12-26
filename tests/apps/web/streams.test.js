// Checks for streams.js, against the program-visible classes.
import { assert, eq, same, throws, collect } from "./helpers.js";

export const checks = [
  ["start, enqueue, close and read", async () => {
    let started = false;
    const s = new ReadableStream({
      start(c) {
        started = true;
        c.enqueue("a");
        c.enqueue("b");
        c.close();
      },
    });
    assert(started, "start ran");
    assert(!s.locked, "unlocked");
    same(await collect(s), ["a", "b"]);
  }],

  ["pull runs when read", async () => {
    let pulls = 0;
    const s = new ReadableStream({
      pull(c) {
        pulls++;
        c.enqueue(pulls);
        if (pulls === 3) c.close();
      },
    });
    const r = s.getReader();
    assert(s.locked, "locked");
    same((await r.read()).value, 1);
    same((await r.read()).value, 2);
    same((await r.read()).value, 3);
    assert((await r.read()).done, "done");
    r.releaseLock();
    assert(!s.locked, "unlocked");
    eq(pulls, 3);
  }],

  ["highWaterMark prefetches", async () => {
    let pulls = 0;
    const seen = [];
    const s = new ReadableStream({
      pull(c) {
        pulls++;
        seen.push(c.desiredSize);
        c.enqueue("x");
      },
    }, { highWaterMark: 2 });
    for (let i = 0; i < 20 && pulls < 2; i++) await Promise.resolve();
    eq(pulls, 2);
    eq(seen[0], 2);
    const r = s.getReader();
    await r.read();
    r.releaseLock();
  }],

  ["desiredSize follows the queue", async () => {
    let ctrl = null;
    const s = new ReadableStream({
      start(c) {
        ctrl = c;
      },
    }, { highWaterMark: 3 });
    eq(ctrl.desiredSize, 3);
    ctrl.enqueue("a");
    eq(ctrl.desiredSize, 2);
    const r = s.getReader();
    await r.read();
    eq(ctrl.desiredSize, 3);
    ctrl.error(new Error("x"));
    eq(ctrl.desiredSize, null);
    r.releaseLock();
  }],

  ["errors reach pending and later reads", async () => {
    let ctrl = null;
    const s = new ReadableStream({
      start(c) {
        ctrl = c;
      },
    });
    const r = s.getReader();
    const p = r.read();
    ctrl.error(new Error("boom"));
    await throws(() => p, Error, "boom");
    await throws(() => r.read(), Error, "boom");
    await throws(() => r.closed, Error, "boom");
    r.releaseLock();
  }],

  ["a throwing pull errors the stream", async () => {
    const s = new ReadableStream({
      pull() {
        throw new Error("nope");
      },
    });
    const r = s.getReader();
    await throws(() => r.read(), Error, "nope");
    r.releaseLock();
  }],

  ["cancel tells the source and ends reads", async () => {
    let cancelled = null;
    const s = new ReadableStream({
      start(c) {
        c.enqueue(1);
      },
      cancel(r) {
        cancelled = r;
      },
    });
    const r = s.getReader();
    same((await r.read()).value, 1);
    await r.cancel("stop");
    eq(cancelled, "stop");
    assert((await r.read()).done, "done after cancel");
    r.releaseLock();
  }],

  ["cancel on a closed stream resolves", async () => {
    const s = new ReadableStream({
      start(c) {
        c.close();
      },
    });
    await s.cancel("x");
    const r = s.getReader();
    assert((await r.read()).done, "done");
    r.releaseLock();
  }],

  ["getReader refuses locks and BYOB", async () => {
    const s = new ReadableStream({
      start(c) {
        c.enqueue(1);
      },
    });
    const r = s.getReader();
    await throws(() => s.getReader(), TypeError);
    await throws(() => new ReadableStream().getReader({ mode: "byob" }), TypeError, "BYOB");
    await throws(() => s.getReader({ mode: "x" }), TypeError);
    r.releaseLock();
    await throws(() => r.read(), TypeError, "released");
    r.releaseLock();
  }],

  ["releaseLock ends a pending read", async () => {
    const s = new ReadableStream({});
    const r = s.getReader();
    const p = r.read();
    r.releaseLock();
    await throws(() => p, TypeError, "released");
    assert(!s.locked, "unlocked");
  }],
  ["a pull that hands out its chunk later is not repeated", async () => {
    let pulls = 0, ctrl;
    const s = new ReadableStream({ start(c) { ctrl = c; }, pull() { pulls++; } });
    const r = s.getReader(), first = r.read();
    await new Promise((resolve) => setTimeout(resolve, 5));
    eq(pulls, 1);
    ctrl.enqueue("late");
    eq((await first).value, "late");
    ctrl.close();
    assert((await r.read()).done, "closed");
  }],
  ["readers with buffers of their own", async () => {
    let n = 0;
    const s = new ReadableStream({
      type: "bytes",
      pull(c) {
        const view = c.byobRequest?.view;
        if (n++ > 0) { c.close(); c.byobRequest?.respond(0); return; }
        view.set([7, 8]);
        c.byobRequest.respond(2);
      },
    });
    const r = s.getReader({ mode: "byob" });
    same([...(await r.read(new Uint8Array(4))).value], [7, 8]);
    assert((await r.read(new Uint8Array(4))).done, "closed");
    const pair = new IdentityTransformStream(), w = pair.writable.getWriter();
    w.write(new Uint8Array([1, 2, 3]));
    w.close();
    const own = pair.readable.getReader({ mode: "byob" });
    same([...(await own.read(new Uint8Array(2))).value], [1, 2]);
    same([...(await own.read(new Uint8Array(2))).value], [3]);
    assert((await own.read(new Uint8Array(2))).done, "closed");
  }],

  ["writer backpressure and ordering", async () => {
    const seen = [];
    let release = null;
    const w = new WritableStream({
      write(c) {
        seen.push(c);
        return new Promise((res) => {
          release = res;
        });
      },
    });
    const wr = w.getWriter();
    eq(wr.desiredSize, 1);
    const p1 = wr.write("a");
    eq(wr.desiredSize, 0);
    let second = false;
    const p2 = wr.write("b").then(() => {
      second = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    assert(!second, "second waits");
    release();
    await p1;
    assert(!second, "still waiting on b");
    release();
    await p2;
    assert(second, "b through");
    same(seen, ["a", "b"]);
  }],

  ["writes after close and errors reject", async () => {
    const w = new WritableStream({});
    const wr = w.getWriter();
    await wr.close();
    await throws(() => wr.write("x"), TypeError);
    await throws(() => wr.close(), TypeError);
    eq(wr.desiredSize, 0);
    const w2 = new WritableStream({
      write() {
        throw new Error("bad sink");
      },
    });
    const wr2 = w2.getWriter();
    await throws(() => wr2.write("x"), Error, "bad sink");
    await throws(() => wr2.write("y"), Error, "bad sink");
    eq(wr2.desiredSize, null);
  }],

  ["abort rejects queued writes and runs the aborter", async () => {
    let aborted = null;
    let release = null;
    const w = new WritableStream({
      write() {
        return new Promise((res) => {
          release = res;
        });
      },
      abort(r) {
        aborted = r;
      },
    });
    const wr = w.getWriter();
    const p1 = wr.write("a");
    const p2 = wr.write("b");
    await wr.abort("stop");
    eq(aborted, "stop");
    // Abort rejects with the raw reason, not an Error.
    eq(await p1.then(() => "resolved", (e) => e), "stop");
    eq(await p2.then(() => "resolved", (e) => e), "stop");
    eq(await wr.closed.then(() => "resolved", (e) => e), "stop");
  }],

  ["close waits for queued writes", async () => {
    const seen = [];
    const w = new WritableStream({
      write(c) {
        seen.push(c);
      },
    });
    const wr = w.getWriter();
    const p1 = wr.write("a");
    const p2 = wr.write("b");
    const pc = wr.close();
    await pc;
    await p1;
    await p2;
    same(seen, ["a", "b"]);
    await wr.closed;
  }],

  ["transform maps and propagates", async () => {
    const t = new TransformStream({
      transform(c, ctrl) {
        ctrl.enqueue(String(c).toUpperCase());
      },
    });
    const wr = t.writable.getWriter();
    const rd = t.readable.getReader();
    const p = wr.write("a");
    same((await rd.read()).value, "A");
    await p;
    await wr.close();
    assert((await rd.read()).done, "done");
    rd.releaseLock();
    wr.releaseLock();
  }],

  ["transform errors reach both sides", async () => {
    const t = new TransformStream({
      transform() {
        throw new Error("bad map");
      },
    });
    const wr = t.writable.getWriter();
    const rd = t.readable.getReader();
    // Without a reader the transformer has nowhere to put what it makes, and waits.
    const read = rd.read();
    await throws(() => wr.write("a"), Error, "bad map");
    await throws(() => read, Error, "bad map");
    wr.releaseLock();
    rd.releaseLock();
  }],

  ["transform backpressure holds writes", async () => {
    const t = new TransformStream({
      transform(c, ctrl) {
        ctrl.enqueue(c);
      },
    });
    const wr = t.writable.getWriter();
    const rd = t.readable.getReader();
    const p1 = wr.write("a");
    let done1 = false;
    p1.then(() => {
      done1 = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    assert(!done1, "write waits for room");
    same((await rd.read()).value, "a");
    await p1;
    assert(done1, "write through");
    rd.releaseLock();
    wr.releaseLock();
  }],

  ["pipeTo moves chunks and closes", async () => {
    const src = ReadableStream.from([1, 2, 3]);
    const seen = [];
    const dst = new WritableStream({
      write(c) {
        seen.push(c);
      },
    });
    await src.pipeTo(dst);
    same(seen, [1, 2, 3]);
  }],

  ["pipeTo carries errors and honors preventClose", async () => {
    let aborted = null;
    const src = new ReadableStream({
      start(c) {
        c.error(new Error("src down"));
      },
    });
    const dst = new WritableStream({
      abort(r) {
        aborted = r;
      },
    });
    await throws(() => src.pipeTo(dst), Error, "src down");
    assert(aborted instanceof Error && aborted.message === "src down", "dest aborted");
    const src3 = ReadableStream.from([1]);
    const seen3 = [];
    const dst3 = new WritableStream({
      write(c) {
        seen3.push(c);
      },
    });
    await src3.pipeTo(dst3, { preventClose: true });
    same(seen3, [1]);
    const w3 = dst3.getWriter();
    eq(w3.desiredSize, 1);
    w3.releaseLock();
  }],

  ["pipeTo abort signal stops both sides", async () => {
    const ctl = new AbortController();
    let cancelled = null;
    let aborted = null;
    const src = new ReadableStream({
      pull() {
        return new Promise(() => {});
      },
      cancel(r) {
        cancelled = r;
      },
    });
    const dst = new WritableStream({
      abort(r) {
        aborted = r;
      },
    });
    const p = src.pipeTo(dst, { signal: ctl.signal });
    ctl.abort("halt");
    eq(await p.then(() => "resolved", (e) => e), "halt");
    eq(cancelled, "halt");
    eq(aborted, "halt");
  }],

  ["pipeThrough returns the readable side", async () => {
    const upper = new TransformStream({
      transform(c, ctrl) {
        ctrl.enqueue(String(c).toUpperCase());
      },
    });
    same(await collect(ReadableStream.from(["a", "b"]).pipeThrough(upper)), ["A", "B"]);
  }],

  ["tee splits and survives one cancelled branch", async () => {
    const src = ReadableStream.from([1, 2, 3]);
    const [a, b] = src.tee();
    assert(src.locked, "source stays locked");
    const ra = a.getReader();
    await ra.cancel();
    ra.releaseLock();
    same(await collect(b), [1, 2, 3]);
  }],

  ["tee cancels the source only when both branches go", async () => {
    let cancelled = null;
    const src = new ReadableStream({
      pull(c) {
        c.enqueue("x");
      },
      cancel(r) {
        cancelled = r;
      },
    });
    const [a, b] = src.tee();
    // As in Workers this does not wait for the other branch, which the standard says it does.
    await a.cancel("no-a");
    eq(cancelled, null);
    await b.cancel("no-b");
    same(cancelled, ["no-a", "no-b"]);
  }],

  ["tee errors reach both branches", async () => {
    const src = new ReadableStream({
      start(c) {
        c.error(new Error("src down"));
      },
    });
    const [a, b] = src.tee();
    const ra = a.getReader();
    const rb = b.getReader();
    await throws(() => ra.read(), Error, "src down");
    await throws(() => rb.read(), Error, "src down");
    ra.releaseLock();
    rb.releaseLock();
  }],

  ["tee copies bytes and shares other chunks", async () => {
    const both = async (stream) => (await Promise.all(stream.tee().map((branch) => branch.getReader().read()))).map((r) => r.value);
    const [x, y] = await both(ReadableStream.from([{ x: 1 }]));
    assert(x === y, "shared");
    const [p, q] = await both(new Response(new Uint8Array([1, 2])).body);
    p[0] = 9;
    same([...q], [1, 2]);
  }],

  ["async iterator collects and early exit cancels", async () => {
    let cancelled = false;
    const src = new ReadableStream({
      start(c) {
        c.enqueue(1);
        c.enqueue(2);
        c.enqueue(3);
        c.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    const seen = [];
    for await (const x of src) seen.push(x);
    same(seen, [1, 2, 3]);
    let cancelled2 = false;
    const src2 = new ReadableStream({
      pull(c) {
        c.enqueue("x");
      },
      cancel() {
        cancelled2 = true;
      },
    });
    for await (const x of src2) break;
    assert(cancelled2, "cancelled on break");
  }],

  ["values with preventCancel leaves the source alone", async () => {
    let cancelled = false;
    const src = new ReadableStream({
      start(c) {
        c.enqueue(1);
        c.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    const seen = [];
    for await (const x of src.values({ preventCancel: true })) {
      seen.push(x);
      break;
    }
    same(seen, [1]);
    assert(!cancelled, "not cancelled");
  }],

  ["ReadableStream.from iterates and returns", async () => {
    same(await collect(ReadableStream.from([1, 2])), [1, 2]);
    async function* gen() {
      yield "a";
      yield "b";
    }
    same(await collect(ReadableStream.from(gen())), ["a", "b"]);
    let returned = false;
    const it = {
      next: () => ({ value: 1, done: false }),
      return: () => {
        returned = true;
        return {};
      },
    };
    it[Symbol.iterator] = () => it;
    const s = ReadableStream.from(it);
    const r = s.getReader();
    same((await r.read()).value, 1);
    await r.cancel();
    assert(returned, "iterator returned");
    r.releaseLock();
    await throws(() => ReadableStream.from(42), TypeError);
  }],

  ["type bytes is a default stream, BYOB is refused", async () => {
    const got = await collect(new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array([7]));
        c.close();
      },
    }, { highWaterMark: 0 }));
    eq(got.length, 1);
    assert(got[0] instanceof Uint8Array, "bytes");
    await throws(() => new ReadableStream({ type: "x" }), TypeError);
  }],

  ["strategies count and weigh", async () => {
    let ctrl = null;
    const s = new ReadableStream({
      start(c) {
        ctrl = c;
      },
    }, new CountQueuingStrategy({ highWaterMark: 5 }));
    eq(ctrl.desiredSize, 5);
    ctrl.enqueue("abc");
    eq(ctrl.desiredSize, 4);
    const r = s.getReader();
    await r.read();
    r.releaseLock();
    let bctrl = null;
    const bs = new ReadableStream({
      start(c) {
        bctrl = c;
      },
    }, new ByteLengthQueuingStrategy({ highWaterMark: 10 }));
    bctrl.enqueue(new Uint8Array(6));
    eq(bctrl.desiredSize, 4);
    const rb = bs.getReader();
    await rb.read();
    rb.releaseLock();
    await throws(() => new CountQueuingStrategy(), TypeError);
    await throws(() => new ReadableStream({}, new CountQueuingStrategy({ highWaterMark: -1 })), RangeError);
  }],

  ["encoder and decoder streams round-trip split text", async () => {
    const enc = new TextEncoderStream();
    const dec = new TextDecoderStream();
    const piped = enc.readable.pipeTo(dec.writable);
    const wr = enc.writable.getWriter();
    const out = [];
    const reading = (async () => {
      const r = dec.readable.getReader();
      for (;;) {
        const x = await r.read();
        if (x.done) break;
        out.push(x.value);
      }
      r.releaseLock();
    })();
    await wr.write("a");
    await wr.write("€".slice(0, 1));
    await wr.write("€".slice(1) + "b");
    await wr.close();
    await reading;
    await piped;
    eq(out.join(""), "a€b");
    wr.releaseLock();
  }],

  ["decoder keeps partial sequences", async () => {
    const dec = new TextDecoderStream();
    const wr = dec.writable.getWriter();
    const rd = dec.readable.getReader();
    // The first seven bytes hold "héllo" plus the first byte of €; the rest finishes it.
    // (A streaming decode buffers its first bytes for BOM sniffing, so the head is past three.)
    const bytes = new TextEncoder().encode("héllo€");
    const p1 = wr.write(bytes.slice(0, 7));
    same((await rd.read()).value, "héllo");
    await p1;
    const p2 = wr.write(bytes.slice(7));
    same((await rd.read()).value, "€");
    await p2;
    await wr.close();
    assert((await rd.read()).done, "done");
    rd.releaseLock();
    wr.releaseLock();
  }],

  ["what is no bytes ends both sides of a byte pair", async () => {
    for (const pair of [new IdentityTransformStream(), new FixedLengthStream(3), new CompressionStream("gzip")]) {
      const read = pair.readable.getReader().read();
      await throws(() => pair.writable.getWriter().write(5), TypeError, "byte stream");
      await throws(() => read, TypeError, "byte stream");
    }
  }],
  ["fixed length takes exactly its bytes", async () => {
    const f = new FixedLengthStream(4);
    const wr = f.writable.getWriter();
    const rd = f.readable.getReader();
    const p = wr.write(new Uint8Array([1, 2]));
    same([...(await rd.read()).value], [1, 2]);
    await p;
    const p2 = wr.write(new Uint8Array([3, 4]));
    same([...(await rd.read()).value], [3, 4]);
    await p2;
    assert((await rd.read()).done, "closed at length");
    rd.releaseLock();
    wr.releaseLock();
    const over = new FixedLengthStream(1);
    const wo = over.writable.getWriter();
    const ro = over.readable.getReader();
    // An app without a compatibility date has the older streams: the producer hears of it at once.
    await throws(() => wo.write(new Uint8Array([1, 2])), TypeError, "too many bytes");
    await throws(() => ro.read(), TypeError, "too many bytes");
    wo.releaseLock();
    ro.releaseLock();
    const under = new FixedLengthStream(2);
    const wu = under.writable.getWriter();
    const ru = under.readable.getReader();
    const pu = wu.write(new Uint8Array([1]));
    same([...(await ru.read()).value], [1]);
    await pu;
    await throws(() => wu.close(), TypeError, "did not see all expected bytes");
    await throws(() => ru.read(), TypeError, "did not see all expected bytes");
    wu.releaseLock();
    ru.releaseLock();
  }],

  ["compression and decompression streams", async () => {
    const text = "hello streaming compression ".repeat(400);
    for (const format of ["gzip", "deflate", "deflate-raw", "brotli"]) {
      const packed = await new Response(
        new Response(text).body.pipeThrough(new CompressionStream(format)),
      ).bytes();
      assert(packed.byteLength < text.length, format + " shrinks repeated text");
      const back = await new Response(
        new Response(packed).body.pipeThrough(new DecompressionStream(format)),
      ).text();
      eq(back, text);
    }
    await throws(() => new CompressionStream("BROTLI"), TypeError);
    const bytes = new Response(text).body.pipeThrough(new CompressionStream("brotli")).pipeThrough(new DecompressionStream("brotli"));
    const chunks = await Array.fromAsync(bytes, async (chunk) => chunk.byteLength);
    eq(chunks.reduce((sum, size) => sum + size, 0), text.length);
    const truncated = new DecompressionStream("gzip");
    const wr = truncated.writable.getWriter();
    const read = new Response(truncated.readable).arrayBuffer();
    read.then(undefined, () => {});
    await wr.write(new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3]));
    await throws(() => wr.close(), TypeError);
    await throws(() => read, TypeError);

    // Null-prototype cancel/abort reasons must convert without throwing TypeError.
    const csNull = new CompressionStream("gzip");
    const rNull = csNull.readable.getReader();
    const pendingRead = rNull.read();
    await rNull.cancel(Object.create(null));
    assert((await pendingRead).done, "over");
    const dsNull = new DecompressionStream("gzip");
    const wNull = dsNull.writable.getWriter();
    await wNull.abort(Object.create(null));

    // Large zero-run decompression streams across multiple 64 KiB steps and stops on early cancel.
    const big = new Uint8Array(200000);
    const packedBig = await new Response(
      new Response(big).body.pipeThrough(new CompressionStream("gzip")),
    ).bytes();
    const fullBig = await new Response(
      new Response(packedBig).body.pipeThrough(new DecompressionStream("gzip")),
    ).bytes();
    eq(fullBig.byteLength, 200000);
    const partialDs = new DecompressionStream("gzip");
    const pw = partialDs.writable.getWriter();
    const pr = partialDs.readable.getReader();
    const writeBig = pw.write(packedBig);
    const firstPiece = await pr.read();
    assert(!firstPiece.done && firstPiece.value.byteLength <= 65794, "bounded first decompression step");
    await pr.cancel("enough");
    await writeBig;
  }],
];

// IdentityTransformStream and FixedLengthStream exist in the runtime but not in every
// engine, so an oracle only runs the identity check where the name coincides.
if (typeof IdentityTransformStream !== "undefined") checks.push(["identity passes bytes through", async () => {
  const t = new IdentityTransformStream();
  same((await collect(ReadableStream.from([new Uint8Array([1, 2])]).pipeThrough(t))).map((c) => [...c]), [[1, 2]]);
}]);
