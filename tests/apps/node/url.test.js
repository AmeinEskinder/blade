// Checks for `node:url`: file URLs, legacy parsing, WHATWG globals.
import url, { URL, URLSearchParams, domainToASCII, domainToUnicode, fileURLToPath, fileURLToPathBuffer, pathToFileURL, urlToHttpOptions, format, parse, resolve, resolveObject, Url } from "node:url";
const { toPathIfFileURL } = url;
import { Buffer } from "node:buffer";
import { assert, eq, same, throws, throwsCode } from "./helpers.js";

export const checks = [
  ["fileURLToPath", () => {
    eq(fileURLToPath("file:///a/b%20c"), "/a/b c");
    eq(fileURLToPath(new URL("file:///x/")), "/x/");
    eq(fileURLToPath("file:///C:/a"), "/C:/a");
  }],
  ["fileURL errors", async () => {
    await throwsCode(() => fileURLToPath("https://h/p"), "ERR_INVALID_URL_SCHEME");
    // Node, workerd and blade refuse an unparseable string three different ways.
    await throws(() => fileURLToPath("notaurl"), Error, "Invalid URL");
    await throwsCode(() => fileURLToPathBuffer("https://h/p"), "ERR_INVALID_URL_SCHEME");
  }],
  ["pathToFileURL and buffers", () => {
    eq(pathToFileURL("/a/b c").href, "file:///a/b%20c");
    eq(fileURLToPathBuffer("file:///ab").toString("hex"), "2f6162");
    assert(fileURLToPathBuffer("file:///ab") instanceof Buffer);
    // Node 24.23 lacks toPathIfFileURL; workerd and blade have it.
    if (typeof toPathIfFileURL === "function") {
      eq(toPathIfFileURL(new URL("file:///q")), "/q");
      eq(toPathIfFileURL("/plain"), "/plain");
      eq(toPathIfFileURL("https://h/"), "https://h/");
    }
  }],
  ["domains", async () => {
    eq(domainToASCII("münchen.de"), "xn--mnchen-3ya.de");
    eq(domainToASCII("example.com"), "example.com");
    eq(domainToUnicode("xn--mnchen-3ya.de"), "münchen.de");
    await throws(() => domainToASCII(), Error);
  }],
  ["legacy parse", () => {
    const u = parse("http://user:pass@host.com:8080/p/a/t/h?q=1&r=2#hash");
    eq(u.protocol, "http:");
    eq(u.slashes, true);
    eq(u.auth, "user:pass");
    eq(u.host, "host.com:8080");
    eq(u.port, "8080");
    eq(u.hostname, "host.com");
    eq(u.hash, "#hash");
    eq(u.search, "?q=1&r=2");
    eq(u.query, "q=1&r=2");
    eq(u.pathname, "/p/a/t/h");
    eq(u.path, "/p/a/t/h?q=1&r=2");
    eq(u.href, "http://user:pass@host.com:8080/p/a/t/h?q=1&r=2#hash");
    const rel = parse("/relative/path?x=1");
    eq([rel.protocol, rel.host, rel.pathname, rel.query, rel.href], [null, null, "/relative/path", "x=1", "/relative/path?x=1"]);
    const bare = parse("https://host.com");
    eq([bare.pathname, bare.path, bare.href], ["/", "/", "https://host.com/"]);
    same(parse("http://h/p?a=1", true).query, { a: "1" });
  }],
  ["legacy format and resolve", () => {
    eq(format({ protocol: "http:", hostname: "h.com", pathname: "/p", query: { a: "1" } }), "http://h.com/p?a=1");
    eq(resolve("http://a/b/c/d", "../e"), "http://a/b/e");
    eq(resolve("http://a/b/c", "/x"), "http://a/x");
    eq(format(parse("http://u@h.com:1/p?x=1#y")), "http://u@h.com:1/p?x=1#y");
    eq(typeof parse("http://user@h.com:1/p?x=1#y").href, "string");
    eq(resolveObject("http://a/b/c", "../d").href, "http://a/d");
  }],
  ["WHATWG globals", () => {
    const u = new URL("https://h.com:8443/p?q=1#h");
    eq([u.protocol, u.hostname, u.port, u.pathname, u.search, u.hash], ["https:", "h.com", "8443", "/p", "?q=1", "#h"]);
    eq(new URLSearchParams("a=1&a=2").getAll("a"), ["1", "2"]);
    assert(url.URL === URL);
    assert(url.URLSearchParams === URLSearchParams);
    eq(typeof url.Url, "function");
    eq(typeof url.parse, "function");
  }],
  ["urlToHttpOptions", () => {
    const o = urlToHttpOptions(new URL("http://user:pw@h.com:8080/p?q=1#h"));
    eq(o.protocol, "http:");
    eq(o.hostname, "h.com");
    eq(o.port, 8080);
    eq(o.path, "/p?q=1");
    eq(o.auth, "user:pw");
    eq(o.href, "http://user:pw@h.com:8080/p?q=1#h");
  }],
];

export const meta = () => ({});
