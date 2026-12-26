// Check streaming without ever materializing the input or output document.
const encode = text => new TextEncoder().encode(text);
const assert = (condition, message) => { if (!condition) throw new Error(message); };

const checks = {
  async "4 MiB through a bounded pull window"() {
    const payload = "x".repeat(16384);
    const block = encode("<p>" + payload + "</p>");
    const count = 256;
    let produced = 0, completed = 0, size = 0, changed = 0;
    const source = new ReadableStream({
      async pull(c) {
        if (produced === count) return c.close();
        // Fail as soon as the rewriter tries to collect the document. No more
        // than two blocks may be outstanding, including stream prefetch.
        assert(produced - completed < 2, "read ahead at " + produced);
        if (produced % 8 === 0) await scheduler.wait(1);
        produced++;
        c.enqueue(block);
      },
    });
    const output = new HTMLRewriter().on("p", {
      element(e) { changed++; e.tagName = "b"; },
    }).transform(new Response(source));
    const decoder = new TextDecoder();
    let pending = "";
    const expected = "<b>" + payload + "</b>";
    for await (const chunk of output.body) {
      size += chunk.length;
      pending += decoder.decode(chunk);
      while (pending.length >= expected.length) {
        assert(pending.startsWith(expected), "bad block " + completed);
        pending = pending.slice(expected.length);
        completed++;
      }
    }
    assert(completed === count && changed === count && !pending && size === expected.length * count, "short output");
  },

  async "one-byte UTF-8, raw text, quoted tags, comments and doctype"() {
    const html = '<!doctype html><p id="π" x=">">🌍é<!--a>b--><script>1<2;"<p>"</script>' +
      '<style>p{content:"<p>"}</style><textarea><p></textarea><title><p></title></p>';
    const bytes = encode(html);
    let at = 0, seen = 0, text = "", doc = "";
    const source = new ReadableStream({
      pull(c) { if (at === bytes.length) c.close(); else c.enqueue(bytes.slice(at, ++at)); },
    });
    const rw = new HTMLRewriter().on("p", {
      async element(e) {
        await Promise.resolve();
        seen++;
        assert(e.getAttribute("id") === "π" && e.getAttribute("x") === ">", "bad attribute");
        e.tagName = "article";
        e.onEndTag(async t => { await Promise.resolve(); t.before(" & "); });
      },
      text(t) { text += t.text; },
      comments(c) { assert(c.text === "a>b", "bad comment"); c.text = "✓"; },
    }).onDocument({
      doctype(d) { doc = d.name; },
      async end(e) { await Promise.resolve(); e.append("<hr>", { html: true }); },
    });
    const result = await rw.transform(new Response(source)).text();
    const expected = html.replace("<p ", "<article ").replace("a>b", "✓").replace("</p>", " &amp; </article><hr>");
    assert(result === expected && seen === 1 && doc === "html" && text.startsWith("🌍é"), result);
  },

  async "headers are independent and length is unknown"() {
    const input = new Response("abc", { status: 201, statusText: "Here", headers: { "content-length": "3", "content-type": "text/html", x: "y" } });
    const output = new HTMLRewriter().transform(input);
    output.headers.set("x", "z");
    assert(output.status === 201 && output.statusText === "Here" && input.bodyUsed, "response metadata");
    assert(!output.headers.has("content-length") && output.headers.get("content-type") === "text/html", "output headers");
    assert(input.headers.get("content-length") === "3" && input.headers.get("x") === "y", "input headers");
    assert(await output.text() === "abc", "lost body");
  },

  async "a 10 MiB unclosed tag fails early and cancels its source"() {
    const bytes = encode("a".repeat(16384));
    let sent = 0, cancelled = false, failed = false;
    const source = new ReadableStream({
      pull(c) {
        if (sent === 0) c.enqueue(encode('<div attr="'));
        if (sent === 10 * 1024 * 1024) return c.close();
        c.enqueue(bytes);
        sent += bytes.length;
      },
      cancel() { cancelled = true; },
    });
    try { await new HTMLRewriter().transform(new Response(source)).text(); }
    catch (e) { failed = e instanceof TypeError && e.message.includes("limit"); }
    assert(failed && cancelled && sent <= 131072, "did not stop at token limit " + sent);
  },

  async "async handlers pause input and cancellation releases slots"() {
    for (let i = 0; i < 20; i++) {
      let reads = 0, reason;
      const source = new ReadableStream({
        pull(c) { reads++; c.enqueue(encode("<b>")); },
        cancel(why) { reason = why; },
      }, { highWaterMark: 0 });
      const gate = Promise.withResolvers();
      const entered = Promise.withResolvers();
      const reader = new HTMLRewriter().on("b", {
        async element(e) { entered.resolve(); await gate.promise; e.tagName = "strong"; },
      }).transform(new Response(source)).body.getReader();
      const pending = reader.read();
      await entered.promise;
      assert(reads === 1, "read through handler");
      gate.resolve();
      const first = await pending;
      assert(new TextDecoder().decode(first.value) === "<strong>", "lost async edit");
      await reader.cancel("stop");
      assert(reason === "stop" && reads === 1, "read through backpressure");
    }
  },

  async "failed handlers error the reader and release their parser"() {
    for (let i = 0; i < 20; i++) {
      const expected = new Error("failed " + i);
      const rw = new HTMLRewriter().on("b", { async element() { await Promise.resolve(); throw expected; } });
      let failure;
      try { await rw.transform(new Response("<b>")).text(); } catch (e) { failure = e; }
      assert(failure === expected, "wrong error " + failure);
    }
  },

  async "an active parser belongs to one transform and is reusable after cancellation"() {
    const rw = new HTMLRewriter().on("p", { element(e) { e.tagName = "q"; } });
    const readers = [];
    try {
      for (let i = 0; i < 16; i++) {
        const reader = rw.transform(new Response("<p>" + i + "</p>")).body.getReader();
        readers.push(reader);
        const first = await reader.read();
        assert(new TextDecoder().decode(first.value) === "<q>", "wrong first tag");
      }
      let limited = false;
      try { await rw.transform(new Response("<p></p>")).text(); }
      catch (e) { limited = e instanceof TypeError && e.message.includes("limit"); }
      assert(limited, "active parser limit");
    } finally { await Promise.all(readers.map(reader => reader.cancel())); }
    assert(await rw.transform(new Response("<p>new</p>")).text() === "<q>new</q>", "slot did not reopen");
  },

  async "content streams and responses are consumed in edit order"() {
    const rw = new HTMLRewriter().on("a", {
      element(e) {
        e.prepend(new Response("<b>"), { html: true });
        e.append(new Response("</b>").body);
      },
    });
    const html = await rw.transform(new Response("<a>z</a>")).text();
    assert(html === "<a><b>z&lt;/b&gt;</a>", html);
  },
};

export default {
  async fetch(request) {
    if (new URL(request.url).pathname === "/up") return new Response("ok");
    const results = {};
    for (const [name, check] of Object.entries(checks)) {
      try { await check(); results[name] = "ok"; }
      catch (e) { results[name] = String(e.stack ?? e); }
    }
    return Response.json(results);
  },
};
