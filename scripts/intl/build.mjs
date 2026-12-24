// Reads the data of `Intl` out of the pinned workerd and writes js/intl/data.txt:
//   node scripts/intl/build.mjs [FIRST_PORT]
// Every line is a name, a tab and the deflated base64 of a table. The first line of a table names the one it changes,
// and the others have a key, a tab and JSON, in the order of the keys. No JSON means that this table lacks what the other has.
import { deflateRawSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { cpus } from "node:os";
import { startWorkerd } from "./workerd.mjs";
import { zoneTable } from "./zones.mjs";
import { collateTable } from "./collate.mjs";

const started = Date.now(), log = (...text) => console.log(((Date.now() - started) / 1000).toFixed(1), ...text);
const { ask, stop } = await startWorkerd(new URL("extract.js", import.meta.url), Math.max(1, cpus().length - 2), Number(process.argv[2] ?? 8960));
process.on("exit", stop);
const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const PAIRS = LETTERS.flatMap((a) => LETTERS.map((b) => a + b));
const TRIPLES = PAIRS.flatMap((p) => LETTERS.map((c) => p + c));
const wellFormed = (tag) => { try { return Intl.getCanonicalLocales(tag)[0] === tag; } catch { return false; } };
const REGIONS = [...PAIRS, "001", "150", "419"], SCRIPTS = ["Hans", "Hant", "Latn", "Cyrl", "Arab"];
const LANGUAGES = [...PAIRS, ...TRIPLES].map((l) => l.toLowerCase()).filter(wellFormed);

const { locales: found, digits, units, currencies, zones } = await ask({ what: "known", locales: LANGUAGES });
// The calendar of Persian is not one that BLADE has.
const languages = found.filter(([, calendar]) => calendar === "gregory" || calendar === "buddhist").map(([l]) => l);
const variants = (await ask({ what: "known", locales: languages.flatMap((l) => [
  ...SCRIPTS.map((s) => `${l}-${s}`), ...REGIONS.map((r) => `${l}-${r}`), ...SCRIPTS.flatMap((s) => REGIONS.map((r) => `${l}-${s}-${r}`)),
]).filter(wellFormed) })).locales.map(([tag]) => tag);
log(languages.length, variants.length);

const codes = {
  language: [...LANGUAGES, ...variants.filter((v) => /^(ar-001|de-AT|de-CH|en-AU|en-CA|en-GB|en-US|es-419|es-ES|es-MX|fr-CA|fr-CH|nl-BE|pt-BR|pt-PT|zh-Hans|zh-Hant)$/.test(v))],
  region: REGIONS, script: TRIPLES.flatMap((t) => LETTERS.map((c) => t[0] + (t.slice(1) + c).toLowerCase())),
  calendar: ["buddhist", "chinese", "coptic", "dangi", "ethioaa", "ethiopic", "gregory", "hebrew", "indian", "islamic", "islamic-civil", "islamic-rgsa", "islamic-tbla", "islamic-umalqura", "iso8601", "japanese", "persian", "roc"],
  dateTimeField: ["era", "year", "quarter", "month", "weekOfYear", "weekday", "day", "dayPeriod", "hour", "minute", "second", "timeZoneName"],
  currency: currencies,
};
// Only what English has a name for is asked of the others.
const english = await ask({ what: "displayNames", locale: "en", codes });
for (const type of Object.keys(codes)) codes[type] = Object.keys(english[type]);
log(Object.values(codes).map((c) => c.length));

const table = async (locale, calendar = "gregory") => {
  const [numbers, plurals, lists, relative, dates, named, shown] = await Promise.all([
    ask({ what: "numbers", locale }), ask({ what: "plurals", locale }), ask({ what: "lists", locale }), ask({ what: "relative", locale }), ask({ what: "dates", locale, calendar }),
    ask({ what: "zoneNames", locale, zones: [...zones, "UTC"] }), ask({ what: "displayNames", locale, codes })]);
  const out = new Map();
  const { currencies: symbols, names, units: simple, per, special, short, long, ...number } = numbers;
  out.set("number", number);
  out.set("plural", plurals);
  out.set("compact/short", short).set("compact/long", long);
  for (const [code, name] of Object.entries(names)) out.set(`currency/${code}`, symbols[code] === undefined ? [name] : [name, symbols[code]].flat());
  for (const [unit, texts] of Object.entries({ ...simple, ...special })) out.set(`unit/${unit}`, texts);
  for (const [unit, texts] of Object.entries(per)) out.set(`per/${unit}`, texts);
  for (const [type, texts] of Object.entries(lists)) out.set(`list/${type}`, texts);
  for (const [unit, texts] of Object.entries(relative)) out.set(`relative/${unit}`, texts);
  const { names: words, date, dateRange, hoursDate, zoned, time, timeRange, ...rest } = dates;
  out.set("date", { ...rest, offset: named.offset });
  for (const [kind, texts] of Object.entries(words)) out.set(`name/${kind}`, texts);
  for (const [key, text] of Object.entries({ ...date, ...time })) out.set(`pattern/${key}`, text);
  for (const [key, texts] of Object.entries({ ...dateRange, ...timeRange })) out.set(`range/${key}`, texts);
  for (const [key, text] of Object.entries(hoursDate)) out.set(`hours/${key}`, text);
  for (const [key, text] of Object.entries(zoned)) out.set(`zoned/${key}`, text);
  // Zones with the same names share them. What only says the offset is left out.
  const first = new Map();
  for (const [zone, texts] of Object.entries(named.names)) {
    const own = texts.map(([a, b], i) => /[+\-−]\d|\d[:.]\d/.test(a + b) || (a === b && a === named.offset[i % 2 ? 4 : 3]) ? 0 : a === b ? a : [a, b]);
    if (own.every((t) => t === 0)) continue;
    const text = JSON.stringify(own);
    if (first.has(text)) out.set(`zone/${zone}`, first.get(text)); else { first.set(text, zone); out.set(`zone/${zone}`, own); }
  }
  const { _display, currency: dcurr, ...shownTypes } = shown;
  out.set("display", _display);
  for (const [type, texts] of Object.entries(shownTypes)) for (const [code, text] of Object.entries(texts)) out.set(`${type}/${code}`, text);
  if (dcurr) for (const [code, text] of Object.entries(dcurr)) {
    const nf = names[code];
    const base = typeof nf === "string" ? nf : (nf?.one ?? nf?.other);
    const val = Array.isArray(text) ? text[0] : text;
    if (val !== undefined && val !== base) out.set(`dcurr/${code}`, val);
  }
  return new Map([...out].map(([key, value]) => [key, JSON.stringify(value)]));
};
const differences = (base, own) => {
  const lines = [];
  for (const [key, value] of own) if (base.get(key) !== value) lines.push(`${key}\t${value}`);
  for (const key of base.keys()) if (!own.has(key)) lines.push(`${key}\t`);
  return lines;
};

const out = [];
const add = (name, base, lines) => out.push(`${name}\t${deflateRawSync([base, ...lines.sort()].join("\n") + "\n", { level: 9 }).toString("base64")}`);
let raw = 0;
await Promise.all(languages.map(async (language) => {
  const known = new Map([[language, await table(language)]]);
  add(language, "", [...known.get(language)].map(([k, v]) => `${k}\t${v}`));
  const own = await Promise.all(variants.filter((v) => v.startsWith(language + "-")).map(async (v) => [v, await table(v)]));
  for (const [variant, values] of own) {
    let best;
    for (const [name, base] of known) {
      const lines = differences(base, values);
      if (!best || lines.join().length < best.lines.join().length) best = { name, lines };
    }
    known.set(variant, values);
    raw += best.lines.length;
    add(variant, best.name, best.lines);
  }
  log(language, own.length);
}));
// Only Thai has patterns of its own for years of the Buddhist era.
add("=th-buddhist", "th", differences(await table("th"), await table("th", "buddhist")));
const [aliases, meta] = await Promise.all([
  ask({ what: "aliases", languages: [...PAIRS, ...TRIPLES].map((l) => l.toLowerCase()), regions: PAIRS }),
  ask({ what: "localeMeta", languages: LANGUAGES, regions: REGIONS, zones }),
]);
add("=root", "", [
  ["alias/language", aliases.language], ["alias/region", aliases.region],
  ["digits", digits], ["units", units], ["currencies", currencies], ["zones", zones],
  ["calendars", meta.calendars], ["collations", meta.collations], ["numberingSystems", meta.numberingSystems],
  ["likely", meta.likely], ["localeInfo", meta.localeInfo],
].map(([k, v]) => `${k}\t${JSON.stringify(v)}`));
add("=zones", "", await zoneTable(ask, zones));
add("=collate", "", await collateTable(ask, languages));
await stop();
mkdirSync(new URL("../../js/intl/", import.meta.url), { recursive: true });
writeFileSync(new URL("../../js/intl/data.txt", import.meta.url), out.sort().join("\n") + "\n");
console.log(out.length, "tables,", out.join("\n").length, "bytes;", raw, "lines differ in", variants.length, "variants");
