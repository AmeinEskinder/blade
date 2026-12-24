// Unicode in regular expressions (\p/\P under u and v, set ops) and strings (normalize, full case, well-formedness).
const syntax = (src, flags) => {
  try { new RegExp(src, flags); return false; } catch (e) { return e.name === "SyntaxError"; }
};

export const checks = {
  "property: general categories": () =>
    /\p{Lu}/u.test("A") && !/\p{Lu}/u.test("a") &&
    /\p{Uppercase_Letter}/u.test("É") && /\p{gc=Symbol}/u.test("$") &&
    /\p{General_Category=Decimal_Number}/u.test("٧") &&
    /\p{L}/u.test("α") && /\p{LC}/u.test("Ω") && /\p{Symbol}/u.test("€") &&
    /\P{Lu}/u.test("a") && !/\P{Lu}/u.test("A") &&
    /[\p{Symbol}\p{Nd}]/u.test("€") && /[\p{Symbol}\p{Nd}]/u.test("9") && !/[\p{Symbol}\p{Nd}]/u.test("a"),

  "property: scripts and script extensions": () =>
    /\p{Script=Greek}/u.test("α") && !/\p{sc=Greek}/u.test("a") &&
    /\p{sc=Latin}/u.test("é") && /\p{sc=Cyrillic}/u.test("Д") &&
    /\p{scx=Greek}/u.test("α") && /\p{Script_Extensions=Han}/u.test("中") &&
    /\p{sc=Unknown}/u.test("\u{E000}") && /\p{sc=Zzzz}/u.test("\u{F0000}"),

  "property: binary properties": () =>
    /\p{Alphabetic}/u.test("é") && /\p{Alpha}/u.test("Ω") &&
    /\p{ASCII}/u.test("a") && !/\p{ASCII}/u.test("é") &&
    /\p{Any}/u.test("😀") && /\p{Assigned}/u.test("A") &&
    /\p{Emoji}/u.test("😀") && /\p{Emoji_Presentation}/u.test("😀") &&
    /\p{Extended_Pictographic}/u.test("❤") &&
    /\p{ID_Start}/u.test("α") && /\p{ID_Continue}/u.test("²") === false &&
    /\p{White_Space}/u.test("\u00A0") && /\p{WSpace}/u.test(" ") && /\p{space}/u.test("\t") &&
    /\p{Changes_When_NFKC_Casefolded}/u.test("ß") && /\p{CWKCF}/u.test("ﬁ"),

  "property: case sensitivity and invalid names": () =>
    syntax("\\p{lu}", "u") && syntax("\\p{symbol}", "u") &&
    syntax("\\p{greek}", "u") && syntax("\\p{GC=Lu}", "u") &&
    syntax("\\p{gc:Lu}", "u") && syntax("\\p{IsGreek}", "u") &&
    syntax("\\p{^Lu}", "u") && syntax("\\p{Age=3.0}", "u") &&
    syntax("\\p{Grapheme_Link}", "u") && syntax("\\p{Other_Alphabetic}", "u") &&
    syntax("\\pL", "u") && syntax("\\p{}", "u") && syntax("\\p{Lu", "u") &&
    syntax("\\p{Basic_Emoji}", "u") && syntax("\\p{Basic_Emoji}", "v"),

  "property: without u or v, \\p is literal p": () =>
    /\p/.test("p") && /[\p]/.test("p") && /\p{Lu}/.test("p{Lu}") && !/\p{Lu}/.test("A") && /\P{Lu}/.test("P{Lu}"),

  "property: i flag differs between u and v": () =>
    /\p{Lu}/iu.test("a") && /\P{Lu}/iu.test("a") && !/[^\p{Lu}]/iu.test("a") && !/[^\P{Lu}]/iu.test("a") &&
    /\p{Lu}/iv.test("a") && !/\P{Lu}/iv.test("a") && !/[^\p{Lu}]/iv.test("a") && /[^\P{Lu}]/iv.test("a") &&
    /\p{ASCII}/iv.test("\u017F") && !/[^\p{ASCII}]/iv.test("\u017F"),

  "property: v mode set operations and surrogates": () =>
    /[\p{Lu}--\p{ASCII}]/v.test("É") && !/[\p{Lu}--\p{ASCII}]/v.test("A") &&
    /[\p{Letter}&&\p{sc=Greek}]/v.test("α") && !/[\p{Letter}&&\p{sc=Greek}]/v.test("a") &&
    /[[\p{Lu}]\p{Nd}]/v.test("A") && /[[\p{Lu}]\p{Nd}]/v.test("5") && !/[[\p{Lu}]\p{Nd}]/v.test("a") &&
    /[\p{Lu}--a]/iv.test("B") && !/[\p{Lu}--a]/iv.test("A") && !/[\p{Lu}--a]/iv.test("a") &&
    !/\p{Cs}/u.test("a") && /\P{Cs}/u.test("a") && !/[\p{Cs}--a]/v.test("a"),

  "normalize: NFC, NFD, NFKC, NFKD": () => {
    let badForm = false;
    try { "a".normalize("BAD"); } catch (e) { badForm = e.name === "RangeError"; }
    return "é".normalize("NFD") === "e\u0301" &&
      "e\u0301".normalize() === "é" &&
      "e\u0301".normalize("NFC") === "é" &&
      "\u212B".normalize("NFC") === "Å" &&
      "ﬁ".normalize("NFKC") === "fi" &&
      "\uFDFA".normalize("NFKD").length === 18 &&
      "\u1100\u1161\u11A8".normalize("NFC") === "각" &&
      "각".normalize("NFD") === "\u1100\u1161\u11A8" &&
      "a\u0315\u0300\u05AE\u0323b".normalize("NFD") === "a\u0323\u05AE\u0300\u0315b" &&
      "\uD800".normalize("NFC") === "\uD800" &&
      badForm;
  },

  "well-formed strings": () =>
    "é😀".isWellFormed() && !"\uD800".isWellFormed() &&
    !"\uDC00\uD800".isWellFormed() &&
    "a\uD800b".toWellFormed() === "a\uFFFDb",

  "case mapping: full Unicode": () =>
    "ß".toUpperCase() === "SS" &&
    "Straße".toUpperCase() === "STRASSE" &&
    "ﬁﬂ".toUpperCase() === "FIFL" &&
    "ΐΰ".toUpperCase() === "Ι\u0308\u0301Υ\u0308\u0301" &&
    "İ".toLowerCase() === "i\u0307" &&
    "Σ".toLowerCase() === "σ" &&
    "ΑΣ".toLowerCase() === "ας" &&
    "ΑΣΑ".toLowerCase() === "ασα" &&
    "ΑΣ.".toLowerCase() === "ας." &&
    "Α\u0301Σ".toLowerCase() === "α\u0301ς" &&
    "Α\u0301Σ\u0301Α".toLowerCase() === "α\u0301σ\u0301α" &&
    "Привет".toUpperCase() === "ПРИВЕТ" &&
    "ПРИВЕТ".toLowerCase() === "привет",
};

export const kept = {
  "unicode: compiled patterns": {
    make: () => [/^\p{Lu}\p{Ll}+$/u, /^[\p{L}--[a-z]]+$/v],
    test: ([word, notAscii]) => word.test("Żółw") && !word.test("żółw") && notAscii.test("Żó") && !notAscii.test("Żółw"),
  },
  "unicode: strings that were normalized": {
    make: () => ({ composed: "Z\u0307o\u0301\u0142w".normalize(), upper: "straße".toUpperCase() }),
    test: ({ composed, upper }) => composed === "Żółw" && composed.normalize("NFD").length === 6 && upper === "STRASSE",
  },
};
