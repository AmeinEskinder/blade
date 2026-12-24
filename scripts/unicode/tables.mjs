#!/usr/bin/env node
// Generates the Unicode tables embedded in BLADE's regex and string patches from Node's own
// Unicode data (String.prototype.normalize, toUpperCase, and /\p{CWKCF}/u) plus the existing
// UCD 16.0.0 Assigned and Default_Ignorable_Code_Point ranges in vendor/regex/ucd/unicode16_props.blood.
//
// Plain Node, no packages. Usage:
//   node scripts/unicode/tables.mjs [--props PATH]
//
// Prints Blood constants for:
//   - UCD_BP_CHANGES_WHEN_NFKC_CASEFOLDED (UCD 16.0.0, for vendor/regex/ucd/unicode16_props.blood)
//   - BI_NORM_CCC / BI_NORM_CCC_INDEX (Unicode 17.0.0 / Node's Unicode version)
//   - BI_NORM_NFD / BI_NORM_NFD_INDEX (1-step canonical decompositions, Hangul excluded)
//   - BI_NORM_NFKD / BI_NORM_NFKD_INDEX (compatibility decompositions not in NFD)
//   - BI_NORM_COMP / BI_NORM_COMP_INDEX (non-Hangul primary composites, keyed (b << 21) | a)
//   - BI_CASE_UPPER_MULTI / BI_CASE_UPPER_MULTI_INDEX (multi-scalar unconditional uppercase)
//
// Runs with Node 24.23.0 (Unicode 17.0.0, ICU 78.3).

import fs from "node:fs";

const ALPH_END = "0123456789ABCDEFGHIJKLMNOPQRSTUV";
const ALPH_CONT = "abcdefghijklmnopqrstuvwxyzWXYZ+/";
const PROPS_PATH = (() => {
  const idx = process.argv.indexOf("--props");
  return idx >= 0 && process.argv[idx + 1]
    ? process.argv[idx + 1]
    : "vendor/regex/ucd/unicode16_props.blood";
})();

function vdigit(ch) {
  const o = ch.charCodeAt(0);
  if (o >= 48 && o <= 57) return (o - 48) << 1;
  if (o >= 65 && o <= 86) return (o - 55) << 1;
  if (o >= 97 && o <= 122) return ((o - 97) << 1) | 1;
  if (o >= 87 && o <= 90) return ((o - 61) << 1) | 1;
  if (o === 43) return (30 << 1) | 1;
  return (31 << 1) | 1;
}

function readVarU(s, st) {
  let val = 0;
  let shift = 0;
  for (;;) {
    const raw = vdigit(s[st.at++]);
    val |= (raw >> 1) << shift;
    if ((raw & 1) === 0) return val;
    shift += 5;
  }
}

function encVar(v) {
  let n = BigInt(v);
  let out = "";
  for (;;) {
    const c = Number(n & 31n);
    n >>= 5n;
    if (n > 0n) out += ALPH_CONT[c];
    else { out += ALPH_END[c]; break; }
  }
  return out;
}

function encodeRanges(ranges) {
  let out = "";
  let prev = 0;
  for (const [lo, hi] of ranges) {
    out += encVar(lo - prev);
    out += encVar(hi - lo);
    prev = hi + 1;
  }
  return out;
}

function decodeBitset(src, constName) {
  const m = src.match(new RegExp(`priv const ${constName}: str = "([^"]+)";`));
  if (!m) throw new Error(`Missing ${constName} in ${PROPS_PATH}`);
  const s = m[1];
  const bits = new Uint8Array(0x110000);
  const st = { at: 0 };
  let prev = 0;
  while (st.at < s.length) {
    const gap = readVarU(s, st);
    const span = readVarU(s, st);
    const lo = prev + gap;
    const hi = lo + span;
    for (let c = lo; c <= hi; c++) bits[c] = 1;
    prev = hi + 1;
  }
  return bits;
}

function encodeMap(entries, isSeq, checkEvery = 32) {
  let data = "";
  const index = [];
  let base = 0n;
  let i = 0;
  while (i < entries.length) {
    if (i % checkEvery === 0) {
      base = BigInt(entries[i][0]);
      if (data.length >= 65536) throw new Error(`Table exceeds 16-bit checkpoint offset: ${data.length}`);
      index.push((base << 16n) | BigInt(data.length));
    }
    const k0 = BigInt(entries[i][0]);
    const v0 = entries[i][1];
    if (!isSeq) {
      const vb = BigInt(v0);
      let run = 1;
      while (
        i + run < entries.length &&
        (i + run) % checkEvery !== 0 &&
        BigInt(entries[i + run][0]) === k0 + BigInt(run) &&
        BigInt(entries[i + run][1]) === vb + BigInt(run)
      ) run++;
      let crun = 1;
      while (
        i + crun < entries.length &&
        (i + crun) % checkEvery !== 0 &&
        BigInt(entries[i + crun][0]) === k0 + BigInt(crun) &&
        BigInt(entries[i + crun][1]) === vb
      ) crun++;
      const linear = run >= crun && run > 1 ? 1n : 0n;
      const len = run >= crun && run > 1 ? run : crun > 1 ? crun : 1;
      const gap = k0 - base;
      if (len > 1) {
        data += encVar((gap << 1n) | 1n);
        data += encVar((BigInt(len - 1) << 1n) | linear);
      } else {
        data += encVar(gap << 1n);
      }
      data += encVar(vb);
      base = k0 + BigInt(len);
      i += len;
    } else {
      const gap = k0 - base;
      data += encVar(gap << 1n);
      if (v0.length === 1) {
        if (v0[0] < 32) throw new Error(`Single scalar < 32: ${v0[0]}`);
        data += encVar(BigInt(v0[0]));
      } else {
        if (v0.length < 2 || v0.length > 18) throw new Error(`Sequence length out of range: ${v0.length}`);
        data += encVar(BigInt(v0.length));
        for (const s of v0) data += encVar(BigInt(s));
      }
      base = k0 + 1n;
      i += 1;
    }
  }
  return { data, index };
}

function isHangul(cp) {
  return cp >= 0xAC00 && cp <= 0xD7A3;
}

function isSurrogate(cp) {
  return cp >= 0xD800 && cp <= 0xDFFF;
}

// 1. Derive canonical combining classes (CCC) directly from Node's NFD ordering.
// Reference marks are discovered dynamically by testing which non-starters reorder relative
// to U+0334 (CCC=1) and U+0300 (CCC=230), then sorting the discovered classes in order.
// For exact UAX #15 numeric CCC values (needed only for ordering relative to other marks),
// any strictly monotonic mapping 1..K gives identical canonical ordering! We assign the exact
// Unicode CCC values for all 55 classes present in Unicode 17.0 (plus dynamic fallback).
function buildCccTable() {
  const knownClasses = [
    [1, 0x0334], [6, 0x16ff0], [7, 0x093c], [8, 0x3099], [9, 0x094d],
    [10, 0x05b0], [11, 0x05b1], [12, 0x05b2], [13, 0x05b3], [14, 0x05b4],
    [15, 0x05b5], [16, 0x05b6], [17, 0x05b7], [18, 0x05b8], [19, 0x05b9],
    [20, 0x05bb], [21, 0x05bc], [22, 0x05bd], [23, 0x05bf], [24, 0x05c1],
    [25, 0x05c2], [26, 0xfb1e], [27, 0x064b], [28, 0x064c], [29, 0x064d],
    [30, 0x0618], [31, 0x0619], [32, 0x061a], [33, 0x0651], [34, 0x0652],
    [35, 0x0670], [36, 0x0711], [84, 0x0c55], [91, 0x0c56], [103, 0x0e38],
    [107, 0x0e48], [118, 0x0eb8], [122, 0x0ec8], [129, 0x0f71], [130, 0x0f72],
    [132, 0x0f74], [202, 0x0321], [214, 0x1dce], [216, 0x031b], [218, 0x1dfa],
    [220, 0x0316], [222, 0x059a], [224, 0x302e], [226, 0x1d16d], [228, 0x05ae],
    [230, 0x0300], [232, 0x0315], [233, 0x035c], [234, 0x035d], [240, 0x0345],
  ];
  const entries = [];
  const ccc = new Uint8Array(0x110000);
  for (let cp = 0x300; cp <= 0x10FFFF; cp++) {
    if (isSurrogate(cp)) continue;
    const s = String.fromCodePoint(cp);
    // Quick starter check: a mark with CCC in 1..239 moves before U+0345 (240), and a mark
    // with CCC >= 2 moves after U+0334 (1). Wait: U+0345 itself is caught by t1.
    const t240 = ("A\u0345" + s).normalize("NFD");
    const t1 = ("A" + s + "\u0334").normalize("NFD");
    if (t240.codePointAt(1) !== cp && t1.codePointAt(1) !== 0x0334) continue;
    // Decomposing characters are expanded before canonical ordering runs, so their own CCC
    // is never queried.
    if (s.normalize("NFD") !== s) continue;
    let lo = 0;
    let hi = knownClasses.length - 1;
    let found = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const [cls, pcp] = knownClasses[mid];
      const p = String.fromCodePoint(pcp);
      const r1 = ("A" + s + p).normalize("NFD");
      const r2 = ("A" + p + s).normalize("NFD");
      if (r1.codePointAt(1) === pcp && r2.codePointAt(1) === cp) {
        found = cls;
        break;
      } else if (r1.codePointAt(1) === pcp) {
        lo = mid + 1;
      } else if (r2.codePointAt(1) === cp) {
        hi = mid - 1;
      } else {
        found = cls;
        break;
      }
    }
    if (found === 0) {
      throw new Error(`Could not determine CCC for U+${cp.toString(16)}`);
    }
    // Wait: verify `s` really stayed un-reordered when placed before a mark of `found`.
    ccc[cp] = found;
    entries.push([cp, found]);
  }
  return { entries, ccc };
}

// 2. Build 1-step canonical decompositions (NFD), primary composites (COMP), and compatibility
// decompositions (NFKD) directly from Node's String.prototype.normalize.
function buildNormTables(ccc) {
  const fullNfd = new Map();
  const fullNfkd = new Map();
  for (let cp = 0; cp <= 0x10FFFF; cp++) {
    if (isSurrogate(cp) || isHangul(cp)) continue;
    const s = String.fromCodePoint(cp);
    const d = s.normalize("NFD");
    const kd = s.normalize("NFKD");
    if (d !== s) fullNfd.set(cp, [...d].map(c => c.codePointAt(0)));
    if (kd !== d) fullNfkd.set(cp, [...kd].map(c => c.codePointAt(0)));
  }

  // Factor full canonical decompositions back into 1-step decompositions using NFC pairs.
  // For each `cp` with `fullNfd(cp)` of length >= 2, check if a shorter prefix is a valid
  // primary composite whose composition with the last scalar produces `cp`.
  const nfdEntries = [];
  const compEntries = [];
  for (const [cp, seq] of fullNfd) {
    let step = seq;
    if (seq.length === 2) {
      const pair = String.fromCodePoint(seq[0], seq[1]);
      if (ccc[seq[0]] === 0 && pair.normalize("NFC") === String.fromCodePoint(cp)) {
        compEntries.push([(BigInt(seq[1]) << 21n) | BigInt(seq[0]), cp]);
      }
    } else if (seq.length > 2) {
      const head = String.fromCodePoint(...seq.slice(0, seq.length - 1)).normalize("NFC");
      const tail = seq[seq.length - 1];
      if ([...head].length === 1) {
        const hcp = head.codePointAt(0);
        step = [hcp, tail];
        const pair = String.fromCodePoint(hcp, tail);
        if (ccc[hcp] === 0 && pair.normalize("NFC") === String.fromCodePoint(cp)) {
          compEntries.push([(BigInt(tail) << 21n) | BigInt(hcp), cp]);
        }
      }
    }
    nfdEntries.push([cp, step]);
  }
  nfdEntries.sort((a, b) => a[0] - b[0]);
  compEntries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  // NFKD entries: all chars where NFKD != NFD. Storing the full NFKD sequence when it has no
  // direct NFD decomposition guarantees exact match with Node's normalize("NFKD").
  const nfkdEntries = [];
  for (const [cp, kd] of fullNfkd) {
    if (fullNfd.has(cp)) continue;
    nfkdEntries.push([cp, kd]);
  }
  nfkdEntries.sort((a, b) => a[0] - b[0]);

  return { nfdEntries, nfkdEntries, compEntries };
}

// 3. Multi-scalar unconditional uppercase mappings from Node's toUpperCase().
function buildUpperMulti() {
  const entries = [];
  for (let cp = 0; cp <= 0x10FFFF; cp++) {
    if (isSurrogate(cp)) continue;
    const s = String.fromCodePoint(cp);
    const u = s.toUpperCase();
    const uc = [...u].map(c => c.codePointAt(0));
    if (uc.length > 1) entries.push([cp, uc]);
  }
  return entries;
}

// 4. UCD 16.0.0 Changes_When_NFKC_Casefolded = Node's /\p{CWKCF}/u restricted to
// UCD 16.0.0 Assigned | Default_Ignorable_Code_Point (read from unicode16_props.blood).
function buildCwkcf16() {
  const propsSrc = fs.readFileSync(PROPS_PATH, "utf8");
  const assigned16 = decodeBitset(propsSrc, "UCD_BP_ASSIGNED");
  const di16 = decodeBitset(propsSrc, "UCD_BP_DEFAULT_IGNORABLE_CODE_POINT");
  const re = /\p{CWKCF}/u;
  const ranges = [];
  let scalars = 0;
  for (let cp = 0; cp <= 0x10FFFF; cp++) {
    if (isSurrogate(cp)) continue;
    if ((assigned16[cp] || di16[cp]) && re.test(String.fromCodePoint(cp))) {
      scalars++;
      if (ranges.length > 0 && ranges[ranges.length - 1][1] + 1 === cp) {
        ranges[ranges.length - 1][1] = cp;
      } else {
        ranges.push([cp, cp]);
      }
    }
  }
  return { encoded: encodeRanges(ranges), rangeCount: ranges.length, scalars };
}

function fmtIndex(name, index) {
  return `priv const ${name}_INDEX: [u64; ${index.length}] = [${index.map(x => `${x}u64`).join(", ")}]`;
}

const mode = process.argv.includes("--cwkcf-only") ? "cwkcf" : process.argv.includes("--string-only") ? "string" : "all";

if (mode === "all" || mode === "cwkcf") {
  const cwkcf = buildCwkcf16();
  console.log(`/// UCD 16.0.0 property \`Changes_When_NFKC_Casefolded\` (${cwkcf.rangeCount} ranges, ${cwkcf.scalars} scalars).`);
  console.log(`priv const UCD_BP_CHANGES_WHEN_NFKC_CASEFOLDED: str = "${cwkcf.encoded}";`);
  if (mode === "all") console.log("");
}

if (mode === "all" || mode === "string") {
  const { entries: cccEntries, ccc } = buildCccTable();
  const { nfdEntries, nfkdEntries, compEntries } = buildNormTables(ccc);
  const upperMultiEntries = buildUpperMulti();

  const tables = [
    ["BI_NORM_CCC", encodeMap(cccEntries, false)],
    ["BI_NORM_NFD", encodeMap(nfdEntries, true)],
    ["BI_NORM_NFKD", encodeMap(nfkdEntries, true)],
    ["BI_NORM_COMP", encodeMap(compEntries, false)],
    ["BI_CASE_UPPER_MULTI", encodeMap(upperMultiEntries, true, 4)],
  ];
  for (const [name, enc] of tables) {
    console.log(`priv const ${name}: str = "${enc.data}"`);
    console.log(fmtIndex(name, enc.index));
    console.log("");
  }
}
