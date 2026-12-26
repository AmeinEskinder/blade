// Checks for `node:zlib`. The bytes that a compression gives are its own affair: what is compared is what comes back,
// and what else a program sees.
import { once } from "node:events";
import { PassThrough, Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import zlibDefault, * as zlib from "node:zlib";
import { assert, throwsCode } from "./helpers.js";

const why = (e) => (e ? [e.code, e.errno, e.message].join(" ") : String(e));
const turn = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const plain = Buffer.from("The quick brown fox jumps over the lazy dog. ".repeat(500));
const formats = [["gzipSync", "gunzipSync", "gzip", "gunzip"], ["deflateSync", "inflateSync", "deflate", "inflate"], ["deflateRawSync", "inflateRawSync", "deflateRaw", "inflateRaw"]];
let seed = 7;
const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
const noise = (n, kinds = 256) => Buffer.from(Array.from({ length: n }, () => random(kinds)));

const traces = {
  async "names and numbers"(log) {
    log.push(Object.keys(zlib.constants).filter((k) => /^Z_|^[A-Z]+$/.test(k) && k !== "Z_MAX_CHUNK").sort().map((k) => k + zlib.constants[k]).join(" "));
    log.push(zlib.constants.BROTLI_PARAM_QUALITY, zlib.constants.BROTLI_OPERATION_FLUSH, zlib.codes.Z_DATA_ERROR, zlib.codes["-5"]);
    log.push(zlibDefault.createGzip === zlib.createGzip, zlib.crc32("hello"), zlib.crc32(Buffer.from("lo"), zlib.crc32("hel")), zlib.crc32(""));
  },
  async "wrong data"(log) {
    const gz = zlib.gzipSync("hello hello hello");
    const zl = zlib.deflateSync("hello hello hello");
    const broken = (b, at) => { const c = Buffer.from(b); c.writeUInt8(c.readUInt8(at < 0 ? c.length + at : at) ^ 0x55, at < 0 ? c.length + at : at); return c; };
    const cases = [
      [zlib.gunzipSync, Buffer.from("not gzip")], [zlib.gunzipSync, gz.subarray(0, -1)], [zlib.gunzipSync, gz.subarray(0, 5)], [zlib.gunzipSync, ""],
      [zlib.gunzipSync, broken(gz, -8)], [zlib.gunzipSync, broken(gz, -1)], [zlib.gunzipSync, broken(gz, 2)], [zlib.gunzipSync, broken(gz, 3)],
      [zlib.inflateSync, broken(zl, 0)], [zlib.inflateSync, broken(zl, -1)], [zlib.inflateSync, zl.subarray(0, 4)], [zlib.inflateSync, gz],
      [zlib.inflateSync, Buffer.from([0x88, 0x1c])], [zlib.inflateSync, Buffer.from([0x79, 0x18])],
      [zlib.inflateRawSync, Buffer.from([7])], [zlib.inflateRawSync, Buffer.from([3, 2])], [zlib.inflateRawSync, Buffer.from([1, 1, 0, 1, 1])],
      [zlib.inflateRawSync, Buffer.from([0xfd, 0xff, 0xff])], [zlib.inflateRawSync, Buffer.from([5, 0, 2, 0, 0, 0])], [zlib.inflateRawSync, Buffer.from([3, 0x1c, 0, 0])],
      [zlib.unzipSync, ""], [zlib.unzipSync, Buffer.from([0x1f])], [zlib.unzipSync, Buffer.from("xx")],
    ];
    for (const [run, data] of cases) try { log.push(run(data).toString()); } catch (e) { log.push(why(e)); }
  },
  async "wrong arguments"(log) {
    for (const run of [
      () => zlib.gzipSync(5), () => zlib.gzipSync(), () => zlib.gzip("a"), () => zlib.createGzip({ level: 99 }), () => zlib.createGzip({ level: "1" }),
      () => zlib.createGzip({ chunkSize: 1 }), () => zlib.createGzip({ windowBits: 3 }), () => zlib.createGunzip({ flush: 77 }), () => zlib.createDeflate({ memLevel: Infinity }),
      () => zlib.createDeflate({ strategy: -1 }), () => zlib.gunzipSync(zlib.gzipSync(plain), { maxOutputLength: 100 }), () => zlib.crc32("a", -1),
    ]) try { run(); log.push("fine"); } catch (e) { log.push(e.code + " " + e.name); }
  },
  async "one after another"(log) {
    const two = Buffer.concat([zlib.gzipSync("one "), zlib.gzipSync("two")]);
    const tail = (b, ...t) => Buffer.concat([b, Buffer.from(t)]);
    log.push(zlib.gunzipSync(two).toString(), zlib.unzipSync(two).toString(), zlib.gunzipSync(tail(two, 0, 0, 0)).toString());
    log.push(zlib.inflateSync(tail(zlib.deflateSync("a"), 1, 2, 3)).toString(), zlib.inflateRawSync(tail(zlib.deflateRawSync("b"), 9)).toString());
    for (const t of [[7], [7, 7], [0x1f, 0x8b]]) try { log.push(zlib.gunzipSync(tail(two, ...t)).toString()); } catch (e) { log.push(why(e)); }
    for (const step of [1, 7, 100]) {
      const g = zlib.createGunzip();
      let text = "";
      g.on("data", (c) => { text += c; });
      for (let i = 0; i < two.length; i += step) g.write(two.subarray(i, i + step));
      g.end();
      await once(g, "end");
      log.push(text, g.bytesWritten === two.length);
    }
  },
  async "cut off"(log) {
    const cut = zlib.gzipSync(plain).subarray(0, 60);
    const some = zlib.gunzipSync(cut, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    log.push(some.length > 0 && plain.subarray(0, some.length).equals(some));
    log.push(zlib.gunzipSync(zlib.gzipSync("all"), { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString());
  },
  async "events"(log) {
    const g = zlib.createGzip();
    for (const event of ["end", "finish", "close", "prefinish"]) g.on(event, () => log.push(event));
    const parts = [];
    g.on("data", (c) => parts.push(c));
    g.write("a", () => log.push("written"));
    g.end("b", () => log.push("ended"));
    await once(g, "close");
    log.push(zlib.gunzipSync(Buffer.concat(parts)).toString(), g.destroyed, g.bytesWritten);
    const u = zlib.createGunzip();
    u.on("error", (e) => log.push(why(e)));
    u.on("close", () => log.push("closed"));
    u.write("this is not gzip data", (e) => log.push("callback " + why(e)));
    u.end();
    await turn(20);
    log.push(u.destroyed);
    const c = zlib.createGzip();
    c.close(() => log.push("close called"));
    await turn(20);
    log.push(c.destroyed);
    c.on("error", (e) => log.push(e.code));
    c.write("late");
    await turn(20);
    const d = zlib.createGzip();
    d.write("a", (e) => log.push("a " + (e ? why(e) : "fine")));
    d.end("b", (e) => log.push("b " + why(e)));
    d.destroy();
    await turn(20);
    try { c.reset(); } catch (e) { log.push("reset throws"); }
  },
  async "flush"(log) {
    const g = zlib.createGzip();
    const u = zlib.createGunzip();
    u.on("data", (c) => log.push(c.toString()));
    g.on("data", (c) => u.write(c));
    g.write("first ");
    await turn(10);
    log.push("before");
    await new Promise((resolve) => g.flush(resolve));
    await turn(10);
    g.write("second ");
    await new Promise((resolve) => g.flush(zlib.constants.Z_SYNC_FLUSH, resolve));
    await turn(10);
    g.end("third");
    await turn(10);
    const f = zlib.createDeflate({ flush: zlib.constants.Z_SYNC_FLUSH });
    f.write("x");
    const [chunk] = await once(f, "data");
    log.push(zlib.inflateSync(chunk, { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString());
    f.params(9, zlib.constants.Z_DEFAULT_STRATEGY, () => log.push("params"));
    await turn(10);
  },
  async "callbacks"(log) {
    const order = await new Promise((resolve) => {
      const seen = [];
      zlib.gzip("x", (e, b) => { seen.push("gzip", e, zlib.gunzipSync(b).toString()); resolve(seen); });
      seen.push("later");
    });
    log.push(order);
    await promisify(zlib.gunzip)("no").catch((e) => log.push(why(e)));
    log.push((await promisify(zlib.unzip)(zlib.deflateSync("unzip"))).toString(), (await promisify(zlib.inflate)(zlib.deflateSync("opts"), {})).toString());
    await promisify(zlib.gunzip)(zlib.gzipSync(plain), { maxOutputLength: 10 }).catch((e) => log.push(e.code));
    const { buffer, engine } = zlib.gzipSync("info", { info: true });
    log.push(zlib.gunzipSync(buffer).toString(), engine instanceof zlib.Gzip, engine.bytesWritten);
  },
  async "classes"(log) {
    log.push(zlib.Gzip() instanceof zlib.Gzip, zlib.createUnzip() instanceof zlib.Unzip, zlib.createGzip().constructor.name, zlib.createGzip() instanceof PassThrough);
    class Mine extends zlib.Gunzip {}
    const m = new Mine();
    m.end(zlib.gzipSync("mine"));
    log.push((await m.toArray()).join(""));
    const strings = zlib.createGunzip();
    strings.setEncoding("utf8");
    strings.end(zlib.gzipSync("żółw"));
    log.push(await strings.toArray());
  },
};

export const checks = [
  ["Zstandard through each interface", async () => {
    const c = zlib.constants;
    assert(c.ZSTD_c_compressionLevel === 100 && c.ZSTD_CLEVEL_DEFAULT === 3 && c.ZSTD_e_end === 2);
    const input = Buffer.from("the same words in different chunks ".repeat(6000));
    const packed = zlib.zstdCompressSync(input);
    assert(packed.length < input.length / 2 && zlib.zstdDecompressSync(packed).equals(input));
    const later = await promisify(zlib.zstdCompress)(input);
    assert((await promisify(zlib.zstdDecompress)(later)).equals(input));
    const chunks = [];
    await pipeline(Readable.from([input.subarray(0, 100000), input.subarray(100000)]),
      zlib.createZstdCompress(), zlib.createZstdDecompress(), new Writable({
        write(chunk, _, done) { chunks.push(chunk); done(); },
      }));
    assert(Buffer.concat(chunks).equals(input));
    await throwsCode(() => zlib.zstdDecompressSync(packed, { maxOutputLength: 1024 }), "ERR_BUFFER_TOO_LARGE");
  }],
  ["level and quality select different parses", () => {
    const data = Buffer.from(Array.from({ length: 450 }, (_, i) => "prefix " + (i % 41) + " bytes " + (i % 37) + " words " + (i % 41)).join("\n"));
    for (const [pack, unpack] of formats) {
      const sizes = [0, 1, 6, 9].map((level) => {
        const compressed = zlib[pack](data, { level });
        assert(zlib[unpack](compressed).equals(data));
        return compressed.length;
      });
      assert(sizes[0] >= data.length && sizes[1] > sizes[3] && sizes[2] <= sizes[1]);
    }
    const sizes = [0, 5, 11].map((quality) => {
      const compressed = zlib.brotliCompressSync(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality } });
      assert(zlib.brotliDecompressSync(compressed).equals(data));
      return compressed.length;
    });
    assert(sizes[0] > sizes[2]);
  }],
  ["Brotli through each interface", async () => {
    const c = zlib.constants;
    assert(c.BROTLI_OPERATION_FINISH === 2 && c.BROTLI_PARAM_QUALITY === 1 && c.BROTLI_MAX_WINDOW_BITS === 24);
    assert(zlib.createBrotliCompress() instanceof zlib.BrotliCompress);
    assert(zlib.createBrotliDecompress() instanceof zlib.BrotliDecompress);
    const packed = zlib.brotliCompressSync(plain, { params: { [c.BROTLI_PARAM_QUALITY]: 5 } });
    assert(packed.length < plain.length / 2);
    assert(zlib.brotliDecompressSync(packed).equals(plain));
    const later = await promisify(zlib.brotliCompress)(plain);
    assert((await promisify(zlib.brotliDecompress)(later)).equals(plain));
    assert(zlib.brotliDecompressSync(zlib.brotliCompressSync("")).length === 0);
    const words = Buffer.from("G1IAACUAEphChIGNsbPctUIS39VUmxqroMKGAQ==", "base64");
    assert(zlib.brotliDecompressSync(words).toString() === "information compression international development transformation dictionary example");
    await throwsCode(() => zlib.brotliDecompressSync(packed, { maxOutputLength: 100 }), "ERR_BUFFER_TOO_LARGE");
    await throwsCode(() => zlib.createBrotliCompress({ params: { 99: 1 } }), "ERR_BROTLI_INVALID_PARAM");
    await throwsCode(() => zlib.createBrotliDecompress({ params: { [c.BROTLI_PARAM_LGWIN]: 12 } }), "ERR_ZLIB_INITIALIZATION_FAILED");
    await throwsCode(() => zlib.createBrotliCompress({ params: { [c.BROTLI_PARAM_QUALITY]: "high" } }), "ERR_INVALID_ARG_TYPE");
    await throwsCode(() => zlib.createBrotliCompress({ finishFlush: c.Z_FINISH }), "ERR_OUT_OF_RANGE");
  }],
  ["Brotli flush leaves the stream open", async () => {
    const stream = zlib.createBrotliCompress();
    const chunks = [];
    stream.on("data", (chunk) => chunks.push(chunk));
    stream.write("before");
    await new Promise((resolve) => stream.flush(resolve));
    assert(chunks.length > 0);
    stream.end("after");
    await once(stream, "end");
    assert(zlib.brotliDecompressSync(Buffer.concat(chunks)).toString() === "beforeafter");
  }],
  ["what goes in comes out", async () => {
    for (const data of ["", "a", "zażółć", plain, noise(1000), noise(70000), noise(50000, 3), Buffer.alloc(300000), new Uint8Array([1, 2, 3]).buffer, new DataView(new ArrayBuffer(5))]) {
      const want = typeof data === "string" ? Buffer.from(data) : ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : Buffer.from(data);
      for (const [pack, unpack, packLater, unpackLater] of formats) {
        assert(zlib[unpack](zlib[pack](data)).equals(want), pack);
        const packed = await promisify(zlib[packLater])(data, { level: 1 });
        assert((await promisify(zlib[unpackLater])(packed)).equals(want), packLater);
        if (pack !== "deflateRawSync") assert(zlib.unzipSync(packed).equals(want), "unzip");
      }
      // A turn has one second.
      await turn(0);
    }
  }],
  ["streams of any size of piece", async () => {
    const data = Buffer.concat([noise(30000, 5), plain, noise(40000)]);
    await turn(0);
    for (const [make, undo] of [["createGzip", "createGunzip"], ["createDeflate", "createUnzip"], ["createDeflateRaw", "createInflateRaw"], ["createBrotliCompress", "createBrotliDecompress"]]) {
      const pieces = [];
      for (let at = 0; at < data.length;) { const n = 1 + random(9000); pieces.push(data.subarray(at, at + n)); at += n; }
      const out = [];
      await pipeline(Readable.from(pieces), zlib[make](), new PassThrough({ highWaterMark: 10 }), zlib[undo]({ highWaterMark: 100 }), new Writable({
        highWaterMark: 50, write(chunk, _encoding, callback) { out.push(chunk); if (out.length % 5) callback(); else setTimeout(callback, 0); },
      }));
      assert(Buffer.concat(out).equals(data), make);
    }
  }],
  ["with the streams of the web", async () => {
    const squeezed = await new Response(Readable.toWeb(Readable.from([plain]).pipe(zlib.createGzip())).pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
    assert(Buffer.from(squeezed).equals(plain));
    const web = await new Response(new Response(plain).body.pipeThrough(new CompressionStream("deflate"))).arrayBuffer();
    assert(zlib.inflateSync(web).equals(plain));
  }],
  ["no codec is left open", async () => {
    for (let i = 0; i < 300; i++) {
      zlib.createDeflate()._processChunk(Buffer.from("x"), zlib.constants.Z_SYNC_FLUSH);
      try { zlib.gunzipSync("not gzip"); } catch {}
      try { zlib.gunzipSync(zlib.gzipSync(plain), { maxOutputLength: 5 }); } catch {}
      zlib.gunzipSync(zlib.gzipSync(plain).subarray(0, 40), { finishFlush: zlib.constants.Z_SYNC_FLUSH });
      const g = zlib.createGunzip();
      g.write(zlib.gzipSync(plain).subarray(0, 40));
      await turn(0);
      g.destroy();
    }
  }],
  ["a bomb stops at its limit", async () => {
    const bomb = zlib.gzipSync(Buffer.alloc(2_000_000));
    await throwsCode(() => zlib.gunzipSync(bomb, { maxOutputLength: 1000 }), "ERR_BUFFER_TOO_LARGE");
    const g = zlib.createGunzip();
    g.end(bomb);
    const [first] = await once(g, "data");
    g.destroy();
    assert(first.length <= 1_000_000);
  }],
];

export const meta = async () => {
  const seen = {};
  for (const [name, run] of Object.entries(traces)) {
    const log = (seen[name] = []);
    try { await run(log); } catch (e) { log.push("THREW " + e.stack); }
  }
  return seen;
};
