/// `Intl.NumberFormat`.
import { type Decimal, DigitOptions, magnitudeOf, numeric, type Shown } from "node:internal/intl/decimal";
import { asOptions, digits, isNumbering, joined, kept, option, type Part, published, resolveLocale, states, table, typeOption, withKeywords } from "node:internal/intl/locale";
import { cardinal, type Category, perPlural } from "node:internal/intl/plural";

type Texts = string | Partial<Record<Category, string>>;
/// A text with # for the digits, - for the sign and ¤ for the currency; the second is that of numbers with a sign.
type Pair = [string, string];
type Sizes = [number, number, number];
interface NumberData {
  decimal: string; group: string; minus: string; plus: string; percent: string; exponent: string; nan: string; infinity: string;
  currencyDecimal: string; currencyGroup: string;
  /// The digits of the last group and of those before, and how many there have to be before the first separator.
  groups: Sizes; percentGroups: Sizes; currencyGroups: Sizes;
  /// What says the direction of the text before a sign, in Arabic and Hebrew.
  mark: string;
  percentage: Pair; percentCompact: string; currency: Pair; currencyLetters: Pair; currencyCode: Pair; accounting: Pair; accountingLetters: Pair; accountingCode: Pair; currencyName: Pair;
  between: string; about: string; numbering: string;
}

const _STYLES = ["decimal", "percent", "currency", "unit"] as const;
const _SIGNS = ["auto", "never", "always", "exceptZero", "negative"] as const;
const _NOTATIONS = ["standard", "scientific", "engineering", "compact"] as const;
const _WIDTHS = ["long", "short", "narrow"] as const;

/// Between a symbol like CHF and the digits there is a space, but not after $.
const _isSign = (c: string): boolean => /[$+<=>|~^`¢-¥֏؋৲৳৻૱௹฿៛₠-⃀﷼﹩＄￠-￦]/.test(c);
/// The parts of a text around the digits: `type`, with literal white space around it.
const _affix = (out: Part[], text: string, type: string): void => {
  const [, before, own, after] = /^([\s\u200e\u200f]*)([^]*?)([\s\u200e\u200f]*)$/.exec(text)!;
  if (before !== "") out.push({ type: "literal", value: before });
  if (own !== "") out.push({ type, value: own });
  if (after !== "") out.push({ type: "literal", value: after });
};
/// The locale whose separators and signs belong to digits other than the usual ones of a language.
const _symbolsOf = (name: string, usual: string, numbering: string): string =>
  numbering === usual ? name : numbering === "arab" ? "ar-EG" : numbering === "arabext" ? "fa" : usual === "arab" || usual === "arabext" ? "ar" : name;
const _isDigit = ({ type }: Part): boolean => /^(integer|group|decimal|fraction|infinity|exponent.*)$/.test(type);
/// Each a pair of what is before the digits and behind them.
interface Split { unit: [Part[], Part[]]; sign: [Part[], Part[]]; digits: Part[] }
const _isUnit = (unit: string): boolean => {
  const units = kept<string[]>("=root", "units");
  const [top, below, more] = unit.split("-per-");
  return units.includes(top) && (below === undefined || units.includes(below)) && more === undefined;
};

/// What a `NumberFormat` is and does.
class _Numbers {
  _locale: string;
  _name: string;
  _data: NumberData;
  _symbols: NumberData;
  _numbering: string;
  _style: typeof _STYLES[number];
  _currency?: string;
  _currencyDisplay: "code" | "symbol" | "narrowSymbol" | "name";
  _accounting: boolean;
  _unit?: string;
  _unitDisplay: typeof _WIDTHS[number];
  _notation: typeof _NOTATIONS[number];
  _compactLong: boolean;
  _sign: typeof _SIGNS[number];
  _grouping: "auto" | "always" | "min2" | false;
  _digits: DigitOptions;
  format?: (value: number | bigint) => string;

  constructor(locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
    const own = asOptions(options);
    const { name, keywords } = resolveLocale(locales, ["nu"]);
    option(own, "localeMatcher", ["lookup", "best fit"]);
    this._name = name;
    this._data = kept<NumberData>(name, "number");
    const asked = typeOption(own, "numberingSystem");
    const numbering = [asked, keywords.nu].find(isNumbering);
    this._numbering = numbering ?? this._data.numbering;
    this._symbols = kept<NumberData>(_symbolsOf(name, this._data.numbering, this._numbering), "number");
    this._locale = withKeywords(name, { nu: numbering !== undefined && numbering === keywords.nu ? numbering : undefined });

    this._style = option(own, "style", _STYLES, "decimal");
    const currency = option(own, "currency");
    if (currency !== undefined && !/^[a-z]{3}$/i.test(currency)) throw new RangeError(`Invalid currency code : ${currency}`);
    if (this._style === "currency" && currency === undefined) throw new TypeError("Currency code is required with currency style.");
    this._currencyDisplay = option(own, "currencyDisplay", ["code", "symbol", "narrowSymbol", "name"], "symbol");
    this._accounting = option(own, "currencySign", ["standard", "accounting"], "standard") === "accounting";
    const unit = option(own, "unit");
    if (unit !== undefined && !_isUnit(unit)) throw new RangeError(`Invalid unit argument for Intl.NumberFormat() '${unit}'`);
    if (this._style === "unit" && unit === undefined) throw new TypeError("Unit is required with unit style.");
    this._unitDisplay = option(own, "unitDisplay", _WIDTHS, "short");
    if (this._style === "currency") this._currency = currency!.toUpperCase();
    if (this._style === "unit") this._unit = unit;

    this._notation = option(own, "notation", _NOTATIONS, "standard");
    let least = 0, most = this._style === "percent" ? 0 : 3;
    if (this._style === "currency" && this._notation === "standard") least = most = kept<Record<string, number>>("=root", "digits")[this._currency!] ?? 2;
    this._digits = new DigitOptions(own, least, most, this._notation === "compact");
    this._compactLong = option(own, "compactDisplay", ["short", "long"], "short") === "long";
    const { useGrouping } = own as { useGrouping?: unknown };
    this._grouping = useGrouping === undefined || useGrouping === "true" || useGrouping === "false" ? this._notation === "compact" ? "min2" : "auto"
      : useGrouping === true ? "always" : !useGrouping ? false : option(own, "useGrouping", ["min2", "auto", "always"] as const, "auto");
    this._sign = option(own, "signDisplay", _SIGNS, "auto");
  }

  /// The digits, with the separators and those of the numbering system.
  _number(out: Part[], { whole, decimals }: Shown): void {
    const { currencyGroup, currencyDecimal, group, decimal } = this._symbols;
    const { groups: sizes, percentGroups, currencyGroups } = this._data;
    const money = this._style === "currency", [primary, secondary, least] = money ? currencyGroups : this._style === "percent" || this._unit === "percent" ? percentGroups : sizes;
    const write = (type: string, value: string): void => { out.push({ type, value: digits(value, this._numbering) }); };
    const needed = this._grouping === "always" ? 1 : this._grouping === "min2" ? 2 : least;
    if (this._grouping === false || whole.length < primary + needed) write("integer", whole);
    else {
      const groups = [whole.slice(-primary)];
      for (let end = whole.length - primary; end > 0; end -= secondary) groups.unshift(whole.slice(Math.max(0, end - secondary), end));
      for (const [i, text] of groups.entries()) {
        if (i > 0) out.push({ type: "group", value: money ? currencyGroup : group });
        write("integer", text);
      }
    }
    if (decimals !== "") { out.push({ type: "decimal", value: money ? currencyDecimal : decimal }); write("fraction", decimals); }
  }

  /// The value as the notation wants it, its digits, and what stands around them.
  _scaled(value: Decimal): { value: Decimal; shown: Shown; exponent: number; texts?: Texts } {
    const show = (v: Decimal): { value: Decimal; shown: Shown } => { const rounded = this._digits.round(v); return { value: rounded, shown: this._digits.show(rounded, v) }; };
    if (this._notation === "standard") return { ...show(value), exponent: 0 };
    // Money has long forms only with the currency's name.
    const compact = this._notation === "compact" ? kept<[number, Texts][]>(this._name, this._compactLong && (this._style !== "currency" || this._currencyDisplay === "name") ? "compact/long" : "compact/short") : null;
    const at = (magnitude: number): { exponent: number; texts?: Texts } => {
      if (compact === null) return { exponent: this._notation === "engineering" ? Math.floor(magnitude / 3) * 3 : magnitude };
      const row = compact[Math.min(magnitude, compact.length + 2) - 3];
      return row === undefined ? { exponent: 0 } : { exponent: row[0], texts: row[1] };
    };
    const magnitude = magnitudeOf(value);
    const attempt = (m: number): { value: Decimal; shown: Shown; exponent: number; texts?: Texts } => { const { exponent, texts } = at(m); return { ...show({ ...value, scale: value.digits === "" ? 0 : value.scale + exponent }), exponent, texts }; };
    const first = attempt(magnitude);
    // 999.9 thousand is a million.
    if (first.value.digits !== "" && magnitudeOf(first.value) + first.exponent > magnitude) return attempt(magnitude + 1);
    return first;
  }

  /// `about` is a sign for a number that is only near, for ranges.
  parts(given: Decimal, about = ""): Part[] {
    const data = this._data, symbols = this._symbols, percent = this._style === "percent";
    const value = percent && given.digits !== "" ? { ...given, scale: given.scale - 2 } : given;
    const scaled = value.special === undefined ? this._scaled(value) : { value, shown: { whole: "", decimals: "" }, exponent: 0, texts: undefined };
    const zero = value.special === "nan" || value.special === undefined && scaled.value.digits === "";
    const { negative } = value;
    const sign = this._sign === "never" || this._sign === "auto" && !negative || this._sign === "exceptZero" && zero || this._sign === "negative" && (!negative || zero) || value.special === "nan" && this._sign !== "always"
      ? "" : negative ? symbols.minus : symbols.plus;

    const body = (out: Part[]): void => {
      if (value.special !== undefined) { out.push({ type: value.special, value: value.special === "nan" ? symbols.nan : symbols.infinity }); return; }
      this._number(out, scaled.shown);
      if (this._notation === "scientific" || this._notation === "engineering") {
        out.push({ type: "exponentSeparator", value: symbols.exponent });
        if (scaled.exponent < 0) out.push({ type: "exponentMinusSign", value: symbols.minus });
        out.push({ type: "exponentInteger", value: digits(String(Math.abs(scaled.exponent)), this._numbering) });
      }
    };
    const { shown, texts } = scaled;
    const compacted = (out: Part[]): void => {
      if (texts === undefined) { body(out); return; }
      const category = shown.whole === "1" && shown.decimals === "" ? "one" : cardinal(this._name, shown.whole, shown.decimals);
      const text = perPlural(texts, category), at = text.indexOf("#");
      if (at < 0) { _affix(out, text, "compact"); return; }
      _affix(out, text.slice(0, at), "compact");
      body(out);
      _affix(out, text.slice(at + 1), "compact");
    };
    const category = (): Category => value.special !== undefined ? "other" : cardinal(this._name, shown.whole, shown.decimals, this._notation === "compact" ? scaled.exponent : 0);
    const writeSign = (out: Part[]): void => {
      if (about !== "") out.push({ type: "approximatelySign", value: about });
      if (sign !== "") out.push({ type: negative ? "minusSign" : "plusSign", value: sign });
    };
    const signed = (out: Part[]): void => {
      if (sign !== "" && symbols.mark !== "") out.push({ type: "literal", value: symbols.mark });
      writeSign(out);
      compacted(out);
    };

    const out: Part[] = [];
    if (this._style === "decimal") signed(out);
    else if (this._style === "unit" || percent && this._notation === "compact") {
      const texts = this._unitTexts(), text = perPlural(texts, category()), at = text.indexOf("#");
      if (at < 0) _affix(out, text, "unit");
      else { _affix(out, text.slice(0, at), "unit"); signed(out); _affix(out, text.slice(at + 1), "unit"); }
    } else {
      const [pair, name] = percent ? [data.percentage, data.percent] : this._money(category, value.special === undefined);
      // Where a negative number is in parentheses, others get their sign in front.
      const pattern = sign + about === "" ? pair[0] : negative || pair[1].includes("-") ? pair[1] : `${symbols.mark}-${pair[0]}`;
      let literal = "";
      const flush = (): void => { if (literal !== "") out.push({ type: "literal", value: literal }); literal = ""; };
      for (const c of pattern) {
        if (c === "#") { flush(); compacted(out); }
        else if (c === "-") { flush(); writeSign(out); }
        else if (c === "¤") { flush(); _affix(out, name, "currency"); }
        else if (percent && c === data.percent) { flush(); out.push({ type: "percentSign", value: c }); }
        else literal += c;
      }
      flush();
    }
    return out;
  }
  _money(category: () => Category, hasDigits: boolean): [Pair, string] {
    const code = this._currency!;
    const [names, symbol = code, narrow = symbol] = table<[Texts, string?, string?]>(this._name, `currency/${code}`) ?? [code];
    const name = this._currencyDisplay === "name" ? perPlural(names, category()) : this._currencyDisplay === "code" ? code : this._currencyDisplay === "symbol" ? symbol : narrow;
    const { currency, currencyLetters, currencyCode, currencyName, accounting, accountingLetters, accountingCode } = this._data;
    if (this._currencyDisplay === "name") return [currencyName, name];
    const [plain, letters, coded] = this._accounting ? [accounting, accountingLetters, accountingCode] : [currency, currencyLetters, currencyCode];
    // Letters keep a distance to digits, but signs and the word for infinity do not need it.
    const touches = !hasDigits || _isSign(plain[0].trimStart().startsWith("¤") ? name[name.length - 1] : name[0]);
    return [touches ? plain : this._currencyDisplay === "code" ? coded : letters, name];
  }
  _unitTexts(): Texts {
    if (this._unit === undefined) return this._data.percentCompact;
    const width = _WIDTHS.indexOf(this._unitDisplay), unit = this._unit;
    const own = table<Texts[]>(this._name, `unit/${unit}`);
    if (own !== null) return own[width];
    const [top, below] = unit.split("-per-");
    const texts = table<Texts[]>(this._name, `unit/${top}`)![width], per = table<string[]>(this._name, `per/${below}`)![width];
    const fill = (text: string): string => per.replace("{0}", () => text);
    return typeof texts === "string" ? fill(texts) : Object.fromEntries(Object.entries(texts).map(([c, text]) => [c, fill(text)]));
  }

  range(start: unknown, end: unknown): Part[] {
    if (start === undefined || end === undefined) throw new TypeError("start or end is undefined");
    const from = numeric(start), to = numeric(end);
    if (from.special === "nan" || to.special === "nan") throw new RangeError("Invalid argument");
    const a = this.parts(from), b = this.parts(to);
    const mark = (parts: Part[], source: string): Part[] => parts.map((p) => ({ ...p, source }));
    if (joined(a) === joined(b)) return mark(this.parts(from, this._data.about), "shared");
    const { between } = this._data;
    const first = this._split(a), second = this._split(b), text = (parts: Part[][]): string => parts.map(joined).join("\n");
    // The unit is said once, and so is what both have next to the digits, but not if it is a single sign like $.
    const oneSign = text(first.sign) === text(second.sign) && [...joined(first.sign.flat())].length > 1;
    const own = ({ sign, digits }: Split): Part[] => oneSign ? digits : [...sign[0], ...digits, ...sign[1]];
    const repeats = !oneSign && joined(first.sign.flat()) !== "" || first.digits.some((p) => p.type === "exponentSeparator");
    return [
      ...mark([...second.unit[0], ...(oneSign ? second.sign[0] : [])], "shared"), ...mark(own(first), "startRange"), { type: "literal", value: repeats && !/\s/.test(between) ? ` ${between} ` : between, source: "shared" },
      ...mark(own(second), "endRange"), ...mark([...(oneSign ? second.sign[1] : []), ...second.unit[1]], "shared"),
    ];
  }
  /// What is around the digits: a unit or the name of a currency, and nearer to them signs, symbols and compact forms.
  _split(parts: Part[]): Split {
    const from = parts.findIndex((p) => _isDigit(p)), to = parts.findLastIndex((p) => _isDigit(p)) + 1;
    const isUnit = (p: Part): boolean => p.type === "unit" && this._unit !== "percent" || p.type === "currency" && this._currencyDisplay === "name";
    let before = parts.findLastIndex((p, i) => i < from && isUnit(p)) + 1, after = parts.findIndex((p, i) => i >= to && isUnit(p));
    if (before > 0 && parts[before].type === "literal") before++;
    if (after < 0) after = parts.length; else if (after > to && parts[after - 1].type === "literal") after--;
    return { unit: [parts.slice(0, before), parts.slice(after)], sign: [parts.slice(before, from), parts.slice(to, after)], digits: parts.slice(from, to) };
  }
  resolved(): Intl.ResolvedNumberFormatOptions {
    const out: Record<string, unknown> = { locale: this._locale, numberingSystem: this._numbering, style: this._style };
    if (this._style === "currency") Object.assign(out, { currency: this._currency, currencyDisplay: this._currencyDisplay, currencySign: this._accounting && this._sign !== "never" ? "accounting" : "standard" });
    if (this._style === "unit") Object.assign(out, { unit: this._unit, unitDisplay: this._unitDisplay });
    Object.assign(out, this._digits.shown(), { useGrouping: this._grouping, notation: this._notation });
    if (this._notation === "compact") out.compactDisplay = this._compactLong ? "long" : "short";
    return Object.assign(out, { signDisplay: this._sign }, this._digits.rounding()) as unknown as Intl.ResolvedNumberFormatOptions;
  }
}

const _own = states<_Numbers>("NumberFormat");
class _NumberFormat {
  constructor(locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) { _own.set(this, new _Numbers(locales, options)); }
  get format(): (value: number | bigint) => string {
    const own = _own.of(this);
    return own.format ??= (value) => joined(own.parts(numeric(value)));
  }
  formatToParts(value?: number | bigint | Intl.StringNumericLiteral): Intl.NumberFormatPart[] { return _own.of(this).parts(numeric(value)) as Intl.NumberFormatPart[]; }
  formatRange(start: number | bigint, end: number | bigint): string { return joined(_own.of(this).range(start, end)); }
  formatRangeToParts(start: number | bigint, end: number | bigint): Intl.NumberRangeFormatPart[] { return _own.of(this).range(start, end) as Intl.NumberRangeFormatPart[]; }
  resolvedOptions(): Intl.ResolvedNumberFormatOptions { return _own.of(this).resolved(); }
}
export const NumberFormat = published(_NumberFormat, "NumberFormat", true);
