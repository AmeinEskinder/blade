// The methods of `Readable` that work as those of an array do. After Node's own.
import { coded, outOfRange, validateFunction, validateInteger, validateObject, AnyFn } from "node:internal/errors";
import { finishedPromise, validateSignal } from "node:internal/stream_finished";
import { AbortError, NodeStream, nop, Undo } from "node:internal/stream_state";

interface OperatorOptions {
  concurrency?: number;
  highWaterMark?: number;
  signal?: AbortSignal;
}
interface Source extends NodeStream, AsyncIterable<unknown> {}
interface Mapper {
  (value: unknown, options: { signal: AbortSignal }): unknown;
}

const _SKIP = Symbol("skip");
const _END = Symbol("end");

const _check = (options: OperatorOptions | undefined): void => {
  if (options === undefined || options === null) return;
  validateObject(options, "options");
  validateSignal(options.signal, "options.signal");
};
const _stopIfAborted = (signal: AbortSignal | undefined): void => { if (signal?.aborted) throw new AbortError(undefined, { cause: signal.reason }); };

/// Runs `fn` on several values at once, and gives the results in the order of the values.
const _map = function (this: Source, fn: Mapper, options?: OperatorOptions): AsyncGenerator {
  validateFunction(fn, "fn");
  _check(options);
  const concurrency = Math.floor(options?.concurrency ?? 1);
  validateInteger(concurrency, "options.concurrency");
  if (concurrency < 1) throw outOfRange("options.concurrency", ">= 1", concurrency);
  const given = Math.floor(options?.highWaterMark ?? concurrency - 1);
  validateInteger(given, "options.highWaterMark");
  if (given < 0) throw outOfRange("options.highWaterMark", ">= 0", given);
  return _mapped(this, fn, concurrency, given + concurrency, options?.signal);
};
const _mapped = async function* (source: Source, fn: Mapper, concurrency: number, limit: number, outer: AbortSignal | undefined): AsyncGenerator {
  const signal = AbortSignal.any(outer ? [outer] : []);
  const queue: unknown[] = [];
  let onResult: Undo | null = null;
  let onRoom: Undo | null = null;
  let done = false;
  let running = 0;
  const hasResult = (): void => {
    const waiting = onResult;
    onResult = null;
    if (waiting) waiting();
  };
  const hasRoom = (): void => {
    if (!onRoom || done || running >= concurrency || queue.length >= limit) return;
    const waiting = onRoom;
    onRoom = null;
    waiting();
  };
  const settled = (): void => {
    running--;
    hasRoom();
  };
  const failed = (): void => {
    done = true;
    settled();
  };
  const add = (result: unknown): void => {
    const value = Promise.resolve(result);
    running++;
    value.then(settled, failed);
    queue.push(value);
    hasResult();
  };
  const pump = async (): Promise<void> => {
    try {
      for await (const value of source) {
        if (done) return;
        if (signal.aborted) throw new AbortError();
        let result: unknown;
        try {
          result = fn(value, { signal });
          if (result === _SKIP) continue;
        } catch (e) {
          result = Promise.reject(e);
        }
        add(result);
        if (!done && (queue.length >= limit || running >= concurrency)) await new Promise<void>((resolve) => { onRoom = resolve; });
      }
      queue.push(_END);
    } catch (e) {
      add(Promise.reject(e));
    } finally {
      done = true;
      hasResult();
    }
  };
  pump();
  try {
    while (true) {
      while (queue.length > 0) {
        const value = await queue[0];
        if (value === _END) return;
        if (signal.aborted) throw new AbortError();
        if (value !== _SKIP) yield value;
        queue.shift();
        hasRoom();
      }
      await new Promise<void>((resolve) => { onResult = resolve; });
    }
  } finally {
    done = true;
    const waiting = onRoom as Undo | null;
    onRoom = null;
    if (waiting) waiting();
  }
};

const _filter = function (this: Source, fn: Mapper, options?: OperatorOptions): AsyncGenerator {
  validateFunction(fn, "fn");
  return _map.call(this, async (value, o) => (await fn(value, o)) ? value : _SKIP, options);
};
const _count = (given: unknown): number => {
  const n = Number(given);
  if (Number.isNaN(n)) return 0;
  if (n < 0) throw outOfRange("number", ">= 0", n);
  return n;
};
const _dropped = async function* (source: Source, count: number, signal?: AbortSignal): AsyncGenerator {
  let left = count;
  _stopIfAborted(signal);
  for await (const value of source) {
    _stopIfAborted(signal);
    if (left-- <= 0) yield value;
  }
};
const _taken = async function* (source: Source, count: number, signal?: AbortSignal): AsyncGenerator {
  let left = count;
  _stopIfAborted(signal);
  for await (const value of source) {
    _stopIfAborted(signal);
    if (left-- > 0) yield value;
    if (left <= 0) return;
  }
};
const _flattened = async function* (values: AsyncGenerator): AsyncGenerator {
  for await (const value of values) yield* value as AsyncIterable<unknown>;
};

/// These give another stream.
export const streamOperators: Record<string, AnyFn> = {
  map: _map as AnyFn,
  filter: _filter as AnyFn,
  flatMap(this: Source, fn: Mapper, options?: OperatorOptions): AsyncGenerator { return _flattened(_map.call(this, fn, options)); },
  drop(this: Source, number: unknown, options?: OperatorOptions): AsyncGenerator {
    _check(options);
    return _dropped(this, _count(number), options?.signal);
  },
  take(this: Source, number: unknown, options?: OperatorOptions): AsyncGenerator {
    _check(options);
    return _taken(this, _count(number), options?.signal);
  },
} as unknown as Record<string, AnyFn>;

const _some = async function (this: Source, fn: Mapper, options?: OperatorOptions): Promise<boolean> {
  for await (const _ of _filter.call(this, fn, options)) return true;
  return false;
};

/// And these a promise.
export const promiseOperators: Record<string, AnyFn> = {
  some: _some as AnyFn,
  async every(this: Source, fn: Mapper, options?: OperatorOptions): Promise<boolean> {
    validateFunction(fn, "fn");
    return !(await _some.call(this, async (value, o) => !(await fn(value, o)), options));
  },
  async find(this: Source, fn: Mapper, options?: OperatorOptions): Promise<unknown> {
    for await (const value of _filter.call(this, fn, options)) return value;
    return undefined;
  },
  async forEach(this: Source, fn: Mapper, options?: OperatorOptions): Promise<void> {
    validateFunction(fn, "fn");
    for await (const _ of _map.call(this, async (value, o) => { await fn(value, o); return _SKIP; }, options)) { /* Nothing comes out. */ }
  },
  async toArray(this: Source, options?: OperatorOptions): Promise<unknown[]> {
    _check(options);
    const all: unknown[] = [];
    for await (const value of this) {
      _stopIfAborted(options?.signal);
      all.push(value);
    }
    return all;
  },
  async reduce(this: Source, reducer: AnyFn, ...rest: unknown[]): Promise<unknown> {
    validateFunction(reducer, "reducer");
    const options = rest[1] as OperatorOptions | undefined;
    _check(options);
    const outer = options?.signal;
    if (outer?.aborted) {
      const error = new AbortError(undefined, { cause: outer.reason });
      this.once("error", nop);
      await finishedPromise(this.destroy(error)).catch(nop);
      throw error;
    }
    const inner = new AbortController();
    outer?.addEventListener("abort", () => inner.abort(), { once: true });
    let has = rest.length > 0;
    let result = rest[0];
    try {
      for await (const value of this) {
        if (outer?.aborted) throw new AbortError();
        result = has ? await reducer(result, value, { signal: inner.signal }) : value;
        has = true;
      }
    } finally {
      inner.abort();
    }
    if (!has) throw coded("ERR_MISSING_ARGS", "Reduce of an empty stream requires an initial value", TypeError);
    return result;
  },
} as unknown as Record<string, AnyFn>;
