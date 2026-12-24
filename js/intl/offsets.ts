/// What a time zone adds to UTC, from the lines of the zone table that scripts/intl/build.mjs writes.

export interface Zone {
  /// Seconds since 1970 of every change, and the offset in seconds before the first and after each.
  times: number[];
  offsets: number[];
  /// The offsets after the last change: always the last one, or two that take turns every year.
  rule: Rule | null;
}
interface Rule {
  standard: number;
  daylight: number;
  start: Moment;
  end: Moment;
}

/// Seconds of the local clock from the begin of a year.
type Moment = (year: number) => number;

const DAY = 86400;
const _days = (year: number, month: number, day: number): number => {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400), ofEra = y - era * 400;
  const ofYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  return era * 146097 + ofEra * 365 + Math.floor(ofEra / 4) - Math.floor(ofEra / 100) + ofYear - 719468;
};
const _seconds = (text: string): number => {
  const [, sign, h, m = "0", s = "0"] = /^([+-]?)(\d+)(?::(\d+))?(?::(\d+))?$/.exec(text)!;
  return (sign === "-" ? -1 : 1) * (Number(h) * 3600 + Number(m) * 60 + Number(s));
};
/// `M3.5.0/2`: the day of the week 0 of the last week of March, at 2:00. `J60` counts without February 29, `59` with it.
const _day = (text: string): Moment => {
  const [date, time = "2"] = text.split("/");
  const at = _seconds(time);
  if (date[0] === "M") {
    const [month, week, weekday] = date.slice(1).split(".").map(Number);
    return (year) => {
      const first = _days(year, month, 1);
      let day = first + (weekday - (first + 4) % 7 + 7) % 7 + (week - 1) * 7;
      const next = month === 12 ? _days(year + 1, 1, 1) : _days(year, month + 1, 1);
      while (day >= next) day -= 7;
      return day * DAY + at;
    };
  }
  if (date[0] === "J") {
    const n = Number(date.slice(1));
    const leap = (year: number) => _days(year, 3, 1) - _days(year, 1, 1) === 60;
    return (year) => (_days(year, 1, 1) + n - 1 + (n >= 60 && leap(year) ? 1 : 0)) * DAY + at;
  }
  return (year) => (_days(year, 1, 1) + Number(date)) * DAY + at;
};
const _rule = (text: string): Rule | null => {
  const [zones, start, end] = text.split(",");
  if (start === undefined) return null;
  const [, standard, daylight] = /^(?:<[^>]+>|[A-Za-z]+)([-+\d:]+)(?:<[^>]+>|[A-Za-z]+)([-+\d:]+)?$/.exec(zones)!;
  const base = -_seconds(standard);
  return { standard: base, daylight: daylight === undefined ? base + 3600 : -_seconds(daylight), start: _day(start), end: _day(end) };
};

/// `offsets|index and delay of every change|rule`, the numbers with base 36.
export const readZone = (text: string): Zone => {
  const [offsets, changes, rule] = text.split("|");
  const known = offsets.split(" ").map((n) => parseInt(n, 36));
  const zone: Zone = { times: [], offsets: [known[0]], rule: _rule(rule) };
  let at = 0;
  for (const change of changes === "" ? [] : changes.split(" ")) {
    at += parseInt(change.slice(1), 36);
    zone.times.push(at);
    zone.offsets.push(known[parseInt(change[0], 36)]);
  }
  return zone;
};

export const offsetAt = ({ times, offsets, rule }: Zone, at: number): number => {
  if (rule !== null && (times.length === 0 || at >= times[times.length - 1])) {
    const year = new Date((at + rule.standard) * 1000).getUTCFullYear();
    const start = rule.start(year) - rule.standard, end = rule.end(year) - rule.daylight;
    return (start < end ? at >= start && at < end : !(at >= end && at < start)) ? rule.daylight : rule.standard;
  }
  let low = 0, high = times.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (times[middle] <= at) low = middle + 1; else high = middle;
  }
  return offsets[low];
};
