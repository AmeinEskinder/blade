// What the streams of `node:stream` share: their state, what a stream is, and how one ends. After Node's
// own streams, whose order of events packages rely on.
import { EventEmitter } from "node:events";
import { coded, AnyFn } from "node:internal/errors";

/// The end of a step: with an error, or a value.
export interface Done {
  (error?: Error | null, value?: unknown): void;
}
export interface Undo {
  (): void;
}

export interface ReadableState {
  objectMode: boolean;
  highWaterMark: number;
  buffer: unknown[];
  bufferIndex: number;
  length: number;
  pipes: NodeStream[];
  flowing: boolean | null;
  paused: boolean | null;
  ended: boolean;
  endScheduled: boolean;
  endEmitted: boolean;
  reading: boolean;
  constructed: boolean;
  sync: boolean;
  needReadable: boolean;
  emittedReadable: boolean;
  /// The end came within a read, and nobody was listening for `readable` yet.
  endPending: boolean;
  readableListening: boolean;
  dataListening: boolean;
  resumeScheduled: boolean;
  readingMore: boolean;
  dataEmitted: boolean;
  awaitDrainWriters: Set<NodeStream>;
  defaultEncoding: string;
  decoder: { write(chunk: unknown): string; end(): string; encoding: string } | null;
  encoding: string | null;
  emitClose: boolean;
  autoDestroy: boolean;
  destroyed: boolean;
  closed: boolean;
  closeEmitted: boolean;
  errored: Error | null;
  errorEmitted: boolean;
  readable?: boolean;
}

export interface Buffered {
  chunk: unknown;
  encoding: string;
  callback: Done;
}

export interface WritableState {
  objectMode: boolean;
  highWaterMark: number;
  buffered: Buffered[];
  bufferedIndex: number;
  length: number;
  writing: boolean;
  corked: number;
  sync: boolean;
  needDrain: boolean;
  ending: boolean;
  ended: boolean;
  finished: boolean;
  finalCalled: boolean;
  prefinished: boolean;
  bufferProcessing: boolean;
  /// `_write` has not called back yet.
  expectsCallback: boolean;
  writeLength: number;
  writeCallback: Done | null;
  onwrite: Done;
  /// Calls that finish together, in one tick.
  afterWrite: { count: number; callback: Done } | null;
  pendingcb: number;
  onFinished: Done[];
  decodeStrings: boolean;
  defaultEncoding: string;
  constructed: boolean;
  emitClose: boolean;
  autoDestroy: boolean;
  destroyed: boolean;
  closed: boolean;
  closeEmitted: boolean;
  errored: Error | null;
  errorEmitted: boolean;
  writable?: boolean;
  getBuffer(): Buffered[];
  readonly bufferedRequestCount: number;
}

/// Any stream of Node, and what looks like one.
export interface NodeStream extends EventEmitter {
  _readableState?: ReadableState;
  _writableState?: WritableState;
  _construct?(callback: Done): void;
  _destroy(error: Error | null, callback: Done): void;
  readable?: boolean;
  writable?: boolean;
  destroyed?: boolean;
  closed?: boolean;
  allowHalfOpen?: boolean;
  readableEnded?: boolean;
  readableObjectMode?: boolean;
  readableHighWaterMark?: number;
  writableEnded?: boolean;
  writableFinished?: boolean;
  writableObjectMode?: boolean;
  writableHighWaterMark?: number;
  writableNeedDrain?: boolean;
  writableLength?: number;
  destroy(error?: unknown, callback?: Done): this;
  pipe(to: NodeStream, options?: { end?: boolean }): NodeStream;
  read(size?: number): unknown;
  push(chunk: unknown, encoding?: string): boolean;
  pause(): this;
  resume(): this;
  write(chunk: unknown, encoding?: unknown, callback?: unknown): boolean;
  end(chunk?: unknown, encoding?: unknown, callback?: unknown): this;
}

export interface StreamOptions {
  highWaterMark?: number;
  objectMode?: boolean;
  emitClose?: boolean;
  autoDestroy?: boolean;
  signal?: AbortSignal;
  defaultEncoding?: string;
  construct?: unknown;
  destroy?: unknown;
}

export const nop = (): void => {};

/// `process.nextTick`, which is the next microtask here as in workerd.
export const nextTick = (fn: AnyFn, ...args: unknown[]): void => { queueMicrotask(() => { fn(...args); }); };

export class AbortError extends Error {
  declare code: string;
  constructor(message = "The operation was aborted", options?: ErrorOptions) {
    super(message, options);
    this.name = "AbortError";
    this.code = "ABORT_ERR";
  }
}

export const prematureClose = (): Error => coded("ERR_STREAM_PREMATURE_CLOSE", "Premature close");
export const streamDestroyed = (what: string): Error =>
  coded("ERR_STREAM_DESTROYED", "Cannot call " + what + " after a stream was destroyed");
export const multipleCallback = (): Error => coded("ERR_MULTIPLE_CALLBACK", "Callback called multiple times");
export const nullValues = (): Error => coded("ERR_STREAM_NULL_VALUES", "May not write null values to stream", TypeError);
export const invalidReturn = (expected: string, name: string): Error =>
  coded("ERR_INVALID_RETURN_VALUE", "Expected " + expected + " to be returned from the \"" + name + "\" function.", TypeError);

/// Both errors, when a second one comes while a stream ends for the first.
export const bothErrors = (inner: unknown, outer: unknown): Error => {
  if (!inner || !outer || inner === outer) return (inner || outer) as Error;
  const many = inner as AggregateError;
  if (Array.isArray(many.errors)) {
    many.errors.push(outer);
    return many;
  }
  const both = new AggregateError([outer, inner], (outer as Error).message) as AggregateError & { code?: string };
  both.code = (outer as { code?: string }).code;
  return both;
};

/// `fn`, which only counts the first time.
export const onlyOnce = (fn: AnyFn): AnyFn => {
  let called = false;
  return function (this: unknown, ...args: unknown[]): unknown {
    if (called) return undefined;
    called = true;
    return fn.apply(this, args);
  };
};

// ---------------------------------------------------------------------------
// What something is
// ---------------------------------------------------------------------------

interface Methods {
  [name: string | symbol]: unknown;
}
const _has = (value: unknown, method: string | symbol): boolean =>
  value !== null && value !== undefined && typeof (value as Methods)[method] === "function";

export const isReadableNode = (value: unknown, strict = false): value is NodeStream => {
  if (!_has(value, "pipe") || !_has(value, "on")) return false;
  if (strict && !(_has(value, "pause") && _has(value, "resume"))) return false;
  const s = value as NodeStream;
  // A stream that only takes data has a `pipe` too.
  return !s._writableState || (s._readableState !== undefined && s._readableState.readable !== false);
};
export const isWritableNode = (value: unknown): value is NodeStream => {
  if (!_has(value, "write") || !_has(value, "on")) return false;
  const s = value as NodeStream;
  return !s._readableState || (s._writableState !== undefined && s._writableState.writable !== false);
};
export const isDuplexNode = (value: unknown): value is NodeStream =>
  _has(value, "pipe") && _has(value, "on") && _has(value, "write") && (value as NodeStream)._readableState !== undefined;
export const isNodeStream = (value: unknown): value is NodeStream => {
  if (!value) return false;
  const s = value as NodeStream;
  return !!s._readableState || !!s._writableState || (_has(value, "on") && (_has(value, "write") || _has(value, "pipe")));
};
export const isReadableStream = (value: unknown): value is ReadableStream =>
  !isNodeStream(value) && _has(value, "pipeThrough") && _has(value, "getReader") && _has(value, "cancel");
export const isWritableStream = (value: unknown): value is WritableStream =>
  !isNodeStream(value) && _has(value, "getWriter") && _has(value, "abort");
export const isTransformStream = (value: unknown): value is TransformStream =>
  !!value && !isNodeStream(value) && typeof (value as TransformStream).readable === "object" && typeof (value as TransformStream).writable === "object";
export const isWebStream = (value: unknown): boolean => isReadableStream(value) || isWritableStream(value) || isTransformStream(value);
/// `kind`: only what is iterable asynchronously, or only what is not.
export const isIterable = (value: unknown, kind?: "async" | "sync"): boolean =>
  (kind !== "sync" && _has(value, Symbol.asyncIterator)) || (kind !== "async" && _has(value, Symbol.iterator));

const _destroyedMark = Symbol.for("nodejs.stream.destroyed");
export const isDestroyed = (stream: unknown): boolean | null => {
  if (!isNodeStream(stream)) return null;
  const state = stream._writableState ?? stream._readableState;
  return !!(stream.destroyed || (stream as unknown as Methods)[_destroyedMark] || state?.destroyed);
};
export const isReadableFinished = (stream: unknown, strict = true): boolean | null => {
  if (!isReadableNode(stream)) return null;
  const r = stream._readableState;
  if (r?.errored) return false;
  if (typeof r?.endEmitted !== "boolean") return null;
  return r.endEmitted || (!strict && r.ended && r.length === 0);
};
const _isWritableEnded = (stream: NodeStream): boolean | null => {
  if (stream.writableEnded === true) return true;
  const w = stream._writableState;
  if (w?.errored) return false;
  return typeof w?.ended === "boolean" ? w.ended : null;
};
export const isWritableFinished = (stream: unknown, strict = true): boolean | null => {
  if (!isWritableNode(stream)) return null;
  if (stream.writableFinished === true) return true;
  const w = stream._writableState;
  if (w?.errored) return false;
  if (typeof w?.finished !== "boolean") return null;
  return w.finished || (!strict && w.ended && w.length === 0);
};
export const isReadable = (stream: unknown): boolean | null => {
  if (typeof (stream as NodeStream | null)?.readable !== "boolean") return null;
  if (isDestroyed(stream)) return false;
  return isReadableNode(stream) && stream.readable === true && !isReadableFinished(stream);
};
export const isWritable = (stream: unknown): boolean | null => {
  if (typeof (stream as NodeStream | null)?.writable !== "boolean") return null;
  if (isDestroyed(stream)) return false;
  return isWritableNode(stream) && stream.writable === true && !_isWritableEnded(stream);
};
const _isFinished = (stream: NodeStream): boolean => isDestroyed(stream) === true || !(isReadable(stream) || isWritable(stream));
export const isClosed = (stream: NodeStream): boolean | null => {
  if (typeof stream.closed === "boolean") return stream.closed;
  const w = stream._writableState;
  const r = stream._readableState;
  if (typeof w?.closed !== "boolean" && typeof r?.closed !== "boolean") return null;
  return !!(w?.closed || r?.closed);
};
export const willEmitClose = (stream: NodeStream): boolean => {
  const state = stream._writableState ?? stream._readableState;
  return !!(state?.autoDestroy && state.emitClose && state.closed === false);
};
export const erroredWith = (stream: NodeStream): Error | null => stream._writableState?.errored || stream._readableState?.errored || null;
export const isDisturbed = (stream: unknown): boolean => {
  const s = stream as { readableDidRead?: boolean; readableAborted?: boolean } | null;
  return !!(s && (s.readableDidRead || s.readableAborted));
};
export const isErrored = (stream: unknown): boolean =>
  isNodeStream(stream) && !!(stream._readableState?.errorEmitted || stream._writableState?.errorEmitted || erroredWith(stream));

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

const _limits = { bytes: 65536, objects: 16 };
export const getDefaultHighWaterMark = (objectMode?: boolean): number => objectMode ? _limits.objects : _limits.bytes;
export const setDefaultHighWaterMark = (objectMode: boolean, value: unknown): void => {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw coded("ERR_OUT_OF_RANGE", "The value of \"value\" is out of range. It must be a non-negative integer. Received " + String(value), RangeError);
  }
  if (objectMode) _limits.objects = value;
  else _limits.bytes = value;
};
/// The limit in `options`: for a stream of both kinds, `highWaterMark` or that of the one side under `name`.
export const highWaterMarkOf = (objectMode: boolean, options: StreamOptions | undefined, name: string, isDuplex: boolean): number => {
  const given = options?.highWaterMark ?? (isDuplex ? (options as Methods | undefined)?.[name] : undefined);
  if (given === undefined || given === null) return getDefaultHighWaterMark(objectMode);
  if (typeof given !== "number" || !Number.isInteger(given) || given < 0) {
    throw coded("ERR_INVALID_ARG_VALUE", "The property 'options." + (isDuplex ? name : "highWaterMark") + "' is invalid. Received " + String(given), TypeError);
  }
  return given;
};

// ---------------------------------------------------------------------------
// The end of a stream
// ---------------------------------------------------------------------------

const _constructed = Symbol("constructed");
const _destroyLater = Symbol("destroyLater");

const _keepError = (error: unknown, w?: WritableState, r?: ReadableState): void => {
  if (!error) return;
  if (w && !w.errored) w.errored = error as Error;
  if (r && !r.errored) r.errored = error as Error;
};

const _emitError = (stream: NodeStream, error: unknown): void => {
  const r = stream._readableState;
  const w = stream._writableState;
  if (w?.errorEmitted || r?.errorEmitted) return;
  if (w) w.errorEmitted = true;
  if (r) r.errorEmitted = true;
  stream.emit("error", error);
};
const _emitClose = (stream: NodeStream): void => {
  const r = stream._readableState;
  const w = stream._writableState;
  if (w) w.closeEmitted = true;
  if (r) r.closeEmitted = true;
  if (w?.emitClose || r?.emitClose) stream.emit("close");
};

const _runDestroy = (stream: NodeStream, error: unknown, callback?: Done): void => {
  let called = false;
  const onDestroy = (failure?: Error | null): void => {
    if (called) return;
    called = true;
    const r = stream._readableState;
    const w = stream._writableState;
    _keepError(failure, w, r);
    if (w) w.closed = true;
    if (r) r.closed = true;
    if (typeof callback === "function") callback(failure);
    nextTick(() => {
      try { if (failure) _emitError(stream, failure); } finally { _emitClose(stream); }
    });
  };
  try {
    stream._destroy((error as Error | undefined) || null, onDestroy);
  } catch (e) {
    onDestroy(e as Error);
  }
};

/// The method `destroy` of every stream.
export const destroy = function (this: NodeStream, error?: unknown, callback?: Done): NodeStream {
  const r = this._readableState;
  const w = this._writableState;
  if (w?.destroyed || r?.destroyed) {
    if (typeof callback === "function") callback();
    return this;
  }
  _keepError(error, w, r);
  if (w) w.destroyed = true;
  if (r) r.destroyed = true;
  const self = this;
  if (!(w ?? r)!.constructed) {
    this.once(_destroyLater, (failure: unknown) => _runDestroy(self, bothErrors(failure, error), callback));
  } else {
    _runDestroy(this, error, callback);
  }
  return this;
};

/// Makes a stream as new, which a few packages do with a socket.
export const undestroy = function (this: NodeStream): void {
  const r = this._readableState;
  const w = this._writableState;
  for (const state of [r, w]) {
    if (state) Object.assign(state, { constructed: true, closed: false, closeEmitted: false, destroyed: false, errored: null, errorEmitted: false });
  }
  if (r) Object.assign(r, { reading: false, ended: r.readable === false, endEmitted: r.readable === false });
  if (w) {
    const over = w.writable === false;
    Object.assign(w, { finalCalled: false, prefinished: false, ended: over, ending: over, finished: over });
  }
};

/// Fails a stream. One without `autoDestroy` only says so.
export const errorOrDestroy = (stream: NodeStream, error: unknown, sync = false): void => {
  const r = stream._readableState;
  const w = stream._writableState;
  if (w?.destroyed || r?.destroyed) return;
  if (r?.autoDestroy || w?.autoDestroy) {
    stream.destroy(error);
  } else if (error) {
    _keepError(error, w, r);
    if (sync) nextTick(_emitError as AnyFn, stream, error);
    else _emitError(stream, error);
  }
};

/// Runs `_construct`, and `then` once it is over. Nothing is read or written until then.
export const construct = (stream: NodeStream, then: AnyFn): void => {
  const r = stream._readableState;
  const w = stream._writableState;
  if (r) r.constructed = false;
  if (w) w.constructed = false;
  stream.once(_constructed, then);
  let called = false;
  const onConstruct = (error?: unknown): void => {
    if (called) return errorOrDestroy(stream, error ?? multipleCallback());
    called = true;
    if (r) r.constructed = true;
    if (w) w.constructed = true;
    if ((w ?? r)!.destroyed) stream.emit(_destroyLater, error);
    else if (error) errorOrDestroy(stream, error, true);
    else stream.emit(_constructed);
  };
  nextTick(() => {
    try {
      stream._construct!((error) => nextTick(onConstruct as AnyFn, error));
    } catch (e) {
      nextTick(onConstruct as AnyFn, e);
    }
  });
};

/// Ends `stream`, whatever kind of stream it is. One that was not done gets an `AbortError`.
export const destroyer = (stream: unknown, error?: unknown): void => {
  if (!stream || isDestroyed(stream)) return;
  const s = stream as NodeStream & { close?: () => void };
  const why = error || (isNodeStream(stream) && !_isFinished(stream) ? new AbortError() : undefined);
  if (typeof s.destroy === "function") s.destroy(why);
  else if (typeof s.close === "function") s.close();
  else nextTick(() => {
    if (why) s.emit("error", why);
    s.emit("close");
  });
  if (!s.destroyed) (s as unknown as Methods)[_destroyedMark] = true;
};
