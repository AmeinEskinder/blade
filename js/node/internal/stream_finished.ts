// `finished` of `node:stream`: tells when a stream is over, whichever way it ends.
import { addAbortListener } from "node:events";
import { coded, invalidArgType, validateFunction, validateObject, AnyFn } from "node:internal/errors";
import {
  AbortError, destroyer, Done, erroredWith, isClosed, isNodeStream, isReadable, isReadableFinished, isReadableNode, isReadableStream, isWebStream,
  isWritable, isWritableFinished, isWritableNode, isWritableStream, NodeStream, nextTick, nop, onlyOnce, prematureClose, willEmitClose, Undo,
} from "node:internal/stream_state";

export interface FinishedOptions {
  readable?: boolean;
  writable?: boolean;
  error?: boolean;
  cleanup?: boolean;
  signal?: AbortSignal;
}

export const validateSignal = (signal: unknown, name: string): void => {
  if (signal !== undefined && (signal === null || typeof signal !== "object" || !("aborted" in (signal as object)))) {
    throw invalidArgType(name, "an instance of AbortSignal", signal);
  }
};
const _aborted = (signal: AbortSignal): Error => new AbortError(undefined, { cause: signal.reason });

/// Calls `callback` once, and after `signal` aborts with that. Answers it and what forgets the signal.
const _withSignal = (callback: AnyFn, signal: AbortSignal | undefined, onAbort: () => void): AnyFn => {
  if (signal === undefined) return onlyOnce(callback);
  const listening = addAbortListener(signal, onAbort);
  return onlyOnce(function (this: unknown, ...args: unknown[]): void {
    listening[Symbol.dispose]();
    callback.apply(this, args);
  });
};

// A web stream does not say when it is over, but one end of it does: that of who reads or writes it.
const _finishedWeb = (stream: ReadableStream | WritableStream, options: FinishedOptions, callback: AnyFn): Undo => {
  const closed = (stream as unknown as { [key: symbol]: { promise: Promise<unknown> } | undefined })[Symbol.for("nodejs.webstream.isClosedPromise")]?.promise;
  if (closed === undefined) throw coded("ERR_INVALID_ARG_TYPE", "BLADE cannot tell when a web stream is finished; use one of node:stream", TypeError);
  const done = _withSignal(callback, options.signal, () => done.call(stream, _aborted(options.signal as AbortSignal)));
  closed.then(() => nextTick(done), (error: unknown) => nextTick(done, error));
  return nop;
};

/// Calls `callback` when `stream` has ended, failed or closed. Answers what makes it forget that.
export const finished = (stream: unknown, options: FinishedOptions | Done | null | undefined, callback?: Done): Undo => {
  const opts: FinishedOptions = typeof options === "function" || options === null || options === undefined ? {} : options;
  const given: unknown = typeof options === "function" ? options : callback;
  validateObject(opts, "options");
  validateFunction(given, "callback");
  validateSignal(opts.signal, "options.signal");
  if (isReadableStream(stream) || isWritableStream(stream)) return _finishedWeb(stream, opts, given as AnyFn);
  if (!isNodeStream(stream)) throw invalidArgType("stream", "an instance of ReadableStream, WritableStream, or Stream", stream);
  const s: NodeStream = stream;
  const readable = opts.readable ?? isReadableNode(s);
  const writable = opts.writable ?? isWritableNode(s);
  const w = s._writableState;
  const r = s._readableState;
  let closes = willEmitClose(s) && isReadableNode(s) === readable && isWritableNode(s) === writable;
  let writableFinished = isWritableFinished(s, false);
  let readableFinished = isReadableFinished(s, false);
  let done = onlyOnce(given as AnyFn);
  const call = (error?: unknown): void => { if (error) done.call(s, error); else done.call(s); };

  const onFinish = (): void => {
    writableFinished = true;
    if (s.destroyed) closes = false;
    if (closes && (!s.readable || readable)) return;
    if (!readable || readableFinished) call();
  };
  const onEnd = (): void => {
    readableFinished = true;
    if (s.destroyed) closes = false;
    if (closes && (!s.writable || writable)) return;
    if (!writable || writableFinished) call();
  };
  const onError = (error: unknown): void => call(error);
  const onClose = (): void => {
    const errored = erroredWith(s);
    if (errored) return call(errored);
    if (readable && !readableFinished && isReadableNode(s, true) && !isReadableFinished(s, false)) return call(prematureClose());
    if (writable && !writableFinished && !isWritableFinished(s, false)) return call(prematureClose());
    call();
  };
  // Streams from before there was a state to look at.
  const onLegacyFinish = (): void => { if (!s.writable) onFinish(); };

  const isLegacy = writable && !w;
  if (isLegacy) {
    s.on("end", onLegacyFinish);
    s.on("close", onLegacyFinish);
  }
  s.on("end", onEnd);
  s.on("finish", onFinish);
  if (opts.error !== false) s.on("error", onError);
  s.on("close", onClose);
  const cleanup = (): void => {
    done = nop;
    if (isLegacy) {
      s.removeListener("end", onLegacyFinish);
      s.removeListener("close", onLegacyFinish);
    }
    s.removeListener("finish", onFinish);
    s.removeListener("end", onEnd);
    s.removeListener("error", onError);
    s.removeListener("close", onClose);
  };

  if (isClosed(s)) nextTick(onClose);
  else if (w?.errorEmitted || r?.errorEmitted) {
    if (!closes) nextTick(onClose);
  } else if (!readable && (!closes || isReadable(s)) && (writableFinished || isWritable(s) === false) && !w?.pendingcb) nextTick(onClose);
  else if (!writable && (!closes || isWritable(s)) && (readableFinished || isReadable(s) === false)) nextTick(onClose);

  const signal = opts.signal;
  if (signal !== undefined) {
    const abort = (): void => {
      const last = done;
      cleanup();
      last.call(s, _aborted(signal));
    };
    if (signal.aborted) nextTick(abort);
    else done = _withSignal(done, signal, abort);
  }
  return cleanup;
};

/// The same as a promise.
export const finishedPromise = (stream: unknown, options?: FinishedOptions | null): Promise<void> => {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const cleanup = finished(stream, options, (error) => {
    if (options?.cleanup) cleanup();
    if (error) reject(error);
    else resolve();
  });
  return promise;
};

/// Destroys `stream` when `signal` aborts.
export const addAbortSignal = (signal: unknown, stream: unknown): unknown => {
  if (signal === undefined) throw invalidArgType("signal", "an instance of AbortSignal", signal);
  validateSignal(signal, "signal");
  if (!isNodeStream(stream)) {
    if (!isWebStream(stream)) throw invalidArgType("stream", "an instance of ReadableStream, WritableStream, or Stream", stream);
    throw coded("ERR_INVALID_ARG_TYPE", "BLADE cannot abort a web stream from outside; use one of node:stream", TypeError);
  }
  const onAbort = (): void => destroyer(stream, _aborted(signal as AbortSignal));
  if ((signal as AbortSignal).aborted) {
    onAbort();
  } else {
    const listening = addAbortListener(signal, onAbort);
    finished(stream, () => listening[Symbol.dispose]());
  }
  return stream;
};
