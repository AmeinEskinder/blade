/// `Intl.DateTimeFormat`, with the Gregorian calendar and those that differ from it only in the year.
import { offsetAt, readZone, type Zone } from "node:internal/intl/offsets";
import { asOptions, booleanOption, digits, isNumbering, joined, kept, numberOption, option, type Part, published, resolveLocale, states, table, typeOption, withKeywords } from "node:internal/intl/locale";

interface DateData {
  dateStyle: string[];
  /// By their length, with 24 hours and with 12.
  timeStyle: [string[], string[]];
  join: string[]; joinStyle: string[];
  /// A time with its zone.
  zone: string;
  /// How a date and a range of hours in that day are put together.
  joinHours: string[]; joinStyleHours: string[];
  /// Between the ends of a range that have nothing in common.
  between: string;
  fraction: string; cycle: Cycle; calendar: string;
  /// GMT+5:30 and GMT+05:30, GMT-4, and GMT itself twice.
  offset: [string, string, string, string, string];
}
type Cycle = "h11" | "h12" | "h23" | "h24";
const _CYCLES = ["h11", "h12", "h23", "h24"] as const;
const _STYLES = ["full", "long", "medium", "short"] as const;
const _WIDTHS = ["narrow", "short", "long"] as const;
const _TWO = ["2-digit", "numeric"] as const;
const _MONTHS = ["2-digit", "numeric", "narrow", "short", "long"] as const;
const _ZONE_NAMES = ["short", "long", "shortOffset", "longOffset", "shortGeneric", "longGeneric"] as const;
/// The keys of the dates that styles write.
const _LIKE_STYLES = ["lnln", "-nln", "-nsn", "-n2n", "-nin", "-2in", "-2i2", "-22n", "-222", "snsn", "-ni2", "-n22"];
const _KEY: Record<string, string> = { long: "l", short: "s", narrow: "n" };

const _zones = new Map<string, Zone>();
interface ZoneName { name: string; /// Of a zone that is only an offset, in seconds.
  fixed?: number }
export const findZone = (text: string): ZoneName => {
  const offset = /^([+-])(\d\d)(?::?(\d\d))?$/.exec(text);
  if (offset !== null && Number(offset[2]) < 24 && Number(offset[3] ?? 0) < 60) {
    const seconds = (Number(offset[2]) * 60 + Number(offset[3] ?? 0)) * 60;
    return { name: `${seconds === 0 ? "+" : offset[1]}${offset[2]}:${offset[3] ?? "00"}`, fixed: offset[1] === "-" ? -seconds : seconds };
  }
  const name = table<string>("=zones", text.toLowerCase());
  if (name === null || text.startsWith("=")) throw new RangeError(`Invalid time zone specified: ${text}`);
  return { name };
};
export const zoneOffset = ({ name, fixed }: ZoneName, at: number): number => {
  if (fixed !== undefined) return fixed;
  let zone = _zones.get(name);
  if (zone === undefined) _zones.set(name, zone = readZone(table<string>("=zones", `=${name}`)!));
  return offsetAt(zone, Math.floor(at / 1000));
};

interface Fields { era: number; y: number; M: number; d: number; W: number; h: number; m: number; s: number; f: number; at: number }
const _DAY = 86400000;
const _fieldsOf = (at: number, offset: number): Fields => {
  const local = at + offset * 1000, day = Math.floor(local / _DAY), rest = local - day * _DAY;
  // Days since March 1 of a year 0 whose years end with February.
  const z = day + 719468, cycle = Math.floor(z / 146097), of = z - cycle * 146097;
  const year = Math.floor((of - Math.floor(of / 1460) + Math.floor(of / 36524) - Math.floor(of / 146096)) / 365);
  const yearDay = of - (365 * year + Math.floor(year / 4) - Math.floor(year / 100)), m = Math.floor((5 * yearDay + 2) / 153);
  const M = m < 10 ? m + 2 : m - 10, y = year + cycle * 400 + (M <= 1 ? 1 : 0);
  return {
    era: y > 0 ? 1 : 0, y, M, d: yearDay - Math.floor((153 * m + 2) / 5) + 1, W: ((day + 4) % 7 + 7) % 7,
    h: Math.floor(rest / 3600000), m: Math.floor(rest / 60000) % 60, s: Math.floor(rest / 1000) % 60, f: rest % 1000, at,
  };
};

const _TYPES: Record<string, string> = {
  y: "year", yy: "year", M: "month", MM: "month", d: "day", dd: "day", h: "hour", hh: "hour", m: "minute", mm: "minute", s: "second", ss: "second",
  f: "fractionalSecond", a: "dayPeriod", z: "timeZoneName", G: "era", W: "weekday", V: "weekday", N: "month", B: "dayPeriod",
};
interface Token { literal?: string; field: string; end: boolean }
const _tokens = (pattern: string): Token[] => {
  const out: Token[] = [];
  for (const [, field, end, literal] of pattern.matchAll(/\{(\w+)('?)\}|([^{]+)/g)) out.push(literal === undefined ? { field, end: end === "'" } : { literal, field: "", end: false });
  return out;
};
/// The option that a field of a pattern stands for.
const _described = (field: string): [string, string] | null => {
  const width = { l: "long", s: "short", n: "narrow" }[field[1] ?? ""];
  if (field === "a" || field === "z" || field === "f") return null;
  if ("MNWVGB".includes(field[0]) && width !== undefined) return [{ M: "month", N: "month", W: "weekday", V: "weekday", G: "era", B: "dayPeriod" }[field[0]]!, width];
  return [_TYPES[field], field.length === 2 ? "2-digit" : "numeric"];
};

/// What the options say to show.
type Asked = Record<string, string | number | undefined>;
/// A date and a time as patterns, what puts them together, and the date before a range of hours; the keys of the data for them.
interface Shape { date: string; time: string; join: string; hours: string; dateKey: string; timeKey: string }
const _whole = ({ date, time, join }: Shape): string => date === "" || time === "" ? date + time : join.replace("{1}", () => date).replace("{0}", () => time);
/// The fields of a pattern as those of the end of a range.
const _ending = (pattern: string): string => pattern.replace(/\{(\w+)\}/g, "{$1'}");
/// How the length of a date chooses what puts it together with a time.
const _length = (key: string): number => key[2] === "l" ? key[0] === "-" ? 1 : 0 : key[2] === "s" ? 2 : 3;

type Defaults = "date" | "time" | "all";
/// What a `DateTimeFormat` is and does.
class _Dates {
  _locale: string;
  _name: string;
  _data: DateData;
  _calendar: string;
  _numbering: string;
  _zone: ZoneName;
  _cycle?: Cycle;
  _dateStyle?: typeof _STYLES[number];
  _timeStyle?: typeof _STYLES[number];
  _zoneName?: typeof _ZONE_NAMES[number];
  _fraction?: number;
  _shape: Shape;
  _pattern: Token[];
  _asked: Asked;
  format?: (date?: Date | number) => string;

  constructor(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions, required: Defaults | "any" = "any", defaults: Defaults = "date") {
    const own = asOptions(options);
    const { name, keywords } = resolveLocale(locales, ["ca", "hc", "nu"]);
    option(own, "localeMatcher", ["lookup", "best fit"]);
    const known = (calendar?: string): calendar is string => calendar === "gregory" || calendar === "buddhist" || calendar === "iso8601";
    const calendar = [typeOption(own, "calendar"), keywords.ca].find(known);
    this._calendar = calendar ?? kept<DateData>(name, "date").calendar;
    this._name = this._calendar === "buddhist" && /^th\b/.test(name) ? "=th-buddhist" : name;
    const data = this._data = kept<DateData>(this._name, "date");
    const numbering = [typeOption(own, "numberingSystem"), keywords.nu].find(isNumbering);
    this._numbering = numbering ?? kept<{ numbering: string }>(name, "number").numbering;
    const hour12 = booleanOption(own, "hour12"), cycle = option(own, "hourCycle", _CYCLES);
    const keyCycle = _CYCLES.find((c) => c === keywords.hc);
    this._zone = own.timeZone === undefined ? { name: "UTC" } : findZone(String(own.timeZone));

    const read = {
      weekday: option(own, "weekday", _WIDTHS), era: option(own, "era", _WIDTHS), year: option(own, "year", _TWO), month: option(own, "month", _MONTHS), day: option(own, "day", _TWO),
      dayPeriod: option(own, "dayPeriod", _WIDTHS), hour: option(own, "hour", _TWO), minute: option(own, "minute", _TWO), second: option(own, "second", _TWO),
      fraction: numberOption(own.fractionalSecondDigits, "fractionalSecondDigits", 1, 3), zone: option(own, "timeZoneName", _ZONE_NAMES),
    };
    option(own, "formatMatcher", ["basic", "best fit"]);
    this._dateStyle = option(own, "dateStyle", _STYLES);
    this._timeStyle = option(own, "timeStyle", _STYLES);
    const styled = this._dateStyle !== undefined || this._timeStyle !== undefined;
    if (styled) {
      const extra = Object.entries(read).find(([, v]) => v !== undefined);
      if (extra) throw new TypeError(`Can't set option ${{ fraction: "fractionalSecondDigits", zone: "timeZoneName" }[extra[0]] ?? extra[0]} when ${this._dateStyle !== undefined ? "dateStyle" : "timeStyle"} is used`);
      if (required === "date" && this._timeStyle !== undefined) throw new TypeError("Invalid option : timeStyle");
      if (required === "time" && this._dateStyle !== undefined) throw new TypeError("Invalid option : dateStyle");
    } else {
      const hasDate = (read.weekday ?? read.year ?? read.month ?? read.day) !== undefined, hasTime = (read.dayPeriod ?? read.hour ?? read.minute ?? read.second ?? read.fraction) !== undefined;
      // The decimals need seconds to follow.
      if (read.fraction !== undefined && read.minute !== undefined) read.second ??= "numeric";
      const missing = !(required !== "time" && hasDate || required !== "date" && hasTime);
      if (missing && defaults !== "time") read.year = read.month = read.day = "numeric";
      if (missing && defaults !== "date") read.hour = read.minute = read.second = "numeric";
    }
    const hasHour = read.hour !== undefined || this._timeStyle !== undefined;
    const own12: Cycle = data.cycle === "h23" || data.cycle === "h24" ? "h12" : data.cycle;
    this._cycle = !hasHour ? undefined : hour12 === true ? own12 : hour12 === false ? "h23" : cycle ?? keyCycle ?? data.cycle;
    this._locale = withKeywords(name, {
      ca: calendar !== undefined && calendar === keywords.ca ? calendar : undefined, nu: numbering !== undefined && numbering === keywords.nu ? numbering : undefined,
      hc: hour12 === undefined && keyCycle !== undefined && (cycle === undefined || cycle === keyCycle) && hasHour ? keyCycle : undefined,
    });
    this._asked = read;
    this._zoneName = read.zone;
    this._fraction = read.fraction;
    this._shape = styled ? this._styled() : this._fromFields(read);
    this._pattern = _tokens(_whole(this._shape));
  }

  _half(): boolean { return this._cycle === "h12" || this._cycle === "h11"; }
  _styled(): Shape {
    const { dateStyle, timeStyle, joinStyle, joinStyleHours } = this._data, half = this._half();
    const day = this._dateStyle === undefined ? -1 : _STYLES.indexOf(this._dateStyle), clock = this._timeStyle === undefined ? -1 : _STYLES.indexOf(this._timeStyle);
    if (clock === 0 || clock === 1) this._zoneName = clock === 0 ? "long" : "short";
    const date = dateStyle[day] ?? "";
    return {
      date, time: timeStyle[half ? 1 : 0][clock] ?? "", join: joinStyle[day] ?? this._data.join[3], hours: (joinStyleHours[day] ?? "{0}").replace("{1}", () => date),
      dateKey: _LIKE_STYLES.find((key) => table<string>(this._name, `pattern/${key}`) === date) ?? "", timeKey: clock === 3 ? half ? "nn-a" : "nn-" : "",
    };
  }
  _withZone(time: string): string { return this._data.zone.replace("{0}", () => time); }
  _fromFields(asked: Asked): Shape {
    const month = { "2-digit": "2", numeric: "i", narrow: "n", short: "s", long: "l" }[String(asked.month)] ?? "-", two = (v: unknown): string => v === "2-digit" ? "2" : v === "numeric" ? "n" : "-";
    let dateKey = (_KEY[String(asked.weekday)] ?? "-") + two(asked.year) + month + two(asked.day), date = "";
    if (dateKey !== "----") date = table<string>(this._name, `pattern/${dateKey}${asked.era === undefined ? "" : "s"}`)!;
    else { dateKey = ""; if (asked.era !== undefined) date = "{Gs}"; }
    if (asked.era !== undefined) { date = date.replace("{Gs}", `{G${_KEY[asked.era]}}`); dateKey = ""; }

    const clock = two(asked.hour) + two(asked.minute) + two(asked.second);
    let timeKey = clock === "---" ? "" : clock + (asked.hour !== undefined && this._half() ? "a" : ""), time = "";
    if (timeKey !== "") {
      time = table<string>(this._name, `pattern/${timeKey}${timeKey.endsWith("a") ? _KEY[String(asked.dayPeriod)] ?? "" : ""}`)!;
      if (asked.fraction !== undefined) time = asked.second === undefined ? `${time} {f}` : time.replace(/\{ss?\}/, (seconds) => this._data.fraction.replace("{s}", seconds));
      if (asked.fraction !== undefined || asked.dayPeriod !== undefined) timeKey = "";
    } else if (asked.fraction !== undefined) time = "{f}";
    else if (asked.dayPeriod !== undefined) time = `{B${_KEY[asked.dayPeriod]}}`;
    if (asked.zone !== undefined) time = time === "" ? "{z}" : (timeKey === "" || String(asked.zone).endsWith("Offset") ? null : table<string>(this._name, `zoned/${timeKey}`)) ?? this._withZone(time);

    const { join, joinHours } = this._data, length = _length(dateKey);
    const hours = (dateKey === "" ? null : table<string>(this._name, `hours/${dateKey}`)) ?? joinHours[length].replace("{1}", () => date);
    return { date, time, join: join[length], hours: date === "" ? "{0}" : hours, dateKey, timeKey };
  }

  _time(date: unknown): number {
    const at = date === undefined ? Date.now() : date instanceof Date ? date.getTime() : Number(date);
    if (!(Math.abs(at) <= 8.64e15)) throw new RangeError("Invalid time value");
    return Math.trunc(at);
  }
  _fields(at: number): Fields { return _fieldsOf(at, zoneOffset(this._zone, at)); }
  _year(y: number): number { return this._calendar === "buddhist" ? y + 543 : this._calendar === "iso8601" ? y : y > 0 ? y : 1 - y; }
  _text(field: string, at: Fields): string {
    const two = (n: number): string => String(n).padStart(2, "0"), number = (n: number): string => digits(field.length === 2 ? two(n) : String(n), this._numbering);
    const name = (index: number): string => kept<string[]>(this._name, `name/${field}`)[index];
    switch (field) {
      case "y": return number(this._year(at.y));
      case "yy": return number(this._year(at.y) % 100);
      case "M": case "MM": return number(at.M + 1);
      case "d": case "dd": return number(at.d);
      case "h": case "hh": return number(this._cycle === "h12" ? (at.h + 11) % 12 + 1 : this._cycle === "h11" ? at.h % 12 : this._cycle === "h24" ? (at.h + 23) % 24 + 1 : at.h);
      case "m": case "mm": return number(at.m);
      case "s": case "ss": return number(at.s);
      case "f": return digits(String(at.f).padStart(3, "0").slice(0, this._fraction), this._numbering);
      case "a": return name(at.h < 12 ? 0 : 1);
      case "z": return this._zoneText(at.at, this._zoneName!);
      case "zz": return this._zoneText(at.at, this._zoneName!.endsWith("Generic") ? "shortGeneric" : "short");
    }
    switch (field[0]) {
      case "G": return name(at.era);
      case "W": case "V": return name(at.W);
      // Only at noon itself does it have a name of its own.
      case "B": return at.m !== 0 && at.h % 12 === 0 ? name(at.h === 12 ? 24 : 25) : name(at.h);
      default: return name(at.M);
    }
  }
  _zoneText(at: number, kind: typeof _ZONE_NAMES[number]): string {
    const seconds = zoneOffset(this._zone, at), { offset } = this._data;
    if (!kind.endsWith("Offset") && this._zone.fixed === undefined) {
      type Names = (string | [string, string] | 0)[] | string | null;
      let names = table<Names>(this._name, `zone/${this._zone.name}`);
      if (typeof names === "string") names = table<Names>(this._name, `zone/${names}`);
      const own = names?.[["short", "long", "shortGeneric", "longGeneric"].indexOf(kind)] as string | [string, string] | 0 | undefined;
      if (own) {
        if (typeof own === "string") return own;
        // The names are those of January and July.
        const year = new Date(at).getUTCFullYear(), january = zoneOffset(this._zone, Date.UTC(year, 0, 15)), july = zoneOffset(this._zone, Date.UTC(year, 6, 15));
        return own[january === july ? zoneOffset(this._zone, Date.UTC(2026, 0, 15)) === seconds ? 0 : 1 : seconds === january ? 0 : 1];
      }
    }
    const long = kind.startsWith("long");
    if (seconds === 0) return offset[long ? 4 : 3];
    const size = Math.abs(seconds), h = Math.floor(size / 3600), m = Math.floor(size / 60) % 60, s = size % 60;
    const two = (n: number): string => String(n).padStart(2, "0");
    // India's shows how the language writes an offset, and New York's what is before one to the west.
    const [, east, hour, colon, after] = /^(\D*)(\d+?)(\D*)\d\d(\D*)$/.exec(offset[long ? 1 : 0])!, before = seconds > 0 ? east : /^\D*/.exec(offset[2])![0];
    const text = `${long || hour.length === 2 ? two(h) : h}${m !== 0 || s !== 0 || long ? colon + two(m) : ""}${s !== 0 ? colon + two(s) : ""}`;
    return `${before}${digits(text, this._numbering)}${after}`;
  }
  _write(tokens: readonly Token[], from: Fields, to: Fields = from): Part[] {
    return tokens.map(({ literal, field, end }) => literal !== undefined ? { type: "literal", value: literal } : { type: _TYPES[field] ?? _TYPES[field[0]], value: this._text(field, end ? to : from) });
  }

  parts(date: unknown): Part[] { return this._write(this._pattern, this._fields(this._time(date))); }

  /// With whole dates, for a range of days and times.
  _wideDates(differs: string): Shape {
    const asked = this._asked, { date, time } = this._shape, numeric = "numeric";
    if (this._dateStyle !== undefined || time === "" || this._timeStyle === undefined && asked.hour === undefined) return this._shape;
    const year = differs === "y" || date === "", month = year || differs === "M";
    const shape = this._fromFields({ ...asked, year: asked.year ?? (year ? numeric : undefined), month: asked.month ?? (month ? numeric : undefined), day: asked.day ?? numeric, hour: asked.hour && numeric });
    return this._timeStyle === undefined ? shape : { ...shape, time };
  }
  /// The pattern for hours in one day, both with the short name of the zone, and none if it is only an offset.
  _hours(own: string | undefined): string {
    const asked = this._asked, { date, time, hours } = this._shape, zone = this._zoneName?.endsWith("Offset") ? undefined : this._zoneName;
    const shape = this._dateStyle !== undefined || this._timeStyle !== undefined ? this._shape : this._fromFields({ ...asked, day: asked.day && "numeric", hour: asked.hour && "numeric", zone });
    const both = own === undefined ? this._twice(shape.time === "" ? time : shape.time) : zone === undefined ? own : this._withZone(own);
    const span = both.replace(/\{z('?)\}/g, "{zz$1}");
    return date === "" ? span : (own === undefined ? shape.hours : hours).replace("{0}", () => span);
  }
  _twice(pattern: string): string { return pattern + this._data.between + _ending(pattern); }
  /// The pattern of a range whose largest difference is `differs`.
  _rangePattern(differs: string): string {
    const { time, dateKey, timeKey } = this._shape;
    const known = (key: string, index: number): string | undefined => {
      const pattern = key === "" || index < 0 ? undefined : table<string[]>(this._name, `range/${key}`)?.[index];
      return pattern?.includes("'}") ? pattern : undefined;
    };
    if (!"yMd".includes(differs)) return this._hours(known(timeKey, "mha".indexOf(differs)));
    return (time === "" ? known(dateKey, "dMy".indexOf(differs)) : undefined) ?? this._twice(_whole(this._wideDates(differs)));
  }
  range(start: unknown, end: unknown): Part[] {
    if (start === undefined || end === undefined) throw new TypeError("startDate or endDate cannot be undefined");
    const from = this._fields(this._time(start)), to = this._fields(this._time(end));
    const half = (f: Fields): number => f.h < 12 ? 0 : 1;
    const differs = from.y !== to.y ? "y" : from.M !== to.M ? "M" : from.d !== to.d ? "d" : half(from) !== half(to) ? "a" : from.h !== to.h ? "h" : from.m !== to.m ? "m" : from.s !== to.s ? "s" : from.f !== to.f ? "f" : "";
    const kind = ({ field }: Token): string => ({ W: "d", V: "d", N: "M", G: "y", B: "a" }[field[0]] ?? field[0]);
    const ORDER = "yMdahmsf", smaller = ORDER.slice(ORDER.indexOf(differs));
    // A difference smaller than all that is shown makes no range.
    if (differs === "" || !this._pattern.some((t) => t.field !== "" && smaller.includes(kind(t)))) return this._write(this._pattern, from).map((p) => ({ ...p, source: "shared" }));
    const tokens = _tokens(this._rangePattern(differs)), second = new Set(tokens.filter((t) => t.end).map(kind));
    // A text between two fields of the same end belongs to it.
    const source = tokens.map((t) => t.literal !== undefined ? "" : t.end ? "endRange" : second.has(kind(t)) ? "startRange" : "shared");
    return this._write(tokens, from, to).map((part, i) => {
      if (source[i] !== "") return { ...part, source: source[i] };
      const before = source.slice(0, i).findLast((s) => s !== ""), after = source.slice(i + 1).find((s) => s !== "");
      return { ...part, source: before === after && before !== undefined ? before : "shared" };
    });
  }
  /// `found`, or the width that was asked for if this language writes both the same.
  _width(name: string, found: string): string {
    const asked = this._asked[name], kind = { month: "M", weekday: "W", era: "G" }[name];
    if (kind === undefined || typeof asked !== "string" || !(asked in _KEY) || !(found in _KEY)) return found;
    const names = (width: string): string => kept<string[]>(this._name, `name/${kind}${_KEY[width]}`).join();
    return names(asked) === names(found) ? asked : found;
  }
  resolved(): Intl.ResolvedDateTimeFormatOptions {
    const out: Record<string, unknown> = { locale: this._locale, calendar: this._calendar, numberingSystem: this._numbering, timeZone: this._zone.name };
    if (this._cycle !== undefined) { out.hourCycle = this._cycle; out.hour12 = this._half(); }
    if (this._dateStyle === undefined && this._timeStyle === undefined) {
      const found = Object.fromEntries(this._pattern.map((t) => t.field === "" ? null : _described(t.field)).filter((d) => d !== null));
      for (const name of ["weekday", "era", "year", "month", "day", "dayPeriod", "hour", "minute", "second"]) if (found[name] !== undefined && (name !== "era" || this._asked.era !== undefined)) out[name] = this._width(name, found[name]);
      if (this._fraction !== undefined) out.fractionalSecondDigits = this._fraction;
      if (this._zoneName !== undefined) out.timeZoneName = this._zoneName;
    }
    if (this._dateStyle !== undefined) out.dateStyle = this._dateStyle;
    if (this._timeStyle !== undefined) out.timeStyle = this._timeStyle;
    return out as unknown as Intl.ResolvedDateTimeFormatOptions;
  }
}

const _own = states<_Dates>("DateTimeFormat");
class _DateTimeFormat {
  constructor(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) { _own.set(this, new _Dates(locales, options)); }
  get format(): (date?: Date | number) => string {
    const own = _own.of(this);
    return own.format ??= (date) => joined(own.parts(date));
  }
  formatToParts(date?: Date | number): Intl.DateTimeFormatPart[] { return _own.of(this).parts(date) as Intl.DateTimeFormatPart[]; }
  formatRange(start: Date | number, end: Date | number): string { return joined(_own.of(this).range(start, end)); }
  formatRangeToParts(start: Date | number, end: Date | number): Intl.DateTimeRangeFormatPart[] { return _own.of(this).range(start, end) as Intl.DateTimeRangeFormatPart[]; }
  resolvedOptions(): Intl.ResolvedDateTimeFormatOptions { return _own.of(this).resolved(); }
}
interface DateText { format(at: number): string }
/// For the methods of `Date`: the date or the time is shown when the options name neither.
export const dateFormat = (locales: Intl.LocalesArgument, options: Intl.DateTimeFormatOptions | undefined, required: Defaults | "any", defaults: Defaults): DateText => {
  const own = new _Dates(locales, options, required, defaults);
  return { format: (at) => joined(own.parts(at)) };
};
export const DateTimeFormat = published(_DateTimeFormat, "DateTimeFormat", true);
