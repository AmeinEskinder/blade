/// `Intl.DurationFormat`.
import { isNumbering, joined, kept, numberOption, option, type Part, published, resolveLocale, states, strictOptions, table, typeOption, withKeywords } from "node:internal/intl/locale";
import { ListFormat } from "node:internal/intl/list";
import { NumberFormat } from "node:internal/intl/number";

const _UNITS = ["years", "months", "weeks", "days", "hours", "minutes", "seconds", "milliseconds", "microseconds", "nanoseconds"] as const;
type Unit = typeof _UNITS[number];
const _WIDTHS = ["long", "short", "narrow"] as const;
type Style = "long" | "short" | "narrow" | "numeric" | "2-digit" | "fractional";
interface UnitOptions { style: Style; always: boolean }
type Duration = Partial<Record<Unit, number>>;

const _LIMIT = 2 ** 53;
const _read = (value: unknown): Record<Unit, number> => {
  if (typeof value === "string") throw new RangeError(`Invalid duration: ${value}`);
  if (typeof value !== "object" || value === null) throw new TypeError("Invalid duration");
  const out = {} as Record<Unit, number>;
  let found = false, sign = 0;
  for (const unit of _UNITS) {
    const given = (value as Duration)[unit];
    if (given === undefined) { out[unit] = 0; continue; }
    found = true;
    const n = Number(given);
    if (!Number.isInteger(n)) throw new RangeError(`Invalid duration: ${unit} must be an integer`);
    if (n !== 0) {
      if (sign !== 0 && Math.sign(n) !== sign) throw new RangeError("Invalid duration: all units must have the same sign");
      sign = Math.sign(n);
    }
    out[unit] = n;
  }
  if (!found) throw new TypeError("Invalid duration: no unit");
  const whole = out.days * 86400 + out.hours * 3600 + out.minutes * 60 + out.seconds + Math.trunc(out.milliseconds / 1e3) + Math.trunc(out.microseconds / 1e6) + Math.trunc(out.nanoseconds / 1e9);
  if (Math.abs(out.years) >= 2 ** 32 || Math.abs(out.months) >= 2 ** 32 || Math.abs(out.weeks) >= 2 ** 32 || Math.abs(whole) >= _LIMIT) throw new RangeError("Invalid duration: out of range");
  return out;
};

class _Durations {
  _name: string;
  _locale: string;
  _numbering: string;
  _style: "long" | "short" | "narrow" | "digital";
  _units = {} as Record<Unit, UnitOptions>;
  _fraction?: number;

  constructor(locales?: Intl.LocalesArgument, options?: Record<string, unknown>) {
    const own = strictOptions(options);
    const { name, keywords } = resolveLocale(locales, ["nu"]);
    option(own, "localeMatcher", ["lookup", "best fit"]);
    const numbering = [typeOption(own, "numberingSystem"), keywords.nu].find(isNumbering);
    this._name = name;
    this._numbering = numbering ?? kept<{ numbering: string }>(name, "number").numbering;
    this._locale = withKeywords(name, { nu: numbering !== undefined && numbering === keywords.nu ? numbering : undefined });
    const base = this._style = option(own, "style", ["long", "short", "narrow", "digital"], "short");

    let before: Style | undefined;
    for (const [i, unit] of _UNITS.entries()) {
      const isDate = i < 4, isFraction = i > 6;
      const allowed: Style[] = isDate ? [..._WIDTHS] : isFraction ? [..._WIDTHS, "numeric"] : [..._WIDTHS, "numeric", "2-digit"];
      let style = option<Style>(own, unit, allowed);
      let always = style !== undefined;
      const follows = before === "numeric" || before === "2-digit" || before === "fractional";
      if (style === undefined) {
        if (base === "digital") { style = isDate ? "short" : "numeric"; always = i === 4 || i === 5 || i === 6; }
        else if (follows && !isDate) { style = "numeric"; always = unit === "minutes" || unit === "seconds"; } else style = base;
      }
      if (style === "numeric" && isFraction) { style = "fractional"; always = false; }
      const display = option(own, `${unit}Display`, ["auto", "always"], always ? "always" : "auto");
      if (display === "always" && style === "fractional") throw new RangeError(`Invalid option : ${unit}Display`);
      if (before === "fractional" && style !== "fractional") throw new RangeError(`Invalid option : ${unit}`);
      if (follows && before !== "fractional" && style !== "fractional" && style !== "numeric" && style !== "2-digit") throw new RangeError(`Invalid option : ${unit}`);
      if (follows && (unit === "minutes" || unit === "seconds")) style = "2-digit";
      this._units[unit] = { style, always: display === "always" };
      if (i >= 4) before = style;
    }
    this._fraction = numberOption(own.fractionalDigits, "fractionalDigits", 0, 9);
  }

  _number(options: Record<string, unknown>): Intl.NumberFormat { return new NumberFormat(this._name, { numberingSystem: this._numbering, ...options } as Intl.NumberFormatOptions); }
  /// The seconds, or a part of them, with all that is smaller behind the point, exactly.
  _withFraction(duration: Record<Unit, number>, unit: Unit): string {
    const from = _UNITS.indexOf(unit), digits = (9 - from) * 3;
    let sum = 0n;
    for (const [i, smaller] of _UNITS.entries()) if (i >= from) sum += BigInt(duration[smaller]) * 10n ** BigInt((9 - i) * 3);
    const text = (sum < 0n ? -sum : sum).toString().padStart(digits + 1, "0");
    return `${sum < 0n ? "-" : ""}${text.slice(0, -digits)}.${text.slice(-digits)}`;
  }
  _groups(value: unknown): Part[][] {
    const duration = _read(value), negative = _UNITS.some((unit) => duration[unit] < 0);
    const groups: Part[][] = [];
    // Between the hours and minutes of a clock.
    const separator = /\}([.:])\{m/.exec(table<string>(this._name, "pattern/nn-")!)?.[1] ?? ":";
    let inClock = false, signed = false;
    for (const [i, unit] of _UNITS.entries()) {
      const { style, always } = this._units[unit], next = _UNITS[i + 1];
      if (style === "fractional") break;
      const whole = i >= 6 && next !== undefined && this._units[next].style === "fractional";
      const amount = whole ? this._withFraction(duration, unit) : duration[unit], isZero = whole ? /^-?0\.0*$/.test(String(amount)) : amount === 0;
      const isClock = style === "numeric" || style === "2-digit";
      // Between hours and seconds the minutes stay.
      const between = unit === "minutes" && inClock && (this._units.seconds.always || _UNITS.slice(6).some((u) => duration[u] !== 0));
      if (isZero && !always && !between) continue;
      const options: Record<string, unknown> = whole ? { minimumFractionDigits: this._fraction ?? 0, maximumFractionDigits: this._fraction ?? 9, roundingMode: "trunc" } : {};
      // The sign is said once, by the first unit, even if that is zero.
      const first = negative && !signed;
      const shown = first && isZero ? -0 : amount;
      if (signed) options.signDisplay = "never";
      signed ||= negative;
      const singular = unit.slice(0, -1);
      const mark = (parts: Intl.NumberFormatPart[]): Part[] => parts.map((p) => ({ ...p, unit: singular }));
      if (!isClock) {
        groups.push(mark(this._number({ ...options, style: "unit", unit: singular, unitDisplay: style }).formatToParts(shown as number)));
        continue;
      }
      const parts = mark(this._number({ ...options, useGrouping: false, ...(style === "2-digit" ? { minimumIntegerDigits: 2 } : {}) }).formatToParts(shown as number));
      // As V8 does it, seconds go on with whatever is before them.
      if (unit === "hours" || unit === "minutes" && !inClock || groups.length === 0) groups.push(parts); else groups[groups.length - 1].push({ type: "literal", value: separator }, ...parts);
      inClock = true;
    }
    return groups;
  }
  parts(value: unknown): Part[] {
    const groups = this._groups(value);
    const list = new ListFormat(this._name, { type: "unit", style: this._style === "digital" ? "short" : this._style });
    let at = 0;
    return list.formatToParts(groups.map(joined)).flatMap((part): Part[] => part.type === "element" ? groups[at++] : [part]);
  }
  resolved(): Record<string, unknown> {
    const out: Record<string, unknown> = { locale: this._locale, numberingSystem: this._numbering, style: this._style };
    for (const unit of _UNITS) {
      const { style, always } = this._units[unit];
      out[unit] = style === "fractional" ? "numeric" : style;
      out[`${unit}Display`] = always ? "always" : "auto";
    }
    if (this._fraction !== undefined) out.fractionalDigits = this._fraction;
    return out;
  }
}

const _own = states<_Durations>("DurationFormat");
class _DurationFormat {
  constructor(locales?: Intl.LocalesArgument, options?: Record<string, unknown>) {
    if (new.target === undefined) throw new TypeError("Constructor Intl.DurationFormat requires 'new'");
    _own.set(this, new _Durations(locales, options));
  }
  format(duration: unknown): string { return joined(_own.of(this).parts(duration)); }
  formatToParts(duration: unknown): Part[] { return _own.of(this).parts(duration); }
  resolvedOptions(): Record<string, unknown> { return _own.of(this).resolved(); }
}
export const DurationFormat = published(_DurationFormat, "DurationFormat");
