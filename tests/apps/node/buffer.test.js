// Checks for `node:buffer`: encodings, allocation, views, search, integers, refusal.
import bufferDefault, { Buffer, isAscii, isUtf8, transcode, kMaxLength, kStringMaxLength, constants, SlowBuffer } from "node:buffer";
import { inspect } from "node:util";
import { assert, eq, same, throwsCode, throws } from "./helpers.js";

export const checks = [
  ["from utf8 and toString", () => {
    const b = Buffer.from("héllo");
    eq(b.length, 6);
    eq(b.toString("hex"), "68c3a96c6c6f");
    eq(b.toString(), "héllo");
    eq(b.toString("utf8", 1, 3), "é");
    same([...b.subarray(0, 1)], [104]);
  }],
  ["every encoding round-trips", () => {
    eq(Buffer.from("6869", "hex").toString(), "hi");
    eq(Buffer.from("aGk=", "base64").toString("hex"), "6869");
    eq(Buffer.from("aGk", "base64url").toString("hex"), "6869");
    eq(Buffer.from([104, 255], "latin1").toString("latin1"), "hÿ");
    eq(Buffer.from("hÿ", "latin1").toString("hex"), "68ff");
    eq(Buffer.from("hi", "ascii").toString("ascii"), "hi");
    eq(Buffer.from("68c3a9", "hex").toString("latin1"), "hÃ©");
    eq(Buffer.from("hi", "utf16le").toString("hex"), "68006900");
    eq(Buffer.from("68006900", "hex").toString("utf16le"), "hi");
    eq(Buffer.from("aGk", "base64").toString("base64"), "aGk=");
  }],
  ["byteLength and isEncoding", () => {
    eq(Buffer.byteLength("héllo"), 6);
    eq(Buffer.byteLength("6869", "hex"), 2);
    eq(Buffer.byteLength("aGk=", "base64"), 2);
    eq(Buffer.byteLength(Buffer.alloc(7)), 7);
    eq(Buffer.byteLength("x", "nope"), 1);
    assert(Buffer.isEncoding("utf8") && Buffer.isEncoding("hex") && Buffer.isEncoding("base64") && Buffer.isEncoding("base64url"));
    assert(Buffer.isEncoding("latin1") && Buffer.isEncoding("binary") && Buffer.isEncoding("ascii") && Buffer.isEncoding("ucs2"));
    assert(Buffer.isEncoding("utf16le") && Buffer.isEncoding("utf-8") && !Buffer.isEncoding("latin-1"));
    assert(!Buffer.isEncoding("nope") && !Buffer.isEncoding("") && !Buffer.isEncoding(3));
  }],
  ["alloc is zeroed and exact", () => {
    const b = Buffer.alloc(4);
    same([...b], [0, 0, 0, 0]);
    same([...Buffer.alloc(3, 7)], [7, 7, 7]);
    eq(Buffer.alloc(4, "ab").toString(), "abab");
    eq(Buffer.allocUnsafe(3).length, 3);
    eq(Buffer.allocUnsafe(0).length, 0);
    eq(Buffer.allocUnsafeSlow(2).length, 2);
  }],
  ["alloc refuses sizes", async () => {
    await throws(() => Buffer.from(5), TypeError);
  }],
  ["concat", () => {
    const out = Buffer.concat([Buffer.from("a"), Buffer.from("bc")]);
    eq(out.toString(), "abc");
    eq(out.length, 3);
    eq(Buffer.concat([Buffer.from("abcd")], 2).toString(), "ab");
    eq(Buffer.concat([]).length, 0);
    assert(Buffer.concat([Buffer.from("x")]) instanceof Buffer);
  }],
  ["concat refuses", async () => {
    await throwsCode(() => Buffer.concat("x"), "ERR_INVALID_ARG_TYPE");
    await throwsCode(() => Buffer.concat([Buffer.from("x"), 5]), "ERR_INVALID_ARG_TYPE");
  }],
  ["compare and equals", () => {
    eq(Buffer.compare(Buffer.from("a"), Buffer.from("b")), -1);
    eq(Buffer.compare(Buffer.from("b"), Buffer.from("a")), 1);
    eq(Buffer.compare(Buffer.from("a"), Buffer.from("a")), 0);
    eq(Buffer.compare(Buffer.from("ab"), Buffer.from("a")), 1);
    assert(Buffer.from("abc").equals(Buffer.from("abc")));
    assert(!Buffer.from("abc").equals(Buffer.from("abd")));
    assert(Buffer.from("a").equals(new Uint8Array([97])));
    eq(Buffer.from("a").compare(Buffer.from("b")), -1);
  }],
  ["slices share memory", () => {
    const b = Buffer.from("hello");
    const s = b.slice(1, 3);
    assert(s instanceof Buffer);
    eq(s.toString(), "el");
    s[0] = 69;
    eq(b.toString(), "hEllo");
    const sub = b.subarray(1, 2);
    assert(sub instanceof Buffer);
    sub[0] = 101;
    eq(b[1], 101);
    const backing = new Uint8Array([104, 105]).buffer;
    const shared = Buffer.from(backing, 0, 2);
    eq(shared.toString(), "hi");
    shared[0] = 65;
    eq(new Uint8Array(backing)[0], 65);
    const copy = Buffer.from(b);
    copy[0] = 122;
    assert(b[0] !== 122);
  }],
  ["fill", () => {
    same([...Buffer.alloc(4).fill(7)], [7, 7, 7, 7]);
    eq(Buffer.alloc(5).fill("ab").toString(), "ababa");
    eq(Buffer.alloc(4).fill("ab", 1, 3).toString("hex"), "00616200");
    same([...Buffer.alloc(4, 1).fill(Buffer.from([2, 3])).values()], [2, 3, 2, 3]);
    same([...Buffer.alloc(2).fill("")], [0, 0]);
  }],
  ["indexOf", () => {
    const b = Buffer.from("a,b,a");
    eq(b.indexOf(","), 1);
    eq(b.indexOf(",", 2), 3);
    eq(b.indexOf(44), 1);
    eq(b.lastIndexOf(","), 3);
    eq(b.indexOf("z"), -1);
    assert(b.includes(","));
    assert(!b.includes("z"));
    eq(b.indexOf(",", -1), -1);
    eq(Buffer.from("a,b", "utf16le").indexOf(",", "utf16le"), 2);
    eq(Buffer.from("a,b", "utf16le").indexOf(",", 0, "utf16le"), 2);
  }],
  ["read and write widths", () => {
    const b = Buffer.alloc(16);
    b.writeUInt8(250);
    b.writeUInt16LE(0xabcd, 1);
    b.writeUInt16BE(0x1234, 3);
    b.writeUInt32LE(0xdeadbeef, 5);
    b.writeUInt32BE(0x01020304, 9);
    b.writeInt8(-5, 13);
    b.writeInt16LE(-300, 14);
    eq(b.readUInt8(), 250);
    eq(b.readUInt16LE(1), 0xabcd);
    eq(b.readUInt16BE(3), 0x1234);
    eq(b.readUInt32LE(5), 0xdeadbeef);
    eq(b.readUInt32BE(9), 0x01020304);
    eq(b.readInt8(13), -5);
    eq(b.readInt16LE(14), -300);
    eq(b.readUIntBE(1, 3), 0xcdab12);
    eq(b.readIntLE(13, 2), -11013);
    const f = Buffer.alloc(8);
    f.writeFloatLE(1.5, 0);
    f.writeDoubleBE(-2.25, 0);
    eq(f.readDoubleBE(0), -2.25);
    eq(b.writeUInt8(1, 15), 16);
    eq(b.write("hey", 0, 2), 2);
  }],
  ["read and write refuse", async () => {
    await throwsCode(() => Buffer.alloc(2).readUInt16BE(1), "ERR_OUT_OF_RANGE");
    await throwsCode(() => Buffer.alloc(2).writeUInt32LE(1, 0), "ERR_BUFFER_OUT_OF_BOUNDS");
    await throwsCode(() => Buffer.alloc(4).readUIntBE(0, 7), "ERR_OUT_OF_RANGE");
  }],
  ["write forms", () => {
    const b = Buffer.alloc(4);
    eq(b.write("abcd"), 4);
    eq(b.write("ef", "hex"), 1);
    same([...b.subarray(0, 2)], [0xef, 98]);
    eq(Buffer.alloc(2).write("hello"), 2);
  }],
  ["transcode converts", () => {
    same([...transcode(Buffer.from("hi"), "utf8", "utf16le")], [104, 0, 105, 0]);
    same([...transcode(Buffer.from([0x68, 0x00]), "utf16le", "utf8")], [104]);
    same([...transcode(Buffer.from([0x80]), "latin1", "utf8")], [194, 128]);
    same([...transcode(Buffer.from([0xff]), "ascii", "utf8")], [239, 191, 189]);
    same([...transcode(Buffer.from([0xc3, 0xa9]), "utf8", "latin1")], [233]);
    same([...transcode(Buffer.from([0xc3]), "utf8", "latin1")], [63]);
    same([...transcode(Buffer.from([0xff, 0xfe, 0x68, 0x00]), "utf16le", "utf8")], [239, 187, 191, 104]);
  }],
  ["toJSON and inspect", async () => {
    same(Buffer.from("hi").toJSON(), { type: "Buffer", data: [104, 105] });
    eq(inspect(Buffer.from("hi")), "<Buffer 68 69>");
    eq(inspect(Buffer.alloc(0)), "<Buffer >");
  }],
  ["isBuffer and statics", async () => {
    assert(Buffer.isBuffer(Buffer.alloc(1)));
    assert(!Buffer.isBuffer(new Uint8Array(1)));
    assert(!Buffer.isBuffer("x"));
    eq(kStringMaxLength, 536870888);
    eq(typeof SlowBuffer, "function");
    eq(new SlowBuffer(4).length, 4);
    assert(typeof transcode === "function");
  }],
  ["refusals", async () => {
    await throwsCode(() => transcode(Buffer.from("hi"), "utf8", "hex"), "U_ILLEGAL_ARGUMENT_ERROR");
    await throwsCode(() => transcode(Buffer.alloc(1), "utf16le", "utf8"), "U_INVALID_CHAR_FOUND");
    assert(isAscii(Buffer.from("hi")) && !isAscii(Buffer.from([255])));
    assert(isUtf8(Buffer.from("hé")) && !isUtf8(Buffer.from([255])));
  }],
  ["without new", async () => {
    eq(Buffer("abc").toString(), "abc");
    eq(Buffer(3).length, 3);
    assert(Buffer.from("a").constructor === Buffer);
    assert(Object.keys(Buffer).includes("from"));
  }],
];

export const meta = () => ({
  kMaxLength, poolSize: Buffer.poolSize, inspectMax: bufferDefault.INSPECT_MAX_BYTES,
});
