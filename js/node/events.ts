// `node:events`, after Node's own: the emitter with `once`/`on` helpers, error monitoring and
// the default listener cap. Async context propagation stays out: that is the interpreter's module.
import { callable } from "node:internal/callable";
import { abortError, invalidArgType, outOfRange, validateFunction } from "node:internal/errors";
import { inspect } from "node:util";

/// An `error` event with no listener and a value that is not an error, like Node's.
const _unhandledError = (value: unknown): Error => {
  const e = new Error("Unhandled error. (" + inspect(value) + ")") as Error & { code?: string };
  e.code = "ERR_UNHANDLED_ERROR";
  return e;
};

export const errorMonitor = Symbol("events.errorMonitor");
export const captureRejectionSymbol = Symbol("nodejs.rejection");
export const defaultMaxListeners = 10;

type Listener = (...args: unknown[]) => unknown;

const _isThenable = (value: unknown): boolean =>
  value !== null && (typeof value === "object" || typeof value === "function") &&
  typeof (value as Promise<unknown>).catch === "function";
interface Entry {
  fn: Listener;
  once: boolean;
}

// An object may use the methods without the constructor having run for it.
const _held = (emitter: EventEmitter): Map<string | symbol, Entry[]> => {
  if (emitter._listeners === undefined) _begin(emitter);
  return emitter._listeners;
};

const _entriesOf = (emitter: EventEmitter, event: string | symbol): Entry[] => {
  let list = _held(emitter).get(event);
  if (list === undefined) {
    list = [];
    _held(emitter).set(event, list);
  }
  return list;
};

const _begin = (emitter: EventEmitter, options?: { captureRejections?: boolean }): void => {
  emitter._listeners = new Map();
  emitter._maxListeners = undefined;
  emitter._captureRejections = options?.captureRejections === true ||
    (emitter.constructor as typeof EventEmitter).captureRejections === true;
};

class _EventEmitter {
  declare _listeners: Map<string | symbol, Entry[]>;
  declare _maxListeners: number | undefined;
  declare _captureRejections: boolean;
  constructor(options?: { captureRejections?: boolean }) {
    _begin(this, options);
  }

  static captureRejections = false;
  static defaultMaxListeners = 10;
  static usingDomains = false;
  /// Legacy initializer, kept for the shape of the default export.
  static init(target?: EventEmitter): void {
    _begin(target ?? (this as unknown as EventEmitter));
  }

  setMaxListeners(n: number): this {
    if (typeof n !== "number" || n < 0 || Number.isNaN(n)) throw outOfRange("n", "a non-negative number", n);
    this._maxListeners = n;
    return this;
  }

  getMaxListeners(): number {
    return this._maxListeners ?? (this.constructor as typeof EventEmitter).defaultMaxListeners ?? defaultMaxListeners;
  }

  _remember(event: string | symbol, fn: Listener, once: boolean, prepend: boolean): void {
    const list = _entriesOf(this, event);
    const entry: Entry = { fn, once };
    if (prepend) list.unshift(entry); else list.push(entry);
    const max = this.getMaxListeners();
    if (max > 0 && list.length > max && !(entry as Entry & { warned?: boolean }).warned) {
      (entry as Entry & { warned?: boolean }).warned = true;
      console.error("(node) MaxListenersExceededWarning: Possible EventEmitter memory leak detected. " + list.length + " " + String(event) + " listeners added.");
    }
    if (event !== "newListener") this.emit("newListener", event, fn);
  }

  addListener(eventName: string | symbol, listener: Listener): this {
    validateFunction(listener, "listener");
    this._remember(eventName, listener, false, false);
    return this;
  }

  on(eventName: string | symbol, listener: Listener): this {
    return this.addListener(eventName, listener);
  }

  prependListener(eventName: string | symbol, listener: Listener): this {
    validateFunction(listener, "listener");
    this._remember(eventName, listener, false, true);
    return this;
  }

  once(eventName: string | symbol, listener: Listener): this {
    validateFunction(listener, "listener");
    this._remember(eventName, listener, true, false);
    return this;
  }

  prependOnceListener(eventName: string | symbol, listener: Listener): this {
    validateFunction(listener, "listener");
    this._remember(eventName, listener, true, true);
    return this;
  }

  removeListener(eventName: string | symbol, listener: Listener): this {
    validateFunction(listener, "listener");
    const list = _held(this).get(eventName);
    if (list !== undefined) {
      const at = list.findIndex((entry) => entry.fn === listener);
      if (at >= 0) {
        list.splice(at, 1);
        if (list.length === 0) _held(this).delete(eventName);
        this.emit("removeListener", eventName, listener);
      }
    }
    return this;
  }

  off(eventName: string | symbol, listener: Listener): this {
    return this.removeListener(eventName, listener);
  }

  removeAllListeners(eventName?: string | symbol): this {
    if (eventName === undefined) {
      const names = [..._held(this).keys()];
      for (const name of names) this.removeAllListeners(name);
      return this;
    }
    const list = _held(this).get(eventName);
    if (list !== undefined) {
      const fns = list.map((entry) => entry.fn);
      _held(this).delete(eventName);
      for (const fn of fns) this.emit("removeListener", eventName, fn);
    }
    return this;
  }

  listeners(eventName: string | symbol): Listener[] {
    return [...(_held(this).get(eventName) ?? [])].map((entry) => entry.fn);
  }

  rawListeners(eventName: string | symbol): Listener[] {
    const self = this;
    return [...(_held(this).get(eventName) ?? [])].map((entry) => {
      if (!entry.once) return entry.fn;
      const once = (...args: unknown[]): unknown => {
        self.removeListener(eventName, once);
        return entry.fn(...args);
      };
      return Object.assign(once, { listener: entry.fn });
    });
  }

  private _captureError(error: unknown, eventName: string | symbol, args: unknown[]): void {
    this.emit(captureRejectionSymbol, error, eventName, ...args);
    const direct = (this as unknown as Record<symbol, unknown>)[captureRejectionSymbol];
    if (typeof direct === "function") (direct as Listener)(error, eventName, ...args);
  }

  emit(eventName: string | symbol, ...args: unknown[]): boolean {
    const self = this;
    const list = _held(this).get(eventName);
    if (eventName === "error") {
      const error = args[0];
      if (list === undefined || list.length === 0) {
        const monitors = _held(this).get(errorMonitor);
        if (monitors !== undefined) for (const entry of [...monitors]) entry.fn.apply(this, args);
        if (error instanceof Error) throw error;
        throw _unhandledError(error);
      }
    }
    if (list === undefined || list.length === 0) return false;
    for (const entry of [...list]) {
      if (entry.once) this.removeListener(eventName, entry.fn);
      try {
        const result = entry.fn.apply(this, args) as unknown;
        if (eventName !== captureRejectionSymbol && this._captureRejections && _isThenable(result)) {
          (result as Promise<unknown>).catch((error: unknown) => self._captureError(error, eventName, args));
        }
      } catch (error) {
        if (eventName !== captureRejectionSymbol && this._captureRejections) {
          self._captureError(error, eventName, args);
          continue;
        }
        throw error;
      }
    }
    const monitors = _held(this).get(errorMonitor);
    if (eventName !== errorMonitor && monitors !== undefined) {
      for (const entry of [...monitors]) entry.fn.apply(this, args);
    }
    return true;
  }

  listenerCount(eventName: string | symbol, listener?: Listener): number {
    const list = _held(this).get(eventName) ?? [];
    if (listener === undefined) return list.length;
    return list.filter((entry) => entry.fn === listener).length;
  }

  eventNames(): Array<string | symbol> {
    return [..._held(this).keys()].filter((name) => (_held(this).get(name) ?? []).length > 0);
  }
}
export type EventEmitter = _EventEmitter;
export const EventEmitter = callable(_EventEmitter, "EventEmitter", (self, args) => _begin(self as EventEmitter, args[0] as undefined));

export const captureRejections = false;
export const usingDomains = false;

const _asEmitter = (emitter: unknown): EventEmitter => {
  if (!(emitter instanceof EventEmitter)) throw invalidArgType("emitter", "an instance of EventEmitter", emitter);
  return emitter;
};

export const getMaxListeners = (emitter: unknown): number => _asEmitter(emitter).getMaxListeners();
export const setMaxListeners = (n: unknown, ..._emitters: unknown[]): void => {
  if (typeof n !== "number" || n < 0 || Number.isNaN(n)) throw outOfRange("n", "a non-negative number", n);
  for (const _emitter of _emitters) _asEmitter(_emitter).setMaxListeners(n);
};
export const listenerCount = (emitter: unknown, eventName: string | symbol): number =>
  _asEmitter(emitter).listenerCount(eventName);
export const getEventListeners = (emitter: unknown, eventName: string | symbol): Listener[] =>
  _asEmitter(emitter).listeners(eventName);

export const addAbortListener = (signal: unknown, listener: unknown): { [Symbol.dispose]: () => void } => {
  if (signal === null || typeof signal !== "object" || typeof (signal as AbortSignal).addEventListener !== "function") {
    throw invalidArgType("signal", "an instance of AbortSignal", signal);
  }
  validateFunction(listener, "listener");
  const onAbort = (): void => {
    (signal as AbortSignal).removeEventListener("abort", onAbort);
    (listener as Listener)();
  };
  (signal as AbortSignal).addEventListener("abort", onAbort, { once: true });
  if ((signal as AbortSignal).aborted) onAbort();
  return { [Symbol.dispose]: () => (signal as AbortSignal).removeEventListener("abort", onAbort) };
};

export const once = (emitter: unknown, eventName: string | symbol, options?: { signal?: AbortSignal }): Promise<unknown[]> => {
  const target = _asEmitter(emitter);
  const { promise, resolve, reject } = Promise.withResolvers<unknown[]>();
  const signal = options?.signal;
  if (signal !== undefined && signal.aborted) {
    reject(abortError(signal.reason));
    return promise;
  }
  const cleanup = (): void => {
    target.removeListener(eventName, onEvent);
    target.removeListener("error", onError);
    signal?.removeEventListener("abort", onAbort);
  };
  const onEvent = (...args: unknown[]): void => { cleanup(); resolve(args); };
  const onError = (error: unknown): void => { cleanup(); reject(error); };
  const onAbort = (): void => { cleanup(); reject(abortError(signal?.reason)); };
  target.once(eventName, onEvent);
  if (eventName !== "error") target.once("error", onError);
  signal?.addEventListener("abort", onAbort, { once: true });
  return promise;
};

export const on = (emitter: unknown, eventName: string | symbol, options?: { signal?: AbortSignal }): AsyncIterableIterator<unknown[]> => {
  const target = _asEmitter(emitter);
  const signal = options?.signal;
  const queue: Array<{ done: boolean; value?: unknown[] }> = [];
  let waiting: Array<() => void> = [];
  let finished = false;
  const wake = (): void => { const rest = waiting; waiting = []; for (const fn of rest) fn(); };
  const push = (...emitArgs: unknown[]): void => { queue.push({ done: false, value: emitArgs }); wake(); };
  const finish = (error?: unknown): void => {
    if (finished) return;
    finished = true;
    target.removeListener(eventName, push);
    target.removeListener("error", fail);
    signal?.removeEventListener("abort", abort);
    if (error !== undefined) queue.push({ done: true, value: error as unknown[] });
    else queue.push({ done: true });
    wake();
  };
  const fail = (error: unknown): void => finish(error);
  const abort = (): void => finish(signal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
  target.on(eventName, push);
  target.on("error", fail);
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const iterator: AsyncIterableIterator<unknown[]> = {
    next: (): Promise<IteratorResult<unknown[]>> => {
      const { promise, resolve, reject } = Promise.withResolvers<IteratorResult<unknown[]>>();
      const step = (): void => {
        const item = queue.shift();
        if (item === undefined) { waiting.push(step); return; }
        if (item.done) {
          if (item.value !== undefined) reject(item.value);
          else resolve({ done: true, value: undefined });
          return;
        }
        resolve({ done: false, value: item.value as unknown[] });
      };
      step();
      return promise;
    },
    return: (): Promise<IteratorResult<unknown[]>> => {
      finish();
      return Promise.resolve({ done: true, value: undefined });
    },
    throw: (error?: unknown): Promise<IteratorResult<unknown[]>> => {
      finish(error ?? new Error("Iteration thrown"));
      return Promise.reject(error);
    },
    [Symbol.asyncIterator](): AsyncIterableIterator<unknown[]> { return iterator; },
  };
  Object.defineProperty(iterator, Symbol.asyncDispose, {
    value: (): Promise<void> => {
      finish();
      return Promise.resolve();
    },
  });
  return iterator;
};

export class EventEmitterAsyncResource extends EventEmitter {
  declare triggerAsyncId: number;
  declare asyncId: undefined;
  constructor(_options?: unknown) {
    super();
    this.triggerAsyncId = 0;
    this.asyncId = undefined;
  }
  emitDestroy(): this {
    this.emit("destroy");
    return this;
  }
}

Object.assign(EventEmitter, {
  EventEmitter, EventEmitterAsyncResource, addAbortListener, captureRejectionSymbol, captureRejections,
  defaultMaxListeners, errorMonitor, getEventListeners, getMaxListeners, listenerCount, on, once,
  setMaxListeners, usingDomains,
});

export default EventEmitter;
