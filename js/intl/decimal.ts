/// Exact decimals, and how many of their digits to show.
import { numberOption, option } from "node:internal/intl/locale";

export interface Decimal {
  negative: boolean;
  /// Without zeros at its begin, "" for zero.
  digits: string;
  /// How many of the digits are behind the point; fewer than none are zeros before it.
  scale: number;
  special?: "nan" | "infinity";
}
/// What a number looks like, without its sign.
export interface Shown { whole: string; decimals: string }

const _parse = (text: string): Decimal => {
  const [, sign, whole, decimals = "", exponent = "0"] = /^([+-]?)(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(text)!;
  const digits = (whole + decimals).replace(/^0+/, "");
  const scale = decimals.length - Number(exponent);
  return digits === "" ? { negative: sign === "-", digits, scale: 0 } : { negative: sign === "-", digits, scale };
};
export const toDecimal = (value: number | bigint | string): Decimal => {
  if (typeof value === "string") {
    const text = value.trim();
    if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d{1,4})?$/i.test(text)) return _parse(text);
    value = Number(text);
  }
  if (typeof value === "bigint") return _parse(value.toString());
  if (Number.isNaN(value)) return { negative: false, digits: "", scale: 0, special: "nan" };
  if (!Number.isFinite(value)) return { negative: value < 0, digits: "", scale: 0, special: "infinity" };
  if (Object.is(value, -0)) return { negative: true, digits: "", scale: 0 };
  return _parse(String(value));
};
/// What formats take: a number, or text with one, which keeps all of its digits.
export const numeric = (value: unknown): Decimal => {
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "string") return toDecimal(value);
  const primitive = typeof value === "object" && value !== null ? (value as { [Symbol.toPrimitive]?: unknown; valueOf(): unknown }).valueOf() : value;
  return toDecimal(typeof primitive === "bigint" || typeof primitive === "string" ? primitive : Number(value));
};
/// The power of ten of the first digit.
export const magnitudeOf = (value: Decimal): number => value.digits === "" ? 0 : value.digits.length - value.scale - 1;

export const ROUNDING_MODES = ["ceil", "floor", "expand", "trunc", "halfCeil", "halfFloor", "halfExpand", "halfTrunc", "halfEven"] as const;
type RoundingMode = typeof ROUNDING_MODES[number];

/// `value` with at most `places` decimals, a multiple of `increment` of the last of them.
const _round = (value: Decimal, places: number, increment: number, mode: RoundingMode): Decimal => {
  const drop = value.scale - places;
  if (value.digits === "" || drop <= 0 && increment === 1) return value;
  let kept: bigint, rest: number; // The rest: 0, 1 below a half, 2 a half, 3 above it.
  if (increment === 1) {
    const at = value.digits.length - drop;
    const lost = at < 0 ? "0" + value.digits : value.digits.slice(at);
    kept = at <= 0 ? 0n : BigInt(value.digits.slice(0, at));
    rest = /^0*$/.test(lost) ? 0 : lost[0] < "5" ? 1 : lost[0] === "5" && /^50*$/.test(lost) ? 2 : 3;
  } else {
    const unit = BigInt(increment) * 10n ** BigInt(Math.max(drop, 0)), all = BigInt(value.digits) * 10n ** BigInt(Math.max(-drop, 0));
    kept = all / unit;
    const lost = (all % unit) * 2n;
    rest = lost === 0n ? 0 : lost < unit ? 1 : lost === unit ? 2 : 3;
  }
  const { negative } = value;
  let up = false;
  if (rest !== 0) switch (mode) {
    case "ceil": up = !negative; break;
    case "floor": up = negative; break;
    case "expand": up = true; break;
    case "trunc": break;
    case "halfCeil": up = rest === 3 || rest === 2 && !negative; break;
    case "halfFloor": up = rest === 3 || rest === 2 && negative; break;
    case "halfExpand": up = rest >= 2; break;
    case "halfTrunc": up = rest === 3; break;
    case "halfEven": up = rest === 3 || rest === 2 && kept % 2n === 1n; break;
  }
  if (up) kept += 1n;
  kept *= BigInt(increment);
  return { negative, digits: kept === 0n ? "" : kept.toString(), scale: kept === 0n ? 0 : places };
};

const _INCREMENTS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000];
/// The options of `Intl.NumberFormat` and `Intl.PluralRules` that say which digits to show.
export class DigitOptions {
  integer = 1;
  minFraction = 0;
  maxFraction = 0;
  minSignificant = 0;
  maxSignificant = 0;
  kind: "fraction" | "significant" | "more" | "less" = "fraction";
  mode: RoundingMode = "halfExpand";
  increment = 1;
  zeros: "auto" | "stripIfInteger" = "auto";

  /// `least` and `most` are the decimals to show when the options do not say.
  constructor(options: Record<string, unknown>, least: number, most: number, compact: boolean) {
    this.integer = numberOption(options.minimumIntegerDigits, "minimumIntegerDigits", 1, 21) ?? 1;
    const { minimumFractionDigits, maximumFractionDigits, minimumSignificantDigits, maximumSignificantDigits } = options;
    this.increment = numberOption(options.roundingIncrement, "roundingIncrement", 1, 5000) ?? 1;
    if (!_INCREMENTS.includes(this.increment)) throw new RangeError("roundingIncrement value is out of range.");
    this.mode = option(options, "roundingMode", ROUNDING_MODES, "halfExpand");
    const priority = option(options, "roundingPriority", ["auto", "morePrecision", "lessPrecision"], "auto");
    this.zeros = option(options, "trailingZeroDisplay", ["auto", "stripIfInteger"], "auto");
    if (this.increment !== 1) most = least;
    const significant = minimumSignificantDigits !== undefined || maximumSignificantDigits !== undefined;
    const fraction = minimumFractionDigits !== undefined || maximumFractionDigits !== undefined;
    const needSignificant = priority !== "auto" || significant;
    const needFraction = priority !== "auto" || !(needSignificant || !fraction && compact);
    if (needSignificant) {
      this.minSignificant = numberOption(minimumSignificantDigits, "minimumSignificantDigits", 1, 21) ?? 1;
      this.maxSignificant = numberOption(maximumSignificantDigits, "maximumSignificantDigits", this.minSignificant, 21) ?? 21;
    }
    if (needFraction) {
      const low = numberOption(minimumFractionDigits, "minimumFractionDigits", 0, 100), high = numberOption(maximumFractionDigits, "maximumFractionDigits", 0, 100);
      this.minFraction = low ?? Math.min(least, high ?? most);
      this.maxFraction = high ?? Math.max(most, this.minFraction);
      if (this.minFraction > this.maxFraction) throw new RangeError("maximumFractionDigits value is out of range.");
    }
    if (!needSignificant && !needFraction) {
      this.minSignificant = 1;
      this.maxSignificant = 2;
      this.kind = "more";
    } else this.kind = priority === "morePrecision" ? "more" : priority === "lessPrecision" ? "less" : significant ? "significant" : "fraction";
    if (this.increment !== 1) {
      if (this.kind !== "fraction") throw new TypeError("roundingIncrement value is invalid.");
      if (this.minFraction !== this.maxFraction) throw new RangeError("roundingIncrement value is out of range.");
    }
  }

  round(value: Decimal): Decimal {
    return _round(value, this._places(value)[0], this.increment, this.mode);
  }
  /// How many decimals to keep, and whether the significant digits decide.
  _places(value: Decimal): [number, boolean] {
    const bySignificant = this.maxSignificant - magnitudeOf(value) - 1;
    const useSignificant = this.kind === "significant" || this.kind === "more" && bySignificant >= this.maxFraction || this.kind === "less" && bySignificant < this.maxFraction;
    return useSignificant ? [bySignificant, true] : [this.maxFraction, false];
  }
  /// The digits of `value`, which `round` made out of `from`.
  show(value: Decimal, from: Decimal = value): Shown {
    const { digits, scale } = value;
    let whole = scale <= 0 ? digits + (digits === "" ? "" : "0".repeat(-scale)) : digits.slice(0, Math.max(0, digits.length - scale));
    let decimals = scale <= 0 ? "" : digits.slice(Math.max(0, digits.length - scale)).padStart(scale, "0");
    decimals = decimals.replace(/0+$/, "");
    const least = this._places(from)[1] ? this.minSignificant - (digits === "" ? 1 : magnitudeOf(value) + 1) : this.minFraction;
    if (decimals.length < least) decimals = decimals.padEnd(least, "0");
    if (this.zeros === "stripIfInteger" && /^0*$/.test(decimals)) decimals = "";
    whole = whole.padStart(this.integer, "0");
    return { whole, decimals };
  }
  /// As `resolvedOptions` tells it.
  shown(): Record<string, unknown> {
    const out: Record<string, unknown> = { minimumIntegerDigits: this.integer };
    if (this.kind !== "significant") { out.minimumFractionDigits = this.minFraction; out.maximumFractionDigits = this.maxFraction; }
    if (this.kind !== "fraction") { out.minimumSignificantDigits = this.minSignificant; out.maximumSignificantDigits = this.maxSignificant; }
    return out;
  }
  rounding(): Record<string, unknown> {
    return {
      roundingIncrement: this.increment, roundingMode: this.mode,
      roundingPriority: this.kind === "more" ? "morePrecision" : this.kind === "less" ? "lessPrecision" : "auto", trailingZeroDisplay: this.zeros,
    };
  }
}
