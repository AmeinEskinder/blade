// Checks for `node:string_decoder`.
import { StringDecoder } from "node:string_decoder";
import { Buffer } from "node:buffer";
import { assert, eq, same, throws } from "./helpers.js";

export const checks = [
  ["decoder utf8 splits", () => {
    const d = new StringDecoder("utf8");
    eq(d.write(Buffer.from([0xe2, 0x82])), "");
    eq(d.write(Buffer.from([0xac])), "€");
    eq(d.end(), "");
    eq([d.lastNeed, d.lastTotal].join(","), "0,0");
  }],
  ["decoder end flushes", () => {
    const d = new StringDecoder("utf8");
    d.write(Buffer.from([0xe2]));
    eq(d.end(), "�");
    const e = new StringDecoder("utf8");
    e.write(Buffer.from([0xff]));
    eq(e.end(), "");
  }],
  ["decoder latin1 and hex", () => {
    eq(new StringDecoder("latin1").write(Buffer.from([104, 255])), "hÿ");
    eq(new StringDecoder("ascii").write(Buffer.from([104, 255])), "h\x7f");
    eq(new StringDecoder("hex").write(Buffer.from([104, 105])), "6869");
    eq(new StringDecoder("utf16le").write(Buffer.from([104, 0, 105])), "h");
    const u = new StringDecoder("utf16le");
    eq(u.write(Buffer.from([105])), "");
    eq(u.write(Buffer.from([0])), "i");
    eq(u.end(), "");
  }],
  ["decoder base64", () => {
    const d = new StringDecoder("base64");
    eq(d.write(Buffer.from("aGk")), "YUdr");
    eq(d.end(), "");
  }],
  ["decoder state", () => {
    const d = new StringDecoder("utf8");
    d.write(Buffer.from([0xe2]));
    eq([d.lastNeed, d.lastTotal].join(","), "2,3");
    assert(d.lastChar instanceof Buffer);
  }],
  ["decoder refuses", async () => {
    await throws(() => new StringDecoder("nope"), TypeError);
  }],
];

export const meta = () => ({});
