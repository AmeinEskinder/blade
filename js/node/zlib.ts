// `node:zlib`: the formats of DEFLATE as streams and as functions of a whole value, on the codecs that
// `CompressionStream` has too (pkg/compress). Brotli and Zstandard are not there.
import { Buffer } from "node:buffer";
import { coded, AnyFn, CodedError, invalidArgType, outOfRange, validateFunction } from "node:internal/errors";
import { Transform, TransformOptions } from "node:internal/stream_duplex";
import { finished } from "node:internal/stream_finished";
import { Done, nextTick } from "node:internal/stream_state";
// For what it adds to every `Readable`.
import "node:stream";

declare const __blade_compress: (data: Uint8Array, op: string, a: string, b?: string) => string | number | boolean | { e: string; m: string };

export const constants = Object.freeze({
  Z_NO_FLUSH: 0, Z_PARTIAL_FLUSH: 1, Z_SYNC_FLUSH: 2, Z_FULL_FLUSH: 3, Z_FINISH: 4, Z_BLOCK: 5, Z_OK: 0,
  Z_STREAM_END: 1, Z_NEED_DICT: 2, Z_ERRNO: -1, Z_STREAM_ERROR: -2, Z_DATA_ERROR: -3, Z_MEM_ERROR: -4, Z_BUF_ERROR: -5,
  Z_VERSION_ERROR: -6, Z_NO_COMPRESSION: 0, Z_BEST_SPEED: 1, Z_BEST_COMPRESSION: 9, Z_DEFAULT_COMPRESSION: -1,
  Z_FILTERED: 1, Z_HUFFMAN_ONLY: 2, Z_RLE: 3, Z_FIXED: 4, Z_DEFAULT_STRATEGY: 0, ZLIB_VERNUM: 5120, DEFLATE: 1,
  INFLATE: 2, GZIP: 3, GUNZIP: 4, DEFLATERAW: 5, INFLATERAW: 6, UNZIP: 7, BROTLI_DECODE: 8, BROTLI_ENCODE: 9,
  Z_MIN_WINDOWBITS: 8, Z_MAX_WINDOWBITS: 15, Z_DEFAULT_WINDOWBITS: 15, Z_MIN_CHUNK: 64, Z_MAX_CHUNK: 134217728,
  Z_DEFAULT_CHUNK: 16384, Z_MIN_MEMLEVEL: 1, Z_MAX_MEMLEVEL: 9, Z_DEFAULT_MEMLEVEL: 8, Z_MIN_LEVEL: -1, Z_MAX_LEVEL: 9,
  Z_DEFAULT_LEVEL: -1, BROTLI_OPERATION_PROCESS: 0, BROTLI_OPERATION_FLUSH: 1, BROTLI_OPERATION_FINISH: 2,
  BROTLI_OPERATION_EMIT_METADATA: 3, BROTLI_PARAM_MODE: 0, BROTLI_MODE_GENERIC: 0, BROTLI_MODE_TEXT: 1,
  BROTLI_MODE_FONT: 2, BROTLI_DEFAULT_MODE: 0, BROTLI_PARAM_QUALITY: 1, BROTLI_MIN_QUALITY: 0, BROTLI_MAX_QUALITY: 11,
  BROTLI_DEFAULT_QUALITY: 11, BROTLI_PARAM_LGWIN: 2, BROTLI_MIN_WINDOW_BITS: 10, BROTLI_MAX_WINDOW_BITS: 24,
  BROTLI_LARGE_MAX_WINDOW_BITS: 30, BROTLI_DEFAULT_WINDOW: 22, BROTLI_PARAM_LGBLOCK: 3, BROTLI_MIN_INPUT_BLOCK_BITS: 16,
  BROTLI_MAX_INPUT_BLOCK_BITS: 24, BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING: 4, BROTLI_PARAM_SIZE_HINT: 5,
  BROTLI_PARAM_LARGE_WINDOW: 6, BROTLI_PARAM_NPOSTFIX: 7, BROTLI_PARAM_NDIRECT: 8, BROTLI_DECODER_RESULT_ERROR: 0,
  BROTLI_DECODER_RESULT_SUCCESS: 1, BROTLI_DECODER_RESULT_NEEDS_MORE_INPUT: 2,
  BROTLI_DECODER_RESULT_NEEDS_MORE_OUTPUT: 3, BROTLI_DECODER_PARAM_DISABLE_RING_BUFFER_REALLOCATION: 0,
  BROTLI_DECODER_PARAM_LARGE_WINDOW: 1, BROTLI_DECODER_NO_ERROR: 0, BROTLI_DECODER_SUCCESS: 1,
  BROTLI_DECODER_NEEDS_MORE_INPUT: 2, BROTLI_DECODER_NEEDS_MORE_OUTPUT: 3, ZSTD_ENCODE: 10, ZSTD_DECODE: 11,
  ZSTD_COMPRESS: 10, ZSTD_DECOMPRESS: 11, ZSTD_e_continue: 0, ZSTD_e_flush: 1, ZSTD_e_end: 2,
  ZSTD_c_compressionLevel: 100, ZSTD_c_windowLog: 101, ZSTD_c_hashLog: 102, ZSTD_c_chainLog: 103, ZSTD_c_searchLog: 104,
  ZSTD_c_minMatch: 105, ZSTD_c_targetLength: 106, ZSTD_c_strategy: 107, ZSTD_c_enableLongDistanceMatching: 160,
  ZSTD_c_ldmHashLog: 161, ZSTD_c_ldmMinMatch: 162, ZSTD_c_ldmBucketSizeLog: 163, ZSTD_c_ldmHashRateLog: 164,
  ZSTD_c_contentSizeFlag: 200, ZSTD_c_checksumFlag: 201, ZSTD_c_dictIDFlag: 202, ZSTD_c_nbWorkers: 400,
  ZSTD_c_jobSize: 401, ZSTD_c_overlapLog: 402, ZSTD_d_windowLogMax: 100, ZSTD_fast: 1, ZSTD_dfast: 2, ZSTD_greedy: 3,
  ZSTD_lazy: 4, ZSTD_lazy2: 5, ZSTD_btlazy2: 6, ZSTD_btopt: 7, ZSTD_btultra: 8, ZSTD_btultra2: 9,
  ZSTD_CLEVEL_DEFAULT: 3, ZSTD_error_no_error: 0, ZSTD_error_GENERIC: 1, ZSTD_error_prefix_unknown: 10,
  ZSTD_error_version_unsupported: 12, ZSTD_error_frameParameter_unsupported: 14,
  ZSTD_error_frameParameter_windowTooLarge: 16, ZSTD_error_corruption_detected: 20, ZSTD_error_checksum_wrong: 22,
  ZSTD_error_literals_headerWrong: 24, ZSTD_error_dictionary_corrupted: 30, ZSTD_error_dictionary_wrong: 32,
  ZSTD_error_dictionaryCreation_failed: 34, ZSTD_error_parameter_unsupported: 40,
  ZSTD_error_parameter_combination_unsupported: 41, ZSTD_error_parameter_outOfBound: 42,
  ZSTD_error_tableLog_tooLarge: 44, ZSTD_error_maxSymbolValue_tooLarge: 46, ZSTD_error_maxSymbolValue_tooSmall: 48,
  ZSTD_error_stabilityCondition_notRespected: 50, ZSTD_error_stage_wrong: 60, ZSTD_error_init_missing: 62,
  ZSTD_error_memory_allocation: 64, ZSTD_error_workSpace_tooSmall: 66, ZSTD_error_dstSize_tooSmall: 70,
  ZSTD_error_srcSize_wrong: 72, ZSTD_error_dstBuffer_null: 74, ZSTD_error_noForwardProgress_destFull: 80,
  ZSTD_error_noForwardProgress_inputEmpty: 82,
});
export const {
  Z_NO_FLUSH, Z_PARTIAL_FLUSH, Z_SYNC_FLUSH, Z_FULL_FLUSH, Z_FINISH, Z_BLOCK, Z_OK, Z_STREAM_END, Z_NEED_DICT, Z_ERRNO,
  Z_STREAM_ERROR, Z_DATA_ERROR, Z_MEM_ERROR, Z_BUF_ERROR, Z_VERSION_ERROR, Z_NO_COMPRESSION, Z_BEST_SPEED,
  Z_BEST_COMPRESSION, Z_DEFAULT_COMPRESSION, Z_FILTERED, Z_HUFFMAN_ONLY, Z_RLE, Z_FIXED, Z_DEFAULT_STRATEGY, ZLIB_VERNUM,
  DEFLATE, INFLATE, GZIP, GUNZIP, DEFLATERAW, INFLATERAW, UNZIP, Z_MIN_WINDOWBITS, Z_MAX_WINDOWBITS,
  Z_DEFAULT_WINDOWBITS, Z_MIN_CHUNK, Z_MAX_CHUNK, Z_DEFAULT_CHUNK, Z_MIN_MEMLEVEL, Z_MAX_MEMLEVEL, Z_DEFAULT_MEMLEVEL,
  Z_MIN_LEVEL, Z_MAX_LEVEL, Z_DEFAULT_LEVEL, ZSTD_ENCODE, ZSTD_DECODE, ZSTD_COMPRESS, ZSTD_DECOMPRESS, ZSTD_e_continue,
  ZSTD_e_flush, ZSTD_e_end, ZSTD_c_compressionLevel, ZSTD_c_windowLog, ZSTD_c_hashLog, ZSTD_c_chainLog, ZSTD_c_searchLog,
  ZSTD_c_minMatch, ZSTD_c_targetLength, ZSTD_c_strategy, ZSTD_c_enableLongDistanceMatching, ZSTD_c_ldmHashLog,
  ZSTD_c_ldmMinMatch, ZSTD_c_ldmBucketSizeLog, ZSTD_c_ldmHashRateLog, ZSTD_c_contentSizeFlag, ZSTD_c_checksumFlag,
  ZSTD_c_dictIDFlag, ZSTD_c_nbWorkers, ZSTD_c_jobSize, ZSTD_c_overlapLog, ZSTD_d_windowLogMax, ZSTD_fast, ZSTD_dfast,
  ZSTD_greedy, ZSTD_lazy, ZSTD_lazy2, ZSTD_btlazy2, ZSTD_btopt, ZSTD_btultra, ZSTD_btultra2, ZSTD_CLEVEL_DEFAULT,
  ZSTD_error_no_error, ZSTD_error_GENERIC, ZSTD_error_prefix_unknown, ZSTD_error_version_unsupported,
  ZSTD_error_frameParameter_unsupported, ZSTD_error_frameParameter_windowTooLarge, ZSTD_error_corruption_detected,
  ZSTD_error_checksum_wrong, ZSTD_error_literals_headerWrong, ZSTD_error_dictionary_corrupted,
  ZSTD_error_dictionary_wrong, ZSTD_error_dictionaryCreation_failed, ZSTD_error_parameter_unsupported,
  ZSTD_error_parameter_combination_unsupported, ZSTD_error_parameter_outOfBound, ZSTD_error_tableLog_tooLarge,
  ZSTD_error_maxSymbolValue_tooLarge, ZSTD_error_maxSymbolValue_tooSmall, ZSTD_error_stabilityCondition_notRespected,
  ZSTD_error_stage_wrong, ZSTD_error_init_missing, ZSTD_error_memory_allocation, ZSTD_error_workSpace_tooSmall,
  ZSTD_error_dstSize_tooSmall, ZSTD_error_srcSize_wrong, ZSTD_error_dstBuffer_null,
  ZSTD_error_noForwardProgress_destFull, ZSTD_error_noForwardProgress_inputEmpty,
} = constants;

export const codes: Record<string, string | number> = { Z_OK, Z_STREAM_END, Z_NEED_DICT, Z_ERRNO, Z_STREAM_ERROR, Z_DATA_ERROR, Z_MEM_ERROR, Z_BUF_ERROR, Z_VERSION_ERROR };
for (const [name, value] of Object.entries(codes)) codes[value] = name;
Object.freeze(codes);

const _NONE = new Uint8Array(0);
/// `minizlib` replaces the one of `Buffer` while it calls `_processChunk`.
const _concat = Buffer.concat;
const _unsupported = (what: string): Error => coded("ERR_METHOD_NOT_IMPLEMENTED", what + " is not supported by BLADE");

const _bytes = (value: unknown, name: string): Uint8Array => {
  if (typeof value === "string") return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw invalidArgType(name, "of type string or an instance of Buffer, TypedArray, DataView, or ArrayBuffer", value);
};

// ---------------------------------------------------------------------------
// The codec
// ---------------------------------------------------------------------------

interface Answer {
  d: string;
  m: boolean;
  o?: boolean;
}
const _call = (data: Uint8Array, op: string, a: string, b?: string): unknown => {
  const answer = __blade_compress(data, op, a, b);
  const found = typeof answer === "string" ? JSON.parse(answer) as { e?: string; m: string } : answer as { e?: string; m: string };
  if (typeof found === "object" && found.e !== undefined) {
    const errno = codes[found.e] as number | undefined;
    if (errno === undefined) throw new Error(found.m);
    throw Object.assign(coded(found.e, found.m), { errno });
  }
  return found;
};

const _FORMAT = ["", "deflate", "deflate", "gzip", "gzip", "deflate-raw", "deflate-raw"];
const _isEncoder = (mode: number): boolean => mode === DEFLATE || mode === GZIP || mode === DEFLATERAW;
/// What one call takes, as `ENCODE_SLICE` and `DECODE_SLICE` of pkg/compress.
const _ENCODE_SLICE = 32768;
const _DECODE_SLICE = 65536;

/// One stream's compression or decompression. It opens at its first use: an object that no work was given to
/// holds nothing.
class Codec {
  declare _mode: number;
  declare _id: string | null;
  /// The first byte for `Unzip`, which needs two to tell what it is given.
  declare _first: number | null;
  /// Finished, or at the end of its data.
  over = false;
  /// Data came after the end of what was to be decompressed.
  surplus = false;

  constructor(mode: number) {
    this._mode = mode;
    this._id = null;
    this._first = null;
  }

  /// What `given` comes to, in pieces that are not smaller than they have to be.
  *run(given: Uint8Array, flush: number): Generator<Buffer> {
    let held: Buffer | null = null;
    for (const piece of this._run(given, flush)) {
      held = held === null ? piece : _concat([held, piece]);
      if (held.length < Z_DEFAULT_CHUNK) continue;
      yield held;
      held = null;
    }
    if (held !== null) yield held;
  }
  *_run(given: Uint8Array, flush: number): Generator<Buffer> {
    if (this.over) return;
    let input = given;
    if (this._mode === UNZIP) {
      input = this._detect(given, flush === Z_FINISH);
      if (this._mode === UNZIP) return;
    }
    const encodes = _isEncoder(this._mode);
    const slice = encodes ? _ENCODE_SLICE : _DECODE_SLICE;
    for (let at = 0; at < input.length && !this.surplus; at += slice) yield* this._pieces("push", input.subarray(at, at + slice));
    if (flush === Z_FINISH || this.surplus) {
      yield* this._pieces("finish", _NONE);
      this.over = true;
      this._id = null;
    } else if (encodes && flush !== Z_NO_FLUSH && flush !== Z_BLOCK) {
      yield* this._pieces("flush", _NONE);
    }
  }

  *_pieces(op: string, given: Uint8Array): Generator<Buffer> {
    let input = given;
    while (true) {
      this._id ??= String(_call(_NONE, "open", _isEncoder(this._mode) ? "deflate" : "inflate", _FORMAT[this._mode]));
      const answer = this._ask(input, op);
      if (answer.o) this.surplus = true;
      if (answer.d !== "") yield Buffer.from(answer.d, "base64");
      if (!answer.m) return;
      input = _NONE;
    }
  }
  _ask(input: Uint8Array, op: string): Answer {
    try {
      return _call(input, op, this._id as string) as Answer;
    } catch (e) {
      // The host has let go of it.
      this._id = null;
      this.over = true;
      throw e;
    }
  }

  /// What to read now that `given` came, once there is enough to tell gzip from zlib.
  _detect(given: Uint8Array, isLast: boolean): Uint8Array {
    const held = this._first === null ? given : _concat([Uint8Array.of(this._first), given]);
    if (held.length === 0 && !isLast) return _NONE;
    if (held.length === 1 && held[0] === 0x1f && !isLast) {
      this._first = held[0];
      return _NONE;
    }
    this._first = null;
    this._mode = held[0] === 0x1f && (held.length === 1 || held[1] === 0x8b) ? GUNZIP : INFLATE;
    return held;
  }

  close(): void {
    this.over = true;
    if (this._id !== null) _call(_NONE, "close", this._id);
    this._id = null;
  }
  reset(mode: number): void {
    this.close();
    this._mode = mode;
    this._first = null;
    this.over = this.surplus = false;
  }
}

// ---------------------------------------------------------------------------
// The streams
// ---------------------------------------------------------------------------

export interface ZlibOptions extends TransformOptions {
  flush?: number;
  finishFlush?: number;
  chunkSize?: number;
  windowBits?: number;
  level?: number;
  memLevel?: number;
  strategy?: number;
  dictionary?: unknown;
  info?: boolean;
  maxOutputLength?: number;
}

const _MAX_LENGTH = 0xffffffff;
const _setting = (value: unknown, name: string, low: number, high: number, usual: number): number => {
  if (value === undefined || Number.isNaN(value)) return usual;
  if (typeof value !== "number") throw invalidArgType(name, "of type number", value);
  if (!Number.isFinite(value)) throw outOfRange(name, "a finite number", value);
  if (value < low || value > high) throw outOfRange(name, ">= " + low + " and <= " + high, value);
  return value;
};

/// Marks a chunk that is there to flush what came before it.
const _flushFlag = Symbol("flushFlag");
interface Marker extends Uint8Array {
  [_flushFlag]?: number;
}

interface Handle {
  close(): void;
  writeSync(flush: number, input: Uint8Array, inputAt: number, length: number, out: Uint8Array, outAt: number, room: number): void;
}
/// The handle of `self`: takes all of its input at the first call, and fills `out` as often as there is more.
const _handleOf = (self: Zlib): Handle => {
  let pieces: Generator<Buffer> | null = null;
  let rest: Uint8Array = _NONE;
  return {
    close(): void { self._codec.close(); },
    writeSync(flush, input, inputAt, length, out, outAt, room): void {
      let left = room;
      try {
        pieces ??= self._codec.run(input.subarray(inputAt, inputAt + length), flush);
        while (left > 0) {
          if (rest.length === 0) {
            const { value, done } = pieces.next();
            if (done) {
              pieces = null;
              break;
            }
            rest = value;
          }
          const part = rest.subarray(0, left);
          out.set(part, outAt + room - left);
          left -= part.length;
          rest = rest.subarray(part.length);
        }
      } catch (e) {
        pieces = null;
        self.destroy(e);
      }
      self._writeState[0] = left;
      self._writeState[1] = 0;
    },
  };
};

export interface Zlib extends Transform {
  bytesWritten: number;
  _codec: Codec;
  _mode: number;
  _flushFlag: number;
  _finishFlushFlag: number;
  _maxOutputLength: number;
  _chunkSize: number;
  _level: number;
  _strategy: number;
  _info: boolean;
  /// What Node has here is the C++ object. `pngjs` and `minizlib` reach for it.
  _handle: Handle | null;
  _outBuffer: Buffer;
  _outOffset: number;
  _writeState: Uint32Array;
  _finish(pieces: Generator<Buffer>, isLast: boolean, callback: Done): void;
  _processChunk(chunk: Uint8Array, flushFlag: number, callback?: Done): Buffer | Uint8Array | undefined;
}
interface ZlibConstructor {
  new (options?: ZlibOptions | null): Zlib;
  (options?: ZlibOptions | null): Zlib;
  prototype: Zlib;
}

const _init = (self: Zlib, given: ZlibOptions | null | undefined, mode: number): void => {
  const options = given ?? {};
  const decodes = !_isEncoder(mode);
  if (options.dictionary !== undefined) throw _unsupported("The dictionary of node:zlib");
  self._outOffset = 0;
  self._chunkSize = _setting(options.chunkSize, "options.chunkSize", Z_MIN_CHUNK, Infinity, Z_DEFAULT_CHUNK);
  self._flushFlag = _setting(options.flush, "options.flush", Z_NO_FLUSH, Z_BLOCK, Z_NO_FLUSH);
  self._finishFlushFlag = _setting(options.finishFlush, "options.finishFlush", Z_NO_FLUSH, Z_BLOCK, Z_FINISH);
  self._maxOutputLength = _setting(options.maxOutputLength, "options.maxOutputLength", 1, _MAX_LENGTH, _MAX_LENGTH);
  // A window of 0 is the one that the data names.
  if (!(decodes && options.windowBits === 0)) _setting(options.windowBits, "options.windowBits", mode === GZIP ? 9 : Z_MIN_WINDOWBITS, Z_MAX_WINDOWBITS, Z_DEFAULT_WINDOWBITS);
  self._level = _setting(options.level, "options.level", Z_MIN_LEVEL, Z_MAX_LEVEL, Z_DEFAULT_LEVEL);
  _setting(options.memLevel, "options.memLevel", Z_MIN_MEMLEVEL, Z_MAX_MEMLEVEL, Z_DEFAULT_MEMLEVEL);
  self._strategy = _setting(options.strategy, "options.strategy", Z_DEFAULT_STRATEGY, Z_FIXED, Z_DEFAULT_STRATEGY);
  (Transform as unknown as AnyFn).call(self, options.encoding || options.objectMode || options.writableObjectMode
    ? { ...options, encoding: undefined, objectMode: false, writableObjectMode: false } : options);
  self._mode = mode;
  self._codec = new Codec(mode);
  self._info = !!options.info;
  self.bytesWritten = 0;
  self._handle = _handleOf(self);
  self._writeState = new Uint32Array(2);
};

/// The constructor of the streams of one mode.
const _make = (mode: number, name: string): ZlibConstructor => {
  const Made = function (this: Zlib, options?: ZlibOptions | null): Zlib | undefined {
    if (!(this instanceof Made)) return new Made(options);
    _init(this, options, mode);
    return undefined;
  } as unknown as ZlibConstructor;
  Object.defineProperty(Made, "name", { value: name });
  Object.setPrototypeOf(Made.prototype, _base.prototype);
  Object.setPrototypeOf(Made, _base);
  return Made;
};
const _base = function (): void {} as unknown as ZlibConstructor;
Object.setPrototypeOf(_base.prototype, Transform.prototype);
Object.setPrototypeOf(_base, Transform);

const _methods: ThisType<Zlib> & Record<string, unknown> = {
  _transform(this: Zlib, chunk: Marker, _encoding: string, callback: Done): void {
    const marked = chunk[_flushFlag];
    const isLast = this.writableEnded === true && this.writableLength === chunk.byteLength;
    // The last of the data is finished with at once, so that it can come out in one piece.
    const flag = marked !== undefined ? marked : isLast ? this._finishFlushFlag : this._flushFlag;
    this.bytesWritten += chunk.byteLength;
    // Never within the call that wrote it, as in Node, where another thread does it.
    const self = this;
    nextTick(() => self._finish(self._codec.run(chunk, flag), false, callback));
  },
  _flush(this: Zlib, callback: Done): void {
    const self = this;
    nextTick(() => self._finish(self._codec.run(_NONE, self._finishFlushFlag), true, callback));
  },
  /// Hands out `pieces`, as fast as they are read.
  _finish(this: Zlib, pieces: Generator<Buffer>, isLast: boolean, callback: Done): void {
    while (!this.destroyed) {
      let step: IteratorResult<Buffer>;
      try {
        step = pieces.next();
      } catch (e) {
        this.destroy(e);
        return;
      }
      if (step.done) {
        if (this._codec.surplus && !isLast && this.readableEnded !== true && !this._readableState.ended) this.push(null);
        return callback();
      }
      if (!this.push(step.value) && !isLast) {
        const self = this;
        const read = this._read;
        this._read = function (this: Zlib, size: number): void {
          self._read = read;
          self._finish(pieces, isLast, callback);
          read.call(this, size);
        };
        return;
      }
    }
    // Whoever waits for this chunk is told that the stream is gone.
    callback();
  },
  _final(callback: Done): void { callback(); },
  _destroy(this: Zlib, error: Error | null, callback: Done): void {
    this._codec.close();
    this._handle = null;
    callback(error);
  },
  /// All of a chunk at once, for packages that must not wait.
  _processChunk(this: Zlib, chunk: Uint8Array, flushFlag: number, callback?: Done): Buffer | undefined {
    if (typeof callback === "function") {
      this._finish(this._codec.run(chunk, flushFlag), false, callback);
      return undefined;
    }
    this.bytesWritten += chunk.byteLength;
    try {
      return _collect(this._codec, chunk, flushFlag, this._maxOutputLength);
    } catch (e) {
      this.destroy(e);
      throw e;
    } finally {
      this._handle?.close();
    }
  },
  flush(this: Zlib, given?: unknown, called?: unknown): void {
    const kind = typeof given === "number" ? given : Z_FULL_FLUSH;
    const callback = (typeof given === "function" ? given : called) as Done | undefined;
    if (this.writableFinished) {
      if (callback) nextTick(callback as AnyFn);
    } else if (this.writableEnded) {
      if (callback) this.once("end", callback as AnyFn);
    } else {
      const marker: Marker = Buffer.alloc(0);
      marker[_flushFlag] = kind;
      this.write(marker, "", callback);
    }
  },
  reset(this: Zlib): void {
    if (this.destroyed) throw coded("ERR_INTERNAL_ASSERTION", "zlib binding closed");
    this._codec.reset(this._mode);
  },
  params(this: Zlib, level: unknown, strategy: unknown, callback: Done): void {
    const wanted = _setting(level, "level", Z_MIN_LEVEL, Z_MAX_LEVEL, Z_DEFAULT_LEVEL);
    const how = _setting(strategy, "strategy", Z_DEFAULT_STRATEGY, Z_FIXED, Z_DEFAULT_STRATEGY);
    const isNew = wanted !== this._level || how !== this._strategy;
    this._level = wanted;
    this._strategy = how;
    // Every level gives the same, so there is nothing else to change.
    if (isNew) (this as unknown as { flush(kind: number, callback: Done): void }).flush(Z_SYNC_FLUSH, callback);
    else nextTick(callback as AnyFn);
  },
  close(this: Zlib, callback?: Done): void {
    if (callback) finished(this, callback);
    this.destroy();
  },
};
for (const [key, value] of Object.entries(_methods)) Object.defineProperty(_base.prototype, key, { value, writable: true, configurable: true, enumerable: true });
Object.defineProperty(_base.prototype, "bytesRead", {
  configurable: true, enumerable: true,
  get(this: Zlib): number { return this.bytesWritten; },
  set(this: Zlib, value: number) { this.bytesWritten = value; },
});
Object.defineProperty(_base.prototype, "_outBuffer", { configurable: true, get(this: Zlib): Buffer { return Buffer.allocUnsafe(this._chunkSize); } });
Object.defineProperty(_base.prototype, "_closed", { configurable: true, enumerable: true, get(this: Zlib): boolean { return this._handle === null; } });

export const Deflate = _make(DEFLATE, "Deflate");
export const Inflate = _make(INFLATE, "Inflate");
export const Gzip = _make(GZIP, "Gzip");
export const Gunzip = _make(GUNZIP, "Gunzip");
export const DeflateRaw = _make(DEFLATERAW, "DeflateRaw");
export const InflateRaw = _make(INFLATERAW, "InflateRaw");
export const Unzip = _make(UNZIP, "Unzip");

export const createDeflate = (options?: ZlibOptions): Zlib => new Deflate(options);
export const createInflate = (options?: ZlibOptions): Zlib => new Inflate(options);
export const createGzip = (options?: ZlibOptions): Zlib => new Gzip(options);
export const createGunzip = (options?: ZlibOptions): Zlib => new Gunzip(options);
export const createDeflateRaw = (options?: ZlibOptions): Zlib => new DeflateRaw(options);
export const createInflateRaw = (options?: ZlibOptions): Zlib => new InflateRaw(options);
export const createUnzip = (options?: ZlibOptions): Zlib => new Unzip(options);

// ---------------------------------------------------------------------------
// A whole value at once
// ---------------------------------------------------------------------------

const _tooLarge = (limit: number): CodedError => coded("ERR_BUFFER_TOO_LARGE", "Cannot create a Buffer larger than " + limit + " bytes", RangeError);

const _collect = (codec: Codec, input: Uint8Array, flush: number, limit: number): Buffer => {
  const pieces: Buffer[] = [];
  let length = 0;
  for (const piece of codec.run(input, flush)) {
    length += piece.length;
    if (length > limit) {
      codec.close();
      throw _tooLarge(limit);
    }
    pieces.push(piece);
  }
  return pieces.length === 1 ? pieces[0] : Buffer.concat(pieces, length);
};

const _whole = (Made: ZlibConstructor, value: unknown, options?: ZlibOptions): Buffer | { buffer: Buffer; engine: Zlib } => {
  const input = _bytes(value, "buffer");
  const engine = new Made(options);
  engine.bytesWritten = input.byteLength;
  let buffer: Buffer;
  try {
    buffer = _collect(engine._codec, input, engine._finishFlushFlag, engine._maxOutputLength);
  } finally {
    engine._codec.close();
  }
  return engine._info ? { buffer, engine } : buffer;
};

interface WholeSync {
  (value: unknown, options?: ZlibOptions): Buffer;
}
interface Whole {
  (value: unknown, options: ZlibOptions | AnyFn, callback?: AnyFn): void;
}
const _sync = (Made: ZlibConstructor): WholeSync => function (value, options): Buffer { return _whole(Made, value, options) as Buffer; };
const _async = (Made: ZlibConstructor): Whole => function (value, options, given): void {
  const callback = typeof options === "function" ? options : given;
  validateFunction(callback, "callback");
  // What is wrong with the arguments is thrown, and what is wrong with the data is given.
  const input = _bytes(value, "buffer");
  const engine = new Made(typeof options === "function" ? undefined : options);
  engine.bytesWritten = input.byteLength;
  // As a stream, whose work a timer or another request may come between.
  const pieces: Buffer[] = [];
  let length = 0;
  engine.on("error", (error: unknown) => { callback!(error); });
  engine.on("data", (chunk: unknown) => {
    length += (chunk as Buffer).length;
    if (length > engine._maxOutputLength) engine.destroy(_tooLarge(engine._maxOutputLength));
    else pieces.push(chunk as Buffer);
  });
  engine.on("end", () => {
    const buffer = pieces.length === 1 ? pieces[0] : Buffer.concat(pieces, length);
    engine.destroy();
    callback!(null, engine._info ? { buffer, engine } : buffer);
  });
  engine.end(input);
};

export const deflateSync = _sync(Deflate);
export const inflateSync = _sync(Inflate);
export const gzipSync = _sync(Gzip);
export const gunzipSync = _sync(Gunzip);
export const deflateRawSync = _sync(DeflateRaw);
export const inflateRawSync = _sync(InflateRaw);
export const unzipSync = _sync(Unzip);
export const deflate = _async(Deflate);
export const inflate = _async(Inflate);
export const gzip = _async(Gzip);
export const gunzip = _async(Gunzip);
export const deflateRaw = _async(DeflateRaw);
export const inflateRaw = _async(InflateRaw);
export const unzip = _async(Unzip);

let _table: Uint32Array | null = null;
export const crc32 = (data: unknown, value: unknown = 0): number => {
  const input = typeof data === "string" || ArrayBuffer.isView(data) ? _bytes(data, "data")
    : _bytes(undefined, "data");
  if (typeof value !== "number") throw invalidArgType("value", "of type number", value);
  if (!Number.isInteger(value) || value < 0 || value > _MAX_LENGTH) throw outOfRange("value", ">= 0 and <= " + _MAX_LENGTH, value);
  _table ??= Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let i = 0; i < 8; i++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    return c >>> 0;
  });
  let crc = ~value;
  for (let i = 0; i < input.length; i++) crc = _table[(crc ^ input[i]) & 0xff] ^ (crc >>> 8);
  return ~crc >>> 0;
};

// ---------------------------------------------------------------------------
// What is not there
// ---------------------------------------------------------------------------

const _none = (name: string): AnyFn => function (): never { throw _unsupported("node:zlib." + name); };
export const BrotliCompress = _none("BrotliCompress");
export const BrotliDecompress = _none("BrotliDecompress");
export const createBrotliCompress = _none("createBrotliCompress");
export const createBrotliDecompress = _none("createBrotliDecompress");
export const brotliCompress = _none("brotliCompress");
export const brotliCompressSync = _none("brotliCompressSync");
export const brotliDecompress = _none("brotliDecompress");
export const brotliDecompressSync = _none("brotliDecompressSync");
