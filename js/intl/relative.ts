/// `Intl.RelativeTimeFormat`.
import { asOptions, isNumbering, joined, kept, option, type Part, published, resolveLocale, states, typeOption, withKeywords } from "node:internal/intl/locale";
import { NumberFormat } from "node:internal/intl/number";
import { type Category, perPlural, PluralRules } from "node:internal/intl/plural";

const _STYLES = ["long", "short", "narrow"] as const;
const _NUMERICS = ["always", "auto"] as const;
const _UNITS = ["second", "minute", "hour", "day", "week", "month", "quarter", "year"] as const;

type Style = typeof _STYLES[number];
type Numeric = typeof _NUMERICS[number];
type Unit = typeof _UNITS[number];
type Texts = string | Partial<Record<Category, string>>;
/// `[past, future, autoWords]` for one style of one unit.
type UnitStyleData = [Texts, Texts, Record<string, string>];

interface RelativeState {
  locale: string;
  name: string;
  style: Style;
  numeric: Numeric;
  numbering: string;
  nf: InstanceType<typeof NumberFormat>;
  plural: Intl.PluralRules;
}
const _own = states<RelativeState>("RelativeTimeFormat");

const _singularUnit = (unit: unknown): Unit => {
  if (unit === undefined) throw new TypeError("Invalid unit argument for Intl.RelativeTimeFormat() 'undefined'");
  const text = String(unit);
  const base = text.endsWith("s") ? text.slice(0, -1) : text;
  if (!_UNITS.includes(base as Unit)) throw new RangeError(`Invalid unit argument for Intl.RelativeTimeFormat() '${text}'`);
  return base as Unit;
};

const _partsOf = (state: RelativeState, rawValue: unknown, rawUnit: unknown): Part[] => {
  const value = Number(rawValue);
  if (!Number.isFinite(value)) throw new RangeError("Value need to be finite number for Intl.RelativeTimeFormat.prototype.format()");
  const unit = _singularUnit(rawUnit);
  const data = kept<UnitStyleData[]>(state.name, `relative/${unit}`)[_STYLES.indexOf(state.style)];
  if (state.numeric === "auto") {
    const key = value === 0 ? "0" : String(value);
    const word = data[2][key];
    if (word !== undefined) return [{ type: "literal", value: word }];
  }
  const past = value < 0 || Object.is(value, -0);
  const abs = Math.abs(value);
  const category = state.plural.select(abs);
  const pattern = perPlural(past ? data[0] : data[1], category);
  const numberParts = state.nf.formatToParts(abs);
  const hash = pattern.indexOf("#");
  if (hash < 0) return pattern === "" ? [] : [{ type: "literal", value: pattern }];
  const out: Part[] = [];
  const before = pattern.slice(0, hash);
  const after = pattern.slice(hash + 1);
  if (before !== "") out.push({ type: "literal", value: before });
  for (const part of numberParts) out.push({ type: part.type, value: part.value, unit });
  if (after !== "") out.push({ type: "literal", value: after });
  return out;
};

class _RelativeTimeFormat {
  constructor(locales?: Intl.LocalesArgument, options?: Intl.RelativeTimeFormatOptions) {
    if (new.target === undefined) throw new TypeError("Constructor Intl.RelativeTimeFormat requires 'new'");
    const own = asOptions(options);
    const { name, keywords } = resolveLocale(locales, ["nu"]);
    option(own, "localeMatcher", ["lookup", "best fit"]);
    const asked = typeOption(own, "numberingSystem");
    const defaultNumbering = kept<{ numbering: string }>(name, "number").numbering;
    const picked = [asked, keywords.nu].find(isNumbering);
    const numbering = picked ?? defaultNumbering;
    const locale = withKeywords(name, { nu: picked !== undefined && picked === keywords.nu && asked === undefined ? picked : undefined });
    const style = option(own, "style", _STYLES, "long");
    const numeric = option(own, "numeric", _NUMERICS, "always");
    const nf = new NumberFormat(locale, { numberingSystem: numbering });
    const plural = new PluralRules(name) as unknown as Intl.PluralRules;
    _own.set(this, { locale, name, style, numeric, numbering, nf, plural });
  }
  format(value: number, unit: Intl.RelativeTimeFormatUnit): string {
    return joined(_partsOf(_own.of(this), value, unit));
  }
  formatToParts(value: number, unit: Intl.RelativeTimeFormatUnit): Intl.RelativeTimeFormatPart[] {
    return _partsOf(_own.of(this), value, unit) as Intl.RelativeTimeFormatPart[];
  }
  resolvedOptions(): Intl.ResolvedRelativeTimeFormatOptions {
    const { locale, style, numeric, numbering } = _own.of(this);
    return { locale, style, numeric, numberingSystem: numbering };
  }
}
export const RelativeTimeFormat = published(_RelativeTimeFormat, "RelativeTimeFormat");
