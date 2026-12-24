// `node:stream`. The module itself is the old `Stream`, with everything else on it.
import { Buffer } from "node:buffer";
import { AnyFn } from "node:internal/errors";
import { Duplex, duplexFrom, duplexPair, PassThrough, Transform } from "node:internal/stream_duplex";
import { addAbortSignal, finished, finishedPromise } from "node:internal/stream_finished";
import { promiseOperators, streamOperators } from "node:internal/stream_operators";
import { compose, pipeline, pipelinePromise } from "node:internal/stream_pipeline";
import { Readable, Stream } from "node:internal/stream_readable";
import {
  destroyer as destroy, getDefaultHighWaterMark, isDestroyed, isDisturbed, isErrored, isReadable, isWritable, setDefaultHighWaterMark,
} from "node:internal/stream_state";
import { duplexToWeb, readableToWeb, setDuplex, webDuplex, webReadable, webWritable, writableToWeb } from "node:internal/stream_web";
import { Writable } from "node:internal/stream_writable";
import { promisify } from "node:util";

const _hide = (target: object, name: string, value: unknown): void => {
  Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
};
for (const [name, run] of Object.entries(streamOperators)) {
  _hide(Readable.prototype, name, function (this: Readable, ...args: unknown[]): Readable { return Readable.from(run.apply(this, args)); });
}
for (const [name, run] of Object.entries(promiseOperators)) {
  _hide(Readable.prototype, name, function (this: Readable, ...args: unknown[]): unknown { return run.apply(this, args); });
}
(Readable.prototype as unknown as { compose: AnyFn }).compose = function (this: unknown, ...args: unknown[]): unknown {
  const composed = compose(this, args[0]);
  const signal = (args[1] as { signal?: AbortSignal } | undefined)?.signal;
  return signal ? addAbortSignal(signal, composed) : composed;
};

setDuplex(Duplex);
Object.assign(Readable, { fromWeb: webReadable, toWeb: readableToWeb });
Object.assign(Writable, { fromWeb: webWritable, toWeb: writableToWeb });
Object.assign(Duplex, { from: duplexFrom, fromWeb: webDuplex, toWeb: duplexToWeb });

export const promises = { finished: finishedPromise, pipeline: pipelinePromise };
const _custom = (promisify as unknown as { custom: symbol }).custom;
Object.defineProperty(pipeline, _custom, { value: pipelinePromise, enumerable: true });
Object.defineProperty(finished, _custom, { value: finishedPromise, enumerable: true });

export const _isArrayBufferView = (value: unknown): boolean => ArrayBuffer.isView(value);
export const _isUint8Array = (value: unknown): boolean => value instanceof Uint8Array;
export const _uint8ArrayToBuffer = (chunk: Uint8Array): Buffer => Buffer.from(chunk.buffer as ArrayBuffer, chunk.byteOffset, chunk.byteLength);

export {
  addAbortSignal, compose, destroy, Duplex, duplexPair, finished, getDefaultHighWaterMark, isDestroyed, isDisturbed, isErrored, isReadable, isWritable,
  PassThrough, pipeline, Readable, setDefaultHighWaterMark, Stream, Transform, Writable,
};
Object.assign(Stream, {
  addAbortSignal, compose, destroy, Duplex, duplexPair, finished, getDefaultHighWaterMark, isDestroyed, isDisturbed, isErrored, isReadable, isWritable,
  PassThrough, pipeline, promises, Readable, setDefaultHighWaterMark, Stream, Transform, Writable, _isArrayBufferView, _isUint8Array, _uint8ArrayToBuffer,
});
export default Stream;
