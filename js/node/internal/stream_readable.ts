// The side of a stream that data comes out of. After Node's own.
import { Buffer } from "node:buffer";
import { captureRejectionSymbol, EventEmitter } from "node:events";
import { coded, invalidArgType, notImplemented, outOfRange, unknownEncoding, validateObject, AnyFn } from "node:internal/errors";
import { addAbortSignal, finished, FinishedOptions } from "node:internal/stream_finished";
import {
  AbortError, bothErrors, construct, destroy, destroyer, Done, errorOrDestroy, highWaterMarkOf, isIterable, nextTick, NodeStream, nop, nullValues,
  ReadableState, StreamOptions, undestroy,
} from "node:internal/stream_state";
import { StringDecoder } from "node:string_decoder";

export interface ReadableOptions extends StreamOptions {
  readableHighWaterMark?: number;
  readableObjectMode?: boolean;
  encoding?: string;
  read?: unknown;
}
interface IteratorOptions {
  destroyOnReturn?: boolean;
}

// ---------------------------------------------------------------------------
// The stream that Node had first
// ---------------------------------------------------------------------------

export interface LegacyConstructor {
  new (options?: unknown): NodeStream;
  (options?: unknown): void;
  prototype: NodeStream;
}

/// `Stream` itself, whose `pipe` does not know when to stop but for `pause`.
export const Stream = function (this: NodeStream, options?: unknown): void {
  (EventEmitter as unknown as AnyFn).call(this, options);
} as unknown as LegacyConstructor;
Object.setPrototypeOf(Stream.prototype, EventEmitter.prototype);
Object.setPrototypeOf(Stream, EventEmitter);

const _define = (target: object, methods: object): void => {
  for (const key of Reflect.ownKeys(methods)) {
    const { value } = Object.getOwnPropertyDescriptor(methods, key) as PropertyDescriptor;
    Object.defineProperty(target, key, { value, writable: true, configurable: true, enumerable: true });
  }
};
/// Accessors that are not listed with the methods, as in Node.
export const defineAccessors = (target: object, accessors: object): void => {
  for (const [key, found] of Object.entries(Object.getOwnPropertyDescriptors(accessors))) {
    Object.defineProperty(target, key, { get: found.get, set: found.set, configurable: true, enumerable: false });
  }
};
export const defineMethods = _define;

_define(Stream.prototype, {
  pipe(this: NodeStream, to: NodeStream, options?: { end?: boolean }): NodeStream {
    const source = this;
    let ended = false;
    const onData = (chunk: unknown): void => { if (to.writable && to.write(chunk) === false && typeof source.pause === "function") source.pause(); };
    const onDrain = (): void => { if (source.readable && typeof source.resume === "function") source.resume(); };
    const onEnd = (): void => {
      if (ended) return;
      ended = true;
      to.end();
    };
    const onClose = (): void => {
      if (ended) return;
      ended = true;
      if (typeof to.destroy === "function") to.destroy();
    };
    const onError = function (this: NodeStream, error: unknown): void {
      cleanup();
      if (this.listenerCount("error") === 0) this.emit("error", error);
    };
    const cleanup = (): void => {
      source.removeListener("data", onData);
      to.removeListener("drain", onDrain);
      source.removeListener("end", onEnd);
      source.removeListener("close", onClose);
      source.removeListener("error", onError as AnyFn);
      to.removeListener("error", onError as AnyFn);
      source.removeListener("end", cleanup);
      source.removeListener("close", cleanup);
      to.removeListener("close", cleanup);
    };
    source.on("data", onData);
    to.on("drain", onDrain);
    if (!options || options.end !== false) {
      source.on("end", onEnd);
      source.on("close", onClose);
    }
    source.prependListener("error", onError as AnyFn);
    to.prependListener("error", onError as AnyFn);
    source.on("end", cleanup);
    source.on("close", cleanup);
    to.on("close", cleanup);
    to.emit("pipe", source);
    return to;
  },
});

// ---------------------------------------------------------------------------
// Readable
// ---------------------------------------------------------------------------

/// What a stream of this file has beside what every stream has.
export interface Readable extends NodeStream {
  _readableState: ReadableState;
  _read(size: number): void;
}
export interface ReadableConstructor {
  new (options?: ReadableOptions): Readable;
  (options?: ReadableOptions): Readable;
  prototype: Readable;
  from(iterable: unknown, options?: ReadableOptions): Readable;
  wrap(source: NodeStream, options?: ReadableOptions): Readable;
}

export const makeReadableState = (options: ReadableOptions | undefined, isDuplex: boolean): ReadableState => {
  const objectMode = !!(options?.objectMode || (isDuplex && options?.readableObjectMode));
  const encoding = options?.defaultEncoding ?? "utf8";
  if (!Buffer.isEncoding(encoding)) throw unknownEncoding(encoding);
  return {
    objectMode, highWaterMark: highWaterMarkOf(objectMode, options, "readableHighWaterMark", isDuplex),
    buffer: [], bufferIndex: 0, length: 0, pipes: [], flowing: null, paused: null,
    ended: false, endScheduled: false, endEmitted: false, reading: false, constructed: true, sync: true,
    needReadable: false, emittedReadable: false, endPending: false, readableListening: false, dataListening: false, resumeScheduled: false,
    readingMore: false, dataEmitted: false, awaitDrainWriters: new Set(), defaultEncoding: encoding,
    decoder: options?.encoding ? new StringDecoder(options.encoding) : null, encoding: options?.encoding ?? null,
    emitClose: options?.emitClose !== false, autoDestroy: options?.autoDestroy !== false,
    destroyed: false, closed: false, closeEmitted: false, errored: null, errorEmitted: false,
  };
};

/// Sets the methods that `options` has functions for.
export const takeMethods = (stream: NodeStream, options: object | undefined, names: string[]): void => {
  if (!options) return;
  const from = options as Record<string, unknown>;
  for (const name of names) if (typeof from[name] === "function") (stream as unknown as Record<string, unknown>)["_" + name] = from[name];
};
/// The last steps of every constructor.
export const startStream = (stream: NodeStream, options: StreamOptions | undefined, onConstructed: AnyFn): void => {
  (Stream as unknown as AnyFn).call(stream, options);
  if (options?.signal) addAbortSignal(options.signal, stream);
  if (typeof stream._construct === "function") construct(stream, onConstructed);
};
export const readableConstructed = (stream: Readable): void => { if (stream._readableState.needReadable) _maybeReadMore(stream); };

export const Readable = function (this: Readable, options?: ReadableOptions): Readable | undefined {
  if (!(this instanceof Readable)) return new Readable(options);
  const self = this;
  this._readableState = makeReadableState(options, false);
  takeMethods(this, options, ["read", "destroy", "construct"]);
  startStream(this, options, () => readableConstructed(self));
  return undefined;
} as unknown as ReadableConstructor;
Object.setPrototypeOf(Readable.prototype, Stream.prototype);
Object.setPrototypeOf(Readable, Stream);

const _canPushMore = (state: ReadableState): boolean => !state.ended && (state.length < state.highWaterMark || state.length === 0);

/// `chunk` as bytes, or `null` after it has failed the stream because it is neither text nor bytes.
const _asBuffer = (stream: Readable, chunk: unknown): Buffer | null => {
  if (chunk instanceof Buffer) return chunk;
  if (ArrayBuffer.isView(chunk)) return Buffer.from(chunk.buffer as ArrayBuffer, chunk.byteOffset, chunk.byteLength);
  errorOrDestroy(stream, invalidArgType("chunk", "of type string or an instance of Buffer, TypedArray, or DataView", chunk));
  return null;
};

const _push = (stream: Readable, given: unknown, encoding: string | undefined): boolean => {
  const state = stream._readableState;
  let chunk = given;
  let isDecoded = false;
  if (chunk === null) {
    state.reading = false;
    _onEnd(stream);
    return false;
  }
  if (!state.objectMode) {
    if (typeof chunk === "string") {
      const name = encoding || state.defaultEncoding;
      if (state.encoding === name) isDecoded = true;
      else chunk = Buffer.from(chunk, name);
    } else if (chunk !== undefined) {
      chunk = _asBuffer(stream, chunk);
      if (chunk === null) return false;
    }
    if (!chunk || (chunk as Buffer).length === 0) {
      state.reading = false;
      _maybeReadMore(stream);
      return _canPushMore(state);
    }
  } else {
    isDecoded = !!encoding;
  }
  if (state.ended) {
    errorOrDestroy(stream, coded("ERR_STREAM_PUSH_AFTER_EOF", "stream.push() after EOF"));
    return false;
  }
  if (state.destroyed || state.errored) return false;
  state.reading = false;
  if (state.decoder !== null && !isDecoded) {
    chunk = state.decoder.write(chunk);
    if (!state.objectMode && (chunk as string).length === 0) {
      _maybeReadMore(stream);
      return _canPushMore(state);
    }
  }
  _addChunk(stream, chunk, false);
  return _canPushMore(state);
};

const _unshift = (stream: Readable, given: unknown, encoding: string | undefined): boolean => {
  const state = stream._readableState;
  let chunk = given;
  if (chunk === null) {
    state.reading = false;
    _onEnd(stream);
    return false;
  }
  if (!state.objectMode) {
    if (typeof chunk === "string") {
      const name = encoding || state.defaultEncoding;
      if (state.encoding !== name) {
        const bytes = Buffer.from(chunk, name);
        chunk = state.encoding ? bytes.toString(state.encoding) : bytes;
      }
    } else if (chunk !== undefined) {
      chunk = _asBuffer(stream, chunk);
      if (chunk === null) return false;
    }
    if (!chunk || (chunk as Buffer).length === 0) return _canPushMore(state);
  }
  if (state.endEmitted) errorOrDestroy(stream, coded("ERR_STREAM_UNSHIFT_AFTER_END_EVENT", "stream.unshift() after end event"));
  else if (state.destroyed || state.errored) return false;
  else _addChunk(stream, chunk, true);
  return _canPushMore(state);
};

const _addChunk = (stream: Readable, chunk: unknown, toFront: boolean): void => {
  const state = stream._readableState;
  if (state.flowing && !state.sync && state.length === 0 && stream.listenerCount("data") > 0) {
    // Nobody has to wait for what goes straight through.
    state.awaitDrainWriters.clear();
    state.dataEmitted = true;
    stream.emit("data", chunk);
  } else {
    state.length += state.objectMode ? 1 : (chunk as Buffer).length;
    if (!toFront) state.buffer.push(chunk);
    else if (state.bufferIndex > 0) state.buffer[--state.bufferIndex] = chunk;
    else state.buffer.unshift(chunk);
    if (state.needReadable) _emitReadable(stream);
  }
  _maybeReadMore(stream);
};

const _onEnd = (stream: Readable): void => {
  const state = stream._readableState;
  if (state.ended) return;
  if (state.decoder !== null) {
    const rest = state.decoder.end();
    if (rest) {
      state.buffer.push(rest);
      state.length += state.objectMode ? 1 : rest.length;
    }
  }
  state.ended = true;
  if (state.sync) {
    // Within a `_read`: whoever called it is told after that.
    if (state.flowing || state.needReadable || stream.listenerCount("readable") > 0) _emitReadable(stream);
    else state.endPending = true;
  } else {
    state.needReadable = false;
    state.emittedReadable = true;
    _emitReadableNow(stream);
  }
};

const _emitReadable = (stream: Readable): void => {
  const state = stream._readableState;
  state.needReadable = false;
  if (state.emittedReadable) return;
  state.emittedReadable = true;
  nextTick(_emitReadableNow as AnyFn, stream);
};
const _emitReadableNow = (stream: Readable): void => {
  const state = stream._readableState;
  if (!state.destroyed && !state.errored && (state.length > 0 || state.ended)) {
    stream.emit("readable");
    state.emittedReadable = false;
  }
  if (!state.flowing && !state.ended && state.length <= state.highWaterMark) state.needReadable = true;
  _flow(stream);
};

/// Fills the buffer up to its limit, in a tick of its own.
const _maybeReadMore = (stream: Readable): void => {
  const state = stream._readableState;
  if (state.readingMore || state.reading || !state.constructed) return;
  state.readingMore = true;
  nextTick(() => {
    while (!state.reading && !state.ended && (state.length < state.highWaterMark || (state.flowing && state.length === 0))) {
      const before = state.length;
      stream.read(0);
      if (before === state.length) break;
    }
    state.readingMore = false;
  });
};

const _flow = (stream: Readable): void => {
  const state = stream._readableState;
  while (state.flowing && stream.read() !== null) { /* `read` emits the data. */ }
};

const _MAX_LIMIT = 0x40000000;
/// The next power of two, so that reading a little more each time does not raise the limit each time.
const _raisedLimit = (size: number): number => {
  if (size > _MAX_LIMIT) throw outOfRange("size", "<= 1GiB", size);
  let n = size - 1;
  for (const shift of [1, 2, 4, 8, 16]) n |= n >>> shift;
  return n + 1;
};

const _howMuch = (size: number, state: ReadableState): number => {
  if (size <= 0 || (state.length === 0 && state.ended)) return 0;
  if (state.objectMode) return 1;
  if (Number.isNaN(size)) return state.flowing && state.length > 0 ? (state.buffer[state.bufferIndex] as Buffer).length : state.length;
  if (size <= state.length) return size;
  return state.ended ? state.length : 0;
};

/// Takes `size` bytes, or one object, out of the buffer.
const _fromBuffer = (size: number, state: ReadableState): unknown => {
  if (state.length === 0) return null;
  const { buffer } = state;
  let at = state.bufferIndex;
  let result: unknown;
  if (state.objectMode) {
    result = buffer[at];
    buffer[at++] = null;
  } else {
    let left = !size || size >= state.length ? state.length : size;
    const pieces: Array<Buffer | string> = [];
    while (left > 0) {
      const piece = buffer[at] as Buffer | string;
      if (piece.length <= left) {
        pieces.push(piece);
        left -= piece.length;
        buffer[at++] = null;
      } else {
        pieces.push(typeof piece === "string" ? piece.slice(0, left) : piece.subarray(0, left) as Buffer);
        buffer[at] = typeof piece === "string" ? piece.slice(left) : piece.subarray(left);
        left = 0;
      }
    }
    if (pieces.length === 1) result = pieces[0];
    else result = state.decoder !== null ? pieces.join("") : Buffer.concat(pieces as Buffer[]);
  }
  if (at === buffer.length) {
    buffer.length = 0;
    state.bufferIndex = 0;
  } else if (at > 1024) {
    buffer.splice(0, at);
    state.bufferIndex = 0;
  } else {
    state.bufferIndex = at;
  }
  return result;
};

const _endReadable = (stream: Readable): void => {
  const state = stream._readableState;
  if (state.endEmitted || state.endScheduled) return;
  state.ended = true;
  state.endScheduled = true;
  nextTick(() => {
    state.endScheduled = false;
    if (state.errored || state.closeEmitted || state.endEmitted || state.length > 0) return;
    state.endEmitted = true;
    stream.emit("end");
    if (stream.writable && stream.allowHalfOpen === false) {
      nextTick(() => { if (stream.writable && !stream.writableEnded && !stream.destroyed) stream.end(); });
    } else if (state.autoDestroy) {
      const w = stream._writableState;
      // Both sides have to be over, but one that never was is.
      if (!w || (w.autoDestroy && (w.finished || w.writable === false))) stream.destroy();
    }
  });
};

const _updateReadableListening = (stream: Readable): void => {
  const state = stream._readableState;
  state.readableListening = stream.listenerCount("readable") > 0;
  if (state.resumeScheduled && state.paused === false) state.flowing = true;
  else if (stream.listenerCount("data") > 0) stream.resume();
  else if (!state.readableListening) state.flowing = null;
};

const _removed = (stream: Readable, event: string | symbol | undefined): void => {
  if (event === "readable" || event === undefined) nextTick(_updateReadableListening as AnyFn, stream);
  if (event === "data" || event === undefined) stream._readableState.dataListening = stream.listenerCount("data") > 0;
};

interface Emitter {
  on(event: string | symbol, listener: AnyFn): NodeStream;
  removeListener(event: string | symbol, listener: AnyFn): NodeStream;
  removeAllListeners(event?: string | symbol): NodeStream;
}
const _emitter = EventEmitter.prototype as unknown as Emitter;

_define(Readable.prototype, {
  destroy, _undestroy: undestroy,
  _destroy(error: Error | null, callback: Done): void { callback(error); },
  [captureRejectionSymbol](this: Readable, error: unknown): void { this.destroy(error); },
  push(this: Readable, chunk: unknown, encoding?: string): boolean { return _push(this, chunk, encoding); },
  unshift(this: Readable, chunk: unknown, encoding?: string): boolean { return _unshift(this, chunk, encoding); },
  _read(): void { throw notImplemented("_read()"); },
  isPaused(this: Readable): boolean { return this._readableState.paused === true || this._readableState.flowing === false; },
  setEncoding(this: Readable, encoding: string): Readable {
    const state = this._readableState;
    const decoder = new StringDecoder(encoding);
    state.decoder = decoder;
    state.encoding = decoder.encoding;
    let text = "";
    for (const piece of state.buffer.slice(state.bufferIndex)) text += decoder.write(piece);
    if (state.ended) text += decoder.end();
    state.buffer = text === "" ? [] : [text];
    state.bufferIndex = 0;
    state.length = text.length;
    return this;
  },
  read(this: Readable, given?: unknown): unknown {
    const state = this._readableState;
    const asked = given === undefined ? NaN : Number.isInteger(given) ? given as number : parseInt(given as string, 10);
    if (asked > state.highWaterMark) state.highWaterMark = _raisedLimit(asked);
    if (asked !== 0) {
      state.emittedReadable = false;
      state.endPending = false;
    }
    // `read(0)` asks for the event again when there is enough, and else for more data.
    if (asked === 0 && state.needReadable && ((state.highWaterMark !== 0 ? state.length >= state.highWaterMark : state.length > 0) || state.ended)) {
      if (state.length === 0 && state.ended) _endReadable(this);
      else _emitReadable(this);
      return null;
    }
    let size = _howMuch(asked, state);
    if (size === 0 && state.ended) {
      if (state.length === 0) _endReadable(this);
      return null;
    }
    const wants = state.needReadable || state.length === 0 || state.length - size < state.highWaterMark;
    if (wants && !state.ended && !state.reading && !state.destroyed && !state.errored && state.constructed) {
      state.reading = true;
      state.sync = true;
      if (state.length === 0) state.needReadable = true;
      try {
        this._read(state.highWaterMark);
      } catch (e) {
        errorOrDestroy(this, e);
      }
      state.sync = false;
      // It may have pushed at once.
      if (!state.reading) size = _howMuch(asked, state);
    }
    const result = size > 0 ? _fromBuffer(size, state) : null;
    if (result === null) {
      if (state.length <= state.highWaterMark) state.needReadable = true;
      size = 0;
    } else {
      state.length -= size;
      state.awaitDrainWriters.clear();
    }
    if (state.length === 0) {
      if (!state.ended) state.needReadable = true;
      if (asked !== size && state.ended) _endReadable(this);
    }
    if (result !== null && !state.errorEmitted && !state.closeEmitted) {
      state.dataEmitted = true;
      this.emit("data", result);
    }
    return result;
  },
  pipe(this: Readable, to: NodeStream, options?: { end?: boolean }): NodeStream {
    const source = this;
    const state = this._readableState;
    state.pipes.push(to);
    const onEnd = (): void => { to.end(); };
    const unpipe = (): void => { (source as unknown as { unpipe(from: NodeStream): void }).unpipe(to); };
    const atEnd = !options || options.end !== false ? onEnd : unpipe;
    let onDrain: AnyFn | null = null;
    let isCleanedUp = false;
    const cleanup = (): void => {
      to.removeListener("close", onClose);
      to.removeListener("finish", onFinish);
      if (onDrain) to.removeListener("drain", onDrain);
      to.removeListener("error", onError);
      to.removeListener("unpipe", onUnpipe as AnyFn);
      source.removeListener("end", onEnd);
      source.removeListener("end", unpipe);
      source.removeListener("data", onData);
      isCleanedUp = true;
      // Nobody waits for a stream that is not fed any more.
      if (onDrain && state.awaitDrainWriters.size > 0 && (!to._writableState || to._writableState.needDrain)) onDrain();
    };
    const onUnpipe = (from: unknown, info?: { hasUnpiped: boolean }): void => {
      if (from === source && info && info.hasUnpiped === false) {
        info.hasUnpiped = true;
        cleanup();
      }
    };
    const pause = (): void => {
      if (!isCleanedUp) {
        if (state.pipes.includes(to)) state.awaitDrainWriters.add(to);
        source.pause();
      }
      if (onDrain) return;
      onDrain = (): void => {
        state.awaitDrainWriters.delete(to);
        if (state.awaitDrainWriters.size === 0 && source.listenerCount("data") > 0) source.resume();
      };
      to.on("drain", onDrain);
    };
    const onData = (chunk: unknown): void => {
      try {
        if (to.write(chunk) === false) pause();
      } catch (e) {
        to.destroy(e);
      }
    };
    const onError = (error: unknown): void => {
      unpipe();
      to.removeListener("error", onError);
      if (to.listenerCount("error") > 0) return;
      const s = to._writableState ?? to._readableState;
      if (s && !s.errorEmitted) errorOrDestroy(to, error);
      else to.emit("error", error);
    };
    const onClose = (): void => {
      to.removeListener("finish", onFinish);
      unpipe();
    };
    const onFinish = (): void => {
      to.removeListener("close", onClose);
      unpipe();
    };
    if (state.endEmitted) nextTick(atEnd);
    else source.once("end", atEnd);
    to.on("unpipe", onUnpipe as AnyFn);
    source.on("data", onData);
    // Before the listeners of the user, who may count on the source being gone.
    to.prependListener("error", onError);
    to.once("close", onClose);
    to.once("finish", onFinish);
    to.emit("pipe", source);
    if (to.writableNeedDrain === true) pause();
    else if (!state.flowing) source.resume();
    return to;
  },
  unpipe(this: Readable, from?: NodeStream): Readable {
    const state = this._readableState;
    if (state.pipes.length === 0) return this;
    const gone = from ? state.pipes.filter((s) => s === from).slice(0, 1) : state.pipes;
    if (gone.length === 0) return this;
    if (from) state.pipes.splice(state.pipes.indexOf(from), 1);
    else state.pipes = [];
    if (state.pipes.length === 0) this.pause();
    for (const s of gone) s.emit("unpipe", this, { hasUnpiped: false });
    return this;
  },
  on(this: Readable, event: string | symbol, listener: AnyFn): Readable {
    _emitter.on.call(this, event, listener);
    const state = this._readableState;
    if (event === "data") {
      state.dataListening = true;
      state.readableListening = this.listenerCount("readable") > 0;
      if (state.flowing !== false) this.resume();
    } else if (event === "readable" && !state.endEmitted && !state.readableListening) {
      const self = this;
      state.readableListening = true;
      state.needReadable = true;
      state.flowing = false;
      state.emittedReadable = false;
      if (state.length > 0) {
        _emitReadable(this);
      } else {
        if (state.endPending) {
          state.endPending = false;
          _emitReadable(this);
        }
        if (!state.reading) nextTick(() => { self.read(0); });
      }
    }
    return this;
  },
  removeListener(this: Readable, event: string | symbol, listener: AnyFn): Readable {
    _emitter.removeListener.call(this, event, listener);
    _removed(this, event);
    return this;
  },
  removeAllListeners(this: Readable, event?: string | symbol): Readable {
    _emitter.removeAllListeners.call(this, event);
    _removed(this, event);
    return this;
  },
  resume(this: Readable): Readable {
    const self = this;
    const state = this._readableState;
    if (!state.flowing) {
      // One who listens for `readable` reads by hand.
      state.flowing = !state.readableListening;
      if (!state.resumeScheduled) {
        state.resumeScheduled = true;
        nextTick(() => {
          if (!state.reading) self.read(0);
          state.resumeScheduled = false;
          self.emit("resume");
          _flow(self);
          if (state.flowing && !state.reading) self.read(0);
        });
      }
    }
    state.paused = false;
    return this;
  },
  pause(this: Readable): Readable {
    const state = this._readableState;
    if (state.flowing !== false) {
      state.flowing = false;
      this.emit("pause");
    }
    state.paused = true;
    return this;
  },
  wrap(this: Readable, source: NodeStream): Readable {
    const self = this;
    let paused = false;
    source.on("data", (chunk: unknown) => {
      if (!self.push(chunk) && typeof source.pause === "function") {
        paused = true;
        source.pause();
      }
    });
    source.on("end", () => { self.push(null); });
    source.on("error", (error: unknown) => errorOrDestroy(self, error));
    source.on("close", () => { self.destroy(); });
    source.on("destroy", () => { self.destroy(); });
    this._read = (): void => {
      if (paused && typeof source.resume === "function") {
        paused = false;
        source.resume();
      }
    };
    const from = source as unknown as Record<string, unknown>;
    const to = this as unknown as Record<string, unknown>;
    for (const key of Object.keys(source)) {
      if (to[key] === undefined && typeof from[key] === "function") to[key] = (from[key] as Function).bind(source);
    }
    return this;
  },
  iterator(this: Readable, options?: IteratorOptions): AsyncGenerator {
    if (options !== undefined) validateObject(options, "options");
    return _iterate(this, options);
  },
  [Symbol.asyncIterator](this: Readable): AsyncGenerator { return _iterate(this); },
  [Symbol.asyncDispose](this: Readable): Promise<void> { return disposeStream(this, this.readableEnded === true); },
});
// The same functions under both names.
_define(Readable.prototype, {
  addListener: (Readable.prototype as unknown as Emitter).on,
  off: (Readable.prototype as unknown as Emitter).removeListener,
});

/// Ends a stream that was `using`, and waits for it.
export const disposeStream = async (stream: NodeStream, isOver: boolean): Promise<void> => {
  let error: Error | null = null;
  if (!stream.destroyed) {
    error = isOver ? null : new AbortError();
    stream.destroy(error);
  }
  await new Promise<void>((resolve, reject) => {
    finished(stream, (failure) => (failure && failure !== error && failure.name !== "AbortError" ? reject(failure) : resolve()));
  });
};

const _iterate = (source: Readable, options?: IteratorOptions): AsyncGenerator => {
  const stream = typeof source.read === "function" ? source : Readable.wrap(source, { objectMode: true });
  const iterator = _pieces(stream, options);
  (iterator as unknown as { stream: Readable }).stream = stream;
  return iterator;
};
const _pieces = async function* (stream: Readable, options?: IteratorOptions): AsyncGenerator {
  let wake: () => void = nop;
  const onReadable = (): void => {
    const waiting = wake;
    wake = nop;
    waiting();
  };
  stream.on("readable", onReadable);
  // `undefined` while it runs, `null` once it has ended well.
  let error: Error | null | undefined;
  const cleanup = finished(stream, { writable: false } as FinishedOptions, (failure) => {
    error = failure ? bothErrors(error, failure) : null;
    onReadable();
  });
  try {
    while (true) {
      const chunk = stream.destroyed ? null : stream.read();
      if (chunk !== null) yield chunk;
      else if (error) throw error;
      else if (error === null) return;
      else await new Promise<void>((resolve) => { wake = resolve; });
    }
  } catch (e) {
    error = bothErrors(error, e);
    throw error;
  } finally {
    if ((error || options?.destroyOnReturn !== false) && (error === undefined || stream._readableState.autoDestroy)) {
      destroyer(stream, null);
    } else {
      stream.removeListener("readable", onReadable);
      cleanup();
    }
  }
};

defineAccessors(Readable.prototype, {
  get readable(): boolean {
    const r = (this as unknown as Readable)._readableState;
    return !!r && r.readable !== false && !r.destroyed && !r.errorEmitted && !r.endEmitted;
  },
  set readable(value: boolean) {
    const r = (this as unknown as Readable)._readableState;
    if (r) r.readable = !!value;
  },
  get readableDidRead(): boolean { return (this as unknown as Readable)._readableState.dataEmitted; },
  get readableAborted(): boolean {
    const r = (this as unknown as Readable)._readableState;
    return r.readable !== false && (r.destroyed || !!r.errored) && !r.endEmitted;
  },
  get readableHighWaterMark(): number { return (this as unknown as Readable)._readableState.highWaterMark; },
  get readableBuffer(): unknown[] | undefined { return (this as unknown as Readable)._readableState?.buffer; },
  get readableFlowing(): boolean | null { return (this as unknown as Readable)._readableState.flowing; },
  set readableFlowing(value: boolean | null) {
    const r = (this as unknown as Readable)._readableState;
    if (r) r.flowing = value;
  },
  get readableLength(): number { return (this as unknown as Readable)._readableState.length; },
  get readableObjectMode(): boolean { return (this as unknown as Readable)._readableState?.objectMode ?? false; },
  get readableEncoding(): string | null { return (this as unknown as Readable)._readableState?.encoding ?? null; },
  get readableEnded(): boolean { return (this as unknown as Readable)._readableState?.endEmitted ?? false; },
  get errored(): Error | null { return (this as unknown as Readable)._readableState?.errored ?? null; },
  get closed(): boolean { return (this as unknown as Readable)._readableState?.closed ?? false; },
  get destroyed(): boolean { return (this as unknown as Readable)._readableState?.destroyed ?? false; },
  set destroyed(value: boolean) {
    const r = (this as unknown as Readable)._readableState;
    if (r) r.destroyed = value;
  },
});

/// A stream of what `iterable` gives. `Made` is the kind of stream.
export const fromIterable = (Made: ReadableConstructor, iterable: unknown, options?: object): Readable => {
  if (typeof iterable === "string" || iterable instanceof Buffer) {
    return new Made({ objectMode: true, ...options, read(this: Readable): void {
      this.push(iterable);
      this.push(null);
    } } as ReadableOptions);
  }
  if (!isIterable(iterable)) throw invalidArgType("iterable", "an instance of Iterable", iterable);
  const source = iterable as { [Symbol.asyncIterator]?: () => AsyncIterator<unknown>; [Symbol.iterator](): Iterator<unknown> };
  const iterator = (source[Symbol.asyncIterator]?.() ?? source[Symbol.iterator]()) as Iterator<unknown> | AsyncIterator<unknown>;
  const isAsync = isIterable(iterable, "async");
  const stream = new Made({ objectMode: true, highWaterMark: 1, ...options } as ReadableOptions);
  let reading = false;
  // Without waiting as long as nothing has to be waited for.
  const next = async (): Promise<void> => {
    while (true) {
      try {
        const step = iterator.next();
        const { value, done } = isAsync ? await step : step as IteratorResult<unknown>;
        if (done) {
          stream.push(null);
          return;
        }
        const piece = !isAsync && value && typeof (value as Promise<unknown>).then === "function" ? await value : value;
        if (piece === null) {
          reading = false;
          throw nullValues();
        }
        if (stream.push(piece)) continue;
        reading = false;
      } catch (e) {
        stream.destroy(e);
      }
      return;
    }
  };
  stream._read = (): void => {
    if (reading) return;
    reading = true;
    next();
  };
  const close = async (error: unknown): Promise<void> => {
    if (error !== undefined && error !== null && typeof iterator.throw === "function") {
      const { value, done } = await iterator.throw(error);
      await value;
      if (done) return;
    }
    if (typeof iterator.return === "function") {
      const { value } = await iterator.return();
      await value;
    }
  };
  const before = stream._destroy;
  stream._destroy = function (this: Readable, error: Error | null, callback: Done): void {
    before.call(this, error, (failure) => {
      const why = failure || error;
      close(why).then(() => nextTick(callback as AnyFn, why), (e: unknown) => nextTick(callback as AnyFn, bothErrors(why, e)));
    });
  };
  return stream;
};
Readable.from = (iterable, options): Readable => fromIterable(Readable, iterable, options);
Readable.wrap = (source, options): Readable => (new Readable({
  objectMode: source.readableObjectMode ?? (source as unknown as { objectMode?: boolean }).objectMode ?? true,
  ...options,
  destroy(error: Error | null, callback: Done): void {
    destroyer(source, error);
    callback(error);
  },
}) as unknown as { wrap(from: NodeStream): Readable }).wrap(source);
