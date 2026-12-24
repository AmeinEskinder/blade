/// What the parts of `Intl` share: language tags, the data of a locale, and reading options.

/// A line of js/intl/data.txt, as scripts/intl/build.mjs wrote it.
export const table = <T>(name: string, key: string): T | null => __blade_intl(name, key) as T | null;

const _cached = new Map<string, unknown>();
/// As `table`, for the lines that nearly every use of a locale needs.
export const kept = <T>(name: string, key: string): T => {
  const at = `${name} ${key}`;
  let found = _cached.get(at) as T | undefined;
  if (found === undefined) {
    if (_cached.size >= 200) _cached.clear();
    _cached.set(at, found = table<T>(name, key) as T);
  }
  return found;
};

export interface Tag {
  language: string;
  script?: string;
  region?: string;
  variants: string[];
  /// Those of `-u-`, sorted.
  keywords: Map<string, string>;
  attributes: string[];
  /// The other extensions, sorted, and the private part.
  others: string[];
}
const _bad = (tag: string): RangeError => new RangeError(`Invalid language tag: ${tag}`);

export const parseTag = (text: string): Tag => {
  if (!/^[a-z\d]+(-[a-z\d]+)*$/i.test(text)) throw _bad(text);
  const parts = text.toLowerCase().split("-");
  const tag: Tag = { language: parts.shift()!, variants: [], keywords: new Map(), attributes: [], others: [] };
  if (!/^([a-z]{2,3}|[a-z]{5,8})$/.test(tag.language)) throw _bad(text);
  if (/^[a-z]{4}$/.test(parts[0] ?? "")) { const s = parts.shift()!; tag.script = s[0].toUpperCase() + s.slice(1); }
  if (/^([a-z]{2}|\d{3})$/.test(parts[0] ?? "")) tag.region = parts.shift()!.toUpperCase();
  while (/^([a-z\d]{5,8}|\d[a-z\d]{3})$/.test(parts[0] ?? "")) {
    const variant = parts.shift()!;
    if (tag.variants.includes(variant)) throw _bad(text);
    tag.variants.push(variant);
  }
  tag.variants.sort();
  const seen = new Set<string>();
  while (parts.length > 0) {
    const kind = parts.shift()!;
    if (kind.length !== 1 || seen.has(kind)) throw _bad(text);
    seen.add(kind);
    const own: string[] = [];
    while (parts.length > 0 && (kind === "x" || parts[0].length > 1)) own.push(parts.shift()!);
    if (own.length === 0) throw _bad(text);
    if (kind !== "u") { tag.others.push([kind, ...own].join("-")); continue; }
    while (own.length > 0 && own[0].length > 2) tag.attributes.push(own.shift()!);
    while (own.length > 0) {
      const key = own.shift()!, value: string[] = [];
      while (own.length > 0 && own[0].length > 2) value.push(own.shift()!);
      if (!tag.keywords.has(key)) tag.keywords.set(key, value.join("-") === "true" ? "" : value.join("-"));
    }
  }
  tag.others.sort((a, b) => a[0] === "x" ? 1 : b[0] === "x" ? -1 : a < b ? -1 : 1);
  const alias = kept<Record<string, string>>("=root", "alias/language")[tag.language];
  if (alias !== undefined) {
    const [language, ...more] = alias.split("-");
    tag.language = language;
    for (const part of more) if (part.length === 4) tag.script ??= part; else tag.region ??= part;
  }
  if (tag.region !== undefined) tag.region = kept<Record<string, string>>("=root", "alias/region")[tag.region] ?? tag.region;
  return tag;
};
export const baseName = (tag: Tag): string => [tag.language, tag.script, tag.region, ...tag.variants].filter((p) => p !== undefined).join("-");
export const writeTag = (tag: Tag): string => {
  const extensions = [...tag.others];
  if (tag.keywords.size > 0 || tag.attributes.length > 0) {
    const keys = [...tag.keywords.keys()].sort();
    const own = ["u", ...tag.attributes.sort(), ...keys.flatMap((k) => tag.keywords.get(k) === "" ? [k] : [k, tag.keywords.get(k)!])].join("-");
    const at = extensions.findIndex((e) => e[0] === "x" || e > own);
    extensions.splice(at < 0 ? extensions.length : at, 0, own);
  }
  return [baseName(tag), ...extensions].join("-");
};

export type Locales = string | Intl.Locale | readonly (string | Intl.Locale)[] | undefined;
export const canonicalLocales = (locales: unknown): string[] => {
  if (locales === undefined) return [];
  if (locales === null) throw new TypeError("Cannot convert undefined or null to object");
  const list = typeof locales === "string" || isLocale(locales) ? [locales] : Array.from(Object(locales) as ArrayLike<unknown>);
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string" && (typeof item !== "object" || item === null)) throw new TypeError("Incorrect locale information provided");
    const tag = isLocale(item) ? item.toString() : writeTag(parseTag(String(item)));
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
};
let _isLocale: (value: unknown) => boolean = () => false;
export const isLocale = (value: unknown): value is Intl.Locale => _isLocale(value);
export const setIsLocale = (is: (value: unknown) => boolean): void => { _isLocale = is; };

/// The most specific part of `base` that has data.
export const available = (base: string): string | null => {
  for (let name = base; ;) {
    if (table(name, "") !== null) return name;
    const cut = name.lastIndexOf("-");
    if (cut < 0) return null;
    name = name.slice(0, cut);
  }
};
export const DEFAULT_LOCALE = "en-US";

export interface Resolved {
  /// Where the data is.
  name: string;
  /// The values of the `-u-` keys asked for, in `keys`' order; those that `supported` refuses are undefined.
  keywords: Record<string, string | undefined>;
}
/// The locale to use for `locales`, and what its `-u-` part says about `keys`.
export const resolveLocale = (locales: unknown, keys: readonly string[]): Resolved => {
  for (const text of canonicalLocales(locales)) {
    const tag = parseTag(text);
    const name = available(baseName(tag));
    if (name === null) continue;
    const keywords: Record<string, string | undefined> = {};
    for (const key of keys) { const value = tag.keywords.get(key); keywords[key] = value === "" ? "true" : value; }
    return { name, keywords };
  }
  return { name: DEFAULT_LOCALE, keywords: {} };
};
/// The locale's name with the keywords that took effect.
export const withKeywords = (name: string, used: Record<string, string | undefined>): string => {
  const own = Object.entries(used).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : 1);
  return own.length === 0 ? name : `${name}-u-${own.map(([k, v]) => v === "true" ? k : `${k}-${v}`).join("-")}`;
};
export const supportedLocales = (locales: unknown, options: unknown): string[] => {
  if (options !== undefined) option(asOptions(options), "localeMatcher", ["lookup", "best fit"], "best fit");
  return canonicalLocales(locales).filter((tag) => available(baseName(parseTag(tag))) !== null);
};

type Options = Record<string, unknown>;
export const asOptions = (options: unknown): Options => {
  if (options === null) throw new TypeError("Cannot convert undefined or null to object");
  return options === undefined ? Object.create(null) as Options : Object(options) as Options;
};
/// As `asOptions`, for the newer constructors, which take nothing but an object.
export const strictOptions = (options: unknown): Options => {
  if (options === undefined) return Object.create(null) as Options;
  if (typeof options !== "object" && typeof options !== "function" || options === null) throw new TypeError("Incorrect options information provided");
  return options as Options;
};
interface ReadOption {
  <T extends string>(options: Options, name: string, allowed: readonly T[] | null, fallback: T): T;
  <T extends string>(options: Options, name: string, allowed?: readonly T[] | null): T | undefined;
}
const _option = (options: Options, name: string, allowed?: readonly string[] | null, fallback?: string): string | undefined => {
  const value = options[name];
  if (value === undefined) return fallback;
  const text = String(value);
  if (allowed && !allowed.includes(text)) throw new RangeError(`Value ${text} out of range for Intl options property ${name}`);
  return text;
};
export const option = _option as ReadOption;
export const booleanOption = (options: Options, name: string): boolean | undefined => options[name] === undefined ? undefined : Boolean(options[name]);
export const numberOption = (value: unknown, name: string, least: number, most: number): number | undefined => {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!(n >= least && n <= most)) throw new RangeError(`${name} value is out of range.`);
  return Math.floor(n);
};
/// A value of the shape that types in a `-u-` part have.
export const typeOption = (options: Options, name: string): string | undefined => {
  const value = option(options, name);
  if (value !== undefined && !/^[a-z\d]{3,8}(-[a-z\d]{3,8})*$/i.test(value)) throw new RangeError(`Invalid ${name} : ${value}`);
  return value?.toLowerCase();
};

/// The first digit of the numbering systems whose digits follow each other.
const _ZERO: Record<string, number> = {
  latn: 0x30, arab: 0x660, arabext: 0x6f0, deva: 0x966, beng: 0x9e6, guru: 0xa66, gujr: 0xae6, orya: 0xb66, tamldec: 0xbe6, telu: 0xc66, knda: 0xce6, mlym: 0xd66,
  thai: 0xe50, laoo: 0xed0, tibt: 0xf20, mymr: 0x1040, khmr: 0x17e0, mong: 0x1810, limb: 0x1946, talu: 0x19d0, bali: 0x1b50, sund: 0x1bb0, lepc: 0x1c40, olck: 0x1c50,
  vaii: 0xa620, saur: 0xa8d0, kali: 0xa900, java: 0xa9d0, cham: 0xaa50, mtei: 0xabf0, fullwide: 0xff10, nkoo: 0x7c0, mathbold: 0x1d7ce, mathsans: 0x1d7e2, mathmono: 0x1d7f6,
};
export const isNumbering = (system: string | undefined): system is string => system !== undefined && (Object.hasOwn(_ZERO, system) || system === "hanidec");
export const numberingSystems = (): string[] => [...Object.keys(_ZERO), "hanidec"].sort();
export const digits = (text: string, system: string): string => {
  if (system === "latn") return text;
  if (system === "hanidec") return text.replace(/\d/g, (d) => "〇一二三四五六七八九"[Number(d)]);
  return text.replace(/\d/g, (d) => String.fromCodePoint(_ZERO[system] + Number(d)));
};

/// What the objects of a class are made of, which programs cannot see.
interface States<T> { set(self: object, state: T): void; has(self: unknown): boolean; of(self: object): T }
export const states = <T>(name: string): States<T> => {
  const all = new WeakMap<object, T>();
  return {
    set(self, state) { all.set(self, state); },
    has: (self) => all.has(self as object),
    of(self) {
      const state = all.get(self);
      if (state === undefined) throw new TypeError(`Method called on incompatible receiver: not an Intl.${name}`);
      return state;
    },
  };
};
interface Constructor { new (...args: never[]): object; prototype: object }
/// `cls` as the constructor `Intl[name]`, which says that it takes `length` arguments.
export const named = (cls: Constructor, name: string, length: number): void => {
  Object.defineProperty(cls, "name", { value: name, configurable: true });
  Object.defineProperty(cls, "length", { value: length, configurable: true });
  Object.defineProperty(cls.prototype, Symbol.toStringTag, { value: `Intl.${name}`, configurable: true });
};
/// As `named`, for those that format. Those of the first `Intl` are also called without `new`.
export const published = <T extends Constructor>(cls: T, name: string, withoutNew = false): T => {
  let out = cls;
  if (withoutNew) {
    const made = function (this: unknown, ...args: never[]): object {
      const target: unknown = new.target;
      return Reflect.construct(cls, args, (target ?? made) as Constructor);
    };
    out = made as unknown as T;
    out.prototype = cls.prototype;
    Object.defineProperty(cls.prototype, "constructor", { value: out, writable: true, configurable: true });
  }
  named(out, name, 0);
  Object.defineProperty(out, "supportedLocalesOf", { value: supportedLocales, writable: true, configurable: true });
  return out;
};
export interface Part { type: string; value: string; source?: string; unit?: string }
export const joined = (parts: readonly Part[]): string => parts.map(({ value }) => value).join("");
