// Extracts and pre-sorts `=collate` data (root weights, NFD, expansions, ignorables,
// CJK pinyin, and per-locale tailorings with resolved primaries) from workerd.

const SPECIAL_LOCALES = [
  "fr-CA", "de-u-co-phonebk", "es-u-co-trad", "sv-u-co-trad", "sv-u-co-reformed", "zh-Hant", "zh-TW",
];

// Script probe representatives in root order (must match scripts in extract.js).
const SCRIPT_PROBES = [
  ["num", "5"], ["latn", "m"], ["grk", "μ"], ["cyrl", "м"], ["hebr", "מ"], ["arab", "م"],
  ["deva", "म"], ["thai", "ม"], ["hang", "가"], ["kana", "あ"], ["han", "啊"],
];

const SCRIPT_IDS = { num: 0, latn: 1, grk: 2, cyrl: 3, hebr: 4, arab: 5, deva: 6, thai: 7, hang: 8, kana: 9, han: 10 };
const SCALE = 16;

// Decode root primary map (cp -> scaled primary) so tailoring anchors resolve at build time.
const decodeRootPrimaries = (raw) => {
  const primaries = new Map();
  let cp = 0, p = 0;
  for (let tok of raw.split(",")) {
    if (!tok) continue;
    if (tok[0] === "+") {
      const star = tok.indexOf("*");
      const isVar = tok.endsWith("!");
      cp += parseInt(tok.slice(1, star), 36);
      const count = parseInt(tok.slice(star + 1, isVar ? -1 : undefined), 36);
      for (let k = 0; k < count; k++) primaries.set(cp + k, ++p * SCALE);
      cp += count - 1;
      continue;
    }
    while (tok.length > 0 && "!^~".includes(tok[tok.length - 1])) tok = tok.slice(0, -1);
    const colon = tok.indexOf(":");
    if (colon >= 0) {
      const parts = tok.split(":");
      cp += parseInt(parts[0], 36);
      p += parseInt(parts[1], 36);
    } else if (tok.endsWith(">") || tok.endsWith("/") || tok.endsWith("=")) {
      cp += parseInt(tok.slice(0, -1), 36);
    } else {
      cp += parseInt(tok, 36);
      p++;
    }
    primaries.set(cp, p * SCALE);
  }
  return primaries;
};

// Format `[cp, [c0, c1, ...]]` entries sorted by cp as `"cp:c0.c1,..."` in base-36.
const formatSeqs = (entries) => entries
  .sort((a, b) => a[0] - b[0])
  .map(([cp, seq]) => `${cp.toString(36)}:${seq.map((x) => x.toString(36)).join(".")}`)
  .join(",");

const parseSeqs = (raw) => raw ? raw.split(",").map((item) => {
  const at = item.indexOf(":");
  return [parseInt(item.slice(0, at), 36), item.slice(at + 1).split(".").map((x) => parseInt(x, 36))];
}) : [];

const codepoints = (s) => [...s].map((ch) => ch.codePointAt(0));

const upperCp = (cp) => {
  const ch = String.fromCodePoint(cp);
  const up = ch.toUpperCase();
  return [...up].length === 1 ? up.codePointAt(0) : cp;
};

const anchorPrimary = (rootP, nfdMap, ch) => {
  if (!ch) return 0;
  const cp = ch.codePointAt(0);
  if (rootP.has(cp)) return rootP.get(cp);
  const dec = nfdMap.get(cp);
  return dec && dec.length > 0 ? (rootP.get(dec[0]) ?? 0) : 0;
};

const encodeTailoring = (data, rootP, nfdMap) => {
  const out = {};
  if (data.back) out.back = true;
  if (data.caseFirst) out.caseFirst = data.caseFirst;
  if (data.ignorePunct) out.ignorePunct = true;
  if (data.co) out.co = data.co;
  if (data.reorder) {
    const ranks = new Array(12).fill(0);
    for (let i = 0; i < data.reorder.length; i++) ranks[SCRIPT_IDS[data.reorder[i]] ?? 11] = i + 1;
    out.r = ranks;
  }
  const pMap = new Map();
  if (data.p) {
    const list = [];
    for (const [ch, anchor, rank] of data.p) {
      const kcps = codepoints(ch);
      if (kcps.length !== 1) continue;
      const p = anchorPrimary(rootP, nfdMap, anchor) + rank;
      list.push([kcps[0], p]);
      pMap.set(kcps[0], p);
      const up = upperCp(kcps[0]);
      if (up !== kcps[0]) { list.push([up, p]); pMap.set(up, p); }
    }
    list.sort((a, b) => a[0] - b[0]);
    out.p = list;
  }
  if (data.exp) {
    const list = [];
    for (const [ch, target] of Object.entries(data.exp)) {
      const kcps = codepoints(ch);
      if (kcps.length !== 1 || !target) continue;
      const seq = codepoints(target);
      list.push([kcps[0], seq]);
      const up = upperCp(kcps[0]);
      if (up !== kcps[0]) list.push([up, seq]);
    }
    out.e = formatSeqs(list);
  }
  if (data.c) {
    const list = data.c.map(([seq, anchor, rank]) => {
      const lower = seq.toLowerCase();
      const baseP = anchor ? (pMap.get(anchor.codePointAt(0)) ?? anchorPrimary(rootP, nfdMap, anchor)) : 0;
      return [lower, baseP + rank];
    });
    // Sort longest-first by UTF-8 byte length, preserving relative order on ties.
    list.sort((a, b) => Buffer.byteLength(b[0]) - Buffer.byteLength(a[0]));
    out.c = list;
  }
  return out;
};

export const collateTable = async (ask, languages) => {
  const [rootData, pinyin, ignorable, expansions] = await Promise.all([
    ask({ what: "collateRoot" }),
    ask({ what: "collatePinyin" }),
    ask({ what: "collateIgn" }),
    ask({ what: "collateExp" }),
  ]);

  const rootP = decodeRootPrimaries(rootData.root);
  const nfdEntries = parseSeqs(rootData.nfd).sort((a, b) => a[0] - b[0]);
  const nfdMap = new Map(nfdEntries);
  const expEntries = Object.entries(expansions)
    .map(([ch, target]) => [codepoints(ch), codepoints(target)])
    .filter(([k, t]) => k.length === 1 && t.length > 0)
    .map(([k, t]) => [k[0], t]);
  const ignEntries = (ignorable ? ignorable.split(",") : [])
    .map((item) => {
      const at = item.indexOf(":");
      const cp = parseInt(item.slice(0, at), 36);
      const rest = item.slice(at + 1);
      const dot = rest.indexOf(".");
      const sec = parseInt(dot >= 0 ? rest.slice(0, dot) : rest, 36);
      const tert = dot >= 0 ? parseInt(rest.slice(dot + 1), 36) : 0;
      return [cp, sec, tert];
    })
    .sort((a, b) => a[0] - b[0]);
  const scripts = Object.entries(rootData.scripts)
    .filter(([, r]) => r !== null)
    .map(([name, [lo, hi]]) => [SCRIPT_IDS[name] ?? 11, lo * SCALE, hi * SCALE])
    .sort((a, b) => a[1] - b[1]);

  const lines = [
    ["root", rootData.root],
    ["nfd", formatSeqs(nfdEntries)],
    ["scripts", scripts],
    ["ign", ignEntries.map(([cp, sec, tert]) => `${cp.toString(36)}:${sec.toString(36)}${tert ? "." + tert.toString(36) : ""}`).join(",")],
    ["exp", formatSeqs(expEntries)],
    ["zh-pinyin", pinyin],
  ];

  const allLocales = [...languages, ...SPECIAL_LOCALES];
  const tailorings = await Promise.all(
    allLocales.map(async (locale) => [locale, await ask({ what: "collateTailor", locale, probes: SCRIPT_PROBES })])
  );

  for (const [locale, data] of tailorings) {
    if (data === null) continue;
    lines.push([`t/${locale.replace("-u-co-", "-")}`, encodeTailoring(data, rootP, nfdMap)]);
  }

  return lines.map(([k, v]) => `${k}\t${JSON.stringify(v)}`);
};
