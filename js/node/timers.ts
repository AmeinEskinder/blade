// `node:timers`, after Node's own: handles with `ref`/`unref`/`refresh` on the worker's own
// timers, plus `setImmediate`. Times are the worker's frozen clock, like every other timer here.
// Handles arm the program's timers through `scheduler`; closing one drops its run, while the
// worker's own timer fires into nothing.
import { abortError, invalidArgType, VoidFn } from "node:internal/errors";

const _asFunction = (run: unknown): VoidFn => {
  if (typeof run !== "function") throw invalidArgType("callback", "of type function", run);
  return run as unknown as VoidFn;
};

const _asDelay = (delay: unknown): number => {
  const ms = delay === undefined ? 0 : Number(delay);
  if (Number.isNaN(ms)) throw invalidArgType("delay", "a number", delay);
  return ms < 0 || ms >= 2 ** 31 ? 0 : Math.floor(ms);
};

let _lastId = 0;

export class Timeout {
  declare private _id: number;
  declare private _delay: number;
  declare private _run: VoidFn;
  declare private _args: unknown[];
  declare private _repeat: boolean;
  declare private _closed: boolean;
  declare private _refed: boolean;
  constructor(run: VoidFn, delay: number, args: unknown[], repeat: boolean) {
    this._id = ++_lastId;
    this._run = run;
    this._delay = delay;
    this._args = args;
    this._repeat = repeat;
    this._closed = false;
    this._refed = true;
    this._arm();
  }
  private _arm(): void {
    const self = this;
    const tick = (): void => {
      if (self._closed) return;
      if (self._repeat) self._arm();
      self._run(...self._args);
    };
    scheduler.wait(this._delay).then(tick);
  }
  ref(): this { this._refed = true; return this; }
  unref(): this { this._refed = false; return this; }
  hasRef(): boolean { return this._refed; }
  refresh(): this {
    this._closed = false;
    this._arm();
    return this;
  }
  close(): this {
    this._closed = true;
    return this;
  }
  [Symbol.toPrimitive](): number { return this._id; }
}

let _lastImmediate = 0;

class Immediate {
  declare private _id: number;
  declare private _closed: boolean;
  declare private _refed: boolean;
  constructor(run: VoidFn, args: unknown[]) {
    this._id = ++_lastImmediate;
    this._closed = false;
    this._refed = true;
    const self = this;
    scheduler.wait(0).then(() => {
      if (!self._closed) run(...args);
    });
  }
  ref(): this { this._refed = true; return this; }
  unref(): this { this._refed = false; return this; }
  hasRef(): boolean { return this._refed; }
  close(): void {
    this._closed = true;
  }
  [Symbol.toPrimitive](): number { return this._id; }
}

export const setTimeout = (run: unknown, delay?: unknown, ...args: unknown[]): Timeout =>
  new Timeout(_asFunction(run), _asDelay(delay), args, false);
export const clearTimeout = (id: unknown): void => {
  if (id instanceof Timeout) id.close();
};
export const setInterval = (run: unknown, delay?: unknown, ...args: unknown[]): Timeout =>
  new Timeout(_asFunction(run), _asDelay(delay), args, true);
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
