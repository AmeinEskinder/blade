/// `Intl.DisplayNames`.
import { baseName, kept, option, parseTag, published, resolveLocale, states, strictOptions, table } from "node:internal/intl/locale";

const _STYLES = ["long", "short", "narrow"] as const;
const _TYPES = ["language", "region", "script", "currency", "calendar", "dateTimeField"] as const;
const _FALLBACKS = ["code", "none"] as const;
const _LANG_DISPLAYS = ["dialect", "standard"] as const;
const _DATE_TIME_FIELDS = ["era", "year", "quarter", "month", "weekOfYear", "weekday", "day", "dayPeriod", "hour", "minute", "second", "timeZoneName"] as const;

type Style = typeof _STYLES[number];
type DisplayType = typeof _TYPES[number];
type Fallback = typeof _FALLBACKS[number];
type LanguageDisplay = typeof _LANG_DISPLAYS[number];

interface DisplayState {
  name: string;
  style: Style;
  type: DisplayType;
  fallback: Fallback;
  languageDisplay: LanguageDisplay;
}
const _own = states<DisplayState>("DisplayNames");

const _pickWidth = (value: string | string[] | null, style: Style): string | undefined => {
  if (value === null) return undefined;
  if (typeof value === "string") return value;
  return value[_STYLES.indexOf(style)] ?? value[0];
};

const _currencyName = (name: string, code: string): string | undefined => {
  const override = table<string>(name, `dcurr/${code}`);
  if (override !== null) return override;
  const entry = table<[string | { one?: string; other?: string }, ...unknown[]]>(name, `currency/${code}`);
  if (entry === null) return undefined;
  const first = entry[0];
  return typeof first === "string" ? first : (first.one ?? first.other);
};

const _languageName = (state: DisplayState, raw: string): { text: string | undefined; canonical: string } => {
  const tag = parseTag(raw);
  if (tag.keywords.size > 0 || tag.attributes.length > 0 || tag.others.length > 0) {
    throw new RangeError(`invalid language tag: ${raw}`);
  }
  const canonical = baseName(tag);
  const { name, style, languageDisplay } = state;
  const hasQualifier = tag.script !== undefined || tag.region !== undefined || tag.variants.length > 0;
  if (languageDisplay === "dialect" || !hasQualifier) {
    const direct = _pickWidth(table<string | string[]>(name, `language/${canonical}`), style);
    if (direct !== undefined) return { text: direct, canonical };
    if (!hasQualifier) return { text: undefined, canonical };
  }
  const base = _pickWidth(table<string | string[]>(name, `language/${tag.language}`), style);
  const parts: string[] = [];
  if (tag.script !== undefined) {
    parts.push(_pickWidth(table<string | string[]>(name, `script/${tag.script}`), style) ?? tag.script);
  }
  if (tag.region !== undefined) {
    parts.push(_pickWidth(table<string | string[]>(name, `region/${tag.region}`), style) ?? tag.region);
  }
  for (const variant of tag.variants) parts.push(variant);
  if (parts.length === 0) return { text: base, canonical };
  const lang = base ?? tag.language;
  if (base === undefined && tag.script !== undefined && parts.length === 1 && table(name, `script/${tag.script}`) === null) {
    return { text: undefined, canonical };
  }
  const [pattern, sep] = kept<[string, string]>(name, "display");
  return { text: pattern.replace("{0}", lang).replace("{1}", parts.join(sep)), canonical };
};

class _DisplayNames {
  constructor(locales?: Intl.LocalesArgument, options?: Intl.DisplayNamesOptions) {
    if (new.target === undefined) throw new TypeError("Constructor Intl.DisplayNames requires 'new'");
    if (options === undefined) throw new TypeError("Options argument is required for Intl.DisplayNames");
    const own = strictOptions(options);
    const { name } = resolveLocale(locales, []);
    option(own, "localeMatcher", ["lookup", "best fit"]);
    const style = option(own, "style", _STYLES, "long");
    const type = option(own, "type", _TYPES);
    if (type === undefined) throw new TypeError("Option type is required for Intl.DisplayNames");
    const fallback = option(own, "fallback", _FALLBACKS, "code");
    const languageDisplay = option(own, "languageDisplay", _LANG_DISPLAYS, "dialect");
    _own.set(this, { name, style, type, fallback, languageDisplay });
  }
  of(code: string): string | undefined {
    const state = _own.of(this);
    const raw = String(code);
    const { name, style, type, fallback } = state;
    let found: string | undefined;
    let canonical = raw;
    if (type === "language") {
      const res = _languageName(state, raw);
      found = res.text;
      canonical = res.canonical;
    } else if (type === "region") {
      if (!/^([a-z]{2}|\d{3})$/i.test(raw)) throw new RangeError(`invalid value "${raw}" for option region`);
      canonical = raw.toUpperCase();
      found = _pickWidth(table<string | string[]>(name, `region/${canonical}`), style);
    } else if (type === "script") {
      if (!/^[a-z]{4}$/i.test(raw)) throw new RangeError(`invalid value "${raw}" for option script`);
      canonical = raw[0].toUpperCase() + raw.slice(1).toLowerCase();
      found = _pickWidth(table<string | string[]>(name, `script/${canonical}`), style);
    } else if (type === "currency") {
      if (!/^[a-z]{3}$/i.test(raw)) throw new RangeError(`invalid value "${raw}" for option currency`);
      canonical = raw.toUpperCase();
      found = _currencyName(name, canonical);
    } else if (type === "calendar") {
      if (!/^[a-z\d]{3,8}(-[a-z\d]{3,8})*$/i.test(raw)) throw new RangeError(`invalid value "${raw}" for option calendar`);
      canonical = raw.toLowerCase();
      found = _pickWidth(table<string | string[]>(name, `calendar/${canonical}`), style);
    } else {
      if (!_DATE_TIME_FIELDS.includes(raw as typeof _DATE_TIME_FIELDS[number])) {
        throw new RangeError(`invalid value "${raw}" for option dateTimeField`);
      }
      found = _pickWidth(table<string | string[]>(name, `dateTimeField/${raw}`), style);
    }
    if (found !== undefined) return found;
    return fallback === "code" ? canonical : undefined;
  }
  resolvedOptions(): Intl.ResolvedDisplayNamesOptions {
    const { name, style, type, fallback, languageDisplay } = _own.of(this);
    if (type === "language") {
      return { locale: name, style, type, fallback, languageDisplay };
    }
    return { locale: name, style, type, fallback };
  }
}
export const DisplayNames = published(_DisplayNames, "DisplayNames");
