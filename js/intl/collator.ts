/// `Intl.Collator`. ASCII is compared here, and everything else by the sort keys of pkg/intl/collate.blood.
import { asOptions, booleanOption, option, published, resolveLocale, states, table, withKeywords } from "node:internal/intl/locale";

const _USAGES = ["sort", "search"] as const;
const _SENSITIVITIES = ["base", "accent", "case", "variant"] as const;
const _CASE_FIRST = ["upper", "lower", "false"] as const;

type Usage = typeof _USAGES[number];
type Sensitivity = typeof _SENSITIVITIES[number];
type CaseFirst = typeof _CASE_FIRST[number];

// Exact workerd root order for printable ASCII 0x20..0x7E so the ASCII hot path needs no host call.
const _ASCII_ORDER = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789aAbBcCdDeEfFgGhHiIjJkKlLmMnNoOpPqQrRsStTuUvVwWxXyYzZ";
const _ASCII_VAR_STR = " _-,;:!?.'\"()[]{}@*/\\&#%";
const _ASCII_PRIMARY = new Int32Array(128);
const _ASCII_CASE = new Uint8Array(128);
const _ASCII_VAR = new Uint8Array(128);
{
  let p = 1;
  for (const cp of [0x09, 0x0A, 0x0B, 0x0C, 0x0D]) { _ASCII_PRIMARY[cp] = p++; _ASCII_VAR[cp] = 1; }
  for (let i = 0; i < _ASCII_ORDER.length; i++) {
    const ch = _ASCII_ORDER[i];
    const cp = ch.charCodeAt(0);
    if (cp >= 0x41 && cp <= 0x5A) {
      _ASCII_PRIMARY[cp] = _ASCII_PRIMARY[cp + 32];
      _ASCII_CASE[cp] = 2;
    } else if (cp >= 0x61 && cp <= 0x7A) {
      _ASCII_PRIMARY[cp] = p++;
      _ASCII_CASE[cp] = 0;
    } else {
      _ASCII_PRIMARY[cp] = p++;
      _ASCII_VAR[cp] = _ASCII_VAR_STR.includes(ch) ? 1 : 0;
    }
  }
}

const _MAX_CACHE_ENTRIES = 256;
const _MAX_CACHE_BYTES = 32_768;
const _MAX_CACHED_TEXT = 256;

interface TailoringMeta {
  caseFirst?: CaseFirst;
  ignorePunct?: boolean;
  c?: [string, number][];
}

interface CollatorState {
  locale: string;
  usage: Usage;
  sensitivity: Sensitivity;
  ignorePunctuation: boolean;
  collation: string;
  numeric: boolean;
  caseFirst: CaseFirst;
  spec: string;
  asciiFast: boolean;
  keys: Map<string, string>;
  keyBytes: number;
  compareFn?: (a: string, b: string) => number;
}
const _own = states<CollatorState>("Collator");
const _tailorMeta = new Map<string, TailoringMeta | null>();

const _metaOf = (key: string): TailoringMeta | null => {
  if (_tailorMeta.has(key)) return _tailorMeta.get(key)!;
  const found = table<TailoringMeta>("=collate", `t/${key}`);
  if (_tailorMeta.size >= 64) _tailorMeta.clear();
  _tailorMeta.set(key, found);
  return found;
};

const _tailorKeyFor = (name: string, collation: string): string | null => {
  if (collation !== "default" && collation !== "") {
    const lang = name.split("-")[0];
    if (_metaOf(`${name}-${collation}`) !== null) return `${name}-${collation}`;
    if (_metaOf(`${lang}-${collation}`) !== null) return `${lang}-${collation}`;
  }
  if (_metaOf(name) !== null) return name;
  const lang = name.split("-")[0];
  if (_metaOf(lang) !== null) return lang;
  return null;
};

const _isPureAscii = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) >= 128) return false;
  return true;
};

const _compareAscii = (
  a: string,
  b: string,
  sensitivity: Sensitivity,
  ignorePunct: boolean,
  caseFirst: CaseFirst
): number => {
  const lenA = a.length;
  const lenB = b.length;
  let ia = 0;
  let ib = 0;
  let caseDiff = 0;
  let varDiff = 0;
  while (ia < lenA || ib < lenB) {
    let ca = ia < lenA ? a.charCodeAt(ia) : -1;
    let cb = ib < lenB ? b.charCodeAt(ib) : -1;
    if (ignorePunct) {
      while (ca >= 0 && _ASCII_VAR[ca] === 1) { ia++; ca = ia < lenA ? a.charCodeAt(ia) : -1; }
      while (cb >= 0 && _ASCII_VAR[cb] === 1) { ib++; cb = ib < lenB ? b.charCodeAt(ib) : -1; }
    }
    if (ca < 0 && cb < 0) break;
    if (ca < 0) return -1;
    if (cb < 0) return 1;
    const pa = _ASCII_PRIMARY[ca];
    const pb = _ASCII_PRIMARY[cb];
    if (pa !== pb) return pa < pb ? -1 : 1;
    if (caseDiff === 0 && ca !== cb) {
      const ua = _ASCII_CASE[ca];
      const ub = _ASCII_CASE[cb];
      if (ua !== ub) caseDiff = caseFirst === "upper" ? (ua > ub ? -1 : 1) : (ua < ub ? -1 : 1);
    }
    if (varDiff === 0 && ca !== cb) varDiff = ca < cb ? -1 : 1;
    ia++;
    ib++;
  }
  if ((sensitivity === "case" || sensitivity === "variant") && caseDiff !== 0) return caseDiff;
  if (sensitivity === "variant" && ignorePunct && a !== b) return a < b ? -1 : 1;
  if (sensitivity === "variant" && varDiff !== 0) return varDiff;
  return 0;
};

const _sortKey = (state: CollatorState, text: string): string => {
  const cached = state.keys.get(text);
  if (cached !== undefined) return cached;
  const result = __blade_intl("=sort", state.spec, text) as string | { e: string };
  if (typeof result === "object") throw new RangeError(result.e);
  if (text.length <= _MAX_CACHED_TEXT) {
    if (state.keys.size >= _MAX_CACHE_ENTRIES || state.keyBytes + result.length > _MAX_CACHE_BYTES) {
      state.keys.clear();
      state.keyBytes = 0;
    }
    state.keys.set(text, result);
    state.keyBytes += result.length;
  }
  return result;
};

const _compareWithState = (state: CollatorState, x: unknown, y: unknown): number => {
  const a = String(x);
  const b = String(y);
  if (a === b) return 0;
  if (state.asciiFast && _isPureAscii(a) && _isPureAscii(b)) {
    return _compareAscii(a, b, state.sensitivity, state.ignorePunctuation, state.caseFirst);
  }
  const ka = _sortKey(state, a);
  const kb = _sortKey(state, b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
};

const _COLLATIONS = new Set(["phonebk", "trad", "reformed", "pinyin", "stroke", "zhuyin", "dict", "eor", "emoji", "compat", "unihan"]);

class _Collator {
  constructor(locales?: Intl.LocalesArgument, options?: Intl.CollatorOptions) {
    const own = asOptions(options);
    const { name, keywords } = resolveLocale(locales, ["co", "kn", "kf"]);
    const lang = name.split("-")[0];
    option(own, "localeMatcher", ["lookup", "best fit"]);
    const usage = option(own, "usage", _USAGES, "sort");
    const optCo = option(own, "collation");
    let collation = "default";
    let usedCo: string | undefined;
    const askedCo = optCo ?? keywords.co;
    if (askedCo !== undefined && _COLLATIONS.has(askedCo)) {
      if (askedCo === "pinyin" ? lang === "zh" : _metaOf(`${name}-${askedCo}`) !== null || _metaOf(`${lang}-${askedCo}`) !== null) {
        collation = askedCo;
        if (optCo === undefined) usedCo = askedCo;
      }
    } else if (lang === "zh") {
      collation = "pinyin";
    }
    const tailorKey = _tailorKeyFor(name, collation);
    const meta = tailorKey !== null ? _metaOf(tailorKey) : null;
    const optNumeric = booleanOption(own, "numeric");
    const numeric = optNumeric ?? (keywords.kn === "true" || keywords.kn === "");
    const usedKn = optNumeric === undefined && (keywords.kn === "true" || keywords.kn === "" || keywords.kn === "false") ? keywords.kn : undefined;
    const optCaseFirst = option(own, "caseFirst", _CASE_FIRST);
    const kwCaseFirst = keywords.kf === "upper" || keywords.kf === "lower" || keywords.kf === "false" ? keywords.kf : undefined;
    const caseFirst: CaseFirst = optCaseFirst ?? kwCaseFirst ?? meta?.caseFirst ?? (lang === "da" ? "upper" : "false");
    const usedKf = optCaseFirst === undefined && kwCaseFirst !== undefined ? kwCaseFirst : undefined;
    const sensitivity = option(own, "sensitivity", _SENSITIVITIES, "variant");
    const optIgnorePunct = booleanOption(own, "ignorePunctuation");
    const ignorePunctuation = optIgnorePunct ?? (meta?.ignorePunct ?? lang === "th");
    const locale = withKeywords(name, { co: usedCo, kf: usedKf, kn: usedKn });
    const asciiFast = !numeric && !(meta?.c?.some(([seq]) => seq.charCodeAt(0) < 128) ?? false);
    const spec = `${tailorKey ?? ""}|${sensitivity[0]}|${caseFirst[0]}|${ignorePunctuation ? 1 : 0}|${numeric ? 1 : 0}|${collation === "pinyin" ? 1 : 0}`;
    _own.set(this, { locale, usage, sensitivity, ignorePunctuation, collation, numeric, caseFirst, spec, asciiFast, keys: new Map(), keyBytes: 0 });
  }
  get compare(): (a: string, b: string) => number {
    const state = _own.of(this);
    if (state.compareFn === undefined) {
      state.compareFn = (a: string, b: string): number => _compareWithState(state, a, b);
    }
    return state.compareFn;
  }
  resolvedOptions(): Intl.ResolvedCollatorOptions {
    const { locale, usage, sensitivity, ignorePunctuation, collation, numeric, caseFirst } = _own.of(this);
    return { locale, usage, sensitivity, ignorePunctuation, collation, numeric, caseFirst };
  }
}
export const Collator = published(_Collator, "Collator", true);

const _default = _own.of(new _Collator("en-US"));
/// What `String.prototype.localeCompare` does without a locale.
export const compareStrings = (a: string, b: string): number => _compareWithState(_default, a, b);
