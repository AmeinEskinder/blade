// `Intl` and the methods that use it. What a program uses of it is loaded when it does: see js/intl/.

const _INTL: Record<string, string> = {
  getCanonicalLocales: "tags", supportedValuesOf: "tags", DateTimeFormat: "date", NumberFormat: "number", Collator: "collator", PluralRules: "plural",
  RelativeTimeFormat: "relative", ListFormat: "list", Locale: "tags", DisplayNames: "names", Segmenter: "segmenter", DurationFormat: "duration",
};
interface IntlNumber { NumberFormat: typeof Intl.NumberFormat }
interface DateText { format(at: number): string }
interface IntlDate { dateFormat(locales: Intl.LocalesArgument, options: Intl.DateTimeFormatOptions | undefined, required: string, defaults: string): DateText }
interface IntlCollator { Collator: typeof Intl.Collator; compareStrings(a: string, b: string): number }
interface IntlLocale { canonicalLocales(locales: unknown): string[] }

const _defineIntl = (require: ModuleRequire): void => {
  const load = (module: string): unknown => require(`node:internal/intl/${module}`);
  const intl = {};
  for (const [name, module] of Object.entries(_INTL)) {
    const define = (value: unknown): void => { Object.defineProperty(intl, name, { value, writable: true, enumerable: false, configurable: true }); };
    Object.defineProperty(intl, name, {
      get(): unknown { const value = (load(module) as Record<string, unknown>)[name]; define(value); return value; },
      set: define, enumerable: false, configurable: true,
    });
  }
  Object.defineProperty(intl, Symbol.toStringTag, { value: "Intl", configurable: true });
  _defineGlobals({ Intl: intl });

  // Without arguments these are called often, so the formats for it are kept.
  let numbers: Intl.NumberFormat | undefined;
  const dates: Record<string, DateText> = {};
  const numberText = (n: number | bigint, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions): string => {
    const { NumberFormat } = load("number") as IntlNumber;
    return (locales === undefined && options === undefined ? numbers ??= new NumberFormat() : new NumberFormat(locales, options)).format(n);
  };
  const dateText = (at: number, required: string, defaults: string, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions): string => {
    if (Number.isNaN(at)) return "Invalid Date";
    const { dateFormat } = load("date") as IntlDate;
    return (locales === undefined && options === undefined ? dates[defaults] ??= dateFormat(undefined, undefined, required, defaults) : dateFormat(locales, options, required, defaults)).format(at);
  };
  /// Whether the letter i has a dot of its own in both cases.
  const isTurkish = (locales: unknown): boolean => locales !== undefined && /^(tr|az)\b/.test((load("locale") as IntlLocale).canonicalLocales(locales)[0] ?? "");
  const text = (value: unknown, method: string): string => {
    if (value === undefined || value === null) throw new TypeError(`String.prototype.${method} called on null or undefined`);
    return String(value);
  };

  const number = Number.prototype.valueOf, bigint = BigInt.prototype.valueOf, time = Date.prototype.getTime;
  const methods: [object, Record<string, unknown>][] = [
    [Number.prototype, { toLocaleString(this: number, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) { return numberText(number.call(this), locales, options); } }],
    [BigInt.prototype, { toLocaleString(this: bigint, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) { return numberText(bigint.call(this), locales, options); } }],
    [Date.prototype, {
      toLocaleString(this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) { return dateText(time.call(this), "any", "all", locales, options); },
      toLocaleDateString(this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) { return dateText(time.call(this), "date", "date", locales, options); },
      toLocaleTimeString(this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) { return dateText(time.call(this), "time", "time", locales, options); },
    }],
    [String.prototype, {
      localeCompare(this: string, that: string, locales?: Intl.LocalesArgument, options?: Intl.CollatorOptions) {
        const own = text(this, "localeCompare"), other = String(that), { Collator, compareStrings } = load("collator") as IntlCollator;
        return locales === undefined && options === undefined ? compareStrings(own, other) : new Collator(locales, options).compare(own, other);
      },
      toLocaleUpperCase(this: string, locales?: Intl.LocalesArgument) {
        const own = text(this, "toLocaleUpperCase");
        return (isTurkish(locales) ? own.replace(/i/g, "İ") : own).toUpperCase();
      },
      toLocaleLowerCase(this: string, locales?: Intl.LocalesArgument) {
        const own = text(this, "toLocaleLowerCase");
        return (isTurkish(locales) ? own.replace(/İ|I\u0307/g, "i").replace(/I/g, "ı") : own).toLowerCase();
      },
    }],
  ];
  for (const [prototype, own] of methods) for (const [name, value] of Object.entries(own)) {
    (prototype as Record<string, unknown>)[name] = value; // The engine's own cannot be defined anew.
    Object.defineProperty(prototype, name, { enumerable: false });
    Object.defineProperty(value as object, "length", { value: name === "localeCompare" ? 1 : 0, configurable: true });
  }
};
