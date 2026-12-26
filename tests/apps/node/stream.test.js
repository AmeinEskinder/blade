// Checks for `node:stream` and its parts. `meta` runs small programs and answers what each of them saw,
// in its order, which has to be the same on all runtimes.
import Stream, * as stream from "node:stream";
import { buffer, json, text } from "node:stream/consumers";
import { finished as finishedPromise, pipeline as pipelinePromise } from "node:stream/promises";
import * as streamWeb from "node:stream/web";
import { inherits, promisify } from "node:util";
import { assert, eq, throwsCode } from "./helpers.js";

const { addAbortSignal, compose, Duplex, duplexPair, finished, PassThrough, pipeline, Readable, Transform, Writable } = stream;

const why = (e) => (e ? (e.code ?? e.name) + ": " + e.message : String(e));
const turn = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const show = (v) => (v instanceof Uint8Array ? "bytes " + Buffer.from(v).toString() : v);
/// Logs every event of `s` under `name`.
const watch = (log, s, name, events = ["data", "end", "finish", "close", "error", "pause", "resume", "drain", "prefinish", "pipe", "unpipe"]) => {
  for (const event of events) s.on(event, (v) => log.push(name + " " + event + (event === "data" ? " " + show(v) : event === "error" ? " " + why(v) : "")));
  return s;
};
const sink = (log, options = {}) => new Writable({
  write(chunk, encoding, callback) {
    log.push("write " + show(chunk) + " " + encoding);
    callback();
  },
  ...options,
});
const upper = (options) => new Transform({ ...options, transform(chunk, _encoding, callback) { callback(null, String(chunk).toUpperCase()); } });

const traces = {
  async "a readable flows"(log) {
    let n = 0;
    const r = new Readable({ read() { log.push("read"); this.push(n < 3 ? "c" + n++ : null); } });
    log.push(r.readableFlowing, r.readable, r.readableHighWaterMark > 0);
    watch(log, r, "r");
    log.push(r.readableFlowing);
    await turn();
    log.push(r.readableEnded, r.destroyed, r.readable, r.closed, r.readableDidRead, r.readableAborted);
  },
  async "a readable is read by hand"(log) {
    const r = new Readable({ read() {}, highWaterMark: 10 });
    r.on("readable", () => {
      let chunk;
      while ((chunk = r.read(4)) !== null) log.push(show(chunk));
      log.push("left " + r.readableLength);
    });
    watch(log, r, "r", ["end", "close"]);
    log.push(r.push("abcdef"), r.push("ghijklmnop"));
    await turn();
    r.push("q");
    r.push(null);
    await turn();
    log.push(r.readableFlowing);
  },
  async "pushing later"(log) {
    const r = new Readable({ read() { log.push("read"); } });
    watch(log, r, "r");
    await turn();
    r.push("a");
    log.push("pushed");
    await turn();
    r.push("b");
    r.push(null);
    log.push("ended");
    await turn();
  },
  async "pause and resume"(log) {
    const r = Readable.from(["a", "b", "c", "d"]);
    watch(log, r, "r");
    r.on("data", (v) => {
      if (v === "b") {
        r.pause();
        log.push(r.isPaused());
        setTimeout(() => r.resume(), 2);
      }
    });
    await turn(20);
  },
  async "unshift"(log) {
    const r = new Readable({ read() {} });
    r.push("world");
    r.unshift("hello ");
    r.push(null);
    log.push(show(r.read(5)), show(r.read()), r.read());
    watch(log, r, "r");
    await turn();
  },
  async "text with setEncoding"(log) {
    const r = new Readable({ read() {} });
    const bytes = Buffer.from("zażółć €");
    r.push(bytes.subarray(0, 3));
    r.setEncoding("utf8");
    r.on("data", (v) => log.push(v));
    for (let i = 3; i < bytes.length; i++) r.push(bytes.subarray(i, i + 1));
    r.push(null);
    await turn();
    log.push(r.readableEncoding);
  },
  async "object mode"(log) {
    const r = new Readable({ objectMode: true, highWaterMark: 2, read() {} });
    log.push(r.push({ a: 1 }), r.push(0), r.push(""), r.readableLength, r.read(), r.read(), r.read(), r.read(), r.readableObjectMode);
  },
  async "wrong pushes"(log) {
    const r = watch(log, new Readable({ read() {} }), "r", ["error", "close"]);
    r.push(5);
    await turn();
    const s = watch(log, new Readable({ read() {} }), "s", ["error", "close"]);
    s.push(null);
    s.push("late");
    await turn();
    const t = watch(log, new Readable(), "t", ["error", "close"]);
    t.read();
    await turn();
    const u = watch(log, new Readable({ read() { throw new Error("in read"); } }), "u", ["error", "close"]);
    u.resume();
    await turn();
  },
  async "a writable"(log) {
    const w = watch(log, sink(log), "w");
    log.push(w.write("a"), w.write(Buffer.from("b")), w.write("6869", "hex"), w.write(new Uint8Array([33])));
    w.write("cb", () => log.push("written"));
    w.end("last", () => log.push("ended"));
    log.push(w.writableEnded, w.writableFinished, w.writable);
    await turn();
    log.push(w.writableEnded, w.writableFinished, w.destroyed, w.closed);
  },
  async "a slow writable"(log) {
    const w = watch(log, sink(log, {
      highWaterMark: 4,
      write(chunk, _encoding, callback) {
        log.push("start " + chunk);
        setTimeout(() => { log.push("stop " + chunk); callback(); }, 1);
      },
      final(callback) { log.push("final"); setTimeout(callback, 1); },
    }), "w");
    log.push(w.write("ab"), w.write("cd"), w.writableLength, w.writableNeedDrain, w.write("ef"));
    w.end();
    await turn(30);
  },
  async "drain"(log) {
    const w = watch(log, sink(log, { highWaterMark: 2, write(_chunk, _encoding, callback) { setTimeout(callback, 1); } }), "w");
    log.push(w.write("abc"), w.writableNeedDrain);
    await turn(10);
    log.push(w.writableNeedDrain, w.write("a"));
    await turn(10);
  },
  async "cork and writev"(log) {
    const w = watch(log, new Writable({
      writev(chunks, callback) {
        log.push(chunks.map((c) => show(c.chunk) + c.encoding).join("|"));
        callback();
      },
    }), "w", ["finish", "close"]);
    w.write("one");
    w.cork();
    w.cork();
    w.write("two");
    w.write("three");
    log.push(w.writableCorked, w.writableLength);
    w.uncork();
    w.uncork();
    w.cork();
    w.write("four");
    w.end("five");
    await turn();
  },
  async "text stays text"(log) {
    const w = sink(log, { decodeStrings: false, defaultEncoding: "latin1" });
    w.write("a");
    w.write("b", "utf8");
    w.setDefaultEncoding("ascii");
    w.write("c");
    const o = sink(log, { objectMode: true });
    o.write(1);
    o.write("x");
  },
  async "write after end"(log) {
    const w = watch(log, sink(log), "w", ["error", "finish", "close"]);
    w.end();
    w.write("x", (e) => log.push("callback " + why(e)));
    await turn();
    w.end((e) => log.push("again " + why(e)));
    await turn();
  },
  async "a write that fails"(log) {
    const w = watch(log, sink(log, { write(_chunk, _encoding, callback) { callback(new Error("no")); } }), "w", ["error", "finish", "close"]);
    w.write("x", (e) => log.push("one " + why(e)));
    w.write("y", (e) => log.push("two " + why(e)));
    w.end((e) => log.push("end " + why(e)));
    await turn();
    log.push(why(w.errored), w.writableAborted);
  },
  async "final that fails"(log) {
    const w = watch(log, sink(log, { final(callback) { callback(new Error("not final")); } }), "w", ["error", "finish", "close"]);
    w.end("x", (e) => log.push("end " + why(e)));
    await turn();
  },
  async "wrong writes"(log) {
    const w = watch(log, sink(log), "w", ["error"]);
    for (const [chunk, encoding] of [[null], [5], [{}], ["a", "no such"]]) {
      try { w.write(chunk, encoding); } catch (e) { log.push(why(e)); }
    }
    await turn();
  },
  async "destroy"(log) {
    const r = watch(log, new Readable({ read() {}, destroy(e, callback) { log.push("destroy " + why(e)); callback(e); } }), "r");
    r.push("never seen");
    log.push(r.destroy(new Error("gone")) === r, r.destroyed, r.push("x"));
    r.destroy(new Error("second"));
    await turn();
    log.push(r.readable, r.closed, why(r.errored));
    const w = watch(log, sink(log, { write() {} }), "w", ["error", "close", "finish"]);
    w.write("a", (e) => log.push("a " + why(e)));
    w.write("b", (e) => log.push("b " + why(e)));
    w.destroy();
    w.write("c", (e) => log.push("c " + why(e)));
    await turn();
  },
  async "construct"(log) {
    const w = watch(log, sink(log, { construct(callback) { log.push("construct"); setTimeout(callback, 2); } }), "w", ["finish", "close"]);
    w.write("a");
    w.end("b");
    await finishedPromise(w);
    const r = watch(log, new Readable({ construct(callback) { setTimeout(() => callback(new Error("not built")), 1); }, read() { log.push("read"); } }), "r");
    await new Promise((resolve) => r.once("close", resolve));
    log.push(r.destroyed);
  },
  async "close without autoDestroy"(log) {
    const r = watch(log, new Readable({ autoDestroy: false, read() { this.push(null); } }), "r");
    const w = watch(log, sink(log, { autoDestroy: false }), "w");
    const q = watch(log, sink(log, { emitClose: false }), "q");
    w.end();
    q.end();
    await turn();
    log.push(r.destroyed, w.destroyed, q.destroyed);
  },
  async "a transform"(log) {
    const t = watch(log, new Transform({
      transform(chunk, encoding, callback) {
        this.push(chunk + "1");
        callback(null, chunk + "2");
      },
      flush(callback) { log.push("flush"); callback(null, "tail"); },
    }), "t");
    t.write("a");
    t.write("b");
    t.end();
    log.push("ended");
    await turn();
  },
  async "a transform that waits"(log) {
    const t = new Transform({ readableHighWaterMark: 2, writableHighWaterMark: 2, transform(chunk, _encoding, callback) { log.push("in " + chunk); callback(null, chunk); } });
    log.push(t.write("aa"), t.write("bb"), t.write("cc"), t.readableLength, t.writableLength);
    await turn();
    watch(log, t, "t");
    t.end();
    await turn();
  },
  async "a transform that fails"(log) {
    const t = watch(log, new Transform({ transform(_chunk, _encoding, callback) { callback(new Error("bad chunk")); } }), "t");
    t.write("a");
    await turn();
    const u = watch(log, new Transform({ transform(_chunk, _encoding, callback) { callback(); }, flush(callback) { callback(new Error("bad flush")); } }), "u");
    u.end("a");
    await turn();
  },
  async "a duplex"(log) {
    const d = watch(log, new Duplex({
      allowHalfOpen: false, read() { this.push("out"); this.push(null); },
      write(chunk, _encoding, callback) { log.push("in " + chunk); callback(); },
    }), "d");
    d.write("a");
    await turn();
    log.push(d.writableEnded, d.destroyed);
    const e = new Duplex({ readable: false, write(_chunk, _encoding, callback) { callback(); } });
    log.push(e.readable, e.writable, e.readableEnded);
    const f = new Duplex({ readableObjectMode: true, writableHighWaterMark: 5 });
    log.push(f.readableObjectMode, f.writableObjectMode, f.writableHighWaterMark, f.readableHighWaterMark);
  },
  async "pipe"(log) {
    const r = watch(log, Readable.from(["a", "b"]), "r", ["end", "close", "pause", "resume"]);
    const w = watch(log, sink(log), "w");
    log.push(r.pipe(w) === w);
    await turn();
  },
  async "pipe to one that is slow"(log) {
    const r = watch(log, Readable.from(["aa", "bb", "cc"]), "r", ["end", "pause", "resume"]);
    const w = watch(log, sink(log, { highWaterMark: 1, write(chunk, _encoding, callback) { log.push("write " + chunk); setTimeout(callback, 1); } }), "w");
    r.pipe(w);
    await turn(30);
  },
  async "pipe to two, unpipe, and not end"(log) {
    const r = new Readable({ read() {} });
    const a = watch(log, sink(log), "a", ["unpipe", "finish"]);
    const b = watch(log, new PassThrough(), "b", ["unpipe", "finish", "data"]);
    r.pipe(a);
    r.pipe(b, { end: false });
    r.push("1");
    await turn();
    r.unpipe(a);
    r.push("2");
    await turn();
    r.push(null);
    await turn();
    log.push(b.writableEnded);
  },
  async "a pipe whose end fails"(log) {
    const r = new Readable({ read() {} });
    const w = sink(log, { write(_chunk, _encoding, callback) { callback(new Error("full")); } });
    w.on("error", (e) => log.push("w " + why(e)));
    r.pipe(w);
    r.push("x");
    await turn();
    log.push(r.destroyed, r.readableFlowing);
  },
  async "finished"(log) {
    const r = Readable.from(["a"]);
    finished(r, (e) => log.push("r " + why(e)));
    r.resume();
    const w = sink(log);
    const stop = finished(w, (e) => log.push("w " + why(e)));
    log.push(typeof stop);
    w.destroy();
    const d = new PassThrough();
    finished(d, { readable: false }, (e) => log.push("d " + why(e)));
    d.end();
    const x = new Readable({ read() {} });
    finished(x, (e) => log.push("x " + why(e)));
    x.destroy(new Error("broken"));
    x.on("error", () => {});
    await turn();
    finished(r, (e) => log.push("late " + why(e)));
    const c = new AbortController();
    finished(new Readable({ read() {} }), { signal: c.signal }, (e) => log.push("s " + why(e)));
    c.abort();
    await turn();
    log.push(await finishedPromise(Readable.from([]).resume()));
    await finishedPromise(new Readable({ read() {} }).destroy()).catch((e) => log.push(why(e)));
  },
  async "pipeline"(log) {
    const result = pipeline(Readable.from(["a", "b"]), upper(), sink(log), (e) => log.push("done " + why(e)));
    log.push(result instanceof Writable);
    await turn();
    pipeline([Readable.from(["c"]), sink(log)], (e) => log.push("list " + why(e)));
    await turn();
    await pipelinePromise(["x", "y"], async function* (source) { for await (const s of source) yield s + s; }, sink(log));
    log.push(await pipelinePromise(Readable.from([1, 2, 3]), async (source) => { let n = 0; for await (const v of source) n += v; return n; }));
    log.push(await promisify(pipeline)(Readable.from(["p"]), sink(log)));
  },
  async "a pipeline that fails"(log) {
    const parts = () => [
      watch(log, new Readable({ read() { this.push("a"); this.push(null); } }), "r", ["close"]),
      watch(log, upper(), "t", ["close"]), watch(log, sink(log), "w", ["close"]),
    ];
    let [r, t, w] = parts();
    r._read = () => r.destroy(new Error("source"));
    pipeline(r, t, w, (e) => log.push("done " + why(e)));
    await turn();
    log.push(r.destroyed, t.destroyed, w.destroyed);
    [r, t, w] = parts();
    t._transform = (_chunk, _encoding, callback) => callback(new Error("middle"));
    pipeline(r, t, w, (e) => log.push("done " + why(e)));
    await turn();
    log.push(r.destroyed, t.destroyed, w.destroyed);
    [r, t, w] = parts();
    w._write = (_chunk, _encoding, callback) => callback(new Error("target"));
    pipeline(r, t, w, (e) => log.push("done " + why(e)));
    await turn();
    log.push(r.destroyed, t.destroyed, w.destroyed);
    [r, t, w] = parts();
    r._read = () => {};
    pipeline(r, t, w, (e) => log.push("done " + why(e)));
    t.destroy();
    await turn();
  },
  async "a pipeline that fails in a function"(log) {
    await pipelinePromise(Readable.from([1, 2]), async function* (source) {
      try { for await (const v of source) { yield v; throw new Error("generator"); } } finally { log.push("cleaned"); }
    }, sink(log, { objectMode: true })).catch((e) => log.push(why(e)));
    await pipelinePromise(async function* () { yield "a"; throw new Error("first"); }, sink(log)).catch((e) => log.push(why(e)));
    await pipelinePromise(Readable.from([1]), async () => { throw new Error("last"); }).catch((e) => log.push(why(e)));
  },
  async "a pipeline that is stopped"(log) {
    const c = new AbortController();
    const r = new Readable({ read() {} });
    const w = sink(log);
    const work = pipelinePromise(r, w, { signal: c.signal }).catch((e) => log.push(why(e), e.name));
    r.push("a");
    await turn();
    c.abort();
    await work;
    log.push(r.destroyed, w.destroyed);
    const o = sink(log);
    await pipelinePromise(Readable.from(["z"]), o, { end: false });
    log.push(o.writableEnded);
    o.end();
    const late = new PassThrough();
    await pipelinePromise(Readable.from(["a"]), late, { signal: AbortSignal.abort() }).catch((e) => log.push(e.name));
    log.push(late.destroyed);
  },
  async "wrong pipelines"(log) {
    for (const args of [[], [() => {}], [Readable.from([]), () => {}], [5, new PassThrough(), () => {}], [Readable.from([]), new PassThrough()]]) {
      try { pipeline(...args); log.push("fine"); } catch (e) { log.push(e.code ?? e.name); }
    }
    await turn();
  },
  async "for await"(log) {
    for await (const chunk of Readable.from(["a", "b"])) log.push(chunk);
    const r = watch(log, Readable.from(["a", "b"]), "r", ["close", "end", "error"]);
    for await (const chunk of r) { log.push(chunk); break; }
    await turn();
    log.push(r.destroyed);
    const s = new Readable({ read() { this.push("x"); this.destroy(new Error("cut")); } });
    try { for await (const chunk of s) log.push(show(chunk)); } catch (e) { log.push(why(e)); }
    const t = new Readable({ read() {} });
    setTimeout(() => t.destroy(), 1);
    try { for await (const _ of t); log.push("over"); } catch (e) { log.push(why(e)); }
    const k = Readable.from(["a", "b", "c"]);
    for await (const chunk of k.iterator({ destroyOnReturn: false })) { log.push(chunk); break; }
    for await (const chunk of k) log.push("rest " + chunk);
  },
  async "Readable.from"(log) {
    log.push(await Readable.from("text").toArray(), await Readable.from([Promise.resolve(1), 2]).toArray());
    log.push(await Readable.from(new Map([["k", "v"]])).toArray());
    const cleaned = (async function* () { try { yield 1; yield 2; } finally { log.push("finally"); } })();
    const r = Readable.from(cleaned);
    r.once("data", (v) => { log.push(v); r.destroy(); });
    await turn();
    const bad = watch(log, Readable.from((function* () { yield 1; throw new Error("iterator"); })()), "bad", ["data", "error", "close"]);
    await turn();
    log.push(bad.destroyed);
    watch(log, Readable.from([1, null, 2]), "null", ["data", "error"]);
    await turn();
    try { Readable.from(5); } catch (e) { log.push(e.code); }
  },
  async "the methods of an array"(log) {
    const r = (n = 5) => Readable.from(Array.from({ length: n }, (_, i) => i + 1));
    log.push(await r().map((x) => x * 2).toArray(), await r().filter((x) => x % 2).toArray(), await r().take(2).toArray(), await r().drop(3).toArray());
    log.push(await r().map(async (x) => { await turn(5 - x); return x; }, { concurrency: 3 }).toArray());
    log.push(await r(2).flatMap((x) => [x, x]).toArray(), await r().reduce((a, b) => a + b), await r().reduce((a, b) => a + b, 10));
    log.push(await r().some((x) => x > 4), await r().every((x) => x < 4), await r().find((x) => x > 2), await r().find((x) => x > 9));
    await r(3).forEach((x) => log.push("each " + x));
    await r().map(() => { throw new Error("mapper"); }).toArray().catch((e) => log.push(why(e)));
    await Readable.from([]).reduce((a, b) => a + b).catch((e) => log.push(e.code));
    const c = new AbortController();
    const waits = r().map((x) => turn(20).then(() => x), { signal: c.signal }).toArray().catch((e) => log.push(e.name));
    c.abort();
    await waits;
  },
  async "compose"(log) {
    const c = compose(async function* (source) { for await (const s of source) yield String(s) + "!"; }, upper());
    c.end("hi");
    log.push((await c.toArray()).join(""));
    const d = compose(upper(), new PassThrough());
    d.write("a");
    d.end("b");
    log.push((await d.toArray()).join(""));
  },
  async "Duplex.from"(log) {
    log.push((await Duplex.from("abc").toArray()).join(""), await Duplex.from(["a", "b"]).toArray(), await Duplex.from(Promise.resolve("later")).toArray());
    const f = Duplex.from(async function* (source) { for await (const s of source) yield "<" + s + ">"; });
    f.end("x");
    log.push((await f.toArray()).join(""));
    const pair = Duplex.from({ readable: Readable.from(["out"]), writable: sink(log) });
    pair.end("in");
    log.push(await pair.toArray());
    const w = Duplex.from(async (source) => { for await (const s of source) log.push("got " + s); });
    w.end("only");
    await finishedPromise(w);
    const same = new PassThrough();
    log.push(Duplex.from(same) === same);
  },
  async "a pair"(log) {
    const [a, b] = duplexPair({ encoding: "utf8" });
    watch(log, a, "a", ["data", "end", "close"]);
    watch(log, b, "b", ["data", "end", "close"]);
    a.write("to b");
    b.write("to a");
    await turn();
    a.end();
    await turn();
    b.end("bye");
    await turn();
  },
  async "addAbortSignal"(log) {
    const c = new AbortController();
    const r = watch(log, addAbortSignal(c.signal, new Readable({ read() {} })), "r", ["error", "close"]);
    c.abort(new Error("reason"));
    await turn();
    log.push(r.errored.cause.message, r.errored.name);
    const kept = new Readable({ signal: new AbortController().signal, read() {} });
    log.push(kept.listenerCount("close") > 0);
    const s = watch(log, sink(log, { signal: AbortSignal.abort() }), "s", ["error", "close"]);
    await turn();
    log.push(s.destroyed);
    for (const args of [[{}, r], [c.signal, {}]]) try { addAbortSignal(...args); } catch (e) { log.push(e.code); }
  },
  async "to and from the web"(log) {
    const web = Readable.toWeb(Readable.from(["a", "b"]));
    log.push(web instanceof ReadableStream);
    for await (const chunk of web) log.push(chunk);
    const bytes = Readable.toWeb(new Readable({ read() { this.push("abc"); this.push(null); } }));
    log.push(await new Response(bytes).text());
    const back = Readable.fromWeb(new Response("from the web").body);
    log.push((await buffer(back)).toString());
    const w = Writable.toWeb(sink(log)).getWriter();
    await w.write("x");
    await w.close();
    const seen = [];
    const node = Writable.fromWeb(new WritableStream({ write(chunk) { seen.push(show(chunk)); }, close() { seen.push("closed"); } }));
    node.write("1");
    node.end("2");
    await finishedPromise(node);
    log.push(seen);
    const d = Duplex.fromWeb(new TransformStream({ transform(chunk, c) { c.enqueue(Buffer.from(chunk).toString().toUpperCase()); } }));
    d.end("through");
    log.push((await d.toArray()).map(String));
    const { readable, writable } = Duplex.toWeb(upper());
    const writer = writable.getWriter();
    writer.write("both");
    writer.close();
    log.push(await new Response(readable).text());
    const failing = Readable.fromWeb(new ReadableStream({ pull(c) { c.error(new Error("web")); } }));
    await failing.toArray().catch((e) => log.push(why(e)));
    let cancelled;
    const c = Readable.fromWeb(new ReadableStream({ cancel(reason) { cancelled = why(reason); } }));
    c.on("error", () => {});
    c.destroy(new Error("enough"));
    await turn();
    log.push(cancelled);
    log.push(await pipelinePromise(new Response("piped").body, new TransformStream(), async (source) => { let s = ""; for await (const v of source) s += Buffer.from(v); return s; }));
  },
  async "consumers"(log) {
    log.push(await text(Readable.from(["a", Buffer.from("b")])), await json(Readable.from(['{"a":', "1}"])), (await buffer(Readable.from([Buffer.from("x")]))).toString());
    log.push(await text(new Response("web").body));
  },
  async "the old way to inherit"(log) {
    function Old(options) {
      if (!(this instanceof Old)) return new Old(options);
      Transform.call(this, options);
      this.count = 0;
    }
    inherits(Old, Transform);
    Old.prototype._transform = function (chunk, _encoding, callback) { this.count++; callback(null, chunk); };
    const o = Old();
    watch(log, o, "o", ["data", "end"]);
    o.end("x");
    await turn();
    log.push(o.count, o instanceof Transform, o instanceof Duplex, o instanceof Readable, o instanceof Writable, o instanceof Stream);
    class New extends Readable { _read() { this.push("new"); this.push(null); } }
    log.push((await new New().toArray()).map(String), new New() instanceof Writable, sink(log) instanceof Readable);
    const plain = new Stream();
    plain.pipe(sink(log, { objectMode: true }));
    plain.emit("data", 1);
    plain.emit("end");
    const wrapped = new Readable({ objectMode: true }).wrap(plain);
    plain.emit("data", 2);
    log.push(wrapped.read());
  },
  async "events that ask for data"(log) {
    const r = Readable.from(["a", "b"]);
    r.once("data", (v) => log.push("once " + v));
    await turn();
    log.push(r.readableFlowing, r.listenerCount("data"));
    const s = new Readable({ read() {} });
    s.push("x");
    s.once("readable", () => log.push("readable " + show(s.read())));
    await turn();
    const t = Readable.from(["a", "b"]);
    const onData = (v) => log.push("t " + v);
    t.on("data", onData);
    t.off("data", onData);
    await turn();
    log.push(t.readableFlowing);
  },
  async "asked about a stream"(log) {
    const r = Readable.from(["a"]);
    log.push(stream.isReadable(r), stream.isDisturbed(r), stream.isErrored(r));
    await r.toArray();
    log.push(stream.isReadable(r), stream.isDisturbed(r), stream.isReadable({}), stream.isErrored(r));
    log.push(stream.getDefaultHighWaterMark(true), stream.isWritable(sink(log)));
    try { stream.setDefaultHighWaterMark(false, -1); } catch (e) { log.push(e.code); }
    try { new Readable({ highWaterMark: -5 }); } catch (e) { log.push(e.code); }
  },
};

export const checks = [
  ["the module is the old Stream", () => {
    assert(Stream === stream.Stream && Stream.Readable === Readable && typeof Stream === "function");
    assert(Stream.promises.pipeline === pipelinePromise && stream.promises.finished === finishedPromise);
    assert(new PassThrough() instanceof Stream);
  }],
  ["the streams of the web", () => { assert(streamWeb.ReadableStream === ReadableStream && streamWeb.TransformStream === TransformStream); }],
  ["much data through many streams", async () => {
    let n = 0;
    const chunk = Buffer.alloc(16384, 7);
    let length = 0;
    await pipelinePromise(
      new Readable({ read() { this.push(n++ < 100 ? chunk : null); } }), new PassThrough(), new PassThrough({ highWaterMark: 1000 }),
      new Writable({ write(c, _encoding, callback) { length += c.length; setTimeout(callback, 0); } }));
    eq(length, 100 * 16384);
  }],
  ["errors carry their codes", async () => {
    await throwsCode(() => new Writable().write("x"), "ERR_METHOD_NOT_IMPLEMENTED");
    await throwsCode(() => finished({}, () => {}), "ERR_INVALID_ARG_TYPE");
    await throwsCode(() => pipelinePromise(Readable.from([])), "ERR_MISSING_ARGS");
    await throwsCode(() => Readable.fromWeb({}), "ERR_INVALID_ARG_TYPE");
  }],
];

export const meta = async () => {
  const seen = {
    exports: Object.keys(stream).filter((k) => k !== "default").sort(),
    readable: Object.getOwnPropertyNames(Readable.prototype).filter((k) => k !== "asIndexedPairs").sort(),
    writable: Object.getOwnPropertyNames(Writable.prototype).sort(),
    duplex: Object.getOwnPropertyNames(Duplex.prototype).sort(),
    listed: [Writable, Duplex].map((s) => { const keys = []; for (const key in s.prototype) if (key.startsWith("_") || key === "end") keys.push(key); return keys.filter((k) => !/^_(events|maxL)/.test(k)).sort(); }),
  };
  await Promise.all(Object.entries(traces).map(async ([name, run]) => {
    const log = (seen[name] = []);
    try { await run(log); } catch (e) { log.push("THREW " + why(e)); }
  }));
  return seen;
};
