// `node:timers`, after Node's own: handles with `ref`/`unref`/`refresh` for the worker's timers, plus `setImmediate`.
// Times are the worker's frozen clock, like every other timer here. A handle's number is that of its timer.
import { abortError, invalidArgType, VoidFn } from "node:internal/errors";
import { setTimeout as _startOnce, setInterval as _startEvery, clearTimeout as _stop } from "node:internal/timers";

const _asFunction = (run: unknown): VoidFn => {
  if (typeof run !== "function") throw invalidArgType("callback", "of type function", run);
  return run as unknown as VoidFn;
};

const _asDelay = (delay: unknown): number => {
  const ms = delay === undefined ? 0 : Number(delay);
  if (Number.isNaN(ms)) throw invalidArgType("delay", "a number", delay);
  return ms < 0 || ms >= 2 ** 31 ? 0 : Math.floor(ms);
};

export class Timeout {
  declare private _id: number;
  declare private _refed: boolean;
  declare private _begin: () => number;
  constructor(begin: () => number) {
    this._begin = begin;
    this._id = begin();
    this._refed = true;
  }
  ref(): this { this._refed = true; return this; }
  unref(): this { this._refed = false; return this; }
  hasRef(): boolean { return this._refed; }
  refresh(): this {
    _stop(this._id);
    this._id = this._begin();
    return this;
  }
  close(): this {
    _stop(this._id);
    return this;
  }
  [Symbol.toPrimitive](): number { return this._id; }
  [Symbol.dispose](): void { _stop(this._id); }
}

class Immediate {
  declare private _id: number;
  declare private _refed: boolean;
  constructor(run: VoidFn, args: unknown[]) {
    this._id = _startOnce(run, 0, ...args);
    this._refed = true;
  }
  ref(): this { this._refed = true; return this; }
  unref(): this { this._refed = false; return this; }
  hasRef(): boolean { return this._refed; }
  close(): void { _stop(this._id); }
  [Symbol.toPrimitive](): number { return this._id; }
  [Symbol.dispose](): void { _stop(this._id); }
}

export const setTimeout = (run: unknown, delay?: unknown, ...args: unknown[]): Timeout => {
  const [f, ms] = [_asFunction(run), _asDelay(delay)];
  return new Timeout(() => _startOnce(f, ms, ...args));
};
export const clearTimeout = (id: unknown): void => {
  if (id instanceof Timeout) id.close();
  else if (typeof id === "number" || typeof id === "string") _stop(Number(id));
};
export const setInterval = (run: unknown, delay?: unknown, ...args: unknown[]): Timeout => {
  const [f, ms] = [_asFunction(run), _asDelay(delay)];
  return new Timeout(() => _startEvery(f, ms, ...args));
};
export const clearInterval = (id: unknown): void => clearTimeout(id);
export const setImmediate = (run: unknown, ...args: unknown[]): Immediate =>
  new Immediate(_asFunction(run), args);
export const clearImmediate = (id: unknown): void => {
  if (id instanceof Immediate) id.close();
};

export const enroll = (): never => {
  throw new Error("Not implemented. Please use setTimeout() instead.");
};
export const unenroll = (_item: unknown): void => {
  /* every timer here fires on its own; there is nothing to unenroll */
};
export const active = (item: unknown): undefined => {
  void item;
  return undefined;
};

/// The promise timers live here, not in `node:timers/promises`: that module re-exports them,
/// and importing it back would be a module cycle.
export interface TimerOptions {
  signal?: AbortSignal;
  ref?: boolean;
}

const _promiseTimeout = (delay = 1, value?: unknown, options?: TimerOptions): Promise<unknown> => {
  const ms = delay === undefined ? 1 : Number(delay);
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  const signal = options?.signal;
  if (signal !== undefined && signal.aborted) {
    reject(abortError(signal.reason));
    return promise;
  }
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", onAbort);
    resolve(value);
  }, ms);
  const onAbort = (): void => {
    timer.close();
    reject(abortError(signal?.reason));
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  return promise;
};

const _promiseImmediate = (value?: unknown, options?: TimerOptions): Promise<unknown> => {
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  const signal = options?.signal;
  if (signal !== undefined && signal.aborted) {
    reject(abortError(signal.reason));
    return promise;
  }
  setImmediate(() => {
    signal?.removeEventListener("abort", onAbort);
    resolve(value);
  });
  const onAbort = (): void => {
    reject(abortError(signal?.reason));
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  return promise;
};

const _promiseInterval = (delay = 1, value?: unknown, options?: TimerOptions): AsyncIterableIterator<unknown> => {
  const ms = delay === undefined ? 1 : Number(delay);
  const signal = options?.signal;
  const queue: Array<{ error?: unknown; value?: unknown }> = [];
  let waiting: Array<() => void> = [];
  let done = false;
  const wake = (): void => { const rest = waiting; waiting = []; for (const fn of rest) fn(); };
  const timer = setInterval(() => {
    if (done) return;
    queue.push({ value });
    wake();
  }, ms);
  const finish = (error?: unknown): void => {
    if (done) return;
    done = true;
    timer.close();
    signal?.removeEventListener("abort", onAbort);
    if (error !== undefined) queue.push({ error });
    wake();
  };
  const onAbort = (): void => finish(abortError(signal?.reason));
  if (signal !== undefined) {
    if (signal.aborted) finish(abortError(signal.reason));
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  const iterator: AsyncIterableIterator<unknown> = {
    next: (): Promise<IteratorResult<unknown>> => {
      const { promise, resolve, reject } = Promise.withResolvers<IteratorResult<unknown>>();
      const step = (): void => {
        const item = queue.shift();
        if (item !== undefined) {
          if (item.error !== undefined) reject(item.error);
          else resolve({ done: false, value: item.value });
          return;
        }
        if (done) { resolve({ done: true, value: undefined }); return; }
        waiting.push(step);
      };
      step();
      return promise;
    },
    return: (): Promise<IteratorResult<unknown>> => {
      finish();
      return Promise.resolve({ done: true, value: undefined });
    },
    throw: (error?: unknown): Promise<IteratorResult<unknown>> => {
      finish(error ?? new Error("Iteration thrown"));
      return Promise.reject(error);
    },
    [Symbol.asyncIterator](): AsyncIterableIterator<unknown> { return iterator; },
  };
  return iterator;
};

export const promises = {
  setTimeout: _promiseTimeout,
  setImmediate: _promiseImmediate,
  setInterval: _promiseInterval,
  scheduler: {},
};

const _namespace = {
  setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, clearImmediate,
  enroll, unenroll, active, Timeout, promises,
};

export default _namespace;
