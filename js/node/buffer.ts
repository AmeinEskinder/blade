// `node:buffer`, after Node's own: bytes with encodings, pooling-free. Every allocation is
// exactly sized, so no test or program can observe a pool; slices share memory like Node's.
import { callable } from "node:internal/callable";
import { inspectCustom } from "node:internal/errors";
import { invalidArgType, notImplemented, outOfRange, unknownEncoding } from "node:internal/errors";

type Encoding = "utf8" | "hex" | "base64" | "base64url" | "latin1" | "ascii" | "ucs2";

const _normalize = (encoding: unknown): Encoding => {
  const name = String(encoding ?? "utf8").toLowerCase();
  if (name === "utf8" || name === "utf-8") return "utf8";
  if (name === "hex") return "hex";
  if (name === "base64") return "base64";
  if (name === "base64url") return "base64url";
  if (name === "latin1" || name === "binary") return "latin1";
  if (name === "ascii") return "ascii";
  if (name === "ucs2" || name === "ucs-2" || name === "utf16le" || name === "utf-16le") return "ucs2";
  throw unknownEncoding(encoding);
};

const isEncoding = (encoding: unknown): boolean => {
  try { _normalize(encoding); return true; } catch { return false; }
};

const _utf8Encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const _utf8Decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

const _hexEncode = (bytes: Uint8Array): string => bytes.toHex();
const _hexDecode = (text: string): Uint8Array => {
  const clean = text.replace(/\s/g, "");
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    const pair = clean.slice(i * 2, i * 2 + 2);
    if (!/^[0-9a-fA-F]{2}$/.test(pair)) return out.slice(0, i);
    out[i] = parseInt(pair, 16);
  }
  return out;
};

const _base64Encode = (bytes: Uint8Array): string => bytes.toBase64();
const _base64Decode = (text: string, url: boolean): Uint8Array => {
  const clean = text.replace(/[\t\n\f\r ]/g, "");
  try {
    return url
      ? Uint8Array.fromBase64(clean, { alphabet: "base64url", lastChunkHandling: "loose" })
      : Uint8Array.fromBase64(clean, { lastChunkHandling: "loose" });
  } catch {
    return new Uint8Array(0);
  }
};
const _base64urlEncode = (bytes: Uint8Array): string => bytes.toBase64({ alphabet: "base64url", omitPadding: true });

const _latin1Encode = (text: string): Uint8Array => {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 255;
  return out;
};
const _stringDecode = (bytes: Uint8Array, mask: number): string => {
  let out = "";
  for (let i = 0; i < bytes.length; i += 4096) {
    out += String.fromCharCode(...bytes.subarray(i, i + 4096).map((b) => b & mask));
  }
  return out;
};

const _asciiEncode = (text: string): Uint8Array => {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 127;
  return out;
};

const _ucs2Encode = (text: string): Uint8Array => {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[i * 2] = code & 255;
    out[i * 2 + 1] = code >> 8;
  }
  return out;
};
const _ucs2Decode = (bytes: Uint8Array): string => {
  const even = bytes.length - (bytes.length % 2);
  let out = "";
  for (let i = 0; i < even; i += 8192) {
    const codes: number[] = [];
    for (let j = i; j < Math.min(i + 8192, even); j += 2) codes.push(bytes[j] | (bytes[j + 1] << 8));
    out += String.fromCharCode(...codes);
  }
  return out;
};

const _encode = (text: string, encoding: Encoding): Uint8Array => {
  switch (encoding) {
    case "utf8": return _utf8Encode(text);
    case "hex": return _hexDecode(text);
    case "base64": return _base64Decode(text, false);
    case "base64url": return _base64Decode(text, true);
    case "latin1": return _latin1Encode(text);
    case "ascii": return _asciiEncode(text);
    case "ucs2": return _ucs2Encode(text);
  }
};

const _decode = (bytes: Uint8Array, encoding: Encoding): string => {
  switch (encoding) {
    case "utf8": return _utf8Decode(bytes);
    case "hex": return _hexEncode(bytes);
    case "base64": return _base64Encode(bytes);
    case "base64url": return _base64urlEncode(bytes);
    case "latin1": return _stringDecode(bytes, 255);
    case "ascii": return _stringDecode(bytes, 127);
    case "ucs2": return _ucs2Decode(bytes);
  }
};

export const kMaxLength = 2147483647;
export const kStringMaxLength = 536870888;
export const constants = { MAX_LENGTH: kMaxLength, MAX_STRING_LENGTH: kStringMaxLength };
export let INSPECT_MAX_BYTES = 50;
const setInspectMaxBytes = (value: unknown): void => {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 0) throw outOfRange("INSPECT_MAX_BYTES", ">= 0", value);
  INSPECT_MAX_BYTES = n;
};

const _checkSize = (size: unknown): number => {
  if (typeof size !== "number") throw invalidArgType("size", "of type number", size);
  if (!Number.isInteger(size) || size < 0) throw outOfRange("size", "a non-negative integer", size);
  if (size > kMaxLength) throw outOfRange("size", "<= " + kMaxLength, size);
  return size;
};

class _Buffer extends Uint8Array {
  constructor(arg?: number | string | ArrayBuffer | SharedArrayBuffer | ArrayLike<number> | ArrayBufferView, encodingOrOffset?: string | number, length?: number) {
    if (typeof arg === "number") {
      super(_checkSize(arg));
    } else if (typeof arg === "string") {
      super(_encode(arg, _normalize(encodingOrOffset)));
    } else if (arg instanceof ArrayBuffer) {
      super(arg, (encodingOrOffset as number | undefined) ?? 0, length);
    } else if (typeof SharedArrayBuffer !== "undefined" && arg instanceof SharedArrayBuffer) {
      super(arg as unknown as ArrayBuffer, (encodingOrOffset as number | undefined) ?? 0, length);
    } else if (ArrayBuffer.isView(arg)) {
      const view = arg as unknown as { buffer: ArrayBuffer; byteOffset: number; byteLength: number; length?: number };
      const count = typeof view.length === "number" ? view.length : view.byteLength;
      super(count);
      this.set(new Uint8Array(view.buffer, view.byteOffset, count));
    } else if (arg !== undefined && arg !== null && typeof (arg as ArrayLike<number>).length === "number") {
      const array = arg as ArrayLike<number>;
      super(array.length);
      for (let i = 0; i < array.length; i++) this[i] = (array[i] as number) & 255;
    } else if (arg === undefined) {
      super(0);
    } else {
      throw invalidArgType("value", "of type string, ArrayBuffer, Array, or Array-like", arg);
    }
  }

  static from(value: unknown, encodingOrOffset?: unknown, length?: number): Buffer {
    if (typeof value === "string") return new _Buffer(value, (encodingOrOffset as string) ?? "utf8");
    if (typeof value === "number") throw invalidArgType("value", "not of type number", value);
    if (value instanceof ArrayBuffer || (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer)) {
      return new _Buffer(value, encodingOrOffset as number | undefined, length);
    }
    if (ArrayBuffer.isView(value)) return new _Buffer(value);
    if (value !== null && value !== undefined && typeof (value as ArrayLike<number>).length === "number") {
      return new _Buffer(value as ArrayLike<number>);
    }
    throw invalidArgType("value", "of type string, ArrayBuffer, Array, or Array-like", value);
  }

  static alloc(size: number, fill?: string | number | Uint8Array, encoding?: string): Buffer {
    const out = new _Buffer(_checkSize(size));
    if (fill !== undefined) out.fill(fill as string, 0, out.length, encoding);
    return out;
  }

  static allocUnsafe(size: number): Buffer {
    return new _Buffer(_checkSize(size));
  }

  static allocUnsafeSlow(size: number): Buffer {
    return new _Buffer(_checkSize(size));
  }

  static byteLength(value: string | Uint8Array | ArrayBuffer | ArrayBufferView, encoding?: string): number {
    if (typeof value === "string") {
      try {
        return _encode(value, _normalize(encoding ?? "utf8")).length;
      } catch {
        return _utf8Encode(value).length;
      }
    }
    if (value instanceof ArrayBuffer || (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer)) return value.byteLength;
    if (ArrayBuffer.isView(value)) return (value as Uint8Array).byteLength;
    throw invalidArgType("value", "of type string, ArrayBuffer, or ArrayBufferView", value);
  }

  static isBuffer(value: unknown): boolean {
    return value instanceof Buffer;
  }

  static compare(a: Uint8Array, b: Uint8Array): number {
    if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b)) throw invalidArgType("buf", "an instance of Buffer or Uint8Array", a);
    const x = new Uint8Array((a as Uint8Array).buffer, (a as Uint8Array).byteOffset, (a as Uint8Array).length);
    const y = new Uint8Array((b as Uint8Array).buffer, (b as Uint8Array).byteOffset, (b as Uint8Array).length);
    const n = Math.min(x.length, y.length);
    for (let i = 0; i < n; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
    return x.length === y.length ? 0 : x.length < y.length ? -1 : 1;
  }

  static concat(list: Uint8Array[], totalLength?: number): Buffer {
    if (!Array.isArray(list)) throw invalidArgType("list", "an instance of Array", list);
    for (const item of list) {
      if (!ArrayBuffer.isView(item)) throw invalidArgType("list", "an Array of Buffers", item);
    }
    const total = totalLength ?? list.reduce((n, item) => n + (item as Uint8Array).length, 0);
    if (totalLength !== undefined && (typeof totalLength !== "number" || !Number.isInteger(totalLength) || totalLength < 0)) {
      throw outOfRange("totalLength", "a non-negative integer", totalLength);
    }
    const out = new _Buffer(total);
    let at = 0;
    for (const item of list) {
      const bytes = item as Uint8Array;
      const n = Math.min(bytes.length, total - at);
      out.set(bytes.subarray(0, n), at);
      at += n;
    }
    return out;
  }

  static isEncoding = isEncoding;
  static get INSPECT_MAX_BYTES(): number { return INSPECT_MAX_BYTES; }
  static set INSPECT_MAX_BYTES(value: unknown) { setInspectMaxBytes(value); }

  indexOf(value: string | number | Uint8Array, byteOffset?: number | string, encoding?: string): number {
    return this._indexOf(value, byteOffset, encoding, false);
  }

  lastIndexOf(value: string | number | Uint8Array, byteOffset?: number | string, encoding?: string): number {
    return this._indexOf(value, byteOffset, encoding, true);
  }

  includes(value: string | number | Uint8Array, byteOffset?: number | string, encoding?: string): boolean {
    return this._indexOf(value, byteOffset, encoding, false) >= 0;
  }

  private _indexOf(value: string | number | Uint8Array, byteOffset: number | string | undefined, encoding: string | undefined, last: boolean): number {
    let needle: Uint8Array;
    let unit = 1;
    if (typeof value === "number") {
      needle = new Uint8Array([value & 255]);
    } else if (typeof value === "string") {
      let enc = encoding;
      if (typeof byteOffset === "string") enc = byteOffset;
      const name = _normalize(enc ?? "utf8");
      if (name === "ucs2") unit = 2;
      needle = _encode(value, name);
    } else if (ArrayBuffer.isView(value)) {
      needle = new Uint8Array((value as Uint8Array).buffer, (value as Uint8Array).byteOffset, (value as Uint8Array).length);
    } else {
      throw invalidArgType("value", "of type string, number, Buffer, or Uint8Array", value);
    }
    let at = typeof byteOffset === "number" ? byteOffset : (last ? this.length : 0);
    if (at < 0) at = Math.max(0, this.length + at);
    if (needle.length === 0) return last ? Math.min(at, this.length) : Math.min(at, this.length);
    const step = unit === 2 ? 2 : 1;
    if (unit === 2) at -= at % 2;
    if (!last) {
      for (let i = at; i + needle.length <= this.length; i += step) {
        let found = true;
        for (let j = 0; j < needle.length; j++) if (this[i + j] !== needle[j]) { found = false; break; }
        if (found) return i;
      }
      return -1;
    }
    for (let i = Math.min(at, this.length - needle.length); i >= 0; i -= step) {
      let found = true;
      for (let j = 0; j < needle.length; j++) if (this[i + j] !== needle[j]) { found = false; break; }
      if (found) return i;
    }
    return -1;
  }

  compare(target: Uint8Array, targetStart?: number, targetEnd?: number, sourceStart?: number, sourceEnd?: number): number {
    if (!ArrayBuffer.isView(target)) throw invalidArgType("target", "an instance of Buffer or Uint8Array", target);
    const a = this.subarray(sourceStart ?? 0, sourceEnd ?? this.length);
    const b = (target as Uint8Array).subarray(targetStart ?? 0, targetEnd ?? (target as Uint8Array).length);
    return Buffer.compare(a, b);
  }

  equals(other: Uint8Array): boolean {
    if (!ArrayBuffer.isView(other)) throw invalidArgType("other", "an instance of Buffer or Uint8Array", other);
    if ((other as Uint8Array).length !== this.length) return false;
    return Buffer.compare(this, other as Uint8Array) === 0;
  }

  copy(target: Uint8Array, targetStart = 0, sourceStart = 0, sourceEnd: number = this.length): number {
    if (!ArrayBuffer.isView(target)) throw invalidArgType("target", "an instance of Buffer or Uint8Array", target);
    const end = Math.min(sourceEnd, this.length);
    const n = Math.min(end - sourceStart, (target as Uint8Array).length - targetStart);
    if (n <= 0) return 0;
    (target as Uint8Array).set(this.subarray(sourceStart, sourceStart + n).slice(), targetStart);
    return n;
  }

  slice(start?: number, end?: number): Buffer {
    return this.subarray(start, end) as Buffer;
  }

  toString(encoding?: string, start = 0, end: number = this.length): string {
    return _decode(this.subarray(Math.max(0, start), Math.min(this.length, end)), _normalize(encoding ?? "utf8"));
  }

  write(text: string, offset?: number | string, length?: number | string, encoding?: string): number {
    if (typeof offset === "string") { encoding = offset; offset = 0; length = this.length; }
    else if (typeof length === "string") { encoding = length; length = this.length; }
    const at = offset ?? 0;
    const bytes = _encode(String(text), _normalize(encoding ?? "utf8"));
    const n = Math.min(bytes.length, length ?? this.length, this.length - at);
    if (n <= 0 || at < 0 || at >= this.length) return 0;
    this.set(bytes.subarray(0, n), at);
    return n;
  }

  fill(value: string | number | Uint8Array, offset = 0, end: number = this.length, encoding?: string): this {
    const to = Math.min(end, this.length);
    if (typeof value === "number") {
      const byte = value & 255;
      for (let i = Math.max(0, offset); i < to; i++) this[i] = byte;
    } else {
      const pattern = typeof value === "string" ? _encode(value, _normalize(encoding ?? "utf8")) : new Uint8Array((value as Uint8Array).buffer, (value as Uint8Array).byteOffset, (value as Uint8Array).length);
      if (pattern.length === 0) return this;
      for (let i = Math.max(0, offset); i < to; i++) this[i] = pattern[(i - offset) % pattern.length];
    }
    return this;
  }

  toJSON(): { type: string; data: number[] } {
    return { type: "Buffer", data: [...this] };
  }

  [inspectCustom](_depth: unknown, _options: unknown): string {
    const shown = this.subarray(0, Math.min(this.length, INSPECT_MAX_BYTES));
    let out = "<Buffer " + [...shown].map((b) => b.toString(16).padStart(2, "0")).join(" ");
    if (this.length > INSPECT_MAX_BYTES) out += " ... " + (this.length - INSPECT_MAX_BYTES) + " more bytes";
    return out + ">";
  }

  swap16(): this {
    if (this.length % 2 !== 0) throw outOfRange("length", "a multiple of 2", this.length);
    for (let i = 0; i < this.length; i += 2) { const t = this[i]; this[i] = this[i + 1]; this[i + 1] = t; }
    return this;
  }

  swap32(): this {
    if (this.length % 4 !== 0) throw outOfRange("length", "a multiple of 4", this.length);
    for (let i = 0; i < this.length; i += 4) {
      const a = this[i]; const b = this[i + 1]; const c = this[i + 2]; const d = this[i + 3];
      this[i] = d; this[i + 1] = c; this[i + 2] = b; this[i + 3] = a;
    }
    return this;
  }

  swap64(): this {
    if (this.length % 8 !== 0) throw outOfRange("length", "a multiple of 8", this.length);
    for (let i = 0; i < this.length; i += 8) {
      for (let j = 0; j < 4; j++) { const t = this[i + j]; this[i + j] = this[i + 7 - j]; this[i + 7 - j] = t; }
    }
    return this;
  }

  private _bytes(offset: number, bytes: number): DataView {
    return new DataView(this.buffer, this.byteOffset + offset, bytes);
  }

  /// Reads fail with ERR_OUT_OF_RANGE wherever the range is wrong.
  private _readView(offset: number, bytes: number): DataView {
    if (!Number.isInteger(offset) || offset < 0 || offset + bytes > this.length) {
      throw outOfRange("offset", ">= 0 and <= " + Math.max(0, this.length - bytes), offset);
    }
    return this._bytes(offset, bytes);
  }

  /// Writes fail with ERR_OUT_OF_RANGE for a bad offset, and with
  /// ERR_BUFFER_OUT_OF_BOUNDS when a good offset overruns the end.
  private _writeView(offset: number, bytes: number): DataView {
    if (!Number.isInteger(offset) || offset < 0 || offset >= this.length) {
      throw outOfRange("offset", ">= 0 and <= " + (this.length - 1), offset);
    }
    if (offset + bytes > this.length) {
      const e = new RangeError("Attempt to access memory outside buffer bounds") as Error & { code?: string };
      e.code = "ERR_BUFFER_OUT_OF_BOUNDS";
      throw e;
    }
    return this._bytes(offset, bytes);
  }

  readUIntBE(offset: number, byteLength: number): number { return this._readUInt(offset, byteLength, false); }
  readUIntLE(offset: number, byteLength: number): number { return this._readUInt(offset, byteLength, true); }
  readIntBE(offset: number, byteLength: number): number { return this._readInt(offset, byteLength, false); }
  readIntLE(offset: number, byteLength: number): number { return this._readInt(offset, byteLength, true); }
  private _readUInt(offset: number, byteLength: number, little: boolean): number {
    if (!Number.isInteger(byteLength) || byteLength < 1 || byteLength > 6) {
      throw outOfRange("byteLength", ">= 1 and <= 6", byteLength);
    }
    const view = this._readView(offset, byteLength);
    let value = 0;
    for (let i = 0; i < byteLength; i++) value = value * 256 + view.getUint8(little ? byteLength - 1 - i : i);
    return value;
  }
  private _readInt(offset: number, byteLength: number, little: boolean): number {
    const unsigned = this._readUInt(offset, byteLength, little);
    const bits = byteLength * 8;
    return unsigned >= 2 ** (bits - 1) ? unsigned - 2 ** bits : unsigned;
  }
  writeUIntBE(value: number, offset: number, byteLength: number): number { return this._writeUInt(value, offset, byteLength, false); }
  writeUIntLE(value: number, offset: number, byteLength: number): number { return this._writeUInt(value, offset, byteLength, true); }
  writeIntBE(value: number, offset: number, byteLength: number): number { return this._writeInt(value, offset, byteLength, false); }
  writeIntLE(value: number, offset: number, byteLength: number): number { return this._writeInt(value, offset, byteLength, true); }
  private _writeUInt(value: number, offset: number, byteLength: number, little: boolean): number {
    if (!Number.isInteger(byteLength) || byteLength < 1 || byteLength > 6) {
      throw outOfRange("byteLength", ">= 1 and <= 6", byteLength);
    }
    const view = this._writeView(offset, byteLength);
    for (let i = 0; i < byteLength; i++) view.setUint8(little ? byteLength - 1 - i : i, Math.floor(value / 256 ** i) % 256);
    return offset + byteLength;
  }
  private _writeInt(value: number, offset: number, byteLength: number, little: boolean): number {
    const bits = byteLength * 8;
    return this._writeUInt(value < 0 ? value + 2 ** bits : value, offset, byteLength, little);
  }
  readUInt8(offset = 0): number { return this._readView(offset, 1).getUint8(0); }
  readUInt16LE(offset = 0): number { return this._readView(offset, 2).getUint16(0, true); }
  readUInt16BE(offset = 0): number { return this._readView(offset, 2).getUint16(0, false); }
  readUInt32LE(offset = 0): number { return this._readView(offset, 4).getUint32(0, true); }
  readUInt32BE(offset = 0): number { return this._readView(offset, 4).getUint32(0, false); }
  readInt8(offset = 0): number { return this._readView(offset, 1).getInt8(0); }
  readInt16LE(offset = 0): number { return this._readView(offset, 2).getInt16(0, true); }
  readInt16BE(offset = 0): number { return this._readView(offset, 2).getInt16(0, false); }
  readInt32LE(offset = 0): number { return this._readView(offset, 4).getInt32(0, true); }
  readInt32BE(offset = 0): number { return this._readView(offset, 4).getInt32(0, false); }
  readBigUInt64LE(offset = 0): bigint { return this._readView(offset, 8).getBigUint64(0, true); }
  readBigUInt64BE(offset = 0): bigint { return this._readView(offset, 8).getBigUint64(0, false); }
  readBigInt64LE(offset = 0): bigint { return this._readView(offset, 8).getBigInt64(0, true); }
  readBigInt64BE(offset = 0): bigint { return this._readView(offset, 8).getBigInt64(0, false); }
  readFloatLE(offset = 0): number { return this._readView(offset, 4).getFloat32(0, true); }
  readFloatBE(offset = 0): number { return this._readView(offset, 4).getFloat32(0, false); }
  readDoubleLE(offset = 0): number { return this._readView(offset, 8).getFloat64(0, true); }
  readDoubleBE(offset = 0): number { return this._readView(offset, 8).getFloat64(0, false); }

  writeUInt8(value: number, offset = 0): number { this._writeView(offset, 1).setUint8(0, value); return offset + 1; }
  writeUInt16LE(value: number, offset = 0): number { this._writeView(offset, 2).setUint16(0, value, true); return offset + 2; }
  writeUInt16BE(value: number, offset = 0): number { this._writeView(offset, 2).setUint16(0, value, false); return offset + 2; }
  writeUInt32LE(value: number, offset = 0): number { this._writeView(offset, 4).setUint32(0, value, true); return offset + 4; }
  writeUInt32BE(value: number, offset = 0): number { this._writeView(offset, 4).setUint32(0, value, false); return offset + 4; }
  writeInt8(value: number, offset = 0): number { this._writeView(offset, 1).setInt8(0, value); return offset + 1; }
  writeInt16LE(value: number, offset = 0): number { this._writeView(offset, 2).setInt16(0, value, true); return offset + 2; }
  writeInt16BE(value: number, offset = 0): number { this._writeView(offset, 2).setInt16(0, value, false); return offset + 2; }
  writeInt32LE(value: number, offset = 0): number { this._writeView(offset, 4).setInt32(0, value, true); return offset + 4; }
  writeInt32BE(value: number, offset = 0): number { this._writeView(offset, 4).setInt32(0, value, false); return offset + 4; }
  writeBigUInt64LE(value: bigint, offset = 0): number { this._writeView(offset, 8).setBigUint64(0, value, true); return offset + 8; }
  writeBigUInt64BE(value: bigint, offset = 0): number { this._writeView(offset, 8).setBigUint64(0, value, false); return offset + 8; }
  writeBigInt64LE(value: bigint, offset = 0): number { this._writeView(offset, 8).setBigInt64(0, value, true); return offset + 8; }
  writeBigInt64BE(value: bigint, offset = 0): number { this._writeView(offset, 8).setBigInt64(0, value, false); return offset + 8; }
  writeFloatLE(value: number, offset = 0): number { this._writeView(offset, 4).setFloat32(0, value, true); return offset + 4; }
  writeFloatBE(value: number, offset = 0): number { this._writeView(offset, 4).setFloat32(0, value, false); return offset + 4; }
  writeDoubleLE(value: number, offset = 0): number { this._writeView(offset, 8).setFloat64(0, value, true); return offset + 8; }
  writeDoubleBE(value: number, offset = 0): number { this._writeView(offset, 8).setFloat64(0, value, false); return offset + 8; }
}

export type Buffer = _Buffer;
interface _Callable { (...args: unknown[]): Buffer; poolSize: number }
export const Buffer = callable(_Buffer, "Buffer", (_self, args) => new _Buffer(...(args as [number]))) as typeof _Buffer & _Callable;
Buffer.poolSize = 0;

export class SlowBuffer extends Buffer {
  constructor(size: unknown) {
    const bytes = Buffer.allocUnsafeSlow(_checkSize(size) as number);
    super(bytes.buffer, bytes.byteOffset, bytes.length);
  }
}

export const isAscii = (input: Uint8Array | string): boolean => {
  const bytes = typeof input === "string" ? _utf8Encode(input) : new Uint8Array((input as Uint8Array).buffer, (input as Uint8Array).byteOffset, (input as Uint8Array).length);
  return bytes.every((b) => b < 128);
};

export const isUtf8 = (input: Uint8Array | string): boolean => {
  const bytes = typeof input === "string" ? _utf8Encode(input) : new Uint8Array((input as Uint8Array).buffer, (input as Uint8Array).byteOffset, (input as Uint8Array).length);
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    const width = b < 128 ? 1 : b >= 194 && b <= 223 ? 2 : b >= 224 && b <= 239 ? 3 : b >= 240 && b <= 244 ? 4 : 0;
    if (width === 0) return false;
    for (let j = 1; j < width; j++) if ((bytes[i + j] & 192) !== 128) return false;
    i += width;
  }
  return true;
};

const _transcodeError = (code: "U_ILLEGAL_ARGUMENT_ERROR" | "U_INVALID_CHAR_FOUND"): Error => {
  const e = new Error("Unable to transcode Buffer [" + code + "]") as Error & { code?: string };
  e.code = code;
  return e;
};

/// The bytes as text: substitutions like ICU's, errors only for truncated pairs and lone surrogates.
const _transcodeDecode = (bytes: Uint8Array, from: Encoding): string => {
  if (from === "utf8") return new TextDecoder("utf-8").decode(bytes);
  if (from === "ucs2") {
    if (bytes.length % 2 !== 0) throw _transcodeError("U_INVALID_CHAR_FOUND");
    const units = new Array<string>(bytes.length / 2);
    for (let i = 0, j = 0; i < bytes.length; i += 2, j++) {
      const unit = bytes[i] | (bytes[i + 1] << 8);
      if (unit >= 0xd800 && unit <= 0xdbff) {
        if (i + 2 >= bytes.length) throw _transcodeError("U_INVALID_CHAR_FOUND");
        const next = bytes[i + 2] | (bytes[i + 3] << 8);
        if (next < 0xdc00 || next > 0xdfff) throw _transcodeError("U_INVALID_CHAR_FOUND");
        units[j] = String.fromCharCode(unit, next);
        i += 2;
      } else if (unit >= 0xdc00 && unit <= 0xdfff) {
        throw _transcodeError("U_INVALID_CHAR_FOUND");
      } else {
        units[j] = String.fromCharCode(unit);
      }
    }
    return units.join("");
  }
  const ascii = from === "ascii";
  const out = new Array<string>(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out[i] = ascii && b > 127 ? "�" : String.fromCharCode(b);
  }
  return out.join("");
};

/// Text as the target encoding: unmappable characters become `?`.
const _transcodeEncode = (text: string, to: Encoding): number[] => {
  if (to === "utf8") return [...new TextEncoder().encode(text)];
  if (to === "ucs2") {
    const out: number[] = [];
    for (let i = 0; i < text.length; i++) {
      const unit = text.charCodeAt(i);
      out.push(unit & 255, (unit >> 8) & 255);
    }
    return out;
  }
  const limit = to === "ascii" ? 127 : 255;
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > limit || (code >= 0xd800 && code <= 0xdfff)) {
      out.push(63);
      continue;
    }
    out.push(code);
  }
  return out;
};

export const transcode = (source: unknown, fromEnc: string, toEnc: string): Buffer => {
  if (!ArrayBuffer.isView(source)) throw invalidArgType("source", "an instance of Buffer or Uint8Array", source);
  let from: Encoding;
  let to: Encoding;
  try {
    from = _normalize(fromEnc);
    to = _normalize(toEnc);
  } catch {
    throw _transcodeError("U_ILLEGAL_ARGUMENT_ERROR");
  }
  if (from !== "utf8" && from !== "ucs2" && from !== "ascii" && from !== "latin1") {
    throw _transcodeError("U_ILLEGAL_ARGUMENT_ERROR");
  }
  if (to !== "utf8" && to !== "ucs2" && to !== "ascii" && to !== "latin1") {
    throw _transcodeError("U_ILLEGAL_ARGUMENT_ERROR");
  }
  const view = source as unknown as { buffer: ArrayBuffer; byteOffset: number; byteLength: number };
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  return Buffer.from(_transcodeEncode(_transcodeDecode(bytes, from), to));
};

export const resolveObjectURL = (_id: unknown): never => {
  throw notImplemented("resolveObjectURL");
};

const _atob = atob;
const _btoa = btoa;
const _Blob = Blob;
const _File = File;
export { _atob as atob, _btoa as btoa, _Blob as Blob, _File as File };

const _namespace = {
  Buffer, SlowBuffer, isAscii, isUtf8, transcode, resolveObjectURL,
  kMaxLength, kStringMaxLength, constants, Blob, File, atob, btoa,
  get INSPECT_MAX_BYTES(): number { return INSPECT_MAX_BYTES; },
};

export default _namespace;
