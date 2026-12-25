// The classes of vendor/, as js/ sees them: names of the runtime that `scripts/js.sh` joins them into.
import type * as Web from "../vendor/web-streams-polyfill/types/ponyfill.d.mts";
import type * as Pattern from "../vendor/urlpattern-polyfill/dist/types.d.ts";

declare global {
  type QueuingStrategy = Web.QueuingStrategy<unknown>;
  type ReadableByteStreamController = Web.ReadableByteStreamController;
  type ReadableStreamDefaultReader<R = unknown> = Web.ReadableStreamDefaultReader<R>;
  type WritableStreamDefaultWriter<W = unknown> = Web.WritableStreamDefaultWriter<W>;
  type ReadableStream<R = unknown> = Web.ReadableStream<R>;
  type WritableStream<W = unknown> = Web.WritableStream<W>;
  type TransformStream<I = unknown, O = unknown> = Web.TransformStream<I, O>;
  const ReadableStream: typeof Web.ReadableStream;
  const WritableStream: typeof Web.WritableStream;
  const TransformStream: typeof Web.TransformStream;
  const ReadableStreamDefaultReader: typeof Web.ReadableStreamDefaultReader;
  const WritableStreamDefaultWriter: typeof Web.WritableStreamDefaultWriter;
  const CountQueuingStrategy: typeof Web.CountQueuingStrategy;
  const ByteLengthQueuingStrategy: typeof Web.ByteLengthQueuingStrategy;
  const URLPattern: typeof Pattern.URLPattern;
}
