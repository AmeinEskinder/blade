// Between the streams of Node and those of the web. After Node's adapters.
import { Buffer } from "node:buffer";
import { AnyFn, invalidArgType, validateObject } from "node:internal/errors";
import { finished } from "node:internal/stream_finished";
import { Readable, ReadableOptions } from "node:internal/stream_readable";
import {
  AbortError, Buffered, destroyer, Done, isDestroyed, isReadable, isReadableStream, isWritable, isWritableStream, nextTick, NodeStream, nop,
} from "node:internal/stream_state";
import { Writable, WritableOptions } from "node:internal/stream_writable";

/// What `start` of a stream of the web is given.
interface WebSource {
  desiredSize: number | null;
  enqueue(chunk: unknown): void;
  close(): void;
  error(reason: unknown): void;
}
interface WebSink {
  error(reason: unknown): void;
}
type Made = new (options: object) => NodeStream;
const _duplex: { Made: Made | null } = { Made: null };
/// `Duplex` is made after this module.
export const setDuplex = (made: unknown): void => { _duplex.Made = made as Made; };

/// The methods of a stream of Node that reads `from`.
const _reading = (from: ReadableStream, stream: () => NodeStream): { read(): void; end(error: Error | null): Promise<unknown> } => {
  const reader = from.getReader();
  let closed = false;
  reader.closed.then(() => { closed = true; }, (error: unknown) => {
    closed = true;
    destroyer(stream(), error);
  });
  return {
    read(): void {
      reader.read().then(({ value, done }) => { stream().push(done ? null : value); }, (error: unknown) => destroyer(stream(), error));
    },
    end: (error) => closed ? Promise.resolve() : reader.cancel(error),
  };
};

/// The methods of a stream of Node that writes `to`.
const _writing = (to: WritableStream, stream: () => NodeStream): {
  write(chunk: unknown, encoding: string, callback: Done): void;
  writev(chunks: Buffered[], callback: Done): void;
  final(callback: Done): void;
  end(error: Error | null): Promise<unknown>;
} => {
  const writer = to.getWriter();
  let closed = false;
  writer.closed.then(() => { closed = true; }, (error: unknown) => {
    closed = true;
    destroyer(stream(), error);
  });
  const settle = (work: Promise<unknown>, callback: Done): void => {
    work.then(() => nextTick(callback as AnyFn), (error: unknown) => nextTick(callback as AnyFn, error));
  };
  return {
    write: (chunk, _encoding, callback) => settle(writer.ready.then(() => writer.write(chunk)), callback),
    writev: (chunks, callback) => settle(writer.ready.then(() => Promise.all(chunks.map(({ chunk }) => writer.write(chunk)))), callback),
    final: (callback) => settle(closed ? Promise.resolve() : writer.close(), callback),
    end: (error) => closed ? Promise.resolve() : error !== null ? writer.abort(error) : writer.close(),
  };
};

const _onEnd = (work: Promise<unknown>, error: Error | null, callback: Done): void => {
  const done = (): void => nextTick(callback as AnyFn, error);
  work.then(done, done);
};

/// `Readable.fromWeb`.
export const webReadable = (from: unknown, options: ReadableOptions = {}): Readable => {
  if (!isReadableStream(from)) throw invalidArgType("readableStream", "an instance of ReadableStream", from);
  validateObject(options, "options");
  const { highWaterMark, encoding, objectMode = false, signal } = options;
  const { read, end } = _reading(from, () => stream);
  const stream = new Readable({
    objectMode, highWaterMark, encoding, signal, read,
    destroy(error: Error | null, callback: Done): void { _onEnd(end(error), error, callback); },
  });
  return stream;
};

/// `Writable.fromWeb`.
export const webWritable = (to: unknown, options: WritableOptions = {}): Writable => {
  if (!isWritableStream(to)) throw invalidArgType("writableStream", "an instance of WritableStream", to);
  validateObject(options, "options");
  const { highWaterMark, decodeStrings = true, objectMode = false, signal } = options;
  const { write, writev, final, end } = _writing(to, () => stream);
  const stream = new Writable({
    highWaterMark, objectMode, decodeStrings, signal, write, writev, final,
    destroy(error: Error | null, callback: Done): void { _onEnd(end(error), error, callback); },
  });
  return stream;
};

/// `Duplex.fromWeb`.
export const webDuplex = <T extends NodeStream>(pair: { readable: ReadableStream; writable: WritableStream }, options: ReadableOptions & WritableOptions & { allowHalfOpen?: boolean } = {}): T => {
  validateObject(pair, "pair");
  validateObject(options, "options");
  if (!isReadableStream(pair.readable)) throw invalidArgType("pair.readable", "an instance of ReadableStream", pair.readable);
  if (!isWritableStream(pair.writable)) throw invalidArgType("pair.writable", "an instance of WritableStream", pair.writable);
  const { allowHalfOpen = false, objectMode = false, encoding, decodeStrings = true, highWaterMark, signal } = options;
  const { read, end: endRead } = _reading(pair.readable, () => stream);
  const { write, writev, final, end: endWrite } = _writing(pair.writable, () => stream);
  const stream = new _duplex.Made!({
    allowHalfOpen, highWaterMark, objectMode, encoding, decodeStrings, signal, read, write, writev, final,
    destroy(error: Error | null, callback: Done): void { _onEnd(Promise.all([endRead(error), endWrite(error)]), error, callback); },
  }) as T;
  return stream;
};

/// `Readable.toWeb`.
export const readableToWeb = (stream: NodeStream, options: { strategy?: QueuingStrategy } = {}): ReadableStream => {
  if (typeof stream?._readableState !== "object") throw invalidArgType("streamReadable", "an instance of stream.Readable", stream);
  validateObject(options, "options");
  if (isDestroyed(stream) || !isReadable(stream)) {
    const empty = new ReadableStream();
    empty.cancel();
    return empty;
  }
  const objectMode = stream.readableObjectMode === true;
  const highWaterMark = stream.readableHighWaterMark ?? 0;
  const strategy = options.strategy ?? (objectMode ? new CountQueuingStrategy({ highWaterMark }) : { highWaterMark });
  let controller = null as WebSource | null;
  const onData = (chunk: unknown): void => {
    controller!.enqueue(chunk instanceof Buffer && !objectMode ? new Uint8Array(chunk) : chunk);
    if (controller!.desiredSize! <= 0) stream.pause();
  };
  stream.pause();
  const cleanup = finished(stream, (error) => {
    cleanup();
    stream.on("error", nop);
    const to = controller!;
    controller = null;
    if (error) to.error((error as { code?: string }).code === "ERR_STREAM_PREMATURE_CLOSE" ? new AbortError(undefined, { cause: error }) : error);
    else to.close();
  });
  stream.on("data", onData);
  return new ReadableStream({
    start(given: WebSource): void { controller = given; },
    pull(): void { stream.resume(); },
    cancel(reason: unknown): void { destroyer(stream, reason); },
  }, strategy as QueuingStrategy);
};

/// `Writable.toWeb`.
export const writableToWeb = (stream: NodeStream): WritableStream => {
  if (typeof stream?._writableState !== "object") throw invalidArgType("streamWritable", "an instance of stream.Writable", stream);
  if (isDestroyed(stream) || !isWritable(stream)) {
    const over = new WritableStream();
    over.close();
    return over;
  }
  const highWaterMark = stream.writableHighWaterMark ?? 0;
  const strategy = stream.writableObjectMode ? new CountQueuingStrategy({ highWaterMark }) : { highWaterMark };
  let controller = null as WebSink | null;
  // At most one of each: to have room again, and to have ended.
  let room: PromiseWithResolvers<void> | null = null;
  let ended: PromiseWithResolvers<void> | null = null;
  const cleanup = finished(stream, (error) => {
    cleanup();
    stream.on("error", nop);
    if (error) {
      const why = (error as { code?: string }).code === "ERR_STREAM_PREMATURE_CLOSE" ? new AbortError(undefined, { cause: error }) : error;
      room?.reject(why);
      if (ended !== null) {
        ended.reject(why);
        ended = null;
      }
      controller!.error(why);
    } else if (ended !== null) {
      ended.resolve();
      ended = null;
    } else {
      controller!.error(new AbortError());
    }
    controller = null;
  });
  stream.on("drain", () => { room?.resolve(); });
  return new WritableStream({
    start(given: WebSink): void { controller = given; },
    write(given: unknown): Promise<void> | undefined {
      const chunk = given instanceof ArrayBuffer ? new Uint8Array(given) : given;
      if (stream.writableNeedDrain || !stream.write(chunk)) {
        room = Promise.withResolvers<void>();
        return room.promise.finally(() => { room = null; });
      }
      return undefined;
    },
    abort(reason: unknown): void { destroyer(stream, reason); },
    close(): Promise<void> {
      if (ended === null && !isWritable(stream)) return Promise.resolve();
      ended = Promise.withResolvers<void>();
      const { promise } = ended;
      stream.end();
      return promise;
    },
  }, strategy as QueuingStrategy);
};

/// `Duplex.toWeb`.
export const duplexToWeb = (stream: NodeStream): { readable: ReadableStream; writable: WritableStream } => {
  if (typeof stream?._writableState !== "object" || typeof stream._readableState !== "object") {
    throw invalidArgType("duplex", "an instance of stream.Duplex", stream);
  }
  if (isDestroyed(stream)) {
    const readable = new ReadableStream();
    const writable = new WritableStream();
    readable.cancel();
    writable.close();
    return { readable, writable };
  }
  const writable = isWritable(stream) ? writableToWeb(stream) : new WritableStream();
  if (!isWritable(stream)) writable.close();
  const readable = isReadable(stream) ? readableToWeb(stream) : new ReadableStream();
  if (!isReadable(stream)) readable.cancel();
  return { writable, readable };
};
