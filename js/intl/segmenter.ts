/// `Intl.Segmenter`. pkg/intl/segment.blood says where to cut.
import { option, published, resolveLocale, states, strictOptions } from "node:internal/intl/locale";

const _GRANULARITIES = ["grapheme", "word", "sentence"] as const;
type Granularity = typeof _GRANULARITIES[number];

interface SegmenterState {
  name: string;
  granularity: Granularity;
}
interface SegmentsState {
  input: string;
  granularity: Granularity;
  /// UTF-16 end offsets of each segment.
  ends: number[];
  /// Present for word granularity: 1 when word-like, 0 otherwise.
  words: number[] | null;
}

const _own = states<SegmenterState>("Segmenter");
const _segmentsMap = new WeakMap<object, SegmentsState>();

const _cuts = (input: string, granularity: Granularity): { ends: number[]; words: number[] | null } => {
  const cuts = __blade_intl("=cut", granularity, input) as number[] | { e: string };
  if (!Array.isArray(cuts)) throw new RangeError(cuts.e);
  if (granularity !== "word") return { ends: cuts, words: null };
  return { ends: cuts.filter((_, i) => i % 2 === 0), words: cuts.filter((_, i) => i % 2 === 1) };
};

const _segmentAt = (state: SegmentsState, pos: number): Intl.SegmentData => {
  const start = pos === 0 ? 0 : state.ends[pos - 1];
  const end = state.ends[pos];
  const seg: Intl.SegmentData = {
    segment: state.input.slice(start, end),
    index: start,
    input: state.input,
  };
  if (state.words !== null) seg.isWordLike = state.words[pos] === 1;
  return seg;
};

const _segmentsState = (self: object): SegmentsState => {
  const state = _segmentsMap.get(self);
  if (state === undefined) throw new TypeError("Method Intl.Segments called on incompatible receiver");
  return state;
};

class _Segments {
  constructor(input: string, granularity: Granularity) {
    const { ends, words } = _cuts(input, granularity);
    _segmentsMap.set(this, { input, granularity, ends, words });
  }
  containing(codeUnitIndex?: number): Intl.SegmentData | undefined {
    const state = _segmentsState(this);
    const n = Number(codeUnitIndex ?? 0);
    const index = Number.isNaN(n) ? 0 : Math.trunc(n);
    if (index < 0 || index >= state.input.length) return undefined;
    // Binary search for the first segment whose end offset is strictly greater than index.
    const { ends } = state;
    let lo = 0;
    let hi = ends.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ends[mid] <= index) lo = mid + 1;
      else hi = mid;
    }
    return _segmentAt(state, lo);
  }
  [Symbol.iterator](): IterableIterator<Intl.SegmentData> {
    const state = _segmentsState(this);
    let pos = 0;
    const iter: IterableIterator<Intl.SegmentData> = {
      next(): IteratorResult<Intl.SegmentData> {
        if (pos >= state.ends.length) return { value: undefined, done: true };
        return { value: _segmentAt(state, pos++), done: false };
      },
      [Symbol.iterator](): IterableIterator<Intl.SegmentData> { return iter; },
    };
    return iter;
  }
}
Object.defineProperty(_Segments.prototype, Symbol.toStringTag, { value: "Segmenter String Iterator", configurable: false });

class _Segmenter {
  constructor(locales?: Intl.LocalesArgument, options?: Intl.SegmenterOptions) {
    if (new.target === undefined) throw new TypeError("Constructor Intl.Segmenter requires 'new'");
    const own = strictOptions(options);
    const { name } = resolveLocale(locales, []);
    option(own, "localeMatcher", ["lookup", "best fit"]);
    const granularity = option(own, "granularity", _GRANULARITIES, "grapheme");
    _own.set(this, { name, granularity });
  }
  segment(input?: string): Intl.Segments {
    const { granularity } = _own.of(this);
    return new _Segments(String(input ?? ""), granularity) as unknown as Intl.Segments;
  }
  resolvedOptions(): Intl.ResolvedSegmenterOptions {
    const { name, granularity } = _own.of(this);
    return { locale: name, granularity };
  }
}
export const Segmenter = published(_Segmenter, "Segmenter");
