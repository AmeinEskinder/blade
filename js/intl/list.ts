/// `Intl.ListFormat`.
import { joined, kept, option, type Part, published, resolveLocale, states, strictOptions } from "node:internal/intl/locale";

const _TYPES = ["conjunction", "disjunction", "unit"] as const;
const _STYLES = ["long", "short", "narrow"] as const;

type ListType = typeof _TYPES[number];
type ListStyle = typeof _STYLES[number];
/// `[before, between, after]` for 2 items, and `[before, start, middle, end, after]` for 3 or more.
type ListPatterns = [string[], string[]];

interface ListState {
  name: string;
  type: ListType;
  style: ListStyle;
  patterns: ListPatterns;
}
const _own = states<ListState>("ListFormat");

// workerd/ICU Spanish conjunction and disjunction rules:
// - `y` -> `e` before /i/ sound (`i`, or `hi` not followed by `a` or `e`, case-insensitive; accented `í` stays `y`).
// - `o` -> `u` before /o/ sound (`o`, `ho`, `8`, or `11` followed by whitespace or end; accented `ó` stays `o`).
const _ES_E = /^(?:i|hi(?![ae]))/i;
const _ES_U = /^(?:o|ho|8|11(?:\s|$))/i;
// Hebrew conjunction prefix attaches without hyphen before Hebrew letters/marks.
const _HE_LETTER = /^[\u0590-\u05FF]/;

const _separator = (state: ListState, raw: string, next: string): string => {
  const { name } = state;
  if (name === "es" || name.startsWith("es-")) {
    if (raw.includes(" y ") && _ES_E.test(next)) return raw.replace(" y ", " e ");
    if (raw.includes(" o ") && _ES_U.test(next)) return raw.replace(" o ", " u ");
  } else if (name === "he" || name.startsWith("he-")) {
    if (raw.endsWith(" ו-") && _HE_LETTER.test(next)) return raw.slice(0, -1);
  }
  return raw;
};

const _stringList = (list: unknown): string[] => {
  if (list === undefined) return [];
  if (list === null) throw new TypeError("Cannot convert undefined or null to object");
  const out: string[] = [];
  const iterator = (list as { [Symbol.iterator]?: () => Iterator<unknown> })[Symbol.iterator];
  if (typeof iterator !== "function") throw new TypeError("Value is not iterable");
  const it = iterator.call(list);
  for (;;) {
    const step = it.next();
    if (step.done) break;
    if (typeof step.value !== "string") throw new TypeError(`Iterable yielded ${String(step.value)} which is not a string`);
    out.push(step.value);
  }
  return out;
};

const _partsOf = (state: ListState, items: string[]): Part[] => {
  const count = items.length;
  if (count === 0) return [];
  if (count === 1) return [{ type: "element", value: items[0] }];
  const out: Part[] = [];
  if (count === 2) {
    const [before, between, after] = state.patterns[0];
    if (before !== "") out.push({ type: "literal", value: before });
    out.push({ type: "element", value: items[0] });
    const sep = _separator(state, between, items[1]);
    if (sep !== "") out.push({ type: "literal", value: sep });
    out.push({ type: "element", value: items[1] });
    if (after !== "") out.push({ type: "literal", value: after });
    return out;
  }
  const [before, start, middle, end, after] = state.patterns[1];
  if (before !== "") out.push({ type: "literal", value: before });
  for (let i = 0; i < count; i++) {
    out.push({ type: "element", value: items[i] });
    if (i === count - 1) break;
    const raw = i === 0 ? start : i === count - 2 ? end : middle;
    const sep = _separator(state, raw, items[i + 1]);
    if (sep !== "") out.push({ type: "literal", value: sep });
  }
  if (after !== "") out.push({ type: "literal", value: after });
  return out;
};

class _ListFormat {
  constructor(locales?: Intl.LocalesArgument, options?: Intl.ListFormatOptions) {
    if (new.target === undefined) throw new TypeError("Constructor Intl.ListFormat requires 'new'");
    const own = strictOptions(options);
    const { name } = resolveLocale(locales, []);
    option(own, "localeMatcher", ["lookup", "best fit"]);
    const type = option(own, "type", _TYPES, "conjunction");
    const style = option(own, "style", _STYLES, "long");
    const all = kept<ListPatterns[]>(name, `list/${type}`);
    _own.set(this, { name, type, style, patterns: all[_STYLES.indexOf(style)] });
  }
  format(list?: Iterable<string>): string {
    return joined(_partsOf(_own.of(this), _stringList(list)));
  }
  formatToParts(list?: Iterable<string>): { type: "element" | "literal"; value: string }[] {
    return _partsOf(_own.of(this), _stringList(list)) as { type: "element" | "literal"; value: string }[];
  }
  resolvedOptions(): Intl.ResolvedListFormatOptions {
    const { name, type, style } = _own.of(this);
    return { locale: name, type, style };
  }
}
export const ListFormat = published(_ListFormat, "ListFormat");
