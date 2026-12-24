// `Intl` and the methods that use it. More of it is compared with workerd in tests/intl/.
const at = new Date(Date.UTC(2026, 6, 4, 15, 5, 9, 7));
/// Some spaces are narrow, or no place for a line to end, which nobody sees here.
const says = (text, expected) => text.replace(/[\u00a0\u200f\u202f]/g, (c) => c === "\u200f" ? "" : " ") === expected ? true : `${JSON.stringify(text)} instead of ${JSON.stringify(expected)}`;
const throws = (f, kind) => { try { f(); return false; } catch (e) { return e instanceof kind; } };
const parts = (list) => list.map((p) => `${p.type}=${p.value}`).join("|");

export const checks = {
  "numbers of languages": () => says(["en", "de", "pl", "fr", "en-IN", "ar-EG"].map((l) => (1234567.891).toLocaleString(l)).join("  "), "1,234,567.891  1.234.567,891  1 234 567,891  1 234 567,891  12,34,567.891  ١٬٢٣٤٬٥٦٧٫٨٩١"),
  "money": () => says(["en", "de", "ja", "pt-BR"].map((l) => new Intl.NumberFormat(l, { style: "currency", currency: "EUR" }).format(-1234.5)).join("  "), "-€1,234.50  -1.234,50 €  -€1,234.50  -€ 1.234,50"),
  "money as accountants write it": () => says(new Intl.NumberFormat("en", { style: "currency", currency: "USD", currencySign: "accounting" }).format(-3), "($3.00)"),
  "short forms round up": () => says(new Intl.NumberFormat("en", { notation: "compact" }).format(999950), "1M"),
  "units": () => says(new Intl.NumberFormat("pl", { style: "unit", unit: "kilometer-per-hour", unitDisplay: "long" }).format(22), "22 kilometry na godzinę"),
  "digits are exact": () => says(new Intl.NumberFormat("en", { maximumFractionDigits: 20 }).format("1234567890123456789.123456789"), "1,234,567,890,123,456,789.123456789"),
  "1.005 rounds as decimal": () => says(new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(1.005), "1.01"),
  "parts of a number": () => says(parts(new Intl.NumberFormat("de").formatToParts(-1234.5)), "minusSign=-|integer=1|group=.|integer=234|decimal=,|fraction=5"),
  "range of numbers": () => says(new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).formatRange(3, 5), "$3 – $5"),
  "bigint": () => says((12345678901234567890n).toLocaleString("de"), "12.345.678.901.234.567.890"),

  "date styles": () => says(["en-US", "de", "pl", "ja"].map((l) => new Intl.DateTimeFormat(l, { dateStyle: "full", timeStyle: "short", timeZone: "Europe/Warsaw" }).format(at)).join("  "),
    "Saturday, July 4, 2026 at 5:05 PM  Samstag, 4. Juli 2026 um 17:05  sobota, 4 lipca 2026 17:05  2026年7月4日土曜日 17:05"),
  "methods of Date": () => says([at.toLocaleString("en-US", { timeZone: "UTC" }), at.toLocaleDateString("en-GB", { timeZone: "UTC" }), at.toLocaleTimeString("de", { timeZone: "UTC" })].join("  "), "7/4/2026, 3:05:09 PM  04/07/2026  15:05:09"),
  "an invalid date": () => says(new Date(NaN).toLocaleString(), "Invalid Date") && throws(() => new Intl.DateTimeFormat().format(NaN), RangeError),
  "clocks go forward": () => says([Date.UTC(2026, 2, 29, 0, 59, 59), Date.UTC(2026, 2, 29, 1)].map((t) => new Date(t).toLocaleTimeString("en-GB", { timeZone: "Europe/Warsaw", timeZoneName: "short" })).join("  "), "1:59:59 CET  3:00:00 CEST"),
  "clocks go back, after the table ends": () => says([Date.UTC(2050, 9, 30, 0, 59, 59), Date.UTC(2050, 9, 30, 1)].map((t) => new Date(t).toLocaleTimeString("en-GB", { timeZone: "Europe/Warsaw", timeZoneName: "shortOffset" })).join("  "), "02:59:59 GMT+2  02:00:00 GMT+1"),
  "the local time before zones": () => says(new Date(Date.UTC(1900, 0, 1)).toLocaleString("en-GB", { timeZone: "Europe/Warsaw" }), "01/01/1900, 01:24:00"),
  "zones": () => says(["Asia/Kolkata", "Australia/Lord_Howe", "+05:45"].map((timeZone) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "numeric", minute: "numeric" }).format(at)).join("  "), "20:35  01:35  20:50"),
  "names of zones": () => says(new Intl.DateTimeFormat("de", { timeZone: "America/New_York", timeZoneName: "long", hour: "numeric" }).format(at), "11 Uhr Nordamerikanische Ostküsten-Sommerzeit"),
  "an unknown zone": () => throws(() => new Intl.DateTimeFormat("en", { timeZone: "Mars/Base" }), RangeError),
  "range of days": () => says(new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" }).formatRange(at, new Date(+at + 3 * 86400000)), "July 4 – 7, 2026"),
  "parts of a date": () => says(parts(new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "UTC" }).formatToParts(at)), "year=2026|literal=-|month=07|literal=-|day=04"),

  "plurals": () => says([1, 2, 5, 22, 1.5].map((n) => new Intl.PluralRules("pl").select(n)).join(), "one,few,many,few,other"),
  "ordinals": () => says([1, 2, 3, 4, 11, 21].map((n) => new Intl.PluralRules("en", { type: "ordinal" }).select(n)).join(), "one,two,few,other,other,one"),
  "lists": () => says([new Intl.ListFormat("en").format(["a", "b", "c"]), new Intl.ListFormat("es").format(["Ana", "Inés"])].join("  "), "a, b, and c  Ana e Inés"),
  "relative times": () => says([new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(-1, "day"), new Intl.RelativeTimeFormat("pl").format(5, "months")].join("  "), "yesterday  za 5 miesięcy"),
  "durations": () => says(new Intl.DurationFormat("en", { style: "long" }).format({ hours: 1, minutes: 5 }), "1 hour, 5 minutes"),
  "names": () => says([new Intl.DisplayNames("de", { type: "region" }).of("PL"), new Intl.DisplayNames("en", { type: "language" }).of("pt-BR")].join("  "), "Polen  Brazilian Portuguese"),
  "locales": () => says([new Intl.Locale("pl").maximize(), new Intl.Locale("en-Latn-US").minimize(), Intl.getCanonicalLocales("EN-us")[0]].join(), "pl-Latn-PL,en,en-US"),
  "a tag that is none": () => throws(() => Intl.getCanonicalLocales("en_US"), RangeError),
  "an unknown language is English": () => says(new Intl.NumberFormat("tlh").resolvedOptions().locale, "en-US"),

  "sort by language": () => says(["z", "ł", "a", "l", "ą", "Z", "m"].sort(new Intl.Collator("pl").compare).join(""), "aąlłmzZ"),
  "Swedish sorts å after z": () => says(["å", "z", "a"].sort((a, b) => a.localeCompare(b, "sv")).join("") + ["å", "z", "a"].sort((a, b) => a.localeCompare(b)).join(""), "azåaåz"),
  "numbers in names": () => says(["a10", "a9", "a1"].sort(new Intl.Collator(undefined, { numeric: true }).compare).join(), "a1,a9,a10"),
  "comparing without case or accents": () => "Résumé".localeCompare("resume", "en", { sensitivity: "base" }) === 0,
  "graphemes": () => says([...new Intl.Segmenter("en").segment("👩‍👩‍👧e\u0301🇵🇱")].map((s) => s.segment.length).join(), "8,2,4"),
  "words": () => says([...new Intl.Segmenter("en", { granularity: "word" }).segment("Don't stop, now.")].filter((s) => s.isWordLike).map((s) => s.segment).join("|"), "Don't|stop|now"),
  "Turkish case": () => says("iI".toLocaleUpperCase("tr") + "Iİ".toLocaleLowerCase("tr"), "İIıi"),

  "called without new, and extended": () => { class Own extends Intl.NumberFormat {} return Intl.NumberFormat("de").format(1.5) === "1,5" && new Own("de").format(1.5) === "1,5" && new Own() instanceof Own; },
  "foreign receivers": () => throws(() => Intl.NumberFormat.prototype.resolvedOptions.call({}), TypeError) && throws(() => Date.prototype.toLocaleString.call({}), TypeError),
};
export const kept = {
  "formats": {
    make: () => ({ number: new Intl.NumberFormat("de", { style: "currency", currency: "EUR" }), date: new Intl.DateTimeFormat("pl", { dateStyle: "long", timeZone: "Europe/Warsaw" }).format, collator: new Intl.Collator("sv") }),
    test: ({ number, date, collator }) => says([number.format(1.5), date(at), ["ö", "z", "å"].sort(collator.compare).join("")].join("  "), "1,50 €  4 lipca 2026  zåö"),
  },
};
