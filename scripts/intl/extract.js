// Runs on workerd, and reads the data of `Intl` out of its answers. See build.mjs.
const UTC = "UTC";
const NUMBER = new Set(["integer", "group", "decimal", "fraction"]);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/// The text of `parts`, with # for the digits, - for the sign and ¤ for the currency.
const template = (parts) => {
  let out = "";
  for (const { type, value } of parts) {
    if (NUMBER.has(type)) out += out.endsWith("#") ? "" : "#";
    else if (type === "minusSign" || type === "plusSign") out += "-";
    else if (type === "currency") out += "¤";
    else out += value;
  }
  return out;
};
const partOf = (parts, type) => parts.find((p) => p.type === type)?.value;

const numbers = (locale) => {
  const parts = (options, n) => new Intl.NumberFormat(locale, options).formatToParts(n);
  const both = (options) => [template(parts(options, 5)), template(parts(options, -5))];
  const plain = parts({ maximumFractionDigits: 1 }, -1234567890.5);
  const sizes = (options) => {
    const size = options.style === "percent" ? 0.01 : 1;
    const groups = parts(options, 1234567890 * size).filter((p) => p.type === "integer").map((p) => p.value.length);
    // The last group, those before it, and how many digits there have to be before the first separator.
    return [groups.at(-1), groups.at(-2), partOf(parts(options, 1234 * size), "group") === undefined ? 2 : 1];
  };
  const rules = new Intl.PluralRules(locale);
  // A number of every plural category, whole where there is one.
  const COUNTS = [...Array(210).keys(), 1000, 1000000, 0.1, 1.5];
  const sampled = (counts) => { const found = {}; for (const n of counts) found[rules.select(n)] ??= n; return found; };
  const samples = sampled(COUNTS), small = sampled(COUNTS.filter((n) => n >= 1 && n < 1000));
  const perPlural = (make, of = samples) => {
    const out = {};
    for (const [category, n] of Object.entries(of)) out[category] = make(n);
    for (const category of Object.keys(out)) if (category !== "other" && same(out[category], out.other)) delete out[category];
    return Object.keys(out).length === 1 ? out.other : out;
  };
  const currencies = {}, names = {};
  for (const code of Intl.supportedValuesOf("currency")) {
    // With the mark behind it that says the direction of the text, in Arabic.
    const shown = (currencyDisplay) => {
      const all = parts({ style: "currency", currency: code, currencyDisplay }, 5), at = all.findIndex((p) => p.type === "currency");
      return all[at].value + (/^\u200f$/.test(all[at + 1]?.value) ? "\u200f" : "");
    };
    const symbol = shown("symbol"), narrow = shown("narrowSymbol");
    if (symbol !== code || narrow !== code) currencies[code] = symbol === narrow ? symbol : [symbol, narrow];
    names[code] = perPlural((n) => partOf(parts({ style: "currency", currency: code, currencyDisplay: "name", minimumFractionDigits: 0 }, n), "currency"));
  }
  const compact = (compactDisplay) => {
    const out = [];
    for (let e = 3; e < 15; e++) {
      const at = (n) => parts({ notation: "compact", compactDisplay, maximumFractionDigits: 1, useGrouping: false }, n);
      const shift = e + 1 - partOf(at(2 * 10 ** e), "integer").length;
      // The number of digits of its own that this magnitude shows decides which plurals it has.
      out.push([shift, perPlural((n) => template(at(String(Math.trunc(n)).length === e + 1 - shift ? n * 10 ** shift : 10 ** e)), small)]);
    }
    return out;
  };
  const UNITS = Intl.supportedValuesOf("unit"), WIDTHS = ["long", "short", "narrow"];
  const units = {}, per = {}, special = {};
  const unitText = (unit, unitDisplay, n) => template(parts({ style: "unit", unit, unitDisplay }, n));
  for (const unit of UNITS) units[unit] = WIDTHS.map((w) => perPlural((n) => unitText(unit, w, n)));
  const fill = (perText, text) => perText.replace("{0}", text);
  for (const below of UNITS) per[below] = WIDTHS.map((w) => {
    const top = below === "bit" ? "byte" : "bit";
    return unitText(top + "-per-" + below, w, samples.other).replace(unitText(top, w, samples.other), "{0}");
  });
  for (const top of UNITS) for (const below of UNITS) {
    if (top === below) continue;
    const found = WIDTHS.map((w) => perPlural((n) => unitText(top + "-per-" + below, w, n)));
    const guess = WIDTHS.map((w, i) => perPlural((n) => fill(per[below][i], unitText(top, w, n))));
    if (!same(found, guess)) special[top + "-per-" + below] = found;
  }
  const currency = (code, more) => both({ style: "currency", currency: code, maximumFractionDigits: 0, ...more });
  // A symbol that ends in a letter keeps a distance to the digits.
  const letter = Intl.supportedValuesOf("currency").find((c) => (Array.isArray(currencies[c]) ? currencies[c][0] : currencies[c] ?? c) === c);
  return {
    decimal: partOf(plain, "decimal"), group: partOf(plain, "group"), minus: partOf(plain, "minusSign"),
    mark: parts({}, -5).find((p) => p.type === "literal")?.value ?? "", plus: partOf(parts({ signDisplay: "always" }, 5), "plusSign"), percent: partOf(parts({ style: "percent" }, 1), "percentSign"),
    exponent: partOf(parts({ notation: "scientific" }, 1000), "exponentSeparator"), nan: partOf(parts({}, NaN), "nan"), infinity: partOf(parts({}, Infinity), "infinity"),
    currencyDecimal: partOf(parts({ style: "currency", currency: "EUR" }, 1.5), "decimal"), currencyGroup: partOf(parts({ style: "currency", currency: "EUR" }, 1234567), "group"),
    groups: sizes({}), percentGroups: sizes({ style: "percent" }), currencyGroups: sizes({ style: "currency", currency: "EUR" }),
    plain: both({}), percentage: both({ style: "percent" }).map((t) => t),
    percentCompact: template(parts({ style: "percent", notation: "compact" }, 5)),
    currency: currency("USD", { currencyDisplay: "narrowSymbol" }), currencyLetters: currency(letter), currencyCode: currency("USD", { currencyDisplay: "code" }),
    accounting: currency("USD", { currencyDisplay: "narrowSymbol", currencySign: "accounting" }), accountingLetters: currency(letter, { currencySign: "accounting" }),
    accountingCode: currency("USD", { currencyDisplay: "code", currencySign: "accounting" }), currencyName: both({ style: "currency", currency: "USD", currencyDisplay: "name" }),
    short: compact("short"), long: compact("long"), currencies, names, units, per, special,
    // What is between the two numbers of a range.
    between: new Intl.NumberFormat(locale).formatRange(3, 5).replace(/^\p{Nd}|\p{Nd}$/gu, ""),
    about: partOf(new Intl.NumberFormat(locale).formatRangeToParts(3, 3), "approximatelySign"),
    numbering: new Intl.NumberFormat(locale).resolvedOptions().numberingSystem,
  };
};

const plurals = (locale) => {
  const out = {};
  for (const type of ["cardinal", "ordinal"]) {
    const rules = new Intl.PluralRules(locale, { type });
    const found = {};
    for (const n of [...Array(1100).keys(), 1000000, 0.1, 0.5, 1.1, 1.5]) (found[rules.select(n)] ??= []).push(n);
    const range = {};
    for (const from in found) for (const to in found) range[`${from} ${to}`] = rules.selectRange(found[from][0], found[to].at(-1));
    out[type] = { categories: rules.resolvedOptions().pluralCategories, range };
  }
  return { ...out, name: new Intl.PluralRules(locale).resolvedOptions().locale };
};

const lists = (locale) => {
  const out = {};
  for (const type of ["conjunction", "disjunction", "unit"]) out[type] = ["long", "short", "narrow"].map((style) => {
    const list = new Intl.ListFormat(locale, { type, style });
    // What is before, between and after the elements.
    const around = (items) => { const text = list.format(items); return [text.slice(0, text.indexOf(items[0])), ...items.map((a, i) => text.slice(text.indexOf(a) + 1, i + 1 < items.length ? text.indexOf(items[i + 1]) : undefined))]; };
    return [around(["\ue000", "\ue001"]), around(["\ue000", "\ue001", "\ue002", "\ue003"])];
  });
  return out;
};

const relative = (locale) => {
  const out = {};
  for (const unit of ["second", "minute", "hour", "day", "week", "month", "quarter", "year"]) {
    out[unit] = ["long", "short", "narrow"].map((style) => {
      const always = new Intl.RelativeTimeFormat(locale, { style });
      const auto = new Intl.RelativeTimeFormat(locale, { style, numeric: "auto" });
      const text = (f, n) => f.formatToParts(n, unit).map((p) => p.type === "literal" ? p.value : p.type === "integer" ? "#" : "").join("").replace(/#+/, "#");
      const rules = new Intl.PluralRules(locale);
      const sides = [-1, 1].map((sign) => {
        const byCategory = {};
        for (const n of [...Array(210).keys(), 1000000, 0.1, 1.5]) byCategory[rules.select(n)] ??= text(always, sign < 0 && n === 0 ? -0 : sign * n);
        for (const c of Object.keys(byCategory)) if (c !== "other" && byCategory[c] === byCategory.other) delete byCategory[c];
        return Object.keys(byCategory).length === 1 ? byCategory.other : byCategory;
      });
      const words = {};
      for (let n = -3; n <= 3; n++) if (auto.format(n, unit) !== always.format(n, unit)) words[n] = auto.format(n, unit);
      return [...sides, words];
    });
  }
  return out;
};

const MONTHS = [...Array(12).keys()], DAYS = [...Array(7).keys()];
const dates = (locale, calendar) => {
  const parts = (options, ...at) => new Intl.DateTimeFormat(locale, { timeZone: UTC, calendar, numberingSystem: "latn", ...options }).formatToParts(new Date(Date.UTC(...at)));
  const month = (options) => MONTHS.map((m) => partOf(parts(options, 2026, m, 4), "month"));
  const weekday = (options) => DAYS.map((d) => partOf(parts(options, 2026, 1, 1 + d), "weekday"));
  const day = "numeric";
  const names = {
    Ml: month({ month: "long", day }), Ms: month({ month: "short", day }), Mn: month({ month: "narrow", day }),
    Nl: month({ month: "long" }), Ns: month({ month: "short" }), Nn: month({ month: "narrow" }),
    Wl: weekday({ weekday: "long", month: "long", day }), Ws: weekday({ weekday: "short", month: "short", day }), Wn: weekday({ weekday: "narrow", month: "short", day }),
    Vl: weekday({ weekday: "long" }), Vs: weekday({ weekday: "short" }), Vn: weekday({ weekday: "narrow" }),
  };
  for (const w of ["long", "short", "narrow"]) names["G" + w[0]] = [-50, 2026].map((y) => partOf(parts({ era: w, year: "numeric" }, y, 6, 4), "era"));
  names.a = [3, 15].map((h) => partOf(parts({ hour: "numeric", hour12: true }, 2026, 6, 4, h), "dayPeriod") ?? "");
  // By hour, and last that of 12:30, for noon has a name of its own.
  for (const w of ["long", "short", "narrow"]) {
    const at = (options, h, m) => partOf(parts({ hour: "numeric", hour12: true, dayPeriod: w, ...options }, 2026, 6, 4, h, m), "dayPeriod") ?? "";
    names["B" + w[0]] = [...[...Array(24).keys()].map((h) => at({}, h, 0)), at({ minute: "2-digit" }, 12, 30), at({ minute: "2-digit" }, 0, 30)];
  }

  // Whether a time says a or p, or morning and evening, which some languages do without being asked.
  const halves = (options) => {
    const said = [...Array(24).keys()].map((h) => partOf(parts(options, 2026, 6, 4, h, 5), "dayPeriod"));
    return said.every((name, h) => name === names.a[h < 12 ? 0 : 1]) ? "a" : ["Bs", "Bl", "Bn"].find((b) => said.every((name, h) => name === names[b][h === 12 ? 24 : h === 0 ? 25 : h])) ?? "a";
  };
  // The fields of a pattern in braces: y yy M MM d dd h hh m mm s ss, z for the zone, and the names above. Those of the end of a range have a ' behind them.
  const pattern = (options, range) => {
    const at = (m, d) => {
      const f = new Intl.DateTimeFormat(locale, { timeZone: UTC, calendar, numberingSystem: "latn", ...options });
      const from = Date.UTC(2026, m, d, 9, 5, 7);
      return range ? f.formatRangeToParts(from, range(from)) : f.formatToParts(from);
    };
    const all = MONTHS.map((m) => at(m, 1 + m % 7));
    const first = all[6];
    const wide = new Set();
    return first.map(({ type, value, source }, i) => {
      if (type === "literal") return value;
      const end = source === "endRange" ? "'" : "";
      const digits = /^\d+$/.test(value);
      const named = (kinds, index) => {
        const seen = all.map((p) => p.length === first.length ? p[i].value : undefined);
        const kind = kinds.find((k) => names[k] && seen.every((v, m) => v === undefined || v === names[k][index(m)]));
        return kind;
      };
      const shifted = (m) => { const f = new Date(Date.UTC(2026, m, 1 + m % 7, 9, 5, 7)); return end && range ? new Date(range(+f)) : f; };
      let field = { year: value.length === 2 ? "yy" : "y", day: value.length === 2 && value[0] === "0" ? "dd" : "d", hour: value[0] === "0" ? "hh" : "h", minute: value[0] === "0" ? "mm" : "m", second: value[0] === "0" ? "ss" : "s" }[type];
      if (type === "month") field = digits ? (value.length === 2 && value[0] === "0" ? "MM" : "M") : named(["Ml", "Nl", "Ms", "Ns", "Mn", "Nn"], (m) => shifted(m).getUTCMonth());
      if (type === "weekday") field = named(["Wl", "Vl", "Ws", "Vs", "Wn", "Vn"], (m) => shifted(m).getUTCDay());
      if (type === "timeZoneName") field = "z";
      if (type === "era") field = ["Gl", "Gs", "Gn"].find((k) => names[k][1] === value);
      if (type === "dayPeriod") field = options.dayPeriod ? "B" + options.dayPeriod[0] : halves(options);
      if (field === undefined) return value;
      // The end of a range has as many digits as its begin, which these days may not show.
      if (!end && /^(yy|MM|dd|hh|mm|ss)$/.test(field)) wide.add(field[0]);
      if (end && field.length === 1 && wide.has(field)) field += field;
      return "{" + field + end + "}";
    }).join("");
  };
  const DAY = 86400000;
  const later = { d: (t) => t + 2 * DAY, M: (t) => t + 70 * DAY, y: (t) => t + 400 * DAY };
  const some = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  const date = {}, dateRange = {}, keys = {};
  const YEAR = { "": undefined, n: "numeric", 2: "2-digit" }, WEEKDAY = { "": undefined, l: "long", s: "short", n: "narrow" };
  const MONTH = { "": undefined, i: "numeric", 2: "2-digit", l: "long", s: "short", n: "narrow" }, ERA = { "": undefined, s: "short" };
  for (const w in WEEKDAY) for (const y in YEAR) for (const m in MONTH) for (const d in YEAR) for (const e in ERA) {
    if (!(w || y || m || d) || (e && !y && !m && !d && !w)) continue;
    const options = some({ weekday: WEEKDAY[w], year: YEAR[y], month: MONTH[m], day: YEAR[d], era: ERA[e] });
    const key = [w || "-", y || "-", m || "-", d || "-", e].join("");
    date[key] = pattern(options);
    if (e) continue;
    keys[key] = options;
    dateRange[key] = ["d", "M", "y"].map((k) => pattern(options, later[k]));
  }
  const time = {}, timeRange = {}, clocks = {};
  const hours = { "": undefined, n: "numeric", 2: "2-digit" };
  for (const h in hours) for (const m of ["", "n", "2"]) for (const s of ["", "n", "2"]) for (const cycle of h ? ["h12", "h23"] : [""]) for (const b of h && cycle === "h12" ? ["", "l", "s", "n"] : [""]) {
    if (!(h || m || s)) continue;
    const options = some({ hour: hours[h], minute: hours[m], second: hours[s], hourCycle: cycle || undefined, dayPeriod: { l: "long", s: "short", n: "narrow" }[b] });
    const key = [h || "-", m || "-", s || "-", cycle === "h12" ? "a" : "", b].join("");
    time[key] = pattern(options);
    if (h && !b) clocks[key] = options;
    if (!b && h && s === "") timeRange[key] = [(t) => t + 20 * 60000, (t) => t + 2 * 3600000, (t) => t + 6 * 3600000].map((f) => pattern(options, f));
  }
  const styles = ["full", "long", "medium", "short"];
  const joined = (options, a, b) => {
    const whole = pattern(options);
    return whole.replace(a, "{1}").replace(b, "{0}");
  };
  const timeText = pattern({ hour: "numeric", minute: "numeric" });
  const withZone = pattern({ hour: "numeric", minute: "numeric", timeZoneName: "short" });
  const zone = withZone.replace(timeText, "{0}").replace(/^[^]*\}([^{}]*\{z\}[^{}]*)$/, (all, end) => all.includes("{0}") ? all : `{0}${end}`);
  // The times that change when a zone is added to them.
  const zoned = {};
  for (const [key, options] of Object.entries(clocks)) {
    const found = pattern({ ...options, timeZoneName: "short" });
    if (found !== zone.replace("{0}", time[key])) zoned[key] = found;
  }
  const own = new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions();
  const lengths = [{ weekday: "long", month: "long", day }, { month: "long", day }, { month: "short", day }, { month: "numeric", day }];
  const clock = { hour: "numeric", minute: "numeric" }, hoursLater = (t) => t + 2 * 3600000;
  const hoursOf = (o) => pattern({ ...o, ...clock }, hoursLater).replace(pattern(clock, hoursLater), "{0}");
  const all = lengths.map((o) => hoursOf(o).replace(pattern(o), "{1}"));
  const joinHours = all.map((text) => text.includes("{1}") ? text : all[3]);
  // The dates that are not as usual before a range of hours.
  const hoursDate = {};
  for (const [key, options] of Object.entries(keys)) {
    const found = hoursOf(options), length = key[2] === "l" ? key[0] === "-" ? 1 : 0 : key[2] === "s" ? 2 : 3;
    if (found !== joinHours[length].replace("{1}", date[key])) hoursDate[key] = found;
  }
  const numeric = { year: "numeric", month: "numeric", day, ...clock };
  return {
    names, date, dateRange, hoursDate, zoned, time, timeRange,
    dateStyle: styles.map((dateStyle) => pattern({ dateStyle })), timeStyle: [false, true].map((hour12) => styles.map((timeStyle) => pattern({ timeStyle, hour12 }))),
    // How a date and a time are put together, by the length of the date.
    join: lengths.map((o) => joined({ ...o, ...clock }, pattern(o), timeText)),
    joinStyle: styles.map((dateStyle) => joined({ dateStyle, timeStyle: "short" }, pattern({ dateStyle }), pattern({ timeStyle: "short" }))),
    // The same for a time and its zone.
    zone,
    fraction: parts({ second: "numeric", fractionalSecondDigits: 3 }, 2026, 6, 4, 9, 5, 7, 123).map((p) => p.type === "fractionalSecond" ? "{f}" : p.type === "second" ? "{s}" : p.value).join(""),
    // The same for a range of hours in one day.
    joinHours, joinStyleHours: styles.map((dateStyle) => pattern({ dateStyle, timeStyle: "short" }, hoursLater).replace(pattern({ dateStyle }), "{1}").replace(pattern({ timeStyle: "short" }, hoursLater), "{0}")),
// Between the two ends when nothing is said only once.
    between: (([, found], [behind]) => found.startsWith(behind) ? found.slice(behind.length) : found)(/\}([^{}]*)\{\w+'\}/.exec(pattern(numeric, later.y)), /[^}]*$/.exec(pattern(numeric))),
    cycle: own.hourCycle, calendar: own.calendar,
    first: [new Intl.Locale(locale).getWeekInfo?.() ?? new Intl.Locale(locale).weekInfo, new Intl.Locale(locale).maximize().toString()],
  };
};

const zoneNames = (locale, zones) => {
  const winter = Date.UTC(2026, 0, 15), summer = Date.UTC(2026, 6, 15);
  const name = (timeZone, timeZoneName, at) => partOf(new Intl.DateTimeFormat(locale, { timeZone, timeZoneName, numberingSystem: "latn" }).formatToParts(at), "timeZoneName");
  const out = {};
  for (const zone of zones) out[zone] = ["short", "long", "shortGeneric", "longGeneric"].map((kind) => [name(zone, kind, winter), name(zone, kind, summer)]);
  return { names: out, offset: [name("Asia/Kolkata", "shortOffset", summer), name("Asia/Kolkata", "longOffset", summer), name("America/New_York", "shortOffset", summer), name("UTC", "shortOffset", summer), name("UTC", "longOffset", summer)] };
};

const displayNames = (locale, codes) => {
  const out = {};
  for (const [type, list] of Object.entries(codes)) {
    out[type] = {};
    const show = ["long", "short", "narrow"].map((style) => new Intl.DisplayNames(locale, { type, style, fallback: "none" }));
    for (const code of list) {
      const found = show.map((f) => { try { return f.of(code); } catch { return undefined; } });
      if (found[0] !== undefined) out[type][code] = found[1] === found[0] && found[2] === found[0] ? found[0] : found;
    }
  }
  const dn = new Intl.DisplayNames(locale, { type: "language", languageDisplay: "standard", fallback: "none" });
  const lang = dn.of("en"), scr = new Intl.DisplayNames(locale, { type: "script", fallback: "none" }).of("Latn"), reg = new Intl.DisplayNames(locale, { type: "region", fallback: "none" }).of("ZZ");
  const enZZ = dn.of("en-ZZ"), pair = dn.of("en-Latn-ZZ");
  const pat = enZZ && lang && reg ? enZZ.replace(lang, "{0}").replace(reg, "{1}") : "{0} ({1})";
  const si = pair && scr ? pair.indexOf(scr) : -1, ri = pair && reg ? pair.indexOf(reg) : -1;
  const sep = si >= 0 && ri > si ? pair.slice(si + scr.length, ri) : ", ";
    return { ...out, _display: [pat, sep] };
};

const localeMeta = (languages, regions, zones) => {
  const dnLang = new Intl.DisplayNames("en", { type: "language", fallback: "none" });
  const dnReg = new Intl.DisplayNames("en", { type: "region", fallback: "none" });
  const realLangs = languages.filter((l) => { try { return dnLang.of(l) !== undefined; } catch { return false; } });
  const realRegs = regions.filter((r) => { try { return dnReg.of(r) !== undefined && r !== "ZZ"; } catch { return false; } });
  const likely = {};
  const SCRIPTS = ["Latn", "Cyrl", "Arab", "Hans", "Hant", "Deva", "Beng", "Guru", "Gujr", "Orya", "Taml", "Telu", "Knda", "Mlym", "Thai", "Laoo", "Tibt", "Mymr", "Khmr", "Grek", "Hebr", "Armn", "Geor", "Ethi", "Jpan", "Kore", "Sinh", "Tfng", "Cans", "Cher", "Adlm", "Nkoo", "Vaii", "Olck"];
  const maxOf = (tag) => {
    try {
      const max = new Intl.Locale(tag).maximize();
      return `${max.language}-${max.script}-${max.region}`;
    } catch { return undefined; }
  };
  const addLikely = (tag) => {
    const full = maxOf(tag);
    if (full === undefined) return;
    if (tag === "und") { likely.und = full; return; }
    const [ml, ms, mr] = full.split("-");
    const parts = tag.split("-");
    const l = parts[0];
    const s = parts.find((p) => p.length === 4);
    const r = parts.find((p) => p.length === 2 && p !== l || /^\d{3}$/.test(p));
    // Reconstruct what maximizing without this exact key would produce.
    const fallbacks = [];
    if (s && r) fallbacks.push(likely[`${l}-${r}`], likely[`${l}-${s}`]);
    if (r) fallbacks.push(likely[l], likely[`und-${r}`]);
    if (s) fallbacks.push(likely[l], likely[`und-${s}`]);
    fallbacks.push(likely.und);
    const parent = fallbacks.find((v) => v !== undefined);
    if (parent !== undefined) {
      const [pl, ps, pr] = parent.split("-");
      const gl = l === "und" ? pl : l;
      const gs = s ?? ps;
      const gr = r ?? pr;
      if (gl === ml && gs === ms && gr === mr) return;
    }
    likely[tag] = full;
  };
  addLikely("und");
  for (const s of SCRIPTS) addLikely(`und-${s}`);
  for (const r of realRegs) addLikely(`und-${r}`);
  for (const l of realLangs) addLikely(l);
  for (const l of realLangs) for (const s of SCRIPTS) {
    const full = maxOf(`${l}-${s}`);
    if (full && likely[l] && full.split("-")[2] !== likely[l].split("-")[2]) addLikely(`${l}-${s}`);
  }
  const MAJOR = ["ar", "az", "bn", "bs", "de", "en", "es", "fr", "hr", "it", "kk", "ko", "ku", "mn", "ms", "nl", "pa", "pt", "ro", "sd", "sr", "sv", "ta", "tg", "tk", "ur", "uz", "zh"];
  for (const l of MAJOR) for (const r of realRegs) addLikely(`${l}-${r}`);
  for (const l of ["zh", "sr", "uz", "az", "bs", "pa", "sd"]) {
    for (const s of ["Hans", "Hant", "Latn", "Cyrl", "Arab", "Guru"]) {
      for (const r of realRegs) addLikely(`${l}-${s}-${r}`);
    }
  }
  const weekInfo = {};
  const sampleWeek = (tag) => {
    const wi = new Intl.Locale(tag).getWeekInfo?.() ?? new Intl.Locale(tag).weekInfo;
    return [wi.firstDay, ...wi.weekend];
  };
  weekInfo["001"] = sampleWeek("und-001");
  for (const r of realRegs) {
    try {
      const wi = sampleWeek(`und-${r}`);
      if (!same(wi, weekInfo["001"])) weekInfo[r] = wi;
    } catch {}
  }
  const rtl = [];
  for (const l of realLangs) {
    try {
      const ti = new Intl.Locale(l).getTextInfo?.() ?? new Intl.Locale(l).textInfo;
      if (ti?.direction === "rtl") rtl.push(l);
    } catch {}
  }
  const regionZones = {};
  for (const r of realRegs) {
    try {
      const tz = new Intl.Locale(`und-${r}`).getTimeZones?.();
      if (Array.isArray(tz)) regionZones[r] = tz;
    } catch {}
  }
  const calendars = {}, collations = {}, hourCycles = {}, numberingSystems = {};
  const recordList = (map, key, val, def) => { if (val && !same(val, def)) map[key] = val; };
  const sampleInfo = (tag) => {
    const loc = new Intl.Locale(tag);
    return {
      ca: loc.getCalendars?.(),
      co: loc.getCollations?.(),
      hc: loc.getHourCycles?.(),
      nu: loc.getNumberingSystems?.(),
    };
  };
  const defCa = ["gregory"], defCo = ["emoji", "eor"], defHc = ["h23"], defNu = ["latn"];
  for (const l of realLangs) {
    try {
      const info = sampleInfo(l);
      recordList(calendars, l, info.ca, defCa);
      recordList(collations, l, info.co, defCo);
      recordList(hourCycles, l, info.hc, defHc);
      recordList(numberingSystems, l, info.nu, defNu);
    } catch {}
  }
  for (const r of realRegs) {
    try {
      const info = sampleInfo(`und-${r}`);
      recordList(hourCycles, `-${r}`, info.hc, defHc);
      recordList(calendars, `-${r}`, info.ca, defCa);
    } catch {}
  }
  for (const tag of ["en-US", "en-GB", "en-AU", "en-CA", "en-IN", "es-MX", "es-419", "es-AR", "es-CO", "fr-CA", "fr-CH", "de-AT", "de-CH", "pt-BR", "pt-PT", "zh-Hans", "zh-Hant", "zh-CN", "zh-TW", "zh-HK", "ar-EG", "ar-SA", "ar-AE", "ar-MA", "ar-TN", "ar-DZ", "ar-IQ", "ar-JO", "ar-LB", "sr-Latn", "sr-Cyrl"]) {
    try {
      const info = sampleInfo(tag);
      const [base, reg] = tag.split("-");
      recordList(calendars, tag, info.ca, calendars[`-${reg}`] ?? calendars[base] ?? defCa);
      recordList(collations, tag, info.co, collations[base] ?? defCo);
      recordList(hourCycles, tag, info.hc, hourCycles[`-${reg}`] ?? hourCycles[base] ?? defHc);
      recordList(numberingSystems, tag, info.nu, numberingSystems[base] ?? defNu);
    } catch {}
  }
  void zones;
  return {
    calendars: Intl.supportedValuesOf("calendar"),
    collations: Intl.supportedValuesOf("collation"),
    numberingSystems: Intl.supportedValuesOf("numberingSystem"),
    likely,
    localeInfo: { calendars, collations, hourCycles, numberingSystems, weekInfo, rtl, regionZones },
  };
};

// Collation extraction helpers.
const colRootChars = () => {
  const chars = [];
  for (let cp = 0; cp < 0x10000; cp++) {
    if (cp >= 0xD800 && cp <= 0xF8FF) continue;
    if (cp >= 0x4E00 && cp <= 0x9FFF) continue;
    if (cp >= 0x3400 && cp <= 0x4DBF) continue;
    if (cp >= 0xAC00 && cp <= 0xD7A3) continue;
    if (cp >= 0xA000 && cp <= 0xA48F) continue;
    if (cp < 0x20 || (cp >= 0x7F && cp < 0xA0)) continue;
    const c = String.fromCodePoint(cp);
    if (c.normalize("NFD") !== c) continue;
    if (!/\p{Assigned}/u.test(c)) continue;
    chars.push(c);
  }
  return chars;
};

const collateRoot = () => {
  const chars = colRootChars();
  const cBase = new Intl.Collator("und", { sensitivity: "base" });
  const cAcc = new Intl.Collator("und", { sensitivity: "accent" });
  const cVar = new Intl.Collator("und", { sensitivity: "variant" });
  const cIg = new Intl.Collator("und", { sensitivity: "base", ignorePunctuation: true });
  chars.sort(cVar.compare);
  const entries = [];
  let p = 1, s = 0, t = 0;
  for (const c of chars) {
    if (cBase.compare("a" + c + "b", "ab") === 0) continue;
    const cp = c.codePointAt(0);
    const v = cIg.compare("a" + c + "b", "ab") === 0 ? 1 : 0;
    const isUp = c.toLowerCase() !== c && c.toUpperCase() === c ? 2 : (c.toLowerCase() !== c && c.toUpperCase() !== c ? 1 : 0);
    if (entries.length > 0) {
      const prev = entries[entries.length - 1];
      if (cBase.compare(prev.c, c) !== 0) { p++; s = 0; t = 0; }
      else if (cAcc.compare(prev.c, c) !== 0) { s++; t = 0; }
      else if (cVar.compare(prev.c, c) !== 0) { t++; }
    }
    entries.push({ c, cp, p, s, t, v, u: isUp });
  }
  const out = [];
  let prevCp = 0, prevP = 0, prevS = 0, prevT = 0;
  let i = 0;
  while (i < entries.length) {
    const e = entries[i];
    if (e.s === 0 && e.t === 0 && e.p === prevP + 1 && e.u === 0) {
      let run = 1;
      while (i + run < entries.length) {
        const n = entries[i + run];
        if (n.cp === e.cp + run && n.p === e.p + run && n.s === 0 && n.t === 0 && n.v === e.v && n.u === 0) run++;
        else break;
      }
      if (run >= 3) {
        out.push(`+${(e.cp - prevCp).toString(36)}*${run.toString(36)}${e.v ? "!" : ""}`);
        prevCp = e.cp + run - 1; prevP = e.p + run - 1; prevS = 0; prevT = 0;
        i += run; continue;
      }
    }
    const dcp = e.cp - prevCp;
    const dp = e.p - prevP;
    const kind = dp === 1 && e.s === 0 && e.t === 0 ? ""
      : dp === 0 && e.s === prevS + 1 && e.t === 0 ? ">"
      : dp === 0 && e.s === prevS && e.t === prevT + 1 ? "/"
      : dp === 0 && e.s === prevS && e.t === prevT ? "="
      : `:${dp.toString(36)}:${e.s.toString(36)}:${e.t.toString(36)}`;
    const mark = (e.v ? "!" : "") + (e.u === 2 ? "^" : e.u === 1 ? "~" : "");
    out.push(`${dcp.toString(36)}${kind}${mark}`);
    prevCp = e.cp; prevP = e.p; prevS = e.s; prevT = e.t;
    i++;
  }
  const nfdPairs = [];
  for (let cp = 0; cp < 0x10000; cp++) {
    if (cp >= 0xD800 && cp <= 0xF8FF) continue;
    if (cp >= 0xAC00 && cp <= 0xD7A3) continue;
    const c = String.fromCodePoint(cp);
    const d = c.normalize("NFD");
    if (d !== c) nfdPairs.push(`${cp.toString(36)}:${[...d].map((x) => x.codePointAt(0).toString(36)).join(".")}`);
  }
  // Primary ranges of each script group for CLDR reordering.
  const byP = new Map(entries.map((e) => [e.c, e.p]));
  const rangeOf = (re, onlyLetter = true) => {
    let min = Infinity, max = -1;
    for (const e of entries) {
      if (e.v) continue;
      if (onlyLetter && !/^\p{L}$/u.test(e.c)) continue;
      if (re.test(e.c)) { if (e.p < min) min = e.p; if (e.p > max) max = e.p; }
    }
    return min <= max ? [min, max] : null;
  };
  // Representative script ranges without mark/symbol outliers.
  const pOf = (ch) => entries.find((e) => e.c === ch)?.p ?? -1;
  const scripts = {
    num: [pOf("0"), pOf("9")],
    latn: rangeOf(/^[a-z]$/),
    grk: rangeOf(/^\p{Script=Greek}$/u),
    cyrl: rangeOf(/^\p{Script=Cyrillic}$/u),
    hebr: rangeOf(/^\p{Script=Hebrew}$/u),
    arab: rangeOf(/^\p{Script=Arabic}$/u),
    deva: rangeOf(/^[\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}]$/u),
    thai: rangeOf(/^[\p{Script=Thai}\p{Script=Lao}]$/u),
    hang: rangeOf(/^\p{Script=Hangul}$/u),
    kana: rangeOf(/^[\p{Script=Hiragana}\p{Script=Katakana}]$/u),
  };
  // Trim any low outlier from Indic/Thai/Kana/Latin below the script's core block start.
  const coreStarts = { latn: pOf("a"), grk: pOf("α"), cyrl: pOf("а"), hebr: pOf("א"), arab: pOf("ا"), deva: pOf("अ"), thai: pOf("ก"), hang: pOf("ㄱ"), kana: pOf("あ") };
  for (const [k, minP] of Object.entries(coreStarts)) {
    if (scripts[k] && minP > 0 && scripts[k][0] < minP) {
      // Allow a few letters right before `coreStarts[k]` in the same script (e.g. Arabic hamza), but never jump below latn.
      scripts[k][0] = Math.max(scripts[k][0], k === "latn" ? minP - 20 : minP - 100);
    }
  }
  const latZ = pOf("z");
  if (scripts.latn && latZ > 0) {
    let lMax = latZ;
    for (const e of entries) {
      if (!e.v && /^\p{Script=Latin}$/u.test(e.c) && e.p >= scripts.latn[0] && e.p < (scripts.grk?.[0] ?? lMax + 200)) {
        if (e.p > lMax) lMax = e.p;
      }
    }
    scripts.latn[1] = lMax;
  }
  // Ensure `num` covers all 0..9 digits and no script range overlaps an earlier script.
  const ordNames = ["num", "latn", "grk", "cyrl", "hebr", "arab", "deva", "thai", "hang", "kana"];
  let floor = 0;
  for (const k of ordNames) {
    if (!scripts[k]) continue;
    if (scripts[k][0] < floor) scripts[k][0] = floor;
    floor = scripts[k][1] + 1;
  }
  void byP;
  return { root: out.join(","), nfd: nfdPairs.join(","), scripts };
};

const collateIgn = () => {
  const chars = colRootChars();
  const cBase = new Intl.Collator("und", { sensitivity: "base" });
  const cAcc = new Intl.Collator("und", { sensitivity: "accent" });
  const cVar = new Intl.Collator("und", { sensitivity: "variant" });
  const ign = [];
  for (const c of chars) {
    if (cBase.compare("a" + c + "b", "ab") !== 0) continue;
    if (cAcc.compare("a" + c + "b", "ab") !== 0) ign.push(c);
  }
  ign.sort((a, b) => cVar.compare("a" + a + "b", "a" + b + "b"));
  let s = 1, t = 0;
  const out = [];
  for (let i = 0; i < ign.length; i++) {
    if (i > 0) {
      if (cAcc.compare("a" + ign[i - 1] + "b", "a" + ign[i] + "b") !== 0) { s++; t = 0; }
      else if (cVar.compare("a" + ign[i - 1] + "b", "a" + ign[i] + "b") !== 0) { t++; }
    }
    out.push(`${ign[i].codePointAt(0).toString(36)}:${s.toString(36)}${t ? "." + t.toString(36) : ""}`);
  }
  return out.join(",");
};

const collateExp = () => {
  const cBase = new Intl.Collator("und", { sensitivity: "base" });
  const alpha = "abcdefghijklmnopqrstuvwxyz";
  const pairs = [];
  for (const a of alpha) for (const b of alpha) pairs.push(a + b);
  const out = {};
  for (let cp = 0xC0; cp < 0x10000; cp++) {
    if (cp >= 0x250 && (cp < 0xFB00 || cp > 0xFB06)) continue;
    const c = String.fromCodePoint(cp);
    if (c.normalize("NFD") !== c) continue;
    for (const pair of pairs) {
      if (cBase.compare(c, pair) === 0) { out[c] = pair; break; }
    }
  }
  return out;
};

const collatePinyin = () => {
  const zh = new Intl.Collator("zh");
  const cjk = [];
  for (let cp = 0x4E00; cp <= 0x9FFF; cp++) cjk.push(String.fromCodePoint(cp));
  cjk.sort(zh.compare);
  return cjk.join("");
};

const LATIN_CANDS = (() => {
  const set = new Set();
  for (const c of "abcdefghijklmnopqrstuvwxyz") set.add(c);
  for (let cp = 0x00C0; cp <= 0x024F; cp++) {
    const c = String.fromCodePoint(cp).toLowerCase();
    if (/^\p{L}$/u.test(c) && c.length === 1) set.add(c);
  }
  for (const c of "ıi̇ß") set.add(c);
  // Common Latin Extended Additional (Vietnamese, etc.)
  for (let cp = 0x1EA0; cp <= 0x1EF9; cp++) {
    const c = String.fromCodePoint(cp).toLowerCase();
    if (c.length === 1) set.add(c);
  }
  return [...set];
})();

const SCRIPT_BLOCKS = {
  el: [0x0391, 0x03C9],
  ru: [0x0401, 0x0451], uk: [0x0401, 0x045F], bg: [0x0401, 0x045F], sr: [0x0401, 0x045F], kk: [0x0401, 0x04EF],
  he: [0x05D0, 0x05EA],
  ar: [0x0621, 0x064A], ur: [0x0621, 0x06D3], sd: [0x0621, 0x06D3],
  hi: [0x0904, 0x0961], mr: [0x0904, 0x0961], kok: [0x0904, 0x0961],
  bn: [0x0985, 0x09DF], pa: [0x0A05, 0x0A74], gu: [0x0A85, 0x0AE1],
  ta: [0x0B85, 0x0BB9], te: [0x0C05, 0x0C39], kn: [0x0C85, 0x0CB9], ml: [0x0D05, 0x0D39],
  th: [0x0E01, 0x0E3A],
  ja: [0x3041, 0x30F6],
};

const CONTR_CANDS = {
  cs: ["ch"],
  sk: ["ch", "dz", "dž"],
  hu: ["cs", "dz", "dzs", "gy", "ly", "ny", "sz", "ty", "zs"],
  hr: ["dž", "lj", "nj"],
  bs: ["dž", "lj", "nj"],
  sr: ["dž", "lj", "nj"],
  da: ["aa"],
  nb: ["aa"],
  no: ["aa"],
  "es-u-co-trad": ["ch", "ll"],
  es: ["ch", "ll"],
  pl: [],
  sv: ["aa"],
};

const collateTailor = (locale, probes) => {
  const col = new Intl.Collator(locale);
  const rootBase = new Intl.Collator("und", { sensitivity: "base" });
  const locBase = new Intl.Collator(locale, { sensitivity: "base" });
  const locAcc = new Intl.Collator(locale, { sensitivity: "accent" });
  const resolved = col.resolvedOptions();
  const rootOrder = probes.map(([n]) => n);
  const locOrder = [...probes].sort((a, b) => col.compare(a[1], b[1])).map(([n]) => n);
  const reorder = same(rootOrder, locOrder) ? undefined : locOrder;
  const back = col.compare("côte", "coté") < 0 ? true : undefined;
  const ignorePunctuation = resolved.ignorePunctuation ? true : undefined;
  const caseFirst = resolved.caseFirst !== "false" ? resolved.caseFirst : undefined;
  const collation = resolved.collation !== "default" ? resolved.collation : undefined;

  const lang = locale.split("-")[0];
  const cands = [...LATIN_CANDS];
  const block = SCRIPT_BLOCKS[lang];
  if (block) {
    for (let cp = block[0]; cp <= block[1]; cp++) {
      const c = String.fromCodePoint(cp);
      if (/^\p{L}$/u.test(c) && c.toLowerCase() === c) cands.push(c);
    }
  }
  const unique = [...new Set(cands)];
  // Detect single-char primary tailorings & expansions relative to ASCII/root anchors.
  const latinAnchors = [..."abcdefghijklmnopqrstuvwxyz"];
  const nativeAnchors = [];
  if (block) {
    for (let cp = block[0]; cp <= block[1]; cp++) {
      const c = String.fromCodePoint(cp);
      if (/^\p{L}$/u.test(c) && c.toLowerCase() === c && c.normalize("NFD") === c) nativeAnchors.push(c);
    }
  }
  const uniqueAnchors = [...new Set([...latinAnchors, ...nativeAnchors])];
  uniqueAnchors.sort(rootBase.compare);

  const tailored = [];
  const exp = {};
  const alphaPairs = [];
  for (const v of ["a", "o", "u", "e", "s"]) for (const w of ["e", "s", "a"]) {
    if (v + w !== "aa") alphaPairs.push(v + w);
  }
  for (const c of unique) {
    if (c.length !== 1) continue;
    const cp = c.charCodeAt(0);
    if (!/^\p{L}$/u.test(c)) continue;
    const isAscii = cp < 128;
    const inBlock = block !== undefined && cp >= block[0] && cp <= block[1];
    const isLatin = !inBlock && (cp < 0x250 || (cp >= 0x1EA0 && cp <= 0x1EF9));
    if (!isLatin && !inBlock) continue;
    // Compare only against same-script anchors so script reordering doesn't look like letter tailoring.
    const checkAnchors = isLatin ? latinAnchors : nativeAnchors;
    let sameInRoot = true;
    for (const a of checkAnchors) {
      if (Math.sign(rootBase.compare(c, a)) !== Math.sign(locBase.compare(c, a))) { sameInRoot = false; break; }
    }
    if (sameInRoot) continue;
    // Skip precomposed chars whose NFD base letter is already in tailored (wait: only skip if they match their base at base strength).
    if (isLatin && c.normalize("NFD").length > 1) {
      const base = c.normalize("NFD")[0];
      if (locBase.compare(c, base) === 0) continue;
    }
    // Phonebook / traditional German/Swedish umlaut expansions (e.g. a < ae < ä < af).
    if ((locale.includes("phonebk") || locale.includes("sv-u-co-trad")) && c.charCodeAt(0) < 0x250) {
      const nfd = c.normalize("NFD");
      if (nfd.length === 2 && nfd[1] === "\u0308" && "aou".includes(nfd[0])) {
        exp[c] = nfd[0] + "e";
        continue;
      }
    }
    // Check if it expands to a 2-letter Latin pair equal at base strength.
    let matchedExp = null;
    if (c.charCodeAt(0) < 0x250) {
      for (const pair of alphaPairs) {
        if (locBase.compare(c, pair) === 0) { matchedExp = pair; break; }
      }
    }
    if (matchedExp !== null) {
      if (rootBase.compare(c, matchedExp) !== 0) exp[c] = matchedExp;
      continue;
    }
    // Check if it maps directly equal to an anchor in this locale (ignoring ASCII).
    if (!isAscii) {
      const eqAnchor = checkAnchors.find((a) => a !== c && locBase.compare(c, a) === 0);
      if (eqAnchor !== undefined) {
        tailored.push([c, eqAnchor, 0]);
        continue;
      }
    }
    tailored.push([c, null, 1]);
  }
  // Assign exact placement of tailored chars relative to untailored same-script anchors.
  const tailoredSet = new Set(tailored.map(([c]) => c));
  const refAnchors = uniqueAnchors.filter((a) => !tailoredSet.has(a));
  refAnchors.sort(locBase.compare);
  const placed = [];
  for (const [c, eqAnchor, kind] of tailored) {
    if (kind === 0) { placed.push([c, eqAnchor, 0]); continue; }
    const isLatin = c.charCodeAt(0) < 0x250 || (c.charCodeAt(0) >= 0x1EA0 && c.charCodeAt(0) <= 0x1EF9);
    const pool = (isLatin ? latinAnchors : nativeAnchors).filter((a) => !tailoredSet.has(a)).sort(locBase.compare);
    let anchor = "";
    for (const a of pool) {
      if (locBase.compare(a, c) < 0) anchor = a;
      else break;
    }
    placed.push([c, anchor, 1]);
  }
  // Sort tailored chars sharing an anchor by locBase order and assign consecutive ranks 1, 2, ...
  const byAnchor = new Map();
  for (const item of placed) {
    if (item[2] === 0) continue;
    const list = byAnchor.get(item[1]) ?? [];
    list.push(item[0]);
    byAnchor.set(item[1], list);
  }
  const primary = [];
  for (const item of placed) if (item[2] === 0) primary.push([item[0], item[1], 0]);
  for (const [anchor, list] of byAnchor) {
    list.sort(locBase.compare);
    let rank = 1;
    for (let i = 0; i < list.length; i++) {
      if (i > 0 && locBase.compare(list[i - 1], list[i]) !== 0) rank++;
      primary.push([list[i], anchor, rank]);
    }
  }
  // Check contractions, ranking those that share an anchor in locBase order.
  const contr = [];
  const contrByAnchor = new Map();
  const candContr = [...new Set([...(CONTR_CANDS[locale] ?? []), ...(CONTR_CANDS[lang] ?? [])])];
  for (const seq of candContr) {
    const split = [...seq].join("\u200B");
    if (locBase.compare(seq, split) === 0) continue;
    const eq = unique.find((a) => a.length === 1 && locBase.compare(seq, a) === 0);
    if (eq !== undefined) { contr.push([seq, eq, 0]); continue; }
    const pool = latinAnchors.filter((a) => !tailoredSet.has(a)).sort(locBase.compare);
    let anchor = "";
    for (const a of pool) {
      if (locBase.compare(a, seq) < 0) anchor = a;
      else break;
    }
    const list = contrByAnchor.get(anchor) ?? [];
    list.push(seq);
    contrByAnchor.set(anchor, list);
  }
  for (const [anchor, list] of contrByAnchor) {
    list.sort(locBase.compare);
    let rank = 1;
    for (let i = 0; i < list.length; i++) {
      if (i > 0 && locBase.compare(list[i - 1], list[i]) !== 0) rank++;
      contr.push([list[i], anchor, rank]);
    }
  }
  // Check accented secondary diffs vs root for single letters (e.g. fr/es/de if any).
  void locAcc;
  const out = {};
  if (reorder) out.reorder = reorder;
  if (back) out.back = true;
  if (ignorePunctuation) out.ignorePunct = true;
  if (caseFirst) out.caseFirst = caseFirst;
  if (collation) out.co = collation;
  if (primary.length > 0) out.p = primary;
  if (Object.keys(exp).length > 0) out.exp = exp;
  if (contr.length > 0) out.c = contr;
  return Object.keys(out).length === 0 ? null : out;
};

export default {
  async fetch(request) {
    const { what, locale, ...more } = await request.json();
    const answers = {
      numbers: () => numbers(locale), plurals: () => plurals(locale), lists: () => lists(locale), relative: () => relative(locale), dates: () => dates(locale, more.calendar),
      zoneNames: () => zoneNames(locale, more.zones), displayNames: () => displayNames(locale, more.codes),
      localeMeta: () => localeMeta(more.languages, more.regions, more.zones),
      collateRoot, collateIgn, collateExp, collatePinyin,
      collateTailor: () => collateTailor(locale, more.probes),
      known: () => ({ locales: more.locales.filter((tag) => new Intl.NumberFormat(tag).resolvedOptions().locale === tag).map((tag) => [tag, new Intl.DateTimeFormat(tag).resolvedOptions().calendar, new Intl.NumberFormat(tag).resolvedOptions().numberingSystem]), units: Intl.supportedValuesOf("unit"), currencies: Intl.supportedValuesOf("currency"), zones: Intl.supportedValuesOf("timeZone"),
        digits: Object.fromEntries(Intl.supportedValuesOf("currency").map((c) => [c, new Intl.NumberFormat("en", { style: "currency", currency: c }).resolvedOptions().maximumFractionDigits]).filter(([, d]) => d !== 2)) }),
      aliases: () => {
        const changed = (list, tag, part) => Object.fromEntries(list.flatMap((code) => {
          try { const now = Intl.getCanonicalLocales(tag(code))[0]; return now === tag(code) ? [] : [[code, part(now)]]; } catch { return []; }
        }));
        return { language: changed(more.languages, (l) => l, (t) => t), region: changed(more.regions, (r) => `en-${r}`, (t) => t.slice(3)) };
      },
      canonical: () => more.zones.map((timeZone) => { try { return new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone; } catch { return null; } }),
      offsets: () => more.zones.map(([timeZone, times]) => {
        const f = new Intl.DateTimeFormat("en", { timeZone, timeZoneName: "longOffset" });
        return times.map((t) => partOf(f.formatToParts(t), "timeZoneName"));
      }),
    };
    return Response.json(answers[what]());
  },
};
