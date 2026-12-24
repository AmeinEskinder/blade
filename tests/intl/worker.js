// Asks `Intl` many random questions, always the same ones, and answers with what it said. See compare.mjs.
let seed = 0;
const random = (n) => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) % n;
};
const pick = (list) => list[random(list.length)];
/// One of `list` in one of `odds` cases, else undefined.
const maybe = (list, odds = 3) => random(odds) ? undefined : pick(list);
const given = (options) => Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
const text = (value) => typeof value === "bigint" ? `${value}n` : String(value);

const LOCALES = [
  "en-US", "en-US", "en-GB", "en-IN", "de", "de-AT", "de-CH", "fr", "fr-CA", "es", "es-MX", "it", "pt-BR", "pt-PT", "nl", "pl", "sv", "da", "nb", "fi", "cs", "hu", "ro", "tr", "uk", "ru", "el",
  "ja", "ko", "zh-CN", "zh-TW", "id", "vi", "hi", "ar", "ar-EG", "he", "th", "bn", "sr", "sl", "lt", "lv", "et", "bg", "hr", "ca", "am", "mr",
];
const WIDTHS = ["long", "short", "narrow"], DIGITS = ["numeric", "2-digit"], STYLES = ["full", "long", "medium", "short"];

const NUMBERS = [
  0, 1, 2, 3, 5, 11, 21, 100, 999, 1000, 1234.5678, 12345, 999999, 1234567.891, 0.5, 0.256, 1.005, 1e15, 1e21, 123456789012345680000, -1, -0.001, -1234.5, 999950,
  NaN, Infinity, -Infinity, 5e-7, 1000000, 2000000, 12345678901n, "1234.56789012345678901",
];
const UNITS = [
  "kilometer", "kilobyte", "liter", "kilometer-per-hour", "celsius", "day", "percent", "megabyte-per-second", "mile-per-gallon", "meter-per-second", "gram-per-liter", "week",
];
const numberOptions = () => {
  const style = pick(["decimal", "decimal", "percent", "currency", "currency", "unit"]);
  return given({
    style, currency: style === "currency" ? pick(["USD", "EUR", "PLN", "JPY", "CHF", "KWD", "GBP", "INR", "BRL"]) : undefined,
    currencyDisplay: maybe(["code", "symbol", "narrowSymbol", "name"], 2), currencySign: maybe(["accounting"]), unit: style === "unit" ? pick(UNITS) : undefined, unitDisplay: maybe(WIDTHS, 2),
    notation: maybe(["scientific", "engineering", "compact", "compact"]), compactDisplay: maybe(["long", "short"], 2), signDisplay: maybe(["always", "never", "exceptZero", "negative"]),
    useGrouping: maybe([true, false, "always", "min2", "auto"]), minimumIntegerDigits: maybe([2, 5], 6), minimumFractionDigits: maybe([0, 1, 2], 5), maximumFractionDigits: maybe([2, 3, 5], 5),
    minimumSignificantDigits: maybe([1, 2], 8), maximumSignificantDigits: maybe([3, 4, 6], 8), roundingMode: maybe(["ceil", "floor", "halfEven", "trunc", "expand", "halfTrunc"], 6),
    trailingZeroDisplay: maybe(["stripIfInteger"], 6), roundingPriority: maybe(["morePrecision", "lessPrecision"], 8), numberingSystem: maybe(["arab", "deva"], 25),
  });
};

const ZONES = ["UTC", "Europe/Warsaw", "America/New_York", "Asia/Kolkata", "Asia/Tokyo", "Australia/Lord_Howe", "+05:30", "America/Sao_Paulo", "Asia/Kathmandu"];
const TIMES = [
  Date.UTC(2026, 6, 4, 15, 5, 9, 7), Date.UTC(2026, 0, 31, 0, 0, 0), Date.UTC(1999, 11, 31, 23, 59, 59, 999), Date.UTC(2026, 2, 5, 12, 0), Date.UTC(2024, 1, 29, 6, 7, 8, 90), 0,
];
const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const dateOptions = () => random(4) === 0
  ? given({ dateStyle: pick(STYLES), timeStyle: maybe(STYLES, 2), hour12: maybe([true, false], 4), timeZone: pick(ZONES) })
  : chosen(pick(["wMd", "wyMd", "yMd", "yMd", "yM", "Md", "M", "y", "w", "", "", "yMd", "yMd"]), pick(["", "", "h", "hm", "hm", "hms", "ms"]));
/// The fields of a date and a time that programs show together, each in one of its forms.
const chosen = (date, time) => given({
  weekday: date.includes("w") ? pick(WIDTHS) : undefined, era: date.includes("y") ? maybe(WIDTHS, 12) : undefined, year: date.includes("y") ? pick(DIGITS) : undefined,
  month: date.includes("M") ? pick([...DIGITS, ...WIDTHS]) : undefined, day: date.includes("d") ? pick(DIGITS) : undefined,
  hour: time.includes("h") ? pick(DIGITS) : undefined, minute: time.includes("m") ? pick(DIGITS) : undefined, second: time.includes("s") ? pick(DIGITS) : undefined,
  fractionalSecondDigits: time.includes("s") ? maybe([1, 2, 3], 6) : undefined, dayPeriod: time.startsWith("h") ? maybe(WIDTHS, 12) : undefined,
  hour12: maybe([true, false], 5), hourCycle: maybe(["h11", "h12", "h23", "h24"], 6),
  timeZoneName: time.includes("h") ? maybe(["short", "long", "shortOffset", "longOffset", "shortGeneric", "longGeneric"], 5) : undefined, timeZone: pick(ZONES),
});

const DURATION = ["years", "months", "weeks", "days", "hours", "minutes", "seconds", "milliseconds", "microseconds", "nanoseconds"];
const durationOptions = () => {
  const out = given({ style: maybe(["long", "short", "narrow", "digital"], 1), fractionalDigits: maybe([0, 1, 3, 9], 5) });
  for (const [i, unit] of DURATION.entries()) {
    if (random(10) === 0) out[unit] = pick(i < 4 ? WIDTHS : i > 6 ? [...WIDTHS, "numeric"] : [...WIDTHS, "numeric", "2-digit"]);
    if (random(12) === 0) out[`${unit}Display`] = pick(["auto", "always"]);
  }
  return out;
};

/// What a question is about, and the functions that ask it.
const KINDS = {
  number() {
    const locale = pick(LOCALES), options = numberOptions(), n = pick(NUMBERS);
    return [[locale, options, text(n)], () => new Intl.NumberFormat(locale, options).formatToParts(n), () => new Intl.NumberFormat(locale, options).resolvedOptions()];
  },
  numberRange() {
    const locale = pick(LOCALES), options = numberOptions(), [from, to] = pick([[3, 5], [1000, 2000], [3, 3], [2.9, 3.1], [-3, 5], [999, 1e6]]);
    return [[locale, options, from, to], () => new Intl.NumberFormat(locale, options).formatRange(from, to)];
  },
  plural() {
    const locale = pick(LOCALES), options = given({ type: pick(["cardinal", "ordinal"]), minimumFractionDigits: maybe([1, 2], 6) });
    const n = random(2) ? random(120) : pick([0.1, 0.2, 1.1, 2.1, 1.12, 111, 112, 800, 202, 1001, 1234.5678, 1000000]), to = random(30);
    const rules = () => new Intl.PluralRules(locale, options);
    return [[locale, options, n, to], () => rules().select(n), () => rules().resolvedOptions(), () => rules().selectRange(n, to)];
  },
  duration() {
    const locale = pick(LOCALES), options = durationOptions(), sign = random(6) === 0 ? -1 : 1, amount = {};
    for (const unit of DURATION) if (random(3) === 0) amount[unit] = sign * pick([0, 1, 2, 5, 12, 59, 100, 1234]);
    return [[locale, options, amount], () => new Intl.DurationFormat(locale, options).formatToParts(amount), () => new Intl.DurationFormat(locale, options).resolvedOptions()];
  },
  date() {
    const locale = pick(LOCALES), options = dateOptions(), at = pick(TIMES);
    return [
      [locale, options, new Date(at).toISOString()],
      () => new Intl.DateTimeFormat(locale, options).formatToParts(at), () => new Intl.DateTimeFormat(locale, options).resolvedOptions(),
    ];
  },
  dateRange() {
    const locale = pick(LOCALES), options = dateOptions(), from = Date.UTC(2026, 6, 4, 9, 5, 9);
    const to = from + pick([0, 5000, 20 * MINUTE, 2 * HOUR, 8 * HOUR, 3 * DAY, 40 * DAY, 500 * DAY]);
    return [[locale, options, new Date(to).toISOString()], () => new Intl.DateTimeFormat(locale, options).formatRangeToParts(from, to)];
  },
  list() {
    const locale = pick(LOCALES), options = given({ type: maybe(["conjunction", "disjunction", "unit"], 2), style: maybe(WIDTHS, 2) });
    const items = Array.from({ length: random(6) }, () => pick(["apple", "banana", "i", "hi", "hielo", "hiato", "í", "I", "e", "o", "ho", "8", "11", "110", "11 ", "ó", "u", "א", "ב", "בית", "1", "a", "(ב", "猫"]));
    return [[locale, options, items], () => new Intl.ListFormat(locale, options).formatToParts(items), () => new Intl.ListFormat(locale, options).resolvedOptions()];
  },
  relative() {
    const locale = pick(LOCALES), options = given({ style: maybe(WIDTHS, 2), numeric: maybe(["always", "auto"], 2) });
    const unit = pick(["second", "seconds", "minute", "minutes", "hour", "hours", "day", "days", "week", "weeks", "month", "months", "quarter", "quarters", "year", "years"]);
    const value = pick([-1000, -100, -21, -11, -3, -2, -1, -0, 0, 0.5, 1, 1.5, 2, 3, 5, 11, 21, 100, 1000, 1234.5, NaN, Infinity]);
    return [[locale, options, text(value), unit], () => new Intl.RelativeTimeFormat(locale, options).formatToParts(value, unit), () => new Intl.RelativeTimeFormat(locale, options).resolvedOptions()];
  },
  displayNames() {
    const locale = pick(LOCALES), type = pick(["language", "region", "script", "currency", "calendar", "dateTimeField"]);
    const options = given({ type, style: maybe(WIDTHS, 2), fallback: maybe(["code", "none"], 2), languageDisplay: type === "language" ? maybe(["dialect", "standard"], 2) : undefined });
    const code = type === "language" ? pick(["en", "fr", "de", "ja", "zh", "ar", "en-GB", "en-US", "fr-CA", "zh-Hans", "zh-Hant", "zh-Hans-CN", "pt-BR", "pt-PT", "es-MX", "es-419", "de-AT", "en-Latn-US", "sr-Cyrl-RS", "xx", "zz"])
      : type === "region" ? pick(["US", "GB", "DE", "FR", "JP", "CN", "TW", "BR", "PL", "SE", "419", "001", "ZZ", "XX"])
      : type === "script" ? pick(["Latn", "Cyrl", "Arab", "Hans", "Hant", "Deva", "Jpan", "Kore", "Grek", "Hebr", "Thai", "Zzzz"])
      : type === "currency" ? pick(["USD", "EUR", "GBP", "JPY", "PLN", "CHF", "CNY", "INR", "BRL", "XXX", "ZZZ"])
      : type === "calendar" ? pick(["gregory", "buddhist", "chinese", "hebrew", "islamic", "japanese", "persian", "roc", "iso8601", "unknown"])
      : pick(["era", "year", "quarter", "month", "weekOfYear", "weekday", "day", "dayPeriod", "hour", "minute", "second", "timeZoneName"]);
    return [[locale, options, code], () => new Intl.DisplayNames(locale, options).of(code), () => new Intl.DisplayNames(locale, options).resolvedOptions()];
  },
  locale() {
    const tag = pick(["en-US", "en-GB", "de-AT", "fr-CA", "es-MX", "pt-BR", "pt-PT", "zh-CN", "zh-TW", "zh-Hans", "zh-Hant", "ar-EG", "ar-SA", "he", "ja", "ko", "th", "hi", "ru", "sr-Latn", "sr-Cyrl", "en-u-ca-gregory-hc-h12-nu-latn", "de-u-co-phonebk-kn-true-kf-upper", "en-x-priv", "und-US", "und-Latn", "und-Arab", "und-Hans", "fr", "pl", "sv", "da", "tr", "vi", "id", "bn", "fa", "ur"]);
    const options = given({
      script: maybe(["Latn", "Cyrl", "Arab", "Hans", "Hant"], 8), region: maybe(["US", "GB", "DE", "CN", "TW", "JP"], 8),
      calendar: maybe(["gregory", "japanese", "chinese"], 8), collation: maybe(["phonebk", "pinyin", "trad"], 8),
      hourCycle: maybe(["h12", "h23", "h11", "h24"], 8), caseFirst: maybe(["upper", "lower", "false"], 8),
      numeric: maybe([true, false], 8), numberingSystem: maybe(["latn", "arab", "deva"], 8),
    });
    const loc = () => new Intl.Locale(tag, options);
    return [[tag, options], () => loc().toString(), () => loc().maximize().toString(), () => loc().minimize().toString(), () => loc().getWeekInfo(), () => loc().getTextInfo(), () => loc().getCalendars(), () => loc().getCollations(), () => loc().getHourCycles(), () => loc().getNumberingSystems(), () => loc().getTimeZones(), () => loc().baseName];
  },
  collator() {
    const colLocales = ["en-US", "de", "de-u-co-phonebk", "es", "es-u-co-trad", "pl", "sv", "da", "cs", "hu", "fr", "fr-CA", "zh", "ja", "ko", "th", "ru", "el", "ar", "he"];
    const locale = pick(colLocales);
    const options = given({ sensitivity: maybe(["base", "accent", "case", "variant"], 2), ignorePunctuation: maybe([true, false], 3), numeric: maybe([true, false], 3), caseFirst: maybe(["upper", "lower", "false"], 3) });
    const pool = ["a", "b", "c", "l", "ł", "n", "ñ", "o", "ö", "ä", "å", "ü", "ß", "é", "è", "ê", "ç", "A", "B", "L", "Ł", "0", "1", "2", "10", "-", " ", "啊", "中", "国", "北", "京", "あ", "ア", "가", "나"];
    const wordLists = {
      pl: ["ala", "ącki", "cło", "ćma", "ela", "ę", "lata", "lód", "łata", "łódź", "noc", "ń", "osioł", "ósmy", "sowa", "śruba", "zamek", "źrebak", "żaba"],
      sv: ["a", "å", "ä", "o", "ö", "v", "w", "x", "y", "z", "åker", "äng", "öga", "zoo"],
      de: ["apfel", "äpfel", "aepfel", "ofen", "öffnen", "oeffnen", "strasse", "straße", "uber", "über", "ueber"],
      es: ["casa", "chico", "dedo", "llave", "loma", "mañana", "mano", "niño", "nino", "ñandú", "ojo"],
      cs: ["cesta", "česko", "dům", "hlava", "chleb", "ruka", "řeka", "sen", "šest", "zima", "žába"],
      hu: ["alma", "ár", "cél", "csiga", "dolog", "dzéta", "dzsungel", "gép", "gyerek", "ló", "lyuk", "nap", "nyár", "sor", "szék", "tűz", "tyúk", "zöld", "zsák"],
      da: ["abe", "aalborg", "år", "æble", "øl", "zoo", "båd", "a", "A", "z", "Z"],
      "fr-CA": ["cote", "coté", "côte", "côté", "été", "ete", "élève", "eleve", "pêche", "péché"],
      zh: ["北京", "上海", "广州", "深圳", "杭州", "成都", "西安", "武汉", "南京", "啊", "波", "次", "的", "饿"],
    };
    const base = locale.split("-")[0];
    const list = wordLists[locale] ?? wordLists[base];
    const a = random(3) === 0 && list ? pick(list) : Array.from({ length: 1 + random(4) }, () => pick(pool)).join("");
    const b = random(3) === 0 && list ? pick(list) : Array.from({ length: 1 + random(4) }, () => pick(pool)).join("");
    return [[locale, options, a, b], () => Math.sign(new Intl.Collator(locale, options).compare(a, b)), () => new Intl.Collator(locale, options).resolvedOptions()];
  },
  segmenter() {
    const granularity = pick(["grapheme", "word", "sentence"]);
    // Word mode omits dictionary-segmented scripts (Thai, Khmer, Lao, Burmese, Chinese, Japanese).
    const texts = granularity === "word"
      ? ["", "a", "Hello, world!", "It's 3.14, 1,000 and don't stop. a_b foo-bar", "café naïve résumé — test: 12:30; ok!", "שלום, מה שלומך? ה' אומר.", "Привет, мир! 123_abc.", "नमस्ते दुनिया।", "বাংলা ক্ষ এবং தமிழ் த்த.", "🇺🇸🇬🇧 👨‍👩‍👧‍👦 a😀e\u0301b", "\u0301\u0300", "\uFFFD", "a\r\nb\nc", "مرحبا بالعالم!"]
      : ["", "a", "Hello, world!", "a😀b", "e\u0301x", "a\r\nb", "🇺🇸🇬🇧", "👨‍👩‍👧‍👦", "Price is 3.14. Done!", "Hello world! Dr. Smith went home. How are you? Fine.\nNext line.", "Wait... really?! Yes.) Next.", "שלום, מה שלומך? ה' אומר.", "カタカナとひらがな。", "বাংলা ক্ষ এবং தமிழ் த்த.", "\u0301\u0300", "\uFFFD", "café naïve résumé — test: 12:30; ok!"];
    const input = pick(texts), locale = pick(["en", "de", "fr", "pl", "sv", "ar", "he", "hi", "bn", "ta", "ru"]);
    const at = input.length === 0 ? 0 : random(input.length + 2) - 1;
    return [
      [locale, granularity, input, at],
      () => JSON.stringify([...new Intl.Segmenter(locale, { granularity }).segment(input)].map((s) => s.isWordLike !== undefined ? `${s.segment}:${s.index}:${s.isWordLike ? 1 : 0}` : `${s.segment}:${s.index}`)),
      () => new Intl.Segmenter(locale, { granularity }).segment(input).containing(at)?.segment ?? null,
    ];
  },
};

const ask = (question) => {
  try {
    const answer = question();
    // The parts are easier to read as one text, and so are their types.
    return Array.isArray(answer) ? [answer.map((p) => p.value).join(""), answer.map((p) => p.source === undefined ? p.type + (p.unit ?? "") : `${p.type}:${p.source}`).join(" ")] : [JSON.stringify(answer)];
  } catch (e) { return [e.name]; }
};

export default {
  async fetch(request) {
    const { kind, from, count } = await request.json();
    const answers = [];
    for (let i = from; i < from + count; i++) {
      seed = i * 7919;
      const [about, ...questions] = KINDS[kind]();
      answers.push([JSON.stringify(about), ...questions.flatMap(ask)]);
    }
    return Response.json(answers);
  },
};
