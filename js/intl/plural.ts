/// `Intl.PluralRules`: the rules of CLDR.
import { DigitOptions, numeric } from "node:internal/intl/decimal";
import { asOptions, kept, option, published, resolveLocale, states } from "node:internal/intl/locale";

export type Category = "zero" | "one" | "two" | "few" | "many" | "other";
/// Of a number as it is shown: its value, its whole part, how many decimals it has, those decimals, the
/// same without the zeros at the end, and the exponent of a compact form.
type Rule = (n: number, i: number, v: number, f: number, t: number, e: number) => Category;

const _within = (n: number, low: number, high: number): boolean => Number.isInteger(n) && n >= low && n <= high;
const _never: Rule = () => "other";
const _one: Rule = (n) => n === 1 ? "one" : "other";
const _oneWhole: Rule = (_, i, v) => i === 1 && v === 0 ? "one" : "other";
const _oneOrLess: Rule = (n, i) => i === 0 || n === 1 ? "one" : "other";
const _zeroOrOne: Rule = (n) => n === 0 || n === 1 ? "one" : "other";
const _millions = (i: number, v: number, e: number): boolean => e === 0 ? i !== 0 && i % 1000000 === 0 && v === 0 : e > 5;
const _south: Rule = (_, i, v, f) => v === 0 && i % 10 === 1 && i % 100 !== 11 || f % 10 === 1 && f % 100 !== 11 ? "one"
  : v === 0 && _within(i % 10, 2, 4) && !_within(i % 100, 12, 14) || _within(f % 10, 2, 4) && !_within(f % 100, 12, 14) ? "few" : "other";
const _east: Rule = (_, i, v) => v !== 0 ? "other" : i % 10 === 1 && i % 100 !== 11 ? "one" : _within(i % 10, 2, 4) && !_within(i % 100, 12, 14) ? "few" : "many";
const _czech: Rule = (_, i, v) => v !== 0 ? "many" : i === 1 ? "one" : _within(i, 2, 4) ? "few" : "other";

const _CARDINAL: Record<string, Rule> = {
  af: _one, az: _one, bg: _one, el: _one, hu: _one, kk: _one, ml: _one, mr: _one, nb: _one, no: _one, ta: _one, te: _one, tr: _one, uz: _one, sd: _one,
  de: _oneWhole, en: _oneWhole, et: _oneWhole, fi: _oneWhole, nl: _oneWhole, sv: _oneWhole, sw: _oneWhole, ur: _oneWhole,
  am: _oneOrLess, bn: _oneOrLess, gu: _oneOrLess, hi: _oneOrLess, kn: _oneOrLess, kok: _oneOrLess, ak: _zeroOrOne, pa: _zeroOrOne,
  bs: _south, hr: _south, sr: _south, ru: _east, uk: _east, cs: _czech, sk: _czech,
  ca: (_, i, v, _f, _t, e) => i === 1 && v === 0 ? "one" : _millions(i, v, e) ? "many" : "other",
  es: (n, i, v, _f, _t, e) => n === 1 ? "one" : _millions(i, v, e) ? "many" : "other",
  fr: (_, i, v, _f, _t, e) => i === 0 || i === 1 ? "one" : _millions(i, v, e) ? "many" : "other",
  da: (n, i, _v, _f, t) => n === 1 || t !== 0 && (i === 0 || i === 1) ? "one" : "other",
  fil: (_, i, v, f) => v === 0 && (_within(i, 1, 3) || ![4, 6, 9].includes(i % 10)) || v !== 0 && ![4, 6, 9].includes(f % 10) ? "one" : "other",
  he: (_, i, v) => i === 1 && v === 0 || i === 0 && v !== 0 ? "one" : i === 2 && v === 0 ? "two" : "other",
  lv: (n, _i, v, f) => n % 10 === 0 || _within(n % 100, 11, 19) || v === 2 && _within(f % 100, 11, 19) ? "zero"
    : n % 10 === 1 && n % 100 !== 11 || v === 2 && f % 10 === 1 && f % 100 !== 11 || v !== 2 && f % 10 === 1 ? "one" : "other",
  lt: (n, _i, _v, f) => n % 10 === 1 && !_within(n % 100, 11, 19) ? "one" : _within(n % 10, 2, 9) && !_within(n % 100, 11, 19) ? "few" : f !== 0 ? "many" : "other",
  pl: (_, i, v) => v !== 0 ? "other" : i === 1 ? "one" : _within(i % 10, 2, 4) && !_within(i % 100, 12, 14) ? "few" : "many",
  sl: (_, i, v) => v === 0 && i % 100 === 1 ? "one" : v === 0 && i % 100 === 2 ? "two" : v !== 0 || _within(i % 100, 3, 4) ? "few" : "other",
  ro: (n, i, v) => i === 1 && v === 0 ? "one" : v !== 0 || n === 0 || n !== 1 && _within(n % 100, 1, 19) ? "few" : "other",
  ar: (n) => n === 0 ? "zero" : n === 1 ? "one" : n === 2 ? "two" : _within(n % 100, 3, 10) ? "few" : _within(n % 100, 11, 99) ? "many" : "other",
};
_CARDINAL["pt-PT"] = _CARDINAL.it = _CARDINAL.ca;
_CARDINAL.pt = _CARDINAL.fr;

const _indian: Rule = (n) => n === 1 ? "one" : n === 2 || n === 3 ? "two" : n === 4 ? "few" : n === 6 ? "many" : "other";
const _ORDINAL: Record<string, Rule> = {
  en: (n) => n % 10 === 1 && n % 100 !== 11 ? "one" : n % 10 === 2 && n % 100 !== 12 ? "two" : n % 10 === 3 && n % 100 !== 13 ? "few" : "other",
  fr: _one, fil: _one, ms: _one, ro: _one, vi: _one,
  it: (n) => [8, 11, 80, 800].includes(n) ? "many" : "other",
  ca: (n) => n === 1 || n === 3 ? "one" : n === 2 ? "two" : n === 4 ? "few" : "other",
  sv: (n) => (n % 10 === 1 || n % 10 === 2) && n % 100 !== 11 && n % 100 !== 12 ? "one" : "other",
  uk: (n) => n % 10 === 3 && n % 100 !== 13 ? "few" : "other",
  hu: (n) => n === 1 || n === 5 ? "one" : "other",
  kk: (n) => n % 10 === 6 || n % 10 === 9 || n % 10 === 0 && n !== 0 ? "many" : "other",
  az: (_, i) => [1, 2, 5, 7, 8].includes(i % 10) || [20, 50, 70, 80].includes(i % 100) ? "one"
    : [3, 4].includes(i % 10) || [100, 200, 300, 400, 500, 600, 700, 800, 900].includes(i % 1000) ? "few" : i === 0 || i % 10 === 6 || [40, 60, 90].includes(i % 100) ? "many" : "other",
  bn: (n) => [1, 5, 7, 8, 9, 10].includes(n) ? "one" : n === 2 || n === 3 ? "two" : n === 4 ? "few" : n === 6 ? "many" : "other",
  gu: _indian, hi: _indian,
  mr: (n) => n === 1 ? "one" : n === 2 || n === 3 ? "two" : n === 4 ? "few" : "other",
  kok: (n) => n === 1 ? "one" : n === 2 || n === 3 ? "two" : n === 4 ? "few" : "other",
};

const _ruleOf = (rules: Record<string, Rule>, name: string): Rule => (name === "pt-PT" || /^pt-(AO|CH|CV|GQ|GW|LU|MO|MZ|ST|TL)$/.test(name) ? rules["pt-PT"] : undefined) ?? rules[name.split("-")[0]] ?? _never;

/// `shown` is what the number looks like: whole digits, decimals; `exponent` that of its compact form.
const _select = (rule: Rule, whole: string, decimals: string, exponent: number): Category => {
  const all = whole + "0".repeat(exponent);
  // Only the last digits matter, and whether there is more than zero before them.
  const i = all.length > 15 ? Number(all.slice(-14)) + 1e14 : Number(all);
  const f = Number(decimals.slice(0, 15) || "0"), t = Number(decimals.slice(0, 15).replace(/0+$/, "") || "0");
  return rule(t === 0 ? i : Number(`${i}.${decimals.slice(0, 15)}`), i, decimals.length, f, t, exponent);
};
export const cardinal = (locale: string, whole: string, decimals: string, exponent = 0): Category => _select(_ruleOf(_CARDINAL, locale), whole, decimals, exponent);
/// The text for the category out of what the data has: one for all, or one for each that differs.
export const perPlural = (texts: string | Partial<Record<Category, string>>, category: Category): string => typeof texts === "string" ? texts : texts[category] ?? texts.other!;

interface PluralData {
  /// PluralRules know no regions but for Portugal.
  name: string;
  cardinal: { categories: Category[]; range: Record<string, Category> };
  ordinal: { categories: Category[]; range: Record<string, Category> };
}
class _Plurals {
  _name: string;
  _type: "cardinal" | "ordinal";
  _digits: DigitOptions;
  _rule: Rule;
  constructor(locales?: Intl.LocalesArgument, options?: Intl.PluralRulesOptions) {
    const own = asOptions(options);
    this._name = resolveLocale(locales, []).name;
    option(own, "localeMatcher", ["lookup", "best fit"]);
    this._type = option(own, "type", ["cardinal", "ordinal"], "cardinal");
    this._digits = new DigitOptions(own, 0, 3, false);
    this._rule = _ruleOf(this._type === "cardinal" ? _CARDINAL : _ORDINAL, this._name);
  }
  select(n: number): Category {
    const value = numeric(typeof n === "bigint" ? n : Number(n));
    if (value.special !== undefined) return "other";
    const { whole, decimals } = this._digits.show(this._digits.round(value), value);
    return _select(this._rule, whole, decimals, 0);
  }
  range(start: number | bigint, end: number | bigint): Category {
    if (start === undefined || end === undefined) throw new TypeError("start or end is undefined");
    const from = this.select(Number(start)), to = this.select(Number(end));
    if (Number.isNaN(Number(start)) || Number.isNaN(Number(end))) throw new RangeError("Invalid argument");
    return kept<PluralData>(this._name, "plural")[this._type].range[`${from} ${to}`] ?? "other";
  }
  resolved(): Intl.ResolvedPluralRulesOptions {
    const { name, [this._type]: { categories } } = kept<PluralData>(this._name, "plural");
    return {
      locale: name, type: this._type, notation: "standard", ...this._digits.shown(), pluralCategories: [...categories], ...this._digits.rounding(),
    } as unknown as Intl.ResolvedPluralRulesOptions;
  }
}

const _own = states<_Plurals>("PluralRules");
class _PluralRules {
  constructor(locales?: Intl.LocalesArgument, options?: Intl.PluralRulesOptions) {
    if (new.target === undefined) throw new TypeError("Constructor Intl.PluralRules requires 'new'");
    _own.set(this, new _Plurals(locales, options));
  }
  select(n: number): Category { return _own.of(this).select(n); }
  selectRange(start: number | bigint, end: number | bigint): Category { return _own.of(this).range(start, end); }
  resolvedOptions(): Intl.ResolvedPluralRulesOptions { return _own.of(this).resolved(); }
}
export const PluralRules = published(_PluralRules, "PluralRules");
