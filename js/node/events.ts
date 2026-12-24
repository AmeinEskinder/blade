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

interface Listener {
  (...args: unknown[]): unknown;
  /// What was given to `once`, on the function that stands for it.
  listener?: Listener;
}
type Listeners = Map<string | symbol, Listener[]>;

const _isThenable = (value: unknown): boolean =>
  value !== null && (typeof value === "object" || typeof value === "function") &&
  typeof (value as Promise<unknown>).then === "function";

// An object may use the methods without the constructor having run for it.
const _held = (emitter: EventEmitter): Listeners => {
  if (emitter._listeners === undefined) _begin(emitter);
  return emitter._listeners;
};

const _begin = (emitter: EventEmitter, options?: { captureRejections?: boolean }): void => {
  emitter._listeners = new Map();
  emitter._maxListeners = undefined;
  emitter._captureRejections = options?.captureRejections === true ||
    (emitter.constructor as typeof EventEmitter)?.captureRejections === true;
};

const _add = (emitter: EventEmitter, event: string | symbol, listener: Listener, prepend: boolean): EventEmitter => {
  validateFunction(listener, "listener");
  const held = _held(emitter);
  // Before the listener is there, so that one for "newListener" can go in front of it.
  if (held.has("newListener")) emitter.emit("newListener", event, listener.listener ?? listener);
  const list = held.get(event);
  if (list === undefined) {
    held.set(event, [listener]);
    return emitter;
  }
  if (prepend) list.unshift(listener); else list.push(listener);
  const max = emitter.getMaxListeners();
  const warned = list as Listener[] & { warned?: boolean };
  if (max > 0 && list.length > max && !warned.warned) {
    warned.warned = true;
    console.error("(node) MaxListenersExceededWarning: Possible EventEmitter memory leak detected. " + list.length + " " + String(event) + " listeners added.");
  }
  return emitter;
};

const _once = (emitter: EventEmitter, event: string | symbol, listener: Listener): Listener => {
  validateFunction(listener, "listener");
  let fired = false;
  const wrapped: Listener = function (this: unknown, ...args: unknown[]): unknown {
    if (fired) return undefined;
    emitter.removeListener(event, wrapped);
    fired = true;
    return listener.apply(emitter, args);
  };
  wrapped.listener = listener;
  return wrapped;
};

/// A promise that a listener gave was rejected.
const _captured = (emitter: EventEmitter, error: unknown, event: string | symbol, args: unknown[]): void => {
  const handler = (emitter as unknown as Record<symbol, unknown>)[captureRejectionSymbol];
  if (typeof handler === "function") {
    handler.call(emitter, error, event, ...args);
    return;
  }
  // Without another round of the same.
  const before = emitter._captureRejections;
  emitter._captureRejections = false;
  try { emitter.emit("error", error); } finally { emitter._captureRejections = before; }
};

class _EventEmitter {
  declare _listeners: Listeners;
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

  // Neither of a pair of names calls the other: a class may replace both with one function that calls either.
  addListener(eventName: string | symbol, listener: Listener): this { return _add(this, eventName, listener, false) as this; }
  on(eventName: string | symbol, listener: Listener): this { return _add(this, eventName, listener, false) as this; }
  prependListener(eventName: string | symbol, listener: Listener): this { return _add(this, eventName, listener, true) as this; }
  once(eventName: string | symbol, listener: Listener): this { return this.on(eventName, _once(this, eventName, listener)); }
  prependOnceListener(eventName: string | symbol, listener: Listener): this {
    return this.prependListener(eventName, _once(this, eventName, listener));
  }
  removeListener(eventName: string | symbol, listener: Listener): this { return _remove(this, eventName, listener) as this; }
  off(eventName: string | symbol, listener: Listener): this { return _remove(this, eventName, listener) as this; }

  removeAllListeners(eventName?: string | symbol): this {
    const held = _held(this);
    if (!held.has("removeListener")) {
      if (eventName === undefined) held.clear(); else held.delete(eventName);
    } else if (eventName === undefined) {
      for (const name of [...held.keys()]) if (name !== "removeListener") this.removeAllListeners(name);
      held.clear();
    } else {
      for (const listener of [...(held.get(eventName) ?? [])].reverse()) this.removeListener(eventName, listener);
    }
    return this;
  }

  listeners(eventName: string | symbol): Listener[] {
    return (_held(this).get(eventName) ?? []).map((listener) => listener.listener ?? listener);
  }

  rawListeners(eventName: string | symbol): Listener[] {
    return [...(_held(this).get(eventName) ?? [])];
  }

  emit(eventName: string | symbol, ...args: unknown[]): boolean {
    const held = _held(this);
    const list = held.get(eventName);
    if (eventName === "error") {
      if (held.has(errorMonitor)) this.emit(errorMonitor, ...args);
      if (list === undefined) {
        const error = args[0];
        throw error instanceof Error ? error : _unhandledError(error);
      }
    }
    if (list === undefined) return false;
    // A listener may add and remove others, which changes nothing for this event.
    for (const listener of list.length === 1 ? [list[0]] : [...list]) {
      const result = listener.apply(this, args);
      if (this._captureRejections && _isThenable(result)) {
        const self = this;
        (result as Promise<unknown>).then(undefined, (error: unknown) => {
          queueMicrotask(() => _captured(self, error, eventName, args));
        });
      }
    }
    return true;
  }

  listenerCount(eventName: string | symbol, listener?: Listener): number {
    const list = _held(this).get(eventName);
    if (list === undefined) return 0;
    if (listener === undefined || listener === null) return list.length;
    return list.filter((entry) => entry === listener || entry.listener === listener).length;
  }

  eventNames(): Array<string | symbol> {
    return [..._held(this).keys()];
  }
}

const _remove = (emitter: EventEmitter, event: string | symbol, listener: Listener): EventEmitter => {
  validateFunction(listener, "listener");
  const held = _held(emitter);
  const list = held.get(event);
  if (list === undefined) return emitter;
  const at = list.findLastIndex((entry) => entry === listener || entry.listener === listener);
  if (at < 0) return emitter;
  if (list.length === 1) held.delete(event); else list.splice(at, 1);
  if (held.has("removeListener")) emitter.emit("removeListener", event, listener);
  return emitter;
};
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
