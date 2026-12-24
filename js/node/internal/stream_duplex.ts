// Streams with both sides, those whose one side makes the other, and what else can stand for one. After
// Node's own.
import { coded, invalidArgType, notImplemented, AnyFn } from "node:internal/errors";
import { finished } from "node:internal/stream_finished";
import {
  defineAccessors, defineMethods, fromIterable, makeReadableState, Readable, ReadableConstructor, readableConstructed, ReadableOptions, startStream, takeMethods,
} from "node:internal/stream_readable";
import {
  AbortError, destroyer, Done, highWaterMarkOf, invalidReturn, isDuplexNode, isIterable, isNodeStream, isReadable, isReadableNode, isReadableStream, isWritable,
  isWritableNode, isWritableStream, nextTick, NodeStream, ReadableState,
  WritableState,
} from "node:internal/stream_state";
import { webDuplex, webReadable, webWritable } from "node:internal/stream_web";
import { makeWritableState, Writable, writableConstructed, WritableOptions } from "node:internal/stream_writable";

export interface DuplexOptions extends ReadableOptions, WritableOptions {
  allowHalfOpen?: boolean;
  readable?: boolean;
  writable?: boolean;
}
export interface Duplex extends Readable, Writable {
  _readableState: ReadableState;
  _writableState: WritableState;
  allowHalfOpen: boolean;
}
export interface DuplexConstructor {
  new (options?: DuplexOptions): Duplex;
  (options?: DuplexOptions): Duplex;
  prototype: Duplex;
}

export const Duplex = function (this: Duplex, options?: DuplexOptions): Duplex | undefined {
  if (!(this instanceof Duplex)) return new Duplex(options);
  const self = this;
  this._readableState = makeReadableState(options, true);
  this._writableState = makeWritableState(this, options, true);
  this.allowHalfOpen = options?.allowHalfOpen !== false;
  if (options?.readable === false) Object.assign(this._readableState, { readable: false, ended: true, endEmitted: true });
  if (options?.writable === false) Object.assign(this._writableState, { writable: false, ending: true, ended: true, finished: true });
  takeMethods(this, options, ["read", "write", "writev", "destroy", "final", "construct"]);
  startStream(this, options, () => {
    readableConstructed(self);
    writableConstructed(self);
  });
  return undefined;
} as unknown as DuplexConstructor;
Object.setPrototypeOf(Duplex.prototype, Readable.prototype);
Object.setPrototypeOf(Duplex, Readable);

for (const key of Reflect.ownKeys(Writable.prototype)) {
  // What both sides have is that of `Readable`, but `destroy` has to end what waits to be written.
  if (key === "constructor" || key === "writableAborted" || (key !== "destroy" && key in Readable.prototype)) continue;
  Object.defineProperty(Duplex.prototype, key, Object.getOwnPropertyDescriptor(Writable.prototype, key) as PropertyDescriptor);
}
defineAccessors(Duplex.prototype, {
  get destroyed(): boolean {
    const s = this as unknown as Duplex;
    return !!s._readableState?.destroyed && !!s._writableState?.destroyed;
  },
  set destroyed(value: boolean) {
    const s = this as unknown as Duplex;
    if (!s._readableState || !s._writableState) return;
    s._readableState.destroyed = value;
    s._writableState.destroyed = value;
  },
});

// ---------------------------------------------------------------------------
// Transform
// ---------------------------------------------------------------------------

export interface TransformOptions extends DuplexOptions {
  transform?: unknown;
  flush?: unknown;
}
export interface Transform extends Duplex {
  _transform(chunk: unknown, encoding: string, callback: Done): void;
  _flush?(callback: Done): void;
  /// Held back while the other side is full.
  [_heldCallback]: Done | null;
}
export interface TransformConstructor {
  new (options?: TransformOptions): Transform;
  (options?: TransformOptions): Transform;
  prototype: Transform;
}
const _heldCallback: unique symbol = Symbol("heldCallback");

export const Transform = function (this: Transform, given?: TransformOptions): Transform | undefined {
  if (!(this instanceof Transform)) return new Transform(given);
  let options = given;
  // Without a buffer on the way out, one chunk has to fit on the way in.
  if (given && highWaterMarkOf(false, given, "readableHighWaterMark", true) === 0) {
    options = { ...given, highWaterMark: undefined, readableHighWaterMark: 0, writableHighWaterMark: given.writableHighWaterMark || 0 };
  }
  (Duplex as unknown as AnyFn).call(this, options);
  this._readableState.sync = false;
  this[_heldCallback] = null;
  takeMethods(this, options, ["transform", "flush"]);
  this.on("prefinish", _onPrefinish as AnyFn);
  return undefined;
} as unknown as TransformConstructor;
Object.setPrototypeOf(Transform.prototype, Duplex.prototype);
Object.setPrototypeOf(Transform, Duplex);

const _finalOfTransform = function (this: Transform, callback?: Done): void {
  const self = this;
  if (typeof this._flush !== "function" || this.destroyed) {
    this.push(null);
    if (callback) callback();
    return;
  }
  this._flush((error, data) => {
    if (error) {
      if (callback) callback(error);
      else self.destroy(error);
      return;
    }
    if (data !== null && data !== undefined) self.push(data);
    self.push(null);
    if (callback) callback();
  });
};
// A `_final` of the user's comes on top.
const _onPrefinish = function (this: Transform): void { if (this._final !== _finalOfTransform) _finalOfTransform.call(this); };

defineMethods(Transform.prototype, {
  _final: _finalOfTransform,
  _transform(): void { throw notImplemented("_transform()"); },
  _write(this: Transform, chunk: unknown, encoding: string, callback: Done): void {
    const self = this;
    const r = this._readableState;
    const w = this._writableState;
    const { length } = r;
    this._transform(chunk, encoding, (error, value) => {
      if (error) return callback(error);
      if (value !== null && value !== undefined) self.push(value);
      if (r.ended) nextTick(callback as AnyFn);
      else if (w.ended || length === r.length || r.length < r.highWaterMark) callback();
      else self[_heldCallback] = callback;
    });
  },
  _read(this: Transform): void {
    const callback = this[_heldCallback];
    if (!callback) return;
    this[_heldCallback] = null;
    callback();
  },
});

export const PassThrough = function (this: Transform, options?: TransformOptions): Transform | undefined {
  if (!(this instanceof PassThrough)) return new PassThrough(options);
  (Transform as unknown as AnyFn).call(this, options);
  return undefined;
} as unknown as TransformConstructor;
Object.setPrototypeOf(PassThrough.prototype, Transform.prototype);
Object.setPrototypeOf(PassThrough, Transform);
defineMethods(PassThrough.prototype, {
  _transform(chunk: unknown, _encoding: string, callback: Done): void { callback(null, chunk); },
});

// ---------------------------------------------------------------------------
// Two streams that are the ends of one
// ---------------------------------------------------------------------------

export const duplexPair = (options?: DuplexOptions): [Duplex, Duplex] => {
  const make = (other: () => Side): Side => {
    const side: Side = {
      held: null,
      stream: new Duplex({
        ...options,
        read(): void {
          const callback = side.held;
          side.held = null;
          if (callback) callback();
        },
        write(chunk: Uint8Array, _encoding: string, callback: Done): void {
          if (chunk.length === 0) return nextTick(callback as AnyFn);
          other().held = callback;
          other().stream.push(chunk);
        },
        final(callback: Done): void {
          other().stream.on("end", callback as AnyFn);
          other().stream.push(null);
        },
        destroy(error: Error | null, callback: Done): void {
          const { stream } = other();
          if (!stream.destroyed) nextTick(() => {
            if (stream.destroyed) return;
            if (error) stream.destroy();
            else stream.push(null);
          });
          callback(error);
        },
      }),
    };
    return side;
  };
  const a: Side = make(() => b);
  const b: Side = make(() => a);
  return [a.stream, b.stream];
};
interface Side {
  stream: Duplex;
  held: Done | null;
}

// ---------------------------------------------------------------------------
// Anything as a stream with both sides
// ---------------------------------------------------------------------------

/// Calls what `held` has under `name`, once.
const _release = (held: Record<string, Done | null>, name: string, ...args: unknown[]): boolean => {
  const callback = held[name] as AnyFn | null;
  held[name] = null;
  if (!callback) return false;
  callback(...args);
  return true;
};

/// One stream of the `readable` side of one and the `writable` side of another.
export const joinStreams = (from: NodeStream | undefined, to: NodeStream | undefined): Duplex => {
  const r = from && typeof from.read !== "function" ? Readable.wrap(from) : from;
  let readable = !!isReadable(r);
  let writable = !!isWritable(to);
  const held: Record<string, Done | null> = { drain: null, finish: null, readable: null, close: null };
  const options: DuplexOptions = {
    readableObjectMode: !!r?.readableObjectMode, writableObjectMode: !!to?.writableObjectMode, readable, writable,
    destroy(given: Error | null, callback: Done): void {
      const isOpen = readable || writable;
      const error = given ?? (isOpen ? new AbortError() : null);
      held.readable = held.drain = held.finish = null;
      if (!isOpen) return callback(error);
      held.close = callback;
      destroyer(to, error);
      destroyer(r, error);
    },
  };
  const joined = new Duplex(options);
  const onOver = (error: unknown): void => {
    if (held.close !== null) {
      if (!readable && !writable) _release(held, "close", error);
      else if (error) _release(held, "close", error);
    } else if (error) {
      joined.destroy(error);
    }
  };
  if (writable) {
    const w = to as NodeStream;
    finished(w, (error) => {
      writable = false;
      if (error) destroyer(r, error);
      onOver(error);
    });
    joined._write = (chunk, encoding, callback): void => { if (w.write(chunk, encoding)) callback(); else held.drain = callback; };
    joined._final = (callback): void => {
      w.end();
      held.finish = callback;
    };
    w.on("drain", () => { _release(held, "drain"); });
    w.on("finish", () => { _release(held, "finish"); });
  }
  if (readable) {
    const s = r as NodeStream;
    finished(s, (error) => {
      readable = false;
      if (error) destroyer(to, error);
      onOver(error);
    });
    s.on("readable", () => { _release(held, "readable"); });
    s.on("end", () => { joined.push(null); });
    joined._read = (): void => {
      while (true) {
        const chunk = s.read();
        if (chunk === null) {
          held.readable = joined._read as unknown as Done;
          return;
        }
        if (!joined.push(chunk)) return;
      }
    };
  }
  return joined;
};

interface Step {
  chunk?: unknown;
  done: boolean;
  callback: Done;
}
/// Runs `fn`, which takes the chunks as an iterable and gives others, as the two sides of a stream.
const _fromFunction = (fn: AnyFn, name: string): Duplex => {
  let waiting = Promise.withResolvers<Step>();
  const abort = new AbortController();
  const { signal } = abort;
  const chunks = async function* (): AsyncGenerator {
    while (true) {
      const { chunk, done, callback } = await waiting.promise;
      waiting = Promise.withResolvers<Step>();
      nextTick(callback as AnyFn);
      if (done) return;
      if (signal.aborted) throw new AbortError(undefined, { cause: signal.reason });
      yield chunk;
    }
  };
  const value = fn(chunks(), { signal });
  const methods = {
    write(chunk: unknown, _encoding: string, callback: Done): void { waiting.resolve({ chunk, done: false, callback }); },
    final(callback: Done): void { waiting.resolve({ done: true, callback }); },
    destroy(error: Error | null, callback: Done): void {
      abort.abort(error);
      waiting.resolve({ done: true, callback: (): void => {} });
      callback(error);
    },
  };
  if (isDuplexNode(value)) return value as Duplex;
  if (isIterable(value)) return fromIterable(Duplex as unknown as ReadableConstructor, value, { objectMode: true, ...methods }) as Duplex;
  if (typeof (value as Promise<unknown> | null)?.then !== "function") throw invalidReturn("Iterable, AsyncIterable or AsyncFunction", name);
  let isFinal = false;
  const over = (value as Promise<unknown>).then((result) => {
    if (result !== null && result !== undefined) throw invalidReturn("nully", "body");
    if (!isFinal) destroyer(stream);
  });
  over.catch((error: unknown) => destroyer(stream, error));
  const stream = new Duplex({
    objectMode: true, readable: false, ...methods,
    final(callback: Done): void {
      isFinal = true;
      methods.final(() => { over.then(() => nextTick(callback as AnyFn, null), (error: unknown) => nextTick(callback as AnyFn, error)); });
    },
  });
  return stream;
};

/// `Duplex.from`.
export const duplexFrom = (body: unknown, name = "body"): Duplex => {
  if (isDuplexNode(body)) return body as Duplex;
  if (isReadableNode(body)) return joinStreams(body, undefined);
  if (isWritableNode(body)) return joinStreams(undefined, body);
  if (isNodeStream(body)) return joinStreams(undefined, undefined);
  if (isReadableStream(body)) return joinStreams(webReadable(body), undefined);
  if (isWritableStream(body)) return joinStreams(undefined, webWritable(body));
  if (typeof body === "function") return _fromFunction(body as AnyFn, name);
  if (body instanceof Blob) return duplexFrom(body.arrayBuffer());
  if (isIterable(body)) return fromIterable(Duplex as unknown as ReadableConstructor, body, { objectMode: true, writable: false }) as Duplex;
  const pair = body as { readable?: unknown; writable?: unknown } | null | undefined;
  if (isReadableStream(pair?.readable) && isWritableStream(pair?.writable)) return webDuplex(pair as { readable: ReadableStream; writable: WritableStream });
  if (typeof pair?.writable === "object" || typeof pair?.readable === "object") {
    const from = pair.readable ? isReadableNode(pair.readable) ? pair.readable : duplexFrom(pair.readable) : undefined;
    const to = pair.writable ? isWritableNode(pair.writable) ? pair.writable : duplexFrom(pair.writable) : undefined;
    return joinStreams(from, to);
  }
  if (typeof (body as Promise<unknown> | null)?.then === "function") {
    const stream = new Duplex({ objectMode: true, writable: false, read(): void {} });
    (body as Promise<unknown>).then((value) => {
      if (value !== null && value !== undefined) stream.push(value);
      stream.push(null);
    }, (error: unknown) => destroyer(stream, error));
    return stream;
  }
  throw invalidArgType(name, "of type function or an instance of Blob, ReadableStream, WritableStream, Stream, Iterable, AsyncIterable, or Promise or { readable, writable } pair", body);
};
export const notReadable = (at: number, what: string): Error =>
  coded("ERR_INVALID_ARG_VALUE", "The argument 'streams[" + at + "]' must be " + what, TypeError);
