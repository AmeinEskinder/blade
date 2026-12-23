// Blob, File, FormData, and bodies made of them.
const utf8 = (text) => new TextEncoder().encode(text);
const equal = (got, want) => JSON.stringify(got) === JSON.stringify(want) ? "ok" : "got " + JSON.stringify(got);
const refused = async (run) => { try { await run(); } catch (e) { return e instanceof TypeError; } return false; };
const multipart = (body) => new Response(body, { headers: { "content-type": 'multipart/form-data; boundary="b"' } }).formData();

const checks = {
  async "a Blob joins its parts"() {
    const blob = new Blob(["hé", utf8("xabx").subarray(1, 3), utf8("!").buffer, new Blob(["."]), 5], { type: "Text/Plain" });
    const read = [await blob.text(), new TextDecoder().decode(await blob.arrayBuffer()), await new Response(blob.stream()).text()];
    return equal([blob.size, blob.type, read, new Blob().size], [8, "text/plain", ["héab!.5", "héab!.5", "héab!.5"], 0]);
  },
  async "slices"() {
    const blob = new Blob(["0123456789"], { type: "a/b" });
    const texts = await Promise.all([blob.slice(2, 4), blob.slice(-2), blob.slice(8, 100), blob.slice(5, 2), blob.slice()].map((b) => b.text()));
    return equal([texts, blob.slice(1).type, blob.slice(0, 1, "c/d").type], [["23", "89", "89", "", "0123456789"], "", "c/d"]);
  },
  async "a Blob cannot be changed"() {
    const source = utf8("abc");
    const blob = new Blob([source]);
    source[0] = 0;
    (await blob.bytes())[1] = 0;
    return equal(await blob.text(), "abc");
  },
  async "FormData"() {
    const form = new FormData();
    form.append("a", 1);
    form.append("b", "2");
    form.append("a", "3");
    form.set("a", "4");
    form.append("file", new File(["x"], "x.txt"), "y.txt");
    form.set("blob", new Blob(["z"]));
    const each = [];
    form.forEach((value, name) => each.push(name));
    form.delete("b");
    return equal([[...form.keys()], form.getAll("a"), form.get("b"), form.has("file"), form.get("file").name, form.get("blob").name, each],
      [["a", "file", "blob"], ["4"], null, true, "y.txt", "blob", ["a", "b", "file", "blob"]]);
  },
  async "a form there and back"() {
    const binary = Uint8Array.from({ length: 5000 }, (_, i) => i * 7 + (i >> 8));
    binary.set(utf8("\r\n--b\r\n\r\n"), 100);
    const form = new FormData();
    form.append('na"me\r\n', "line 1\r\nline 2\r\n");
    form.append("empty", "");
    form.append("file", new File([binary], 'é".bin', { type: "image/png" }));
    const back = await new Request("https://x/", { method: "POST", body: form }).formData();
    const file = back.get("file");
    return equal([[...back.keys()], back.get('na"me\r\n'), back.get("empty"), file.name, file.type, (await file.bytes()).toHex() === binary.toHex()],
      [['na"me\r\n', "empty", "file"], "line 1\r\nline 2\r\n", "", 'é".bin', "image/png", true]);
  },
  async "forms as others write them"() {
    const form = await multipart("before\r\n--b\r\ncontent-type: text/x\r\nCONTENT-DISPOSITION: form-data; filename=a.txt; name=f\r\n\r\nx\n--b\r\n--b"
      + "\r\nContent-Disposition: form-data; name=\"100%25\"\r\n\r\n\r\n--b--\r\nafter");
    return equal([form.get("f").name, form.get("f").type, await form.get("f").text(), form.get("100%25")], ["a.txt", "text/x", "x\n--b", ""]);
  },
  async "malformed forms"() {
    const part = '--b\r\nContent-Disposition: form-data; name="a"\r\n\r\nx';
    const all = await Promise.all(["", "nothing", part, "--b\r\n\r\n\r\nx\r\n--b--", "--b\r\nContent-Disposition: form-data\r\n\r\nx\r\n--b--"]
      .map((body) => refused(() => multipart(body))));
    all.push(await refused(() => new Response("a=b").formData()), [...(await multipart("--b--")).keys()].length === 0);
    return equal(all, [true, true, true, true, true, true, true]);
  },
  async "urlencoded forms"() {
    const form = await new Response(new URLSearchParams([["a", "1 2"], ["a", "&=é"], ["b", ""]])).formData();
    return equal([...form], [["a", "1 2"], ["a", "&=é"], ["b", ""]]);
  },
  async "blobs as bodies"() {
    const response = new Response(new Blob(["x"], { type: "a/b" }));
    const blob = await response.blob();
    return equal([response.headers.get("content-type"), new Response(new Blob(["x"])).headers.get("content-type"), blob.type, await blob.text()], ["a/b", null, "a/b", "x"]);
  },
  async "forms of 5 MB, again and again"() {
    const form = new FormData();
    form.append("file", new Blob([crypto.getRandomValues(new Uint8Array(50000)), new Uint8Array(5_000_000)]));
    for (let i = 0; i < 6; i++) {
      const back = await new Response(form).formData();
      if (back.get("file").size !== 5_050_000) return "lost some";
    }
    return "ok";
  },
};

export default {
  async fetch(request) {
    if (request.method === "POST") {
      const form = await request.formData();
      return Response.json(await Promise.all([...form].map(async ([name, value]) => [name, value.name ?? null, value.size ?? value])));
    }
    const results = {};
    for (const [name, check] of Object.entries(checks)) {
      try { results[name] = await check(); } catch (e) { results[name] = String(e.stack ?? e); }
    }
    return Response.json(results);
  },
};
