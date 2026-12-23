// Cloudflare's cron expressions, in UTC: `*`, lists, ranges, steps, names, Sunday as 1, and `L`,
// `W` and `#` in the two day fields. When both day fields say something, either may match.

const _MONTHS: string[] = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const _WEEKDAYS: string[] = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

/// A month as a cron test sees it: its length, and its weekdays with Sunday as 1.
interface CronMonth {
  last: number;
  weekday: (d: number) => number;
}
/// One day field's test of a day of a month.
type CronTest = (d: number, month: CronMonth) => boolean;
/// A parsed cron trigger: when its minutes, hours and months are, and its day test.
interface ParsedCron {
  minutes: number[];
  hours: number[];
  months: number[];
  onDay: (d: number, month: CronMonth) => boolean;
}

const _cronNumber = (text: string, min: number, max: number, names: readonly string[]): number => {
  const named = names.indexOf(text.toUpperCase());
  const n = named >= 0 ? named + 1 : /^\d+$/.test(text) ? Number(text) : NaN;
  if (!(n >= min && n <= max)) throw new Error(text + " is not between " + min + " and " + max);
  return n;
};

// The numbers a `*`, `5`, `1-5`, `*/15` or `10-40/5` names.
const _cronRange = (text: string, min: number, max: number, names: readonly string[] = []): number[] => {
  const [range, step, ...more] = text.split("/");
  const ends = range === "*" ? [min, max] : range.split("-").map((end) => _cronNumber(end, min, max, names));
  if (more.length > 0 || ends.length > 2) throw new Error("cannot read " + text);
  const first = ends[0];
  const last = ends[1] ?? (step === undefined ? first : max);
  if (last < first) throw new Error(text + " runs backwards");
  const by = step === undefined ? 1 : _cronNumber(step, 1, max, []);
  const out: number[] = [];
  for (let n = first; n <= last; n += by) out.push(n);
  return out;
};
const _cronField = (text: string, min: number, max: number, names?: readonly string[]): number[] => {
  const found = new Set(text.split(",").flatMap((part) => _cronRange(part, min, max, names)));
  return [...found].sort((a, b) => a - b);
};

const _cronDate = (text: string): CronTest => {
  const nearest = (want: number, { last, weekday }: CronMonth): number => {
    if (weekday(want) === 7) return want > 1 ? want - 1 : want + 2;
    if (weekday(want) === 1) return want < last ? want + 1 : want - 2;
    return want;
  };
  const end = /^L(?:-(\d+))?(W?)$/i.exec(text);
  if (end) {
    const back = end[1] === undefined ? 0 : _cronNumber(end[1], 1, 30, []);
    return (d, month) => month.last > back && d === (end[2] ? nearest(month.last - back, month) : month.last - back);
  }
  if (/W$/i.test(text)) {
    const want = _cronNumber(text.slice(0, -1), 1, 31, []);
    return (d, month) => want <= month.last && d === nearest(want, month);
  }
  const days = _cronRange(text, 1, 31);
  return (d) => days.includes(d);
};
const _cronWeekday = (text: string): CronTest => {
  const special = /^(\w*)(?:L|#(\d))$/i.exec(text);
  if (!special) {
    const days = _cronRange(text, 1, 7, _WEEKDAYS);
    return (d, { weekday }) => days.includes(weekday(d));
  }
  const want = special[1] === "" ? 7 : _cronNumber(special[1], 1, 7, _WEEKDAYS);
  if (special[2] !== undefined) {
    const nth = _cronNumber(special[2], 1, 5, []);
    return (d, { weekday }) => weekday(d) === want && Math.ceil(d / 7) === nth;
  }
  return (d, { last, weekday }) => weekday(d) === want && (special[1] === "" || d + 7 > last);
};

const _parseCron = (text: string): ParsedCron => {
  try {
    const fields = text.trim().split(/\s+/);
    if (fields.length !== 5) throw new Error("it needs five fields");
    const [minute, hour, day, month, weekday] = fields;
    const tests: CronTest[] = [];
    if (day !== "*") tests.push(...day.split(",").map(_cronDate));
    if (weekday !== "*") tests.push(...weekday.split(",").map(_cronWeekday));
    const cron: ParsedCron = {
      minutes: _cronField(minute, 0, 59), hours: _cronField(hour, 0, 23), months: _cronField(month, 1, 12, _MONTHS),
      onDay: (d, month) => tests.length === 0 || tests.some((test) => test(d, month)),
    };
    if (_nextRun(cron, 0) === null) throw new Error("it names no day that exists");
    return cron;
  } catch (e) {
    throw new Error("The cron trigger \"" + text + "\" is wrong: " + (e as Error).message);
  }
};

// The first time after `now` that `cron` names, or null. 29 February can be eight years away.
const _nextRun = (cron: ParsedCron, now: number): number | null => {
  const from = new Date(now);
  for (let i = 0; i <= 96; i++) {
    const first = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, 1));
    if (!cron.months.includes(first.getUTCMonth() + 1)) continue;
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    const month: CronMonth = { last, weekday: (d: number) => (first.getUTCDay() + d - 1) % 7 + 1 };
    for (let d = 1; d <= last; d++) {
      const midnight = first.getTime() + (d - 1) * 86400000;
      if (midnight + 86400000 <= now || !cron.onDay(d, month)) continue;
      for (const hour of cron.hours) for (const minute of cron.minutes) {
        const at = midnight + (hour * 60 + minute) * 60000;
        if (at > now) return at;
      }
    }
  }
  return null;
};
