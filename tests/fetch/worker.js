// Outbound fetch against server.py, with only `localhost` allowed.
const equal = (got, want) => JSON.stringify(got) === JSON.stringify(want) ? "ok" : "got " + JSON.stringify(got);
const failure = async (url, init) => { try { await fetch(url, init); } catch (e) { return e.name + ": " + e.message; } return "no error"; };
const fails = async (why, url, init) => equal(await failure(url, init), "TypeError: fetch failed: " + why);

const COMPRESSED = "H4sIAAAAAAAC/0uqVMhIzEsBACxsj2oHAAAA"; // gzip of "by hand"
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
  async "a body goes out"(server) {
    const text = await (await fetch(server + "/", { method: "POST", body: "h\u00e9llo" })).text();
    return equal([text.startsWith("POST /\n"), text.endsWith("\nh\u00e9llo")], [true, true]);
  },
  async "a stream goes out"(server) {
    const stream = new ReadableStream({ start(c) { for (let i = 0; i < 40; i++) c.enqueue(new Uint8Array(50000)); c.close(); } });
    return equal(await (await fetch(server + "/length", { method: "POST", body: stream })).text(), "2000000");
  },
  "a body over 8 MiB is refused": (server) =>
    fails("the body is larger than 8388608 bytes, or too many are being sent", server + "/length", { method: "POST", body: new Uint8Array(9000000) }),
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
  async "other encodings arrive as they are"(server) {
    const bytes = await (await fetch(server + "/deflate")).bytes();
    return equal([bytes[0], bytes.length > 10], [0x78, true]);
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
