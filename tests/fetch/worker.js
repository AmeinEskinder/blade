// Outbound fetch against server.py, with only `localhost` allowed.
const equal = (got, want) => JSON.stringify(got) === JSON.stringify(want) ? "ok" : "got " + JSON.stringify(got);
const failure = async (url, init) => { try { await fetch(url, init); } catch (e) { return e.name + ": " + e.message; } return "no error"; };
const fails = async (why, url, init) => equal(await failure(url, init), "TypeError: fetch failed: " + why);

const COMPRESSED = "H4sIAAAAAAAC/0uqVMhIzEsBACxsj2oHAAAA"; // gzip of "by hand"
const words = "information compression international development transformation dictionary example";
const blocks = (count, expectedLength) => {
  const block = new Uint8Array(65536).fill(97);
  return new ReadableStream({ expectedLength, pull(c) { if (count-- > 0) c.enqueue(block); else c.close(); } });
};
const checks = {
  async "headers go out, but not those of the connection"(server) {
    const lines = (await (await fetch(server + "/x?y=1", { headers: { "x-a": "b", host: "evil", connection: "x-a", "content-length": "9" } })).text()).split("\n");
    const count = (name) => lines.filter((line) => line.startsWith(name + ":")).length;
    return equal([lines[0], lines.includes("x-a: b"), lines.some((l) => l.includes("evil")), count("host"), count("connection"), count("content-length")], ["GET /x?y=1", true, false, 1, 1, 0]);
  },
  async "status, url and repeated headers come back"(server) {
    const r = await fetch(server + "/x");
    return equal([r.status, r.ok, r.url, r.redirected, r.headers.getSetCookie()], [200, true, server + "/x", false, ["a=1", "b=2"]]);
  },
  async "each header byte survives a round trip"(server) {
    const value = "a\x80\xff\xc3\xa9z";
    const results = [];
    for (const body of ["hello", blocks(1)]) {
      const reply = await fetch(server + "/headers", { method: "POST", body, headers: { "x-echo": value } });
      results.push(reply.headers.get("x-echo"), await reply.text());
    }
    return equal(results, [value, value, value, value]);
  },
  async "a body goes out"(server) {
    const text = await (await fetch(server + "/", { method: "POST", body: "h\u00e9llo" })).text();
    return equal([text.startsWith("POST /\n"), text.endsWith("\nh\u00e9llo")], [true, true]);
  },
  async "fetch snapshots a large buffer before the caller can change it"(server) {
    const body = new Uint8Array(2 * 1024 * 1024).fill(97);
    const reply = fetch(server + "/hash", { method: "POST", body });
    body.fill(98);
    return equal(await (await reply).text(), "2097152 2097152 5256ec18f11624025905d057d6befb03d77b243511ac5f77ed5e0221ce6d84b5");
  },
  async "a stream goes out"(server) {
    const stream = new ReadableStream({ start(c) { for (let i = 0; i < 40; i++) c.enqueue(new Uint8Array(50000)); c.close(); } });
    return equal(await (await fetch(server + "/length", { method: "POST", body: stream })).text(), "2000000");
  },
  async "20 MiB goes out in chunks with every byte in place"(server) {
    const reply = await fetch(server + "/hash", { method: "POST", body: blocks(320) });
    return equal(await reply.text(), "chunked 20971520 48b6fb8f1c2fec38d030604889d674722c4af237733c913b698400b59c9294b4");
  },
  async "a known length goes out only once"(server) {
    const reply = await fetch(server + "/hash", { method: "POST", body: blocks(3, 196608), headers: { "content-length": "196608", "transfer-encoding": "chunked" } });
    return equal((await reply.text()).split(" ").slice(0, 2), ["196608", "196608"]);
  },
  async "a header cannot set a stream's length"(server) {
    const reply = await fetch(server + "/hash", { method: "POST", body: blocks(3), headers: { "content-length": "1" } });
    return equal((await reply.text()).split(" ").slice(0, 2), ["chunked", "196608"]);
  },
  async "a rejected upload stops even while waiting for the next byte"(server) {
    const results = [];
    for (const path of ["/reject", "/rewrite"]) {
      let cancelled = false;
      const body = new ReadableStream({ start(c) { c.enqueue(Uint8Array.of(1)); }, cancel() { cancelled = true; } });
      const reply = await fetch(server + path, { method: "POST", body });
      const text = await reply.text();
      results.push(reply.status, cancelled, text.startsWith("GET /x"));
    }
    return equal(results, [413, true, false, 200, true, true]);
  },
  async "a server can refuse the body while its socket is full"(server) {
    const piece = new Uint8Array(65536);
    let count = 0, cancelled = false;
    const body = new ReadableStream({
      pull(c) { if (count++ < 512) c.enqueue(piece); else c.close(); },
      cancel() { cancelled = true; },
    });
    const reply = await fetch(server + "/pause", { method: "POST", body });
    return equal([reply.status, count < 512, cancelled], [413, true, true]);
  },
  async "307 and 308 replay up to 8 MiB"(server) {
    const reply = await fetch(server + "/redirect/307//length", { method: "POST", body: blocks(128) });
    const large = await failure(server + "/redirect/308//length", { method: "POST", body: blocks(129) });
    return equal([await reply.text(), large], ["8388608", "TypeError: fetch failed: cannot replay a streamed body over 8 MiB after a redirect"]);
  },
  async "an early 307 repeats the prefix and finishes on the next connection"(server) {
    const reply = await fetch(server + "/early", { method: "POST", body: blocks(40) });
    return equal(await reply.text(), "chunked 2621440 b19fda75b6c96f0cd6a27a6c371352dbe76e5a5f4ac1a10fb1352df725eb04be");
  },
  async "20 MB comes back whole"(server) {
    let size = 0;
    let wrong = 0;
    for await (const piece of (await fetch(server + "/big")).body) {
      for (let i = 0; i < piece.length; i += 9973) if (piece[i] !== "0123456789abcdef".charCodeAt((size + i) % 16)) wrong++;
      size += piece.length;
    }
    return equal([size, wrong], [20000000, 0]);
  },
  async "a body arrives as it is sent"(server) {
    const times = [];
    for await (const piece of (await fetch(server + "/drip")).body) times.push(performance.now());
    return equal([times.length, times[2] - times[0] > 300], [3, true]);
  },
  async "HEAD has no body"(server) { return equal(await (await fetch(server + "/x", { method: "HEAD" })).text(), ""); },
  async "205 has a null body"(server) {
    const r = await fetch(server + "/reset");
    return equal([r.status, r.body, await r.text()], [205, null, ""]);
  },
  async "gzip is decoded, and its header stays"(server) {
    const r = await fetch(server + "/gzip");
    const broken = await (await fetch(server + "/bad-gzip")).text().catch((e) => e.name);
    return equal([r.headers.get("content-encoding"), await r.text(), broken], ["gzip", "compressed text", "TypeError"]);
  },
  async "br is decoded with its original headers"(server) {
    const reply = await fetch(server + "/br");
    const broken = await (await fetch(server + "/bad-br")).text().catch((e) => e.name);
    return equal([reply.headers.get("content-encoding"), reply.headers.get("content-length"), await reply.text(), broken], ["br", "28", words, "TypeError"]);
  },
  async "fetch advertises its decoders unless given a header"(server) {
    const url = server + "/accept-encoding";
    const one = await fetch(url);
    const two = await fetch(url, { headers: { "Accept-Encoding": "identity" } });
    return equal([await one.text(), await two.text()], ["gzip, deflate, br, zstd", "identity"]);
  },
  async "deflate and concatenated zstd frames are decoded"(server) {
    const plain = await (await fetch(server + "/deflate")).text();
    const reply = await fetch(server + "/zstd");
    const broken = await (await fetch(server + "/bad-zstd")).text().catch((e) => e.name);
    return equal([plain, reply.headers.get("content-encoding"), await reply.text(), broken],
      ["deflated text", "zstd", "hello zstdhello zstd", "TypeError"]);
  },
  async "what expands a thousand times arrives in small pieces"(server) {
    const reader = (await fetch(server + "/bomb")).body.getReader();
    let largest = 0;
    for (let i = 0; i < 100; i++) largest = Math.max(largest, (await reader.read()).value.length);
    await reader.cancel();
    return equal(largest <= 65536, true);
  },
  async "a response that breaks off is an error"(server) {
    const r = await fetch(server + "/broken");
    return equal(await r.text().catch((e) => e.name), "TypeError");
  },
  async "303 turns POST into GET"(server) {
    const r = await fetch(server + "/redirect/303//x", { method: "POST", body: "b" });
    const text = await r.text();
    return equal([r.redirected, r.url, text.startsWith("GET /x\n"), text.includes("content-type")], [true, server + "/x", true, false]);
  },
  async "307 repeats the body"(server) {
    return equal((await (await fetch(server + "/redirect/307//x", { method: "POST", body: "again" })).text()).split("\n").at(-1), "again");
  },
  async "redirect: manual"(server) {
    const r = await fetch(server + "/redirect/302//x", { redirect: "manual" });
    return equal([r.status, r.headers.get("location")], [302, "/x"]);
  },
  "redirect: error": async (server) => equal(await failure(server + "/redirect/302//x", { redirect: "error" }), 'TypeError: Received a redirect response with redirect mode set to "error".'),
  "a loop of redirects ends": (server) => fails("there are more than 20 redirects", server + "/loop"),
  async "abort"(server) {
    const start = performance.now();
    const name = await fetch(server + "/hang", { signal: AbortSignal.timeout(100) }).then(() => "none", (e) => e.name);
    return equal([name, performance.now() - start < 2000], ["TimeoutError", true]);
  },
  async "200 at once"(server) {
    const all = await Promise.all(Array.from({ length: 200 }, async (_, i) => (await (await fetch(server + "/" + i)).text()).split("\n")[0]));
    return equal(new Set(all).size, 200);
  },
  "a refused connection": () => fails("the connection was refused", "http://localhost:1/"),
  // Every way to an address that was not allowed.
  "another host": () => fails("example.com is not allowed; start blade with --allow-fetch example.com", "https://example.com/"),
  "the same address by number": (server) => fails("127.0.0.1 is not allowed; start blade with --allow-fetch 127.0.0.1", server.replace("localhost", "127.0.0.1")),
  "a redirect to it": (server) => fails("127.0.0.1 is not allowed; start blade with --allow-fetch 127.0.0.1", server + "/redirect/302/" + server.replace("localhost", "127.0.0.1")),
  "a name in front of it": () => fails("the URL is invalid", "http://localhost@127.0.0.1/"),
  async "no other scheme"() { return equal((await failure("file:///etc/passwd")).startsWith("TypeError"), true); },
};

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/up") return new Response("up");
    if (pathname === "/proxy-br") return fetch(env.SERVER + "/br");
    if (pathname === "/refilled") {
      // The producer writes every chunk to the same buffer, larger than what may be on its way at once.
      const chunk = new Uint8Array(600_000);
      let made = 0;
      return new Response(new ReadableStream({
        pull(controller) {
          if (made === 4) return controller.close();
          controller.enqueue(chunk.fill(65 + made++));
        },
      }));
    }
    if (pathname === "/alone") return new Response(await failure(env.SERVER));
    if (pathname === "/proxy") return fetch(env.SERVER + "/gzip", request);
    if (pathname === "/again") { const r = await fetch(env.SERVER + "/gzip"); return new Response(r.body, r); }
    if (pathname === "/manual") {
      return new Response(Uint8Array.fromBase64(COMPRESSED), { encodeBody: "manual", headers: { "content-encoding": "gzip" } }).clone();
    }
    const results = {};
    for (const [name, check] of Object.entries(checks)) {
      try { results[name] = await check(env.SERVER); } catch (e) { results[name] = String(e.stack); }
    }
    return Response.json(results);
  },
};
