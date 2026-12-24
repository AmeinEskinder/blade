// The side of a stream that data goes into. After Node's own.
import { Buffer } from "node:buffer";
import { captureRejectionSymbol } from "node:events";
import { coded, invalidArgType, notImplemented, unknownEncoding, AnyFn } from "node:internal/errors";
import { defineAccessors, defineMethods, disposeStream, startStream, Stream, takeMethods } from "node:internal/stream_readable";
import {
  Buffered, destroy, Done, errorOrDestroy, highWaterMarkOf, multipleCallback, nextTick, NodeStream, nop, nullValues, streamDestroyed, StreamOptions,
  undestroy, WritableState,
} from "node:internal/stream_state";

export interface WritableOptions extends StreamOptions {
  writableHighWaterMark?: number;
  writableObjectMode?: boolean;
  decodeStrings?: boolean;
  write?: unknown;
  writev?: unknown;
  final?: unknown;
}
interface WriteMany {
  (chunks: Buffered[], callback: Done): void;
}
export interface Writable extends NodeStream {
  _writableState: WritableState;
  _write(chunk: unknown, encoding: string, callback: Done): void;
  _writev?: WriteMany | null;
  _final?(callback: Done): void;
}
export interface WritableConstructor {
  new (options?: WritableOptions): Writable;
  (options?: WritableOptions): Writable;
  prototype: Writable;
}

const _stateMark = Symbol("WritableState");

export const makeWritableState = (stream: NodeStream, options: WritableOptions | undefined, isDuplex: boolean): WritableState => {
  const objectMode = !!(options?.objectMode || (isDuplex && options?.writableObjectMode));
  const encoding = options?.defaultEncoding ?? "utf8";
  if (!Buffer.isEncoding(encoding)) throw unknownEncoding(encoding);
  const state: WritableState & { [_stateMark]: true } = {
    objectMode, highWaterMark: highWaterMarkOf(objectMode, options, "writableHighWaterMark", isDuplex),
    buffered: [], bufferedIndex: 0, length: 0, writing: false, corked: 0, sync: true, needDrain: false,
    ending: false, ended: false, finished: false, finalCalled: false, prefinished: false, bufferProcessing: false,
    expectsCallback: false, writeLength: 0, writeCallback: null, onwrite: (error) => _onWrite(stream as Writable, error),
    afterWrite: null, pendingcb: 0, onFinished: [], decodeStrings: options?.decodeStrings !== false, defaultEncoding: encoding,
    constructed: true, emitClose: options?.emitClose !== false, autoDestroy: options?.autoDestroy !== false,
    destroyed: false, closed: false, closeEmitted: false, errored: null, errorEmitted: false,
    getBuffer(): Buffered[] { return state.buffered.slice(state.bufferedIndex); },
    get bufferedRequestCount(): number { return state.buffered.length - state.bufferedIndex; },
    [_stateMark]: true,
  };
  return state;
};

export const writableConstructed = (stream: Writable): void => {
  if (!stream._writableState.writing) _clearBuffer(stream);
  if (stream._writableState.ending) _finishMaybe(stream, false);
};

export const Writable = function (this: Writable, options?: WritableOptions): Writable | undefined {
  if (!(this instanceof Writable)) return new Writable(options);
  const self = this;
  this._writableState = makeWritableState(this, options, false);
  takeMethods(this, options, ["write", "writev", "destroy", "final", "construct"]);
  startStream(this, options, () => writableConstructed(self));
  return undefined;
} as unknown as WritableConstructor;
Object.setPrototypeOf(Writable.prototype, Stream.prototype);
Object.setPrototypeOf(Writable, Stream);
// A stream of both kinds inherits from `Readable`, and is a `Writable` too.
const _hasInstance = Function.prototype[Symbol.hasInstance];
Object.defineProperty(Writable, Symbol.hasInstance, {
  value(this: unknown, value: unknown): boolean {
    if (_hasInstance.call(this as Function, value)) return true;
    return this === Writable && !!value && !!((value as Writable)._writableState as unknown as Record<symbol, unknown> | undefined)?.[_stateMark];
  },
});

/// Takes one chunk. Answers whether more may come at once, or why it was refused.
const _write = (stream: Writable, given: unknown, wanted: unknown, called: unknown): boolean | Error => {
  const state = stream._writableState;
  const callback = typeof called === "function" ? called as Done : nop;
  let chunk = given;
  let encoding = wanted as string;
  if (chunk === null) throw nullValues();
  if (!state.objectMode) {
    if (!encoding) encoding = state.defaultEncoding;
    else if (encoding !== "buffer" && !Buffer.isEncoding(encoding)) throw unknownEncoding(encoding);
    if (typeof chunk === "string") {
      if (encoding === "buffer") throw unknownEncoding(encoding);
      if (state.decodeStrings) {
        chunk = Buffer.from(chunk, encoding);
        encoding = "buffer";
      }
    } else if (chunk instanceof Buffer) {
      encoding = "buffer";
    } else if (ArrayBuffer.isView(chunk)) {
      chunk = Buffer.from(chunk.buffer as ArrayBuffer, chunk.byteOffset, chunk.byteLength);
      encoding = "buffer";
    } else {
      throw invalidArgType("chunk", "of type string or an instance of Buffer, TypedArray, or DataView", chunk);
    }
  }
  const refusal = state.ending ? coded("ERR_STREAM_WRITE_AFTER_END", "write after end") : state.destroyed ? streamDestroyed("write") : null;
  if (refusal !== null) {
    nextTick(callback as AnyFn, refusal);
    errorOrDestroy(stream, refusal, true);
    return refusal;
  }
  state.pendingcb++;
  const length = state.objectMode ? 1 : (chunk as Buffer).length;
  state.length += length;
  if (state.writing || state.corked > 0 || state.errored || !state.constructed) {
    state.buffered.push({ chunk, encoding, callback });
  } else {
    _start(stream, length, callback, () => stream._write(chunk, encoding, state.onwrite));
  }
  const goesOn = state.length < state.highWaterMark || state.length === 0;
  if (!goesOn) state.needDrain = true;
  return goesOn && !state.errored && !state.destroyed;
};

/// Runs `_write` or `_writev` for `length` of what is waiting.
const _start = (stream: Writable, length: number, callback: Done, run: () => void): void => {
  const state = stream._writableState;
  state.writeLength = length;
  state.writeCallback = callback;
  state.writing = true;
  state.sync = true;
  state.expectsCallback = true;
  run();
  state.sync = false;
};

const _onWriteError = (stream: Writable, error: Error, callback: Done): void => {
  const state = stream._writableState;
  state.pendingcb--;
  callback(error);
  // What waits will never be written.
  _errorBuffer(state);
  errorOrDestroy(stream, error);
};

const _onWrite = (stream: Writable, error: Error | null | undefined): void => {
  const state = stream._writableState;
  if (!state.expectsCallback) return errorOrDestroy(stream, multipleCallback());
  const { sync } = state;
  const callback = state.writeCallback as Done;
  state.writing = false;
  state.expectsCallback = false;
  state.writeCallback = null;
  state.length -= state.writeLength;
  state.writeLength = 0;
  if (error) {
    if (!state.errored) state.errored = error;
    if (stream._readableState && !stream._readableState.errored) stream._readableState.errored = error;
    if (sync) nextTick(_onWriteError as AnyFn, stream, error, callback);
    else _onWriteError(stream, error, callback);
    return;
  }
  if (state.buffered.length > state.bufferedIndex) _clearBuffer(stream);
  if (!sync) return _afterWrite(stream, 1, callback);
  // Many writes that finish at once share a tick.
  if (state.afterWrite !== null && state.afterWrite.callback === callback) {
    state.afterWrite.count++;
    return;
  }
  const after = { count: 1, callback };
  state.afterWrite = after;
  nextTick(() => {
    if (state.afterWrite === after) state.afterWrite = null;
    _afterWrite(stream, after.count, callback);
  });
};

const _afterWrite = (stream: Writable, count: number, callback: Done): void => {
  const state = stream._writableState;
  if (!state.ending && !state.destroyed && state.length === 0 && state.needDrain) {
    state.needDrain = false;
    stream.emit("drain");
  }
  for (let i = 0; i < count; i++) {
    state.pendingcb--;
    callback(null);
  }
  if (state.destroyed) _errorBuffer(state);
  _finishMaybe(stream, true);
};

const _errorBuffer = (state: WritableState): void => {
  if (state.writing) return;
  const waiting = state.buffered.slice(state.bufferedIndex);
  state.buffered = [];
  state.bufferedIndex = 0;
  for (const { chunk, callback } of waiting) {
    state.length -= state.objectMode ? 1 : (chunk as Buffer).length;
    callback(state.errored ?? streamDestroyed("write"));
  }
  _callFinished(state, state.errored ?? streamDestroyed("end"));
};

const _clearBuffer = (stream: Writable): void => {
  const state = stream._writableState;
  if (state.corked > 0 || state.bufferProcessing || state.destroyed || !state.constructed) return;
  const { buffered } = state;
  let at = state.bufferedIndex;
  if (at === buffered.length) return;
  state.bufferProcessing = true;
  if (buffered.length - at > 1 && stream._writev) {
    const chunks = (at === 0 ? buffered : buffered.slice(at)) as Buffered[] & { allBuffers?: boolean };
    chunks.allBuffers = chunks.every((b) => b.encoding === "buffer");
    state.pendingcb -= chunks.length - 1;
    state.buffered = [];
    state.bufferedIndex = 0;
    _start(stream, state.length, (error) => { for (const { callback } of chunks) callback(error); }, () => {
      if (state.destroyed) state.onwrite(streamDestroyed("write"));
      else stream._writev!(chunks, state.onwrite);
    });
  } else {
    do {
      const { chunk, encoding, callback } = buffered[at];
      buffered[at++] = null as unknown as Buffered;
      _start(stream, state.objectMode ? 1 : (chunk as Buffer).length, callback, () => {
        if (state.destroyed) state.onwrite(streamDestroyed("write"));
        else stream._write(chunk, encoding, state.onwrite);
      });
    } while (at < buffered.length && !state.writing);
    if (at === buffered.length) {
      state.buffered = [];
      state.bufferedIndex = 0;
    } else if (at > 256) {
      buffered.splice(0, at);
      state.bufferedIndex = 0;
    } else {
      state.bufferedIndex = at;
    }
  }
  state.bufferProcessing = false;
};

const _needsFinish = (state: WritableState): boolean =>
  state.ending && !state.destroyed && state.constructed && state.length === 0 && !state.errored && state.buffered.length === 0 &&
  !state.finished && !state.writing && !state.errorEmitted && !state.closeEmitted;

const _runFinal = (stream: Writable): void => {
  const state = stream._writableState;
  let called = false;
  const onFinal = (error?: Error | null): void => {
    if (called) return errorOrDestroy(stream, error ?? multipleCallback());
    called = true;
    state.pendingcb--;
    if (error) {
      _callFinished(state, error);
      errorOrDestroy(stream, error, state.sync);
    } else if (_needsFinish(state)) {
      state.prefinished = true;
      stream.emit("prefinish");
      // `finish` never comes within the call that ends the stream.
      state.pendingcb++;
      nextTick(_finish as AnyFn, stream);
    }
  };
  state.sync = true;
  state.pendingcb++;
  try {
    stream._final!(onFinal);
  } catch (e) {
    onFinal(e as Error);
  }
  state.sync = false;
};

const _finishMaybe = (stream: Writable, sync: boolean): void => {
  const state = stream._writableState;
  if (!_needsFinish(state)) return;
  if (!state.prefinished && !state.finalCalled) {
    state.finalCalled = true;
    if (typeof stream._final === "function") {
      _runFinal(stream);
    } else {
      state.prefinished = true;
      stream.emit("prefinish");
    }
  }
  if (state.pendingcb !== 0) return;
  if (sync) {
    state.pendingcb++;
    nextTick(() => {
      if (_needsFinish(state)) _finish(stream);
      else state.pendingcb--;
    });
  } else if (_needsFinish(state)) {
    state.pendingcb++;
    _finish(stream);
  }
};

const _finish = (stream: Writable): void => {
  const state = stream._writableState;
  state.pendingcb--;
  state.finished = true;
  _callFinished(state, null);
  stream.emit("finish");
  if (!state.autoDestroy) return;
  const r = stream._readableState;
  if (!r || (r.autoDestroy && (r.endEmitted || r.readable === false))) stream.destroy();
};

const _callFinished = (state: WritableState, error: Error | null): void => {
  const callbacks = state.onFinished;
  state.onFinished = [];
  for (const callback of callbacks) callback(error);
};

defineMethods(Writable.prototype, {
  pipe(this: Writable): void { errorOrDestroy(this, coded("ERR_STREAM_CANNOT_PIPE", "Cannot pipe, not readable")); },
  write(this: Writable, chunk: unknown, encoding?: unknown, callback?: unknown): boolean {
    return (typeof encoding === "function" ? _write(this, chunk, null, encoding) : _write(this, chunk, encoding, callback)) === true;
  },
  cork(this: Writable): void { this._writableState.corked++; },
  uncork(this: Writable): void {
    const state = this._writableState;
    if (state.corked === 0) return;
    state.corked--;
    if (!state.writing) _clearBuffer(this);
  },
  setDefaultEncoding(this: Writable, encoding: unknown): Writable {
    const name = typeof encoding === "string" ? encoding.toLowerCase() : encoding;
    if (!Buffer.isEncoding(name as string)) throw unknownEncoding(encoding);
    this._writableState.defaultEncoding = name as string;
    return this;
  },
  _write(this: Writable, chunk: unknown, encoding: string, callback: Done): void {
    if (!this._writev) throw notImplemented("_write()");
    this._writev([{ chunk, encoding } as Buffered], callback);
  },
  _writev: null,
  end(this: Writable, given?: unknown, wanted?: unknown, called?: unknown): Writable {
    const state = this._writableState;
    const callback = [given, wanted, called].find((x) => typeof x === "function") as Done | undefined;
    const chunk = typeof given === "function" ? null : given;
    const encoding = typeof given === "function" || typeof wanted === "function" ? null : wanted;
    let error: Error | null = null;
    if (chunk !== null && chunk !== undefined) {
      const result = _write(this, chunk, encoding, undefined);
      if (result instanceof Error) error = result;
    }
    if (state.corked > 0) {
      state.corked = 1;
      (this as unknown as { uncork(): void }).uncork();
    }
    if (error === null) {
      if (!state.errored && !state.ending) {
        state.ending = true;
        _finishMaybe(this, true);
        state.ended = true;
      } else if (state.finished) {
        error = coded("ERR_STREAM_ALREADY_FINISHED", "Cannot call end after a stream was finished");
      } else if (state.destroyed) {
        error = streamDestroyed("end");
      }
    }
    if (callback !== undefined) {
      if (error !== null) nextTick(callback as AnyFn, error);
      else if (state.errored) nextTick(callback as AnyFn, state.errored);
      else if (state.finished) nextTick(callback as AnyFn, null);
      else state.onFinished.push(callback);
    }
    return this;
  },
  destroy(this: Writable, error?: unknown, callback?: Done): Writable {
    const state = this._writableState;
    if (!state.destroyed && (state.bufferedIndex < state.buffered.length || state.onFinished.length > 0)) nextTick(_errorBuffer as AnyFn, state);
    destroy.call(this, error, callback);
    return this;
  },
  _undestroy: undestroy,
  _destroy(error: Error | null, callback: Done): void { callback(error); },
  [captureRejectionSymbol](this: Writable, error: unknown): void { this.destroy(error); },
  [Symbol.asyncDispose](this: Writable): Promise<void> { return disposeStream(this, this.writableFinished === true); },
});

defineAccessors(Writable.prototype, {
  get closed(): boolean { return (this as unknown as Writable)._writableState?.closed ?? false; },
  get destroyed(): boolean { return (this as unknown as Writable)._writableState?.destroyed ?? false; },
  set destroyed(value: boolean) {
    const w = (this as unknown as Writable)._writableState;
    if (w) w.destroyed = value;
  },
  get errored(): Error | null { return (this as unknown as Writable)._writableState?.errored ?? null; },
  get writable(): boolean {
    const w = (this as unknown as Writable)._writableState;
    return !!w && w.writable !== false && !w.destroyed && !w.errored && !w.ending && !w.ended;
  },
  set writable(value: boolean) {
    const w = (this as unknown as Writable)._writableState;
    if (w) w.writable = !!value;
  },
  get writableFinished(): boolean { return (this as unknown as Writable)._writableState?.finished ?? false; },
  get writableObjectMode(): boolean { return (this as unknown as Writable)._writableState?.objectMode ?? false; },
  get writableBuffer(): Buffered[] | undefined { return (this as unknown as Writable)._writableState?.getBuffer(); },
  get writableEnded(): boolean { return (this as unknown as Writable)._writableState?.ending ?? false; },
  get writableNeedDrain(): boolean {
    const w = (this as unknown as Writable)._writableState;
    return !!w && !w.destroyed && !w.ending && w.needDrain;
  },
  get writableHighWaterMark(): number | undefined { return (this as unknown as Writable)._writableState?.highWaterMark; },
  get writableCorked(): number { return (this as unknown as Writable)._writableState?.corked ?? 0; },
  get writableLength(): number | undefined { return (this as unknown as Writable)._writableState?.length; },
  get writableAborted(): boolean {
    const w = (this as unknown as Writable)._writableState;
    return w.writable !== false && (w.destroyed || !!w.errored) && !w.finished;
  },
});
