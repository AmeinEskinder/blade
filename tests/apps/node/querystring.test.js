// Checks for `node:querystring` and `node:string_decoder`.
import qs, { parse, stringify, escape, unescape, unescapeBuffer, encode, decode } from "node:querystring";
import { StringDecoder } from "node:string_decoder";
import { Buffer } from "node:buffer";
import { assert, eq, same, throws } from "./helpers.js";

export const checks = [
  ["parse", () => {
    same(parse("a=1&a=2&b="), { a: ["1", "2"], b: "" });
    assert(Object.getPrototypeOf(parse("a=1")) === null);
    same(parse("a=1", null, null, { maxKeys: 1 }), { a: "1" });
    same(parse("a+b=c+d"), { "a b": "c d" });
    same(parse(""), {});
    same(parse("a=1=2"), { a: "1=2" });
    same(parse("=x"), { "": "x" });
    same(parse("a", ",", ":"), { a: "" });
    assert(decode === parse && encode === stringify);
  }],
  ["stringify", () => {
    eq(stringify({ a: ["1", "2"], b: "" }), "a=1&a=2&b=");
    eq(stringify({ a: null, b: undefined, c: 1 }), "a=&b=&c=1");
    eq(stringify({ a: "b c" }), "a=b%20c");
    eq(stringify(null), "");
    eq(qs.encode({ x: "y" }), "x=y");
  }],
  ["escape and unescape", () => {
    eq(escape("a b+c&d=e"), "a%20b%2Bc%26d%3De");
    eq(escape("!'()*"), "!'()*");
    eq(unescape("a%20b%2Bc"), "a b+c");
    eq(unescape("a+b"), "a+b");
    same([...unescapeBuffer("a%20b")], [97, 32, 98]);
    same([...unescapeBuffer("a+b")], [97, 43, 98]);
    eq(unescape("a%"), "a%");
  }],
];

export const meta = () => ({});
