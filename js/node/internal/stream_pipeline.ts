// `pipeline` and `compose` of `node:stream`: streams, iterables and functions one after another, which end
// and fail together. After Node's own.
import { addAbortListener } from "node:events";
import { coded, invalidArgType, missingArgs, validateFunction, AnyFn } from "node:internal/errors";
import { Duplex, duplexFrom, notReadable, PassThrough } from "node:internal/stream_duplex";
import { finished, validateSignal } from "node:internal/stream_finished";
import { Readable } from "node:internal/stream_readable";
import {
  AbortError, bothErrors, destroyer, Done, invalidReturn, isIterable, isNodeStream, isReadable, isReadableFinished, isReadableNode, isReadableStream,
  isTransformStream, isWebStream, isWritable, isWritableStream, nextTick, NodeStream, onlyOnce, prematureClose, streamDestroyed, Undo,
} from "node:internal/stream_state";

export interface PipelineOptions {
  signal?: AbortSignal;
  end?: boolean;
}
type Chunks = AsyncIterable<unknown> | Iterable<unknown>;
interface Finish {
  (error?: unknown): void;
}

const _asIterable = (value: unknown): Chunks => {
  if (isIterable(value)) return value as Chunks;
  if (isReadableNode(value)) return (Readable.prototype as unknown as { [Symbol.asyncIterator](): AsyncIterable<unknown> })[Symbol.asyncIterator].call(value);
  throw invalidArgType("val", "an instance of Readable, Iterable, or AsyncIterable", value);
};

/// Writes `from` to a stream of Node.
const _pumpToNode = async (from: Chunks, to: NodeStream, finish: Finish, end: boolean): Promise<void> => {
  let error: Error | null = null;
  let wake: Undo | null = null;
  const resume = (failure?: unknown): void => {
    if (failure) error = failure as Error;
    const waiting = wake;
    wake = null;
    if (waiting) waiting();
  };
  const wait = (): Promise<void> => new Promise((resolve, reject) => {
    if (error) return reject(error);
    wake = (): void => { if (error) reject(error); else resolve(); };
  });
  to.on("drain", resume);
  const cleanup = finished(to, { readable: false }, resume);
  try {
    if (to.writableNeedDrain) await wait();
    for await (const chunk of from) if (!to.write(chunk)) await wait();
    if (end) {
      to.end();
      await wait();
    }
    finish();
  } catch (e) {
    finish(error !== e ? bothErrors(error, e) : e);
  } finally {
    cleanup();
    to.off("drain", resume);
  }
};

/// Writes `from` to a stream of the web.
const _pumpToWeb = async (from: Chunks, to: unknown, finish: Finish, end: boolean): Promise<void> => {
  const writer = (isTransformStream(to) ? to.writable : to as WritableStream).getWriter();
  try {
    for await (const chunk of from) {
      await writer.ready;
      writer.write(chunk).catch(() => {});
    }
    await writer.ready;
    if (end) await writer.close();
    finish();
  } catch (e) {
    try {
      await writer.abort(e);
      finish(e);
    } catch (again) {
      finish(again);
    }
  }
};

const _pipe = (from: NodeStream, to: NodeStream, finish: Finish, onError: Finish, end: boolean): Undo => {
  let ended = false;
  to.on("close", () => { if (!ended) onError(prematureClose()); });
  from.pipe(to, { end: false });
  if (end) {
    const onEnd = (): void => {
      ended = true;
      to.end();
    };
    if (isReadableFinished(from)) nextTick(onEnd);
    else from.once("end", onEnd);
  } else {
    finish();
  }
  finished(from, { readable: true, writable: false }, (error) => {
    const r = from._readableState;
    // It has all its data, and was closed before anyone read the last of it.
    if (error && (error as { code?: string }).code === "ERR_STREAM_PREMATURE_CLOSE" && r?.ended && !r.errored && !r.errorEmitted) {
      from.once("end", finish);
      from.once("error", finish);
    } else {
      finish(error);
    }
  });
  return finished(to, { readable: false, writable: true }, finish as Done);
};

export const runPipeline = (given: unknown[], callback: AnyFn, options?: PipelineOptions): unknown => {
  const streams = given.length === 1 && Array.isArray(given[0]) ? given[0] as unknown[] : given;
  if (streams.length < 2) throw missingArgs("streams");
  const outer = options?.signal;
  validateSignal(outer, "options.signal");
  const inner = new AbortController();
  const { signal } = inner;
  const destroys: Finish[] = [];
  const lastCleanups: Array<() => void> = [];
  let error: (Error & { code?: string }) | undefined;
  let value: unknown;
  let running = 0;
  let listening: { [Symbol.dispose](): void } | null = null;
  const settle = (failure: unknown, isLast: boolean): void => {
    // The first real error is the one to tell. The others follow from it.
    if (failure && (!error || error.code === "ERR_STREAM_PREMATURE_CLOSE" || error.name === "AbortError")) error = failure as Error;
    if (!error && !isLast) return;
    while (destroys.length > 0) destroys.shift()!(error);
    listening?.[Symbol.dispose]();
    inner.abort();
    if (!isLast) return;
    if (!error) for (const cleanup of lastCleanups) cleanup();
    nextTick(callback, error, value);
  };
  const finish: Finish = (failure) => settle(failure, --running === 0);
  const onlyError: Finish = (failure) => settle(failure, false);
  const abort = (): void => settle(new AbortError(undefined, { cause: outer?.reason }), false);
  if (outer) listening = addAbortListener(outer, abort);

  /// Has `stream` end with the others.
  const include = (stream: NodeStream, reading: boolean, writing: boolean, isLast: boolean): void => {
    let isOver = false;
    stream.on("close", () => { isOver = true; });
    const cleanup = finished(stream, { readable: reading, writable: writing }, (failure) => { isOver = !failure; });
    destroys.push((failure) => {
      if (isOver) return;
      isOver = true;
      destroyer(stream, failure || streamDestroyed("pipe"));
    });
    if (isLast && isReadable(stream)) lastCleanups.push(cleanup);
  };

  let result: unknown;
  for (let i = 0; i < streams.length; i++) {
    const stream = streams[i];
    const isLast = i === streams.length - 1;
    const end = !isLast || options?.end !== false;
    if (isNodeStream(stream)) {
      const next = streams[i + 1] as NodeStream | undefined;
      if (next?.closed || next?.destroyed) throw coded("ERR_STREAM_UNABLE_TO_PIPE", "Cannot pipe to a closed or destroyed stream");
      if (end) include(stream, !isLast, i > 0, isLast);
      const onError = (failure: Error & { code?: string }): void => {
        if (failure && failure.name !== "AbortError" && failure.code !== "ERR_STREAM_PREMATURE_CLOSE") onlyError(failure);
      };
      stream.on("error", onError as AnyFn);
      if (isLast && isReadable(stream)) lastCleanups.push(() => { stream.removeListener("error", onError as AnyFn); });
    }
    if (i === 0) {
      if (typeof stream === "function") {
        result = (stream as AnyFn)({ signal });
        if (!isIterable(result)) throw invalidReturn("Iterable, AsyncIterable or Stream", "source");
      } else {
        result = isIterable(stream) || isReadableNode(stream) || isTransformStream(stream) ? stream : duplexFrom(stream);
      }
    } else if (typeof stream === "function") {
      result = (stream as AnyFn)(_asIterable(isTransformStream(result) ? result.readable : result), { signal });
      if (!isLast) {
        if (!isIterable(result, "async")) throw invalidReturn("AsyncIterable", "transform[" + (i - 1) + "]");
        continue;
      }
      // What the last function gives can be read from the pipeline.
      const out = new PassThrough({ objectMode: true });
      if (typeof (result as Promise<unknown> | null)?.then === "function") {
        running++;
        (result as Promise<unknown>).then((got) => {
          value = got;
          if (got !== null && got !== undefined) out.write(got);
          if (end) out.end();
          nextTick(finish as AnyFn);
        }, (failure: unknown) => {
          out.destroy(failure);
          nextTick(finish as AnyFn, failure);
        });
      } else if (isIterable(result, "async")) {
        running++;
        _pumpToNode(result as Chunks, out, finish, end);
      } else if (isReadableStream(result) || isTransformStream(result)) {
        running++;
        _pumpToNode((isTransformStream(result) ? result.readable : result) as unknown as Chunks, out, finish, end);
      } else {
        throw invalidReturn("AsyncIterable or Promise", "destination");
      }
      result = out;
      include(out, false, true, true);
    } else if (isNodeStream(stream)) {
      if (isReadableNode(result)) {
        running += 2;
        const cleanup = _pipe(result, stream, finish, onlyError, end);
        if (isLast && isReadable(stream)) lastCleanups.push(cleanup);
      } else {
        const from = isTransformStream(result) ? result.readable : result;
        if (!isIterable(from)) throw invalidArgType("val", "an instance of Readable, Iterable, AsyncIterable, ReadableStream, or TransformStream", result);
        running++;
        _pumpToNode(from as Chunks, stream, finish, end);
      }
      result = stream;
    } else if (isWebStream(stream)) {
      running++;
      _pumpToWeb(_asIterable(isTransformStream(result) ? result.readable : result), stream, finish, end);
      result = stream;
    } else {
      result = duplexFrom(stream);
    }
  }
  if (outer?.aborted) nextTick(abort);
  return result;
};

export const pipeline = (...streams: unknown[]): unknown => {
  const callback = streams.pop();
  validateFunction(callback, "streams[stream.length - 1]");
  return runPipeline(streams, onlyOnce(callback as AnyFn));
};

/// The same as a promise, of what the last function gave.
export const pipelinePromise = (...streams: unknown[]): Promise<unknown> => new Promise((resolve, reject) => {
  const last = streams[streams.length - 1];
  const hasOptions = !!last && typeof last === "object" && !Array.isArray(last) && !isNodeStream(last) && !isIterable(last) && !isWebStream(last);
  const options = hasOptions ? streams.pop() as PipelineOptions : undefined;
  const list = streams.length === 1 && Array.isArray(streams[0]) ? streams[0] as unknown[] : streams;
  const result = runPipeline(streams, (error, value) => { if (error) reject(error); else resolve(value); }, options) as NodeStream;
  if (typeof list[list.length - 1] === "function" && result.readable) result.resume();
});

/// One stream that writes to the first of `given` and reads from the last.
export const compose = (...given: unknown[]): Duplex => {
  if (given.length === 0) throw missingArgs("streams");
  if (given.length === 1) return duplexFrom(given[0]);
  const last = given.length - 1;
  const streams = given.map((s, i) => typeof s === "function" && (i === 0 || i === last) ? duplexFrom(s) : s);
  for (let i = 0; i < streams.length; i++) {
    const s = streams[i];
    if (!isNodeStream(s) && !isWebStream(s)) continue;
    if (i < last && !(isReadable(s) || isReadableStream(s) || isTransformStream(s))) throw notReadable(i, "readable");
    if (i > 0 && !(isWritable(s) || isWritableStream(s) || isTransformStream(s))) throw notReadable(i, "writable");
  }
  const held: { drain: Done | null; finish: Done | null; close: Done | null } = { drain: null, finish: null, close: null };
  let isOver = false;
  const take = (name: "drain" | "finish" | "close"): Done | null => {
    const callback = held[name];
    held[name] = null;
    return callback;
  };
  const tail = runPipeline(streams, (error) => {
    isOver = true;
    const callback = take("close");
    if (callback) callback(error as Error);
    else if (error) composed.destroy(error);
    else if (!readable && !writable) composed.destroy();
  });
  const head = streams[0];
  const writable = !!(isWritable(head) || isWritableStream(head) || isTransformStream(head));
  const readable = !!(isReadable(tail) || isReadableStream(tail) || isTransformStream(tail));
  const composed = new Duplex({
    writableObjectMode: !!(head as NodeStream)?.writableObjectMode, readableObjectMode: !!(tail as NodeStream)?.readableObjectMode, writable, readable,
    destroy(given: Error | null, callback: Done): void {
      const error = given ?? (isOver ? null : new AbortError());
      held.drain = held.finish = null;
      if (isOver) return callback(error);
      held.close = callback;
      if (isNodeStream(tail)) destroyer(tail, error);
    },
  });
  if (writable) {
    if (isNodeStream(head)) {
      composed._write = (chunk, encoding, callback): void => { if (head.write(chunk, encoding)) callback(); else held.drain = callback; };
      composed._final = (callback): void => {
        head.end();
        held.finish = callback;
      };
      head.on("drain", () => { take("drain")?.(); });
    } else {
      const writer = (isTransformStream(head) ? head.writable : head as WritableStream).getWriter();
      composed._write = (chunk, _encoding, callback): void => {
        writer.ready.then(() => {
          writer.write(chunk).catch(() => {});
          callback();
        }, (error: unknown) => callback(error as Error));
      };
      composed._final = (callback): void => {
        writer.ready.then(() => {
          writer.close().catch(() => {});
          held.finish = callback;
        }, (error: unknown) => callback(error as Error));
      };
    }
    const onEnd = (): void => { take("finish")?.(); };
    if (isNodeStream(tail)) finished(tail, onEnd);
    else if (!readable) onEnd();
  }
  if (!readable) return composed;
  if (isNodeStream(tail)) {
    composed._read = (): void => { tail.resume(); };
    tail.on("data", (chunk: unknown) => { if (!composed.push(chunk)) tail.pause(); });
    tail.on("end", () => { composed.push(null); });
    return composed;
  }
  const reader = (isTransformStream(tail) ? tail.readable : tail as ReadableStream).getReader();
  composed._read = async (): Promise<void> => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) take("finish")?.();
        if (!composed.push(done ? null : value) || done) return;
      }
    } catch {
      // The pipeline says what went wrong.
    }
  };
  return composed;
};
