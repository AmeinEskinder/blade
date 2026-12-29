// Regression pins for the Artifacts git protocol engine (js/system/gitproto.ts and the
// framing halves of js/system/artifacts.ts). Real git client's bytes failed here three
// ways: a mid-byte pad check refused every Huffman stream, a repeat count re-read inside
// its loop condition ate the stream, and the v2 fetch, receive-pack report and fetch
// negotiation answers missed their framing (sideband band-1 chunks, trailing flushes,
// the acknowledgments section). A passing live push or clone needs all of them.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";

const root = new URL("../..", import.meta.url).pathname;
const load = async () => {
  const dir = mkdtempSync(join(tmpdir(), "art-proto-"));
  const file = join(dir, "engine.ts");
  writeFileSync(file, readFileSync(join(root, "js/system/gitproto.ts"), "utf8") + "\n"
    + readFileSync(join(root, "js/system/artifacts.ts"), "utf8") + "\n"
    + "globalThis.__art = { _zlibInflate, _pktLines, _pktLine, _pktFlush, _pktDelim, _pktLineRaw,"
    + " _concat, _buildPack, _gitObjectId, _parseReceiveAsk, _parseV2Ask, _resolveDeltas,"
    + " _advertiseV2, _advertiseUpload, _advertiseReceive, _lsRefs, _nakPack, _packfilePack, _artReport };");
  await import(file);
  return globalThis.__art;
};

const fail = (name, want, got) => { console.error(`FAIL ${name}: want ${want}, got ${got}`); process.exitCode = 1; };
const ok = (name, cond, extra = "") => { cond ? console.log(`ok ${name}`) : fail(name, "true", `${false} ${extra}`); };

// The exact 313-byte receive-pack body a real `git push` sent while pushes hung: the
// pack holds one commit, one tree and one blob, and its first stream is dynamic Huffman
// ending mid-byte with code-length repeats (both inflate bugs bit here).
const PUSH_BODY = "MDA3NDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAgZTlmMDFmNGRkZjFlNWY1MGViM2UyY2JjMGU0NWM5N2VmNGJlOTU4ZiByZWZzL2hlYWRzL21haW4AIHJlcG9ydC1zdGF0dXMwMDAwUEFDSwAAAAIAAAADmwd4nH3KQQqAIBAF0L2nmH0Qo2KjENFVRpvIRQXxu3836K0fHjNS1TI128JW1LdsElqaakhR2cJukmOJu1Vx+uK4HwLNWDFiIS8lJ4lJmAb2zK7d59kB+02uXx3uA8G6IkWlAnicMzQwMDMxUchIzcnJ1yupKGE4x2imysy94vZKtu9h0+rnzVk8xc0LAN90Db82eJzLSM3JyecCAAhLAh9IUeq2q9BfVJAtLpUwIgtuVIGiNw==";
// Its first object stream on its own: dynamic Huffman, pad bits after the end code.
const STREAM0 = "eJx9ykEKgCAQBdC9p5h9EKNioxDRVUabyEUF8bt/N+itHx4zUtUyNdvCVtS3bBJammpIUdnCbpJjibtVcfriuB8CzVgxYiEvJSeJSZgG9syu3efZAftNrl8d7gPBuiJF";

const g = await load();
const bytes = (b64) => new Uint8Array(Buffer.from(b64, "base64"));

// zlib streams agree with Node's decoder byte for byte, including the pad-bits tail.
for (const [name, raw] of [["text", "the quick brown fox jumps over the lazy dog. ".repeat(30)], ["repeat", "a".repeat(200) + "b".repeat(200) + "ab".repeat(150)], ["empty", ""], ["zeros", "\0".repeat(500)]]) {
  const ref = Buffer.from(raw);
  const mine = g._zlibInflate(bytes(Buffer.from(deflateSync(ref)).toString("base64")), 0).content;
  ok(`inflate ${name} matches node`, Buffer.from(mine).equals(ref), `len ${mine.length}`);
}
{
  const ref = inflateSync(bytes(STREAM0));
  const mine = g._zlibInflate(bytes(STREAM0), 0);
  ok("inflate real git stream matches node", Buffer.from(mine.content).equals(ref), `len ${mine.content.length}`);
  ok("inflate stops at the Adler trailer", mine.next === bytes(STREAM0).length, `next ${mine.next}`);
}

// The whole captured push body parses: one update command, then a three-object pack.
{
  const body = bytes(PUSH_BODY);
  const ask = g._parseReceiveAsk(body);
  ok("receive-parse one command", ask.commands.length === 1 && ask.commands[0].ref === "refs/heads/main", JSON.stringify(ask.commands));
  ok("receive-parse pack offset", ask.packAt === 120, `packAt ${ask.packAt}`);
  const objs = g._resolveDeltas(body.subarray(ask.packAt), () => null);
  ok("receive-parse three objects", objs.map((o) => `${o.type}:${o.content.length}`).join(",") === "commit:123,tree:37,blob:6", objs.map((o) => o.type).join(","));
  ok("receive-parse commit id", objs[0].sha === "e9f01f4ddf1e5f50eb3e2cbc0e45c97ef4be958f", objs[0].sha);
}

// A delete-only push has commands and no pack: the pack starts where the body ends.
{
  const line = `0000000000000000000000000000000000000000 0000000000000000000000000000000000000000 refs/heads/old\0report-status\n`;
  const pkt = (s) => (s.length + 4).toString(16).padStart(4, "0") + s;
  const body = new TextEncoder().encode(pkt(line) + "0000");
  const ask = g._parseReceiveAsk(body);
  ok("delete-parse no pack", ask.commands.length === 1 && ask.commands[0].new === "0000000000000000000000000000000000000000" && ask.packAt === body.length, `packAt ${ask.packAt}/${body.length}`);
}

// The report-status answer is one `unpack ok`, one line per ref, then the flush that
// unhangs the push: git holds the connection open waiting for more lines without it.
{
  const out = g._artReport(true, [{ ref: "refs/heads/main" }], [{ ref: "refs/heads/old", reason: "deletion is not allowed" }]);
  const text = Buffer.from(out).toString("latin1");
  ok("report unpack first", text.startsWith("000eunpack ok\n"), text.slice(0, 20));
  ok("report ends with flush", text.endsWith("0000"), text.slice(-20));
  const lines = text.slice(0, -4).match(/[0-9a-f]{4}[^\n]*\n/g) ?? [];
  ok("report three lines", lines.length === 3, `${lines.length}`);
}

// The v2 fetch packfile section is sideband-wrapped like git-http-backend answers:
// `packfile`, band-1 chunks, flush. Raw PACK bytes made git fail the parse.
{
  const blob = new TextEncoder().encode("hello\n");
  const sha = g._gitObjectId("blob", blob);
  const out = g._packfilePack([{ sha, type: "blob", content: blob }]);
  const parts = [];
  let at = 0;
  while (at < out.length) {
    const tag = Buffer.from(out.subarray(at, at + 4)).toString();
    if (tag === "0000" || tag === "0001") { parts.push(new Uint8Array(0)); at += 4; continue; }
    const n = parseInt(tag, 16);
    parts.push(out.subarray(at + 4, at + n));
    at += n;
  }
  ok("packfile header", Buffer.from(parts[0]).toString() === "packfile\n", String(parts[0]));
  ok("packfile ends with flush", parts[parts.length - 1].length === 0, `${parts.length} parts`);
  const banded = Buffer.concat(parts.slice(1, -1).map((p) => Buffer.from(p)));
  ok("packfile band-1 chunks", parts.slice(1, -1).every((p) => p[0] === 1), "band byte");
  const raw = Buffer.concat(parts.slice(1, -1).map((p) => Buffer.from(p.subarray(1))));
  ok("packfile carries a PACK", raw.subarray(0, 4).toString() === "PACK", raw.subarray(0, 4).toString());
  ok("packfile pack parses", g._resolveDeltas(raw, () => null)[0].sha === sha, "sha");
}

// NAK-then-pack (v0) and the advertisements terminate the way git reads them.
{
  const blob = new TextEncoder().encode("x");
  const sha = g._gitObjectId("blob", blob);
  const nak = Buffer.from(g._nakPack([{ sha, type: "blob", content: blob }]));
  ok("nak first", nak.subarray(0, 8).toString() === "0008NAK\n", nak.subarray(0, 8).toString());
  ok("nak then pack", nak.subarray(8, 12).toString() === "PACK", nak.subarray(8, 12).toString());
  const ad = Buffer.from(g._advertiseUpload([{ sha, name: "refs/heads/main" }], "refs/heads/main")).toString();
  ok("upload ad symref", ad.includes("symref=HEAD:refs/heads/main"), ad.slice(0, 80));
  ok("upload ad flush", ad.endsWith("0000"), ad.slice(-8));
  const recv = Buffer.from(g._advertiseReceive([{ sha, name: "refs/heads/main", peeled: null }], "refs/heads/main")).toString();
  ok("receive ad report-status", recv.includes("report-status"), recv.slice(0, 120));
  ok("receive ad flush", recv.endsWith("0000"), recv.slice(-8));
  const v2 = Buffer.from(g._advertiseV2()).toString();
  ok("v2 ad version", v2.includes("version 2\n") && v2.endsWith("0000"), v2.slice(0, 40));
  const ls = Buffer.from(g._lsRefs([{ sha, name: "refs/heads/main", peeled: null }], "refs/heads/main", { symrefs: true, peel: false, prefixes: [], unborn: false })).toString();
  ok("ls-refs HEAD symref", ls.includes("HEAD symref-target:refs/heads/main"), ls.slice(0, 90));
  const unborn = Buffer.from(g._lsRefs([], "refs/heads/main", { symrefs: false, peel: false, prefixes: [], unborn: true })).toString();
  ok("ls-refs unborn", unborn.includes("unborn HEAD"), unborn);
}

// v2 sections split on the delim: the fetch/negotiation parse reads both halves.
{
  const enc = new TextEncoder();
  const body = g._concat([enc.encode("0011command=fetch"), enc.encode("0001"), enc.encode("0008done"), enc.encode("0000")]);
  const ask = g._parseV2Ask(body);
  ok("v2 sections", ask.command === "fetch" && ask.args.join(",") === "done", JSON.stringify(ask));
}
if (process.exitCode) console.error("artifacts-proto: FAILURES"); else console.log("artifacts-proto: all pinned");
