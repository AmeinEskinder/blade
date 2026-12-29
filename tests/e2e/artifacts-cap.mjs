// The push/import body cap is enforced while streaming: an over-cap chunked
// POST is refused without ever buffering the whole body. A passing test pins
// all three legs the fix stands on.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("../..", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "art-cap-"));
const file = join(dir, "engine.ts");
writeFileSync(file, readFileSync(join(root, "js/system/gitproto.ts"), "utf8") + "\n"
  + readFileSync(join(root, "js/system/artifacts.ts"), "utf8") + "\n"
  + "globalThis.__art = { _artReadCapped };");
await import(file);
const { _artReadCapped } = globalThis.__art;

const fail = (name, want, got) => { console.error(`FAIL ${name}: want ${want}, got ${got}`); process.exitCode = 1; };
const ok = (name, cond, extra = "") => { cond ? console.log(`ok ${name}`) : fail(name, "true", `false ${extra}`); };

const streamOf = (chunks) => new ReadableStream({
  start(c) { for (const chunk of chunks) c.enqueue(chunk); c.close(); },
});
const req = (body) => ({ body });

// An under-cap body reads back whole, across chunks.
{
  const got = await _artReadCapped(req(streamOf([new TextEncoder().encode("ab"), new TextEncoder().encode("c")])), 3);
  ok("under cap reads whole", got !== null && new TextDecoder().decode(got) === "abc");
}

// An exactly-at-cap body is accepted; one byte more is not.
{
  const at = await _artReadCapped(req(streamOf([new Uint8Array(8)])), 8);
  ok("at cap accepted", at !== null && at.length === 8);
  const over = await _artReadCapped(req(streamOf([new Uint8Array(8), new Uint8Array([1])])), 8);
  ok("one over refused", over === null);
}

// An over-cap stream is refused without consuming it whole: the producer
// could go forever, and only the chunks up to the cap are ever pulled.
{
  let pulled = 0;
  const endless = new ReadableStream({
    pull(c) { pulled += 1; c.enqueue(new Uint8Array(1024)); },
  });
  const got = await _artReadCapped(req(endless), 4096);
  ok("over cap refused", got === null);
  ok("stream cancelled early", pulled <= 6, `pulled ${pulled}`);
}

// No body at all reads as empty.
{
  const got = await _artReadCapped(req(null), 8);
  ok("null body empty", got !== null && got.length === 0);
}
if (process.exitCode) console.error("artifacts-cap: FAILURES"); else console.log("artifacts-cap: all capped");
