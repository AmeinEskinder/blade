// Checks for `node:punycode`: IDNA labels, codec and UCS-2 helpers.
import puny, { encode, decode, toASCII, toUnicode, ucs2, version as punyVersion } from "node:punycode";
import { assert, eq, same } from "./helpers.js";

export const checks = [
  ["punycode", () => {
    eq(toASCII("münchen.de"), "xn--mnchen-3ya.de");
    eq(toASCII("example.com"), "example.com");
    eq(toUnicode("xn--mnchen-3ya.de"), "münchen.de");
    eq(toUnicode("example.com"), "example.com");
    eq(encode("münchen"), "mnchen-3ya");
    eq(decode("mnchen-3ya"), "münchen");
    same(ucs2.decode("abc"), [97, 98, 99]);
    eq(ucs2.encode([97, 98, 99]), "abc");
    eq(punyVersion, "2.1.0");
    eq(toASCII("a@bücher.de"), "a@xn--bcher-kva.de");
    assert(puny.encode === encode);
  }]
];

export const meta = () => ({});
