/// `Intl.Locale`, `Intl.getCanonicalLocales`, and `Intl.supportedValuesOf`.
import { baseName, canonicalLocales, kept, named, option, parseTag, setIsLocale, states, strictOptions, type Tag, writeTag } from "node:internal/intl/locale";

export { canonicalLocales as getCanonicalLocales };

const _SUPPORTED: Record<string, string> = {
  calendar: "calendars", collation: "collations", currency: "currencies",
  numberingSystem: "numberingSystems", timeZone: "zones", unit: "units",
};
export const supportedValuesOf = (key: string): string[] => {
  const name = String(key);
  if (!Object.hasOwn(_SUPPORTED, name)) throw new RangeError(`Invalid key : ${name}`);
  return [...kept<string[]>("=root", _SUPPORTED[name])];
};

const _HOUR_CYCLES = ["h11", "h12", "h23", "h24"] as const;
const _CASE_FIRST = ["upper", "lower", "false"] as const;
const _DAY_NAMES: Record<string, string> = { mon: "1", tue: "2", wed: "3", thu: "4", fri: "5", sat: "6", sun: "7", "1": "1", "2": "2", "3": "3", "4": "4", "5": "5", "6": "6", "7": "7" };
const _DAY_ALIAS: Record<string, string> = { "1": "mon", "2": "tue", "3": "wed", "4": "thu", "5": "fri", "6": "sat", "7": "sun" };
const _RTL_SCRIPTS = new Set(["Arab", "Hebr", "Thaa", "Syrc", "Adlm", "Nkoo", "Mand", "Samr", "Rohg", "Yezi"]);

interface LocaleInfoData {
  calendars?: Record<string, string[]>;
  collations?: Record<string, string[]>;
  hourCycles?: Record<string, string[]>;
  numberingSystems?: Record<string, string[]>;
  weekInfo?: Record<string, number[]>;
  rtl?: string[];
  regionZones?: Record<string, string[]>;
}
const _info = (): LocaleInfoData => kept<LocaleInfoData>("=root", "localeInfo");

const _copyTag = (tag: Tag, language: string, script: string | undefined, region: string | undefined): Tag => ({
  language, script, region,
  variants: [...tag.variants],
  keywords: new Map(tag.keywords),
  attributes: [...tag.attributes],
  others: [...tag.others],
});

const _maximizeTag = (tag: Tag): Tag => {
  const likely = kept<Record<string, string>>("=root", "likely");
  const { language: l, script: s, region: r } = tag;
  const keys = l !== "und"
    ? [s && r ? `${l}-${s}-${r}` : "", r ? `${l}-${r}` : "", s ? `${l}-${s}` : "", l]
    : [];
  keys.push(s && r ? `und-${s}-${r}` : "", s ? `und-${s}` : "", r ? `und-${r}` : "", "und");
  for (const key of keys) {
    const found = key !== "" ? likely[key] : undefined;
    if (found === undefined) continue;
    const [ml, ms, mr] = found.split("-");
    return _copyTag(tag, l === "und" ? ml : l, s ?? ms, r ?? mr);
  }
  return _copyTag(tag, l, s, r);
};

const _minimizeTag = (tag: Tag): Tag => {
  const max = _maximizeTag(tag);
  const candidates: [string | undefined, string | undefined][] = [[undefined, undefined], [undefined, max.region], [max.script, undefined]];
  for (const [s, r] of candidates) {
    const exp = _maximizeTag(_copyTag(max, max.language, s, r));
    if (exp.language === max.language && exp.script === max.script && exp.region === max.region) return _copyTag(tag, max.language, s, r);
  }
  return max;
};

const _own = states<Tag>("Locale");
const _isOtherScript = (tag: Tag): boolean => {
  if (tag.script === undefined) return false;
  if (tag.language === "zh" && (tag.script === "Hans" || tag.script === "Hant")) return false;
  if (tag.language === "sr" && (tag.script === "Latn" || tag.script === "Cyrl")) return false;
  return tag.script !== _maximizeTag({ language: tag.language, variants: [], keywords: new Map(), attributes: [], others: [] }).script;
};

const _lookup = (map: Record<string, string[]> | undefined, tag: Tag, fallback: string[], byRegion: boolean): string[] => {
  if (map === undefined) return [...fallback];
  const { language: l, script: s, region: r } = tag;
  if (!byRegion && _isOtherScript(tag) && map[`${l}-${s}`] === undefined) return [...fallback];
  const max = !r || !s ? _maximizeTag(tag) : tag;
  const mr = r ?? max.region, ms = s ?? max.script;
  const keys = byRegion
    ? [ms && mr ? `${l}-${ms}-${mr}` : "", mr ? `${l}-${mr}` : "", mr ? `-${mr}` : ""]
    : [ms && mr ? `${l}-${ms}-${mr}` : "", mr ? `${l}-${mr}` : "", ms ? `${l}-${ms}` : "", l, mr ? `-${mr}` : ""];
  for (const key of keys) if (key !== "" && map[key] !== undefined) return [...map[key]];
  if (byRegion) {
    if (r !== undefined) return [...fallback];
    for (const key of [ms ? `${l}-${ms}` : "", l]) if (key !== "" && map[key] !== undefined) return [...map[key]];
  }
  return [...fallback];
};

const _isType = (value: string): boolean => /^[a-z\d]{3,8}(-[a-z\d]{3,8})*$/i.test(value);
const _setType = (tag: Tag, own: Record<string, unknown>, name: string, key: string): void => {
  const value = option(own, name);
  if (value === undefined) return;
  if (!_isType(value)) throw new RangeError(`${name} is not well-formed: ${value}`);
  tag.keywords.set(key, value.toLowerCase());
};

const _applyOptions = (tag: Tag, own: Record<string, unknown>): void => {
  const language = option(own, "language");
  if (language !== undefined) {
    if (!/^([a-z]{2,3}|[a-z]{5,8})$/i.test(language)) throw new RangeError(`language is not a well-formed language value: ${language}`);
    tag.language = language.toLowerCase();
  }
  const script = option(own, "script");
  if (script !== undefined) {
    if (!/^[a-z]{4}$/i.test(script)) throw new RangeError(`script is not a well-formed script value: ${script}`);
    tag.script = script[0].toUpperCase() + script.slice(1).toLowerCase();
  }
  const region = option(own, "region");
  if (region !== undefined) {
    if (!/^([a-z]{2}|\d{3})$/i.test(region)) throw new RangeError(`region is not a well-formed region value: ${region}`);
    tag.region = region.toUpperCase();
  }
  const variants = option(own, "variants");
  if (variants !== undefined) {
    if (variants === "") throw new RangeError("variants must not be empty");
    const list = variants.toLowerCase().split("-"), seen = new Set<string>();
    for (const v of list) {
      if (!/^([a-z\d]{5,8}|\d[a-z\d]{3})$/.test(v) || seen.has(v)) throw new RangeError(`variants is not well-formed: ${variants}`);
      seen.add(v);
    }
    tag.variants = list.sort();
  }
  _setType(tag, own, "calendar", "ca");
  _setType(tag, own, "collation", "co");
  _setType(tag, own, "numberingSystem", "nu");
  const firstDay = own.firstDayOfWeek;
  if (firstDay !== undefined) {
    const key = String(firstDay).toLowerCase(), mapped = _DAY_NAMES[key];
    if (mapped === undefined && !_isType(key)) throw new RangeError(`firstDayOfWeek is not valid: ${key}`);
    tag.keywords.set("fw", mapped !== undefined ? _DAY_ALIAS[mapped] : key);
  }
  const hourCycle = option(own, "hourCycle", _HOUR_CYCLES);
  if (hourCycle !== undefined) tag.keywords.set("hc", hourCycle);
  const caseFirst = option(own, "caseFirst", _CASE_FIRST);
  if (caseFirst !== undefined) tag.keywords.set("kf", caseFirst);
  if (own.numeric !== undefined) tag.keywords.set("kn", Boolean(own.numeric) ? "" : "false");
};

const _makeLocale = (tag: Tag): Intl.Locale => new (_Locale as unknown as new (tag: string) => Intl.Locale)(writeTag(tag));

class _Locale {
  constructor(tag: string | Intl.Locale, options?: Intl.LocaleOptions) {
    if (new.target === undefined) throw new TypeError("Constructor Intl.Locale requires 'new'");
    if (typeof tag !== "string" && (typeof tag !== "object" || tag === null)) {
      throw new TypeError("First argument to Intl.Locale constructor can't be empty or missing");
    }
    const parsed = _own.has(tag) ? ((t) => _copyTag(t, t.language, t.script, t.region))(_own.of(tag as object)) : parseTag(String(tag));
    _applyOptions(parsed, strictOptions(options));
    _own.set(this, parseTag(writeTag(parsed)));
  }
  toString(): string { return writeTag(_own.of(this)); }
  maximize(): Intl.Locale { return _makeLocale(_maximizeTag(_own.of(this))); }
  minimize(): Intl.Locale { return _makeLocale(_minimizeTag(_own.of(this))); }
  get language(): string { return _own.of(this).language; }
  get script(): string | undefined { return _own.of(this).script; }
  get region(): string | undefined { return _own.of(this).region; }
  get variants(): string | undefined { const { variants } = _own.of(this); return variants.length > 0 ? variants.join("-") : undefined; }
  get baseName(): string { return baseName(_own.of(this)); }
  get calendar(): string | undefined { return _own.of(this).keywords.get("ca"); }
  get caseFirst(): string | undefined { return _own.of(this).keywords.get("kf"); }
  get collation(): string | undefined { return _own.of(this).keywords.get("co"); }
  get firstDayOfWeek(): string | undefined { const fw = _own.of(this).keywords.get("fw"); return fw === undefined ? undefined : _DAY_ALIAS[fw] ?? fw; }
  get hourCycle(): string | undefined { return _own.of(this).keywords.get("hc"); }
  get numeric(): boolean { const kn = _own.of(this).keywords.get("kn"); return kn === "" || kn === "true"; }
  get numberingSystem(): string | undefined { return _own.of(this).keywords.get("nu"); }
  getCalendars(): string[] {
    const tag = _own.of(this), ca = tag.keywords.get("ca");
    return ca !== undefined ? [ca] : _lookup(_info().calendars, tag, ["gregory"], true);
  }
  getCollations(): string[] {
    const tag = _own.of(this), co = tag.keywords.get("co");
    return co !== undefined ? [co] : _lookup(_info().collations, tag, ["emoji", "eor"], false);
  }
  getHourCycles(): string[] {
    const tag = _own.of(this), hc = tag.keywords.get("hc");
    return hc !== undefined ? [hc] : _lookup(_info().hourCycles, tag, ["h23"], true);
  }
  getNumberingSystems(): string[] {
    const tag = _own.of(this), nu = tag.keywords.get("nu");
    return nu !== undefined ? [nu] : _lookup(_info().numberingSystems, tag, ["latn"], false);
  }
  getTextInfo(): { direction: "ltr" | "rtl" } {
    const tag = _own.of(this);
    if (tag.script !== undefined) return { direction: _RTL_SCRIPTS.has(tag.script) ? "rtl" : "ltr" };
    const max = _maximizeTag(tag);
    return { direction: (max.script !== undefined && _RTL_SCRIPTS.has(max.script)) || (_info().rtl ?? []).includes(tag.language) ? "rtl" : "ltr" };
  }
  getTimeZones(): string[] | undefined {
    const { region } = _own.of(this);
    if (region === undefined) return undefined;
    const zones = _info().regionZones?.[region];
    return zones === undefined ? [] : [...zones];
  }
  getWeekInfo(): { firstDay: number; weekend: number[] } {
    const tag = _own.of(this), map = _info().weekInfo ?? {};
    const entry = map[tag.region ?? _maximizeTag(tag).region ?? "001"] ?? map["001"] ?? [1, 6, 7];
    const fw = tag.keywords.get("fw"), override = fw !== undefined ? Number(_DAY_NAMES[fw]) : undefined;
    return { firstDay: override !== undefined && override >= 1 && override <= 7 ? override : entry[0], weekend: entry.slice(1) };
  }
}
setIsLocale(_own.has);
named(_Locale, "Locale", 1);
export const Locale = _Locale;
