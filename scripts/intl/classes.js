// Runs on workerd: the classes that the rules of UAX #29 give to characters, by its Unicode properties.
const reAlpha = /\p{Alphabetic}/u;
const reLower = /\p{Lowercase}/u;
const reUpper = /\p{Uppercase}/u;
const reNd = /\p{Nd}/u;
const reMn = /\p{Mn}/u;
const reMc = /\p{Mc}/u;
const reMe = /\p{Me}/u;
const reCf = /\p{Cf}/u;
const reHeb = /\p{Script=Hebrew}/u;
const reKata = /\p{Script=Katakana}/u;
const reSA = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Myanmar}\p{Script=Khmer}\p{Script=Hiragana}\p{Script=Han}]/u;
const reExtPict = /\p{Extended_Pictographic}/u;
const reWs = /\p{White_Space}/u;
const reClose = /[\p{Ps}\p{Pe}\p{Pi}\p{Pf}]/u;
const reSTerm = /\p{Sentence_Terminal}/u;

// Word break classes (must match pkg/intl/segment.blood).
const wbOf = (cp) => {
  if (cp === 0x85 || cp === 0x2028 || cp === 0x2029) return 3; // Newline
  if (cp === 0x200D) return 5; // ZWJ
  if (cp === 0x2019) return 10; // Single_Quote
  if (cp === 0x2018 || cp === 0x2024 || cp === 0xFE52 || cp === 0xFF0E) return 12; // MidNumLet
  if (cp === 0xB7 || cp === 0x0387 || cp === 0x05F4 || cp === 0x2027 || cp === 0xFE13 || cp === 0xFE55 || cp === 0xFF1A) return 13; // MidLetter
  if (cp === 0x037E || cp === 0x0589 || cp === 0x060C || cp === 0x060D || cp === 0x066B || cp === 0x066C || cp === 0x07F8 || cp === 0x2044 || cp === 0xFE10 || cp === 0xFE14 || cp === 0xFE50 || cp === 0xFE54 || cp === 0xFF0C || cp === 0xFF1B) return 14; // MidNum
  if (cp === 0x203F || cp === 0x2040 || cp === 0x2054 || cp === 0xFE33 || cp === 0xFE34 || (cp >= 0xFE4D && cp <= 0xFE4F) || cp === 0xFF3F) return 16; // ExtendNumLet
  if (cp >= 0x1F1E6 && cp <= 0x1F1FF) return 7; // RI
  const c = String.fromCodePoint(cp);
  if (reMn.test(c) || reMc.test(c) || reMe.test(c) || cp === 0x200C || (cp >= 0x1F3FB && cp <= 0x1F3FF)) return 4; // Extend
  if (reCf.test(c)) return 6; // Format
  if (reNd.test(c)) return 15; // Numeric
  if (reHeb.test(c) && reAlpha.test(c)) return 8; // Hebrew_Letter
  if (reKata.test(c)) return 18; // Katakana
  if (reExtPict.test(c)) return 19; // ExtPict
  if (cp === 0xA0 || cp === 0x202F) return 0; // Other (non-breaking space)
  if (reWs.test(c)) return 17; // WSegSpace
  if (reSA.test(c)) return 20; // SA / Han / Hiragana (word-like, breaks per grapheme without dictionary)
  if (reAlpha.test(c)) return 9; // ALetter
  return 0;
};

// Sentence break classes (must match pkg/intl/segment.blood).
const sbOf = (cp) => {
  if (cp === 0x85 || cp === 0x2028 || cp === 0x2029) return 3; // Sep
  if (cp === 0x2024 || cp === 0xFE52 || cp === 0xFF0E) return 9; // ATerm
  if (cp === 0x055D || cp === 0x060C || cp === 0x060D || cp === 0x2013 || cp === 0x2014 || cp === 0xFE50 || cp === 0xFE51 || cp === 0xFE55 || cp === 0xFE58 || cp === 0xFE63 || cp === 0xFF0C || cp === 0xFF0D || cp === 0xFF1A) return 12; // SContinue
  const c = String.fromCodePoint(cp);
  if (reSTerm.test(c)) return 10; // STerm
  if (reClose.test(c)) return 11; // Close
  if (reMn.test(c) || reMc.test(c) || reMe.test(c) || cp === 0x200C || cp === 0x200D) return 13; // Extend
  if (reCf.test(c)) return 14; // Format
  if (reNd.test(c)) return 8; // Numeric
  if (reWs.test(c)) return 4; // Sp
  if (reUpper.test(c)) return 6; // Upper
  if (reLower.test(c)) return 5; // Lower
  if (reAlpha.test(c)) return 7; // OLetter
  return 0;
};

const collect = (fn) => {
  const runs = [];
  let last = 0;
  for (let cp = 0x80; cp <= 0x10FFFF; cp++) {
    if (cp >= 0xD800 && cp <= 0xDFFF) { last = 0; continue; }
    const cls = fn(cp);
    if (cls === 0) { last = 0; continue; }
    if (cls === last && runs.length > 0 && runs[runs.length - 1][1] + 1 === cp) runs[runs.length - 1][1] = cp;
    else runs.push([cp, cp, cls]);
    last = cls;
  }
  return runs;
};

export default {
  async fetch() {
    return Response.json({ wb: collect(wbOf), sb: collect(sbOf) });
  }
};
