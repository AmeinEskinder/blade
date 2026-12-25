/// What Workers have on top of the web's streams, which are web-streams-polyfill (scripts/deps.sh).

/// Whether anyone has read from the stream or cancelled it.
const _disturbed = (stream: ReadableStream): boolean => (stream as unknown as { _disturbed: boolean })._disturbed;

const _tee = ReadableStream.prototype.tee;
/// As in Workers, cancelling the first branch does not wait for the second: `await response.clone().body.cancel()`
/// would never end.
ReadableStream.prototype.tee = function tee(this: ReadableStream) {
  const branches = _tee.call(this);
  let last = false;
  for (const branch of branches) {
    const controller = (branch as unknown as { _readableStreamController: { _cancelAlgorithm: (reason: unknown) => Promise<unknown> } })._readableStreamController;
    const cancel = controller._cancelAlgorithm;
    controller._cancelAlgorithm = (reason) => {
      const both = cancel(reason);
      if (last) return both;
      last = true;
      return Promise.resolve();
    };
  }
  return branches;
};

/// A readable and a writable stream that belong together.
interface StreamPair {
  readonly readable: ReadableStream;
  readonly writable: WritableStream;
}

/// Encodes strings to bytes, holding a trailing lead surrogate for the next chunk.
class TextEncoderStream {
  #pair: StreamPair;
  constructor() {
    const encoder = new TextEncoder();
    let lead = "";
    this.#pair = new TransformStream<unknown, Uint8Array>({
      transform(chunk, controller) {
        let text = lead + `${chunk}`;
        lead = "";
        const last = text.charCodeAt(text.length - 1);
        if (last >= 0xd800 && last <= 0xdbff) {
          lead = text.slice(-1);
          text = text.slice(0, -1);
        }
        if (text !== "") controller.enqueue(encoder.encode(text));
      },
      flush(controller) {
        if (lead !== "") controller.enqueue(encoder.encode(lead));
      },
    });
  }
  get encoding(): string { return "utf-8"; }
  get readable(): ReadableStream { return this.#pair.readable; }
  get writable(): WritableStream { return this.#pair.writable; }
}
_setTag(TextEncoderStream.prototype, "TextEncoderStream");

/// Decodes bytes to strings, keeping a partial sequence for the next chunk.
class TextDecoderStream {
  #pair: StreamPair;
  #decoder: _TextDecoder;
  constructor(label?: string, options?: TextDecoderOptions) {
    const decoder = new _TextDecoder(label, options);
    this.#decoder = decoder;
    this.#pair = new TransformStream<unknown, string>({
      transform(chunk, controller) {
        if (!(chunk instanceof ArrayBuffer) && !ArrayBuffer.isView(chunk)) throw new TypeError("TextDecoderStream takes bytes");
        const text = decoder.decode(chunk, { stream: true });
        if (text !== "") controller.enqueue(text);
      },
      flush(controller) {
        const text = decoder.decode();
        if (text !== "") controller.enqueue(text);
      },
    });
  }
  get encoding(): string { return this.#decoder.encoding; }
  get fatal(): boolean { return this.#decoder.fatal; }
  get ignoreBOM(): boolean { return this.#decoder.ignoreBOM; }
  get readable(): ReadableStream { return this.#pair.readable; }
  get writable(): WritableStream { return this.#pair.writable; }
}
_setTag(TextDecoderStream.prototype, "TextDecoderStream");

const _NO_BYTES = new Uint8Array(0);
const _BYTE_ENCODER = new TextEncoder();

/// A copy of the bytes of a chunk: the reader's own, whatever the writer does with its buffer.
const _chunkBytes = (chunk: unknown): Uint8Array => {
  if (chunk === undefined) return _NO_BYTES;
  if (typeof chunk === "string") return _BYTE_ENCODER.encode(chunk);
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk.slice(0));
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice();
  throw new TypeError("This TransformStream is being used as a byte stream, but received an object of non-ArrayBuffer/ArrayBufferView type on its writable side.");
};

/// The readable side of a byte pair, as its work sees it.
interface ByteOutput {
  /// Whether nobody can read any more.
  readonly over: boolean;
  /// Hands on bytes once the reader has room for them.
  push(bytes: Uint8Array): Promise<void>;
  close(): void;
}
interface ByteWork {
  write(bytes: Uint8Array, output: ByteOutput): Promise<void>;
  close(output: ByteOutput): Promise<void>;
  /// The reader or the writer gave up.
  drop?(): void;
}

/// Closing a byte stream leaves a reader waiting that brought its own buffer.
const _closeBytes = (controller: ReadableByteStreamController): void => {
  controller.close();
  controller.byobRequest?.respond(0);
};

/// A stream of these bytes, which it takes over.
const _bytesStream = (bytes: Uint8Array): ReadableStream => new ReadableStream({
  type: "bytes",
  pull(controller) {
    if (bytes.byteLength > 0) controller.enqueue(bytes as Uint8Array<ArrayBuffer>);
    _closeBytes(controller);
  },
}, { highWaterMark: 0 });

/// Bytes written to one stream are read from the other after `work`. The reader takes `room` bytes ahead; at 0 a
/// write ends when its bytes have been read.
const _bytePair = (work: ByteWork, room: number, strategy?: QueuingStrategy | null): StreamPair => {
  let controller: ReadableByteStreamController;
  let asked = false, over = false;
  let wake = (): void => {};
  const end = (): boolean => {
    if (over) return false;
    over = true;
    wake();
    return true;
  };
  const output: ByteOutput = {
    get over() { return over; },
    async push(bytes) {
      while (!over && !asked && !(controller.desiredSize! > 0)) await new Promise<void>((resolve) => { wake = resolve; });
      if (over || bytes.byteLength === 0) return;
      asked = false;
      controller.enqueue(bytes as Uint8Array<ArrayBuffer>);
    },
    close() {
      if (end()) _closeBytes(controller);
    },
  };
  const fail = (reason: unknown): void => {
    if (end()) controller.error(reason);
    work.drop?.();
  };
  const attempt = async (step: () => Promise<void>): Promise<void> => {
    try {
      await step();
    } catch (error) {
      fail(error);
      throw error;
    }
  };
  const readable = new ReadableStream({
    type: "bytes",
    start(made) { controller = made; },
    pull() { asked = true; wake(); },
    cancel() { end(); work.drop?.(); },
  }, { highWaterMark: room });
  const writable = new WritableStream<unknown>({
    write: (chunk) => attempt(async () => work.write(_chunkBytes(chunk), output)),
    close: () => attempt(() => work.close(output)),
    abort: fail,
  }, strategy ?? undefined);
  return { readable, writable };
};

/// Hands on the bytes it gets, exactly `left` of them unless that is null.
const _passing = (left: number | null): ByteWork => ({
  async write(bytes, output) {
    if (left !== null) {
      if (bytes.byteLength > left) throw new TypeError("Attempt to write too many bytes through a FixedLengthStream.");
      left -= bytes.byteLength;
    }
    await output.push(bytes);
    if (left === 0) output.close();
  },
  async close(output) {
    if (left !== null && left > 0) throw new TypeError("FixedLengthStream did not see all expected bytes before close().");
    output.close();
  },
});

/// Bytes in, the same bytes out.
class IdentityTransformStream {
  #pair: StreamPair;
  constructor(strategy?: QueuingStrategy | null) {
    this.#pair = _bytePair(_passing(null), 0, strategy);
  }
  get readable(): ReadableStream { return this.#pair.readable; }
  get writable(): WritableStream { return this.#pair.writable; }
}
_setTag(IdentityTransformStream.prototype, "IdentityTransformStream");

/// A pair that takes exactly `expectedLength` bytes.
class FixedLengthStream {
  #pair: StreamPair;
  constructor(expectedLength: unknown, strategy?: QueuingStrategy | null) {
    const length = Number(expectedLength);
    if (!(length >= 0) || Math.floor(length) !== length) throw new RangeError("expectedLength must be a non-negative integer");
    this.#pair = _bytePair(_passing(length), 0, strategy);
  }
  get readable(): ReadableStream { return this.#pair.readable; }
  get writable(): WritableStream { return this.#pair.writable; }
}
_setTag(FixedLengthStream.prototype, "FixedLengthStream");
// Each is the kind of the one before to `instanceof`, but makes its two streams itself.
for (const [kind, base] of [[IdentityTransformStream, TransformStream], [FixedLengthStream, IdentityTransformStream]] as const) {
  Object.setPrototypeOf(kind, base);
  Object.setPrototypeOf(kind.prototype, base.prototype);
}

/// What `pkg/compress` answers `push` and `finish` with: output in base64, and whether more is waiting.
interface CompressAnswer { d: string; m: boolean }

const _compressCall = <T>(data: Uint8Array, ...operation: ["open" | "push" | "finish" | "close", string, string?]): T => {
  const answer = __blade_compress(data, ...operation);
  if (typeof answer === "object" && "e" in answer) throw answer.e === "RangeError" ? new RangeError(answer.m) : new TypeError(answer.m);
  return answer as T;
};

/// Input bytes that one `push` takes, as `ENCODE_SLICE` and `DECODE_SLICE` in `pkg/compress`: output comes in bounded
/// pieces, and each waits for the reader, so what a small input unpacks to never piles up.
const _COMPRESS_SLICE = { compress: 32768, decompress: 65536 };

const _codec = (mode: "compress" | "decompress", format: string): ByteWork => {
  const open = (): number => _compressCall<number>(_NO_BYTES, "open", mode, format);
  // The top level of a program runs once for all its VMs and gets 0: each opens its own codec at first use.
  let handle = open();
  let usable = true;
  const drop = (): void => {
    usable = false;
    const id = handle;
    handle = 0;
    if (id !== 0) _compressCall<boolean>(_NO_BYTES, "close", String(id));
  };
  /// Everything that comes out for one piece of input. The object must not hibernate meanwhile, which would lose the
  /// native codec; between writes it may, and later use then fails.
  const run = async (operation: "push" | "finish", input: Uint8Array, output: ByteOutput): Promise<void> => {
    for (let more = true; more && usable; input = _NO_BYTES) {
      if (handle === 0) handle = open();
      const answer = _compressCall<CompressAnswer>(input, operation, String(handle));
      more = answer.m;
      await output.push(Uint8Array.fromBase64(answer.d));
    }
  };
  const awake = async (work: () => Promise<void>): Promise<void> => {
    __blade_hold(true);
    try {
      await work();
    } finally {
      __blade_hold(false);
    }
  };
  return {
    write: (bytes, output) => awake(async () => {
      const slice = _COMPRESS_SLICE[mode];
      for (let at = 0; at < bytes.length; at += slice) await run("push", bytes.subarray(at, at + slice), output);
    }),
    close: (output) => awake(async () => {
      await run("finish", _NO_BYTES, output);
      drop();
      output.close();
    }),
    drop,
  };
};

const _compressionPair = (mode: "compress" | "decompress", name: string, args: IArguments): StreamPair => {
  if (args.length === 0) throw new TypeError(`Failed to construct '${name}': 1 argument required, but only 0 present.`);
  return _bytePair(_codec(mode, String(args[0])), 65536);
};

class CompressionStream {
  #pair: StreamPair;
  constructor(_format: string) { this.#pair = _compressionPair("compress", "CompressionStream", arguments); }
  get readable(): ReadableStream { return this.#pair.readable; }
  get writable(): WritableStream { return this.#pair.writable; }
}
_setTag(CompressionStream.prototype, "CompressionStream");

class DecompressionStream {
  #pair: StreamPair;
  constructor(_format: string) { this.#pair = _compressionPair("decompress", "DecompressionStream", arguments); }
  get readable(): ReadableStream { return this.#pair.readable; }
  get writable(): WritableStream { return this.#pair.writable; }
}
_setTag(DecompressionStream.prototype, "DecompressionStream");
