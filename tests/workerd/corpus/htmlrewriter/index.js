// Compare the rewritten bytes and the sequence of observable callbacks.
// Keep the original markup in the transcript wherever no edit touches it.
const run = async (rw, input) => rw.transform(new Response(input)).text();
const split = text => {
  const bytes = new TextEncoder().encode(text);
  let i = 0;
  return new ReadableStream({
    pull(c) {
      if (i < bytes.length) c.enqueue(bytes.slice(i, ++i));
      else c.close();
    },
  });
};

const cases = {
  async attributes(log) {
    const rw = new HTMLRewriter().on("div#x.blue", {
      element(e) {
        log(e.tagName, e.namespaceURI, e.removed, [...e.attributes], e.getAttribute("ID"), e.getAttribute("missing"));
        e.tagName = "Article";
        e.setAttribute("Data-X", 'a&"<b>').setAttribute("ID", "next").removeAttribute("disabled");
        log(e.tagName, e.hasAttribute("DISABLED"), [...e.attributes], e.hasAttribute("data-x"));
      },
    }).on("svg path", { element(e) { log(e.namespaceURI); e.setAttribute("fill", "red"); } });
    return run(rw, "<DiV id=x  CLASS='red blue' disabled title = 'a>b'>hi</DIV><svg><path d='M0 0'/></svg>");
  },

  async edits(log) {
    const rw = new HTMLRewriter().on("p", {
      element(e) {
        e.before("<&>\"'").before("<b>", { html: true }).after("</b>", { html: true }).after("!");
        e.prepend("a").prepend("b").append("<&>").append("<i>z</i>", { html: true });
        e.onEndTag(tag => { log(tag.name); tag.name = "aside"; tag.before("1").after("2"); });
      },
    }).on("u", { element(e) { e.removeAndKeepContent(); log(e.removed); } })
      .on("em", { element(e) { e.setInnerContent("<&>"); } })
      .on("i", { element(e) { e.replace("<new/>", { html: true }); log(e.removed); } })
      .on("s", { element(e) { e.remove(); log(e.removed); } })
      .on("b", { element(e) { e.onEndTag(t => t.remove()); } })
      .on("br", { element(e) { e.after("next"); } });
    return run(rw, "<p><u>one</u><em><s>two</s></em><i>x</i><s>gone</s><br/><b>bold</b></p>");
  },

  async selectors(log) {
    const rw = new HTMLRewriter();
    for (const selector of [
      "ul > li.a.b", "main ul li:first-child", "li:nth-child(odd):not(.skip)",
      "li:nth-child(even)", "li:nth-of-type(2n + 1)", "li:first-of-type", "li:nth-child(-n+2)",
      "li:not(.a.skip)", "main > li, #last, li.b", "ul li em", "ul > em", "ul > *",
    ]) {
      rw.on(selector, { element(e) { log(selector, e.getAttribute("id")); } });
    }
    return run(rw, "<main><ul>text<li id=one class='a b'>1</li><!--x--><span id=two></span>" +
      "<li id=three class='skip a'>3<em id=deep>x</em></li><li id=last class=b>4</li></ul></main>");
  },

  async operators(log) {
    const rw = new HTMLRewriter();
    for (const selector of [
      "[title]", "[lang|=en]", "[data-v=ABC i]", "[data-v=abc]", "[title~='red']",
      "[title^=RED i]", "[title$=blue]", "[title*='d bl']", "[title~=re]", "[title|='red']",
    ]) {
      rw.on(selector, { element(e) { log(selector, e.tagName); } });
    }
    return run(rw, "<a title='red blue' lang=en-us data-v=abc></a><b title=red lang=english></b>");
  },

  async document(log) {
    const rw = new HTMLRewriter().onDocument({
      doctype(d) { log(d.name, d.publicId, d.systemId); },
      text(t) { log("doc", t.text, t.lastInTextNode, t.removed); },
      comments(c) { log("doc", c.text, c.removed); c.after("<!>", { html: true }); },
      end(e) { e.append("<&>").append("<footer/>", { html: true }); },
    }).on("p", {
      text(t) {
        log("p", t.text, t.lastInTextNode);
        if (t.text === "x") t.remove();
        else if (t.text) t.before("[").replace(t.text.toUpperCase()).after("]");
      },
      comments(c) { c.text = "changed"; c.before("<"); },
    });
    return run(rw, '<!DOCTYPE HTML PUBLIC "pub" "sys">a<p>hey &amp; é<!--hello-->x</p>z');
  },

  async split(log) {
    const rw = new HTMLRewriter().on("*", {
      element(e) { log(e.tagName, [...e.attributes]); },
      text(t) { log(t.text, t.lastInTextNode); },
      comments(c) { log(c.text); c.replace("🙂"); },
    }).onDocument({ doctype(d) { log(d.name, d.publicId, d.systemId); } });
    return run(rw, split('<!doctype html><p title="🌍>é">α😀<!--a>b-->ü<br/>done</p>'));
  },

  async rawtext(log) {
    const rw = new HTMLRewriter().on("*", { element(e) { log(e.tagName); } })
      .on("i", { element(e) { e.remove(); } });
    return run(rw, split("<script>if(a<b) f('<i>');</ScRiPt><style>a{content:'<i>'}</style>" +
      "<textarea>ok</i> <i>&amp;</textarea><title>x<i></title><i>gone</i>"));
  },

  async async(log) {
    const rw = new HTMLRewriter().on("p", {
      async element(e) {
        log("before");
        await Promise.resolve();
        e.tagName = "section";
        e.onEndTag(async t => { await Promise.resolve(); log(t.name); t.before("!"); });
      },
      async text(t) { await Promise.resolve(); log(t.text); if (t.text) t.replace("<x>"); },
    }).onDocument({ async end(e) { await Promise.resolve(); log("end"); e.append("done"); } });
    return run(rw, "<p>A</p><p>B</p>");
  },

  async errors(log) {
    for (const handler of [
      { element() { throw new RangeError("element failed"); } },
      { async text() { await Promise.resolve(); throw new Error("text failed"); } },
      { element(e) { e.onEndTag(async () => { throw new TypeError("close failed"); }); } },
    ]) {
      try { await run(new HTMLRewriter().on("p", handler), "<p>A</p>"); }
      catch (e) { log(e.name, e.message); }
    }
    try { await run(new HTMLRewriter().onDocument({ async end() { throw new Error("end failed"); } }), "hi"); }
    catch (e) { log(e.name, e.message); }
  },

  invalid(log) {
    for (const selector of ["", "div[", "div,", "div >", "a + b", "a ~ b", "a:last-child", ":has(b)", "p::after", "[attr=1]", ":nth-child(2n+)", ":not(a b)"]) {
      try { new HTMLRewriter().on(selector, {}); log(selector, "accepted"); }
      catch (e) { log(selector, e.name, e.message); }
    }
  },

  async headers(log) {
    for (const type of ["text/html", "text/html; charset=UTF-8", "text/html;charset=iso-8859-1", "application/xml"]) {
      const input = new Response("<p>hi</p>", { status: 201, statusText: "Created here", headers: { "content-type": type, "x-test": "ok" } });
      const output = new HTMLRewriter().transform(input);
      log(output !== input, output.status, output.statusText, [...output.headers], input.bodyUsed, await output.text());
    }
    const empty = new HTMLRewriter().onDocument({ end() { log("unexpected end"); } }).transform(new Response(null, { status: 204 }));
    log(empty.status, empty.body === null);
    for (const charset of ["utf-16", "bogus"]) {
      try { new HTMLRewriter().transform(new Response("abc", { headers: { "content-type": "text/html; charset=" + charset } })); }
      catch (e) { log(charset, e.name, e.message); }
    }
  },
};

export default {
  async fetch(request) {
    const events = [];
    const output = await cases[new URL(request.url).pathname.slice(1)]((...args) => events.push(args));
    return Response.json({ events, output });
  },
};
