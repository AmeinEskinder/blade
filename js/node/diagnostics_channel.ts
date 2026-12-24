// `node:diagnostics_channel`, after Node's own: named channels with subscribers, and the tracing
// channels that bracket work. Async context propagation stays out: that is the interpreter's
// module, so the store a handler runs with is always undefined.
import { invalidArgType, validateFunction, validateObject, validateString, AnyFn } from "node:internal/errors";

export type ChannelListener = (message: unknown, name: string | symbol) => void;

const _channels = new Map<string | symbol, Channel>();

export class Channel {
  declare name: string | symbol;
  declare private _subscribers: ChannelListener[];
  constructor(name: string | symbol) {
    if (typeof name !== "string" && typeof name !== "symbol") throw invalidArgType("name", "of type string or symbol", name);
    this.name = name;
    this._subscribers = [];
  }
  subscribe(listener: ChannelListener): void {
    validateFunction(listener, "listener");
    this._subscribers.push(listener);
  }
  unsubscribe(listener: ChannelListener): void {
    validateFunction(listener, "listener");
    const at = this._subscribers.indexOf(listener);
    if (at < 0) return;
    this._subscribers.splice(at, 1);
  }
  get hasSubscribers(): boolean {
    return this._subscribers.length > 0;
  }
  publish(message: unknown): void {
    for (const listener of [...this._subscribers]) listener(message, this.name);
  }
  bindStore(_store: unknown, _transform?: unknown): void {
    /* async context propagation is the interpreter's module */
  }
  unbindStore(_store: unknown, _transform?: unknown): void {
    /* async context propagation is the interpreter's module */
  }
  runStores(_context: unknown, fn: (...args: never[]) => unknown, ...args: never[]): unknown {
    return fn(...args);
  }
}

export const channel = (name: string | symbol): Channel => {
  let found = _channels.get(name);
  if (found === undefined) {
    found = new Channel(name);
    _channels.set(name, found);
  }
  return found;
};

export const hasSubscribers = (name: string | symbol): boolean => channel(name).hasSubscribers;

export const subscribe = (name: string | symbol, listener: ChannelListener): void => {
  channel(name).subscribe(listener);
};

export const unsubscribe = (name: string | symbol, listener: ChannelListener): void => {
  const found = _channels.get(name);
  if (found === undefined) return;
  found.unsubscribe(listener);
};

const _tracingNames = ["start", "end", "asyncStart", "asyncEnd", "error"] as const;

export class TracingChannel {
  declare start: Channel;
  declare end: Channel;
  declare asyncStart: Channel;
  declare asyncEnd: Channel;
  declare error: Channel;
  constructor(name: string | symbol) {
    validateString(name as string, "name");
    const base = String(name);
    this.start = channel("tracing:" + base + ":start");
    this.end = channel("tracing:" + base + ":end");
    this.asyncStart = channel("tracing:" + base + ":asyncStart");
    this.asyncEnd = channel("tracing:" + base + ":asyncEnd");
    this.error = channel("tracing:" + base + ":error");
  }
  get hasSubscribers(): boolean {
    return this.start.hasSubscribers || this.end.hasSubscribers || this.asyncStart.hasSubscribers ||
      this.asyncEnd.hasSubscribers || this.error.hasSubscribers;
  }
  subscribe(handlers: { start?: ChannelListener; end?: ChannelListener; asyncStart?: ChannelListener; asyncEnd?: ChannelListener; error?: ChannelListener }): void {
    validateObject(handlers, "handlers");
    for (const name of _tracingNames) {
      const listener = handlers[name];
      if (listener !== undefined) this[name].subscribe(listener);
    }
  }
  unsubscribe(handlers: { start?: ChannelListener; end?: ChannelListener; asyncStart?: ChannelListener; asyncEnd?: ChannelListener; error?: ChannelListener }): void {
    validateObject(handlers, "handlers");
    for (const name of _tracingNames) {
      const listener = handlers[name];
      if (listener !== undefined) this[name].unsubscribe(listener);
    }
  }
  traceSync<Fn extends (...args: never[]) => unknown>(fn: Fn, context?: Record<string, unknown>, thisArg?: unknown, ...args: never[]): ReturnType<Fn> {
    validateFunction(fn, "fn");
    const store = undefined;
    const data = { ...(typeof context === "object" && context !== null ? context : {}), store };
    this.start.publish(data);
    try {
      const result = fn.call(thisArg, ...args);
      this.end.publish({ ...(typeof context === "object" && context !== null ? context : {}), store, result });
      return result as ReturnType<Fn>;
    } catch (error) {
      this.error.publish({ ...(typeof context === "object" && context !== null ? context : {}), store, error });
      throw error;
    }
  }
  tracePromise<Fn extends (...args: never[]) => Promise<unknown>>(fn: Fn, context?: Record<string, unknown>, thisArg?: unknown, ...args: never[]): ReturnType<Fn> {
    validateFunction(fn, "fn");
    const store = undefined;
    const data = { ...(typeof context === "object" && context !== null ? context : {}), store };
    this.start.publish(data);
    let result: Promise<unknown>;
    try {
      result = fn.call(thisArg, ...args) as Promise<unknown>;
    } catch (error) {
      this.error.publish({ ...(typeof context === "object" && context !== null ? context : {}), store, error });
      throw error;
    }
    return result.then(
      (value) => {
        this.end.publish({ ...(typeof context === "object" && context !== null ? context : {}), store, result: value });
        this.asyncStart.publish({ ...(typeof context === "object" && context !== null ? context : {}), store, result: value });
        this.asyncEnd.publish({ ...(typeof context === "object" && context !== null ? context : {}), store, result: value });
        return value;
      },
      (error) => {
        this.error.publish({ ...(typeof context === "object" && context !== null ? context : {}), store, error });
        throw error;
      },
    ) as ReturnType<Fn>;
  }
  traceCallback<Fn extends (...args: unknown[]) => unknown>(fn: Fn, position = -1, context?: Record<string, unknown>, thisArg?: unknown, ...args: unknown[]): ReturnType<Fn> {
    validateFunction(fn, "fn");
    if (typeof position !== "number") throw invalidArgType("position", "of type number", position);
    const store = undefined;
    const base = typeof context === "object" && context !== null ? context : {};
    this.start.publish({ ...base, store });
    const at = position < 0 ? args.length + position : position;
    const callback = args[at];
    const wrapped = (...cbArgs: unknown[]): unknown => {
      this.end.publish({ ...base, store, result: cbArgs[0] });
      if (typeof callback === "function") return (callback as unknown as AnyFn)(...cbArgs);
      return undefined;
    };
    const callArgs = [...args];
    callArgs[at] = wrapped;
    try {
      return fn.call(thisArg, ...callArgs) as ReturnType<Fn>;
    } catch (error) {
      this.error.publish({ ...base, store, error });
      throw error;
    }
  }
}

const _channelsFor = (name: string | symbol): TracingChannel => new TracingChannel(name);

export const tracingChannel = _channelsFor;

const _namespace = { Channel, channel, hasSubscribers, subscribe, unsubscribe, tracingChannel };
export default _namespace;
