// `node:string_decoder`, after Node's own: text decoded across `write` calls, so a multibyte
// character split over two buffers still comes out whole. Encodings are the buffer ones.
import { Buffer } from "node:buffer";
import { unknownEncoding } from "node:internal/errors";

type DecoderEncoding = "utf8" | "utf16le" | "latin1" | "base64" | "hex" | "ascii";

const _normalize = (encoding: unknown): DecoderEncoding => {
  const name = String(encoding ?? "utf8").toLowerCase().replace(/[-_]/g, "");
  if (name === "utf8") return "utf8";
  if (name === "utf16le" || name === "ucs2" || name === "ucs2le") return "utf16le";
  if (name === "latin1" || name === "binary") return "latin1";
  if (name === "ascii") return "ascii";
  if (name === "base64" || name === "base64url") return "base64";
  if (name === "hex") return "hex";
  throw unknownEncoding(encoding);
};

const _asBytes = (buffer: unknown): Uint8Array => {
  if (buffer instanceof ArrayBuffer) return new Uint8Array(buffer);
  if (ArrayBuffer.isView(buffer)) {
    const view = buffer as Uint8Array;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  const e = new TypeError("The \"buffer\" argument must be an instance of Buffer, TypedArray, or DataView") as Error & { code?: string };
  e.code = "ERR_INVALID_ARG_TYPE";
  throw e;
};

const _utf8Width = (first: number): number => {
  if (first < 128) return 1;
  if (first >= 194 && first <= 223) return 2;
  if (first >= 224 && first <= 239) return 3;
  if (first >= 240 && first <= 244) return 4;
  return 0;
};

export class StringDecoder {
  declare encoding: DecoderEncoding;
  declare lastNeed: number;
  declare lastTotal: number;
  declare lastChar: Buffer;
  private _pending: number[];
  constructor(encoding?: unknown) {
    this.encoding = _normalize(encoding ?? "utf8");
    this.lastNeed = 0;
    this.lastTotal = 0;
    this.lastChar = Buffer.alloc(4);
    this._pending = [];
  }

  private _note(bytes: number[], need: number, total: number): void {
    this.lastNeed = need;
    this.lastTotal = total;
    this.lastChar = Buffer.alloc(4);
    this.lastChar.set(bytes.slice(0, 4), 0);
  }

  write(buffer: unknown): string {
    const bytes = _asBytes(buffer);
    switch (this.encoding) {
      case "utf8": return this._writeUtf8(bytes);
      case "utf16le": return this._writeUtf16le(bytes);
      case "latin1": case "ascii": {
        const mask = this.encoding === "ascii" ? 127 : 255;
        let out = "";
        for (let i = 0; i < bytes.length; i += 4096) {
          out += String.fromCharCode(...bytes.subarray(i, i + 4096).map((b) => b & mask));
        }
        return out;
      }
      case "hex": {
        let out = "";
        for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
        return out;
      }
      case "base64": return this._writeBase64(bytes);
    }
  }

  private _writeUtf8(bytes: Uint8Array): string {
    const all = new Uint8Array(this._pending.length + bytes.length);
    all.set(this._pending, 0);
    all.set(bytes, this._pending.length);
    this._pending = [];
    if (all.length === 0) return "";
    // Where the last complete character ends: back over continuation bytes to its starter.
    let start = all.length - 1;
    while (start > 0 && start > all.length - 4 && (all[start] & 192) === 128) start--;
    const need = _utf8Width(all[start]);
    let cut = all.length;
    if (need > 0 && all.length - start < need) {
      let whole = true;
      for (let j = start + 1; j < all.length; j++) if ((all[j] & 192) !== 128) whole = false;
      if (whole) cut = start;
    }
    const done = all.subarray(0, cut);
    this._pending = [...all.subarray(cut)];
    if (this._pending.length > 0) {
      this._note(this._pending, need - this._pending.length, need);
    } else {
      this.lastNeed = 0;
      this.lastTotal = 0;
      if (done.length > 0) this._note([...done.subarray(Math.max(0, done.length - 4))], 0, 0);
    }
    return new TextDecoder().decode(done);
  }

  private _writeUtf16le(bytes: Uint8Array): string {
    const all = new Uint8Array(this._pending.length + bytes.length);
    all.set(this._pending, 0);
    all.set(bytes, this._pending.length);
    const even = all.length - (all.length % 2);
    this._pending = [...all.subarray(even)];
    if (this._pending.length > 0) {
      this._note(this._pending, 1, 2);
    } else {
      this.lastNeed = 0;
      this.lastTotal = 0;
      if (all.length > 0) this._note([...all.subarray(Math.max(0, even - 4), even)], 0, 0);
    }
    let out = "";
    for (let i = 0; i < even; i += 8192) {
      const codes: number[] = [];
      for (let j = i; j < Math.min(i + 8192, even); j += 2) codes.push(all[j] | (all[j + 1] << 8));
      out += String.fromCharCode(...codes);
    }
    return out;
  }

  private _writeBase64(bytes: Uint8Array): string {
    const all = [...this._pending, ...bytes];
    const complete = all.length - (all.length % 3);
    this._pending = all.slice(complete);
    if (this._pending.length > 0) {
      this._note(this._pending, 3 - this._pending.length, 3);
    } else {
      this.lastNeed = 0;
      this.lastTotal = 0;
    }
    if (complete === 0) return "";
    return new Uint8Array(all.slice(0, complete)).toBase64();
  }

  end(buffer?: unknown): string {
    let out = buffer === undefined ? "" : this.write(buffer);
    if (this.encoding === "utf8" && this._pending.length > 0) {
      out += "�";
      this._pending = [];
      this.lastNeed = 0;
      this.lastTotal = 0;
    } else if (this.encoding === "utf16le" && this._pending.length > 0) {
      this._pending = [];
      this.lastNeed = 0;
      this.lastTotal = 0;
    } else if (this.encoding === "base64" && this._pending.length > 0) {
      out += new Uint8Array(this._pending).toBase64();
      this._pending = [];
      this.lastNeed = 0;
      this.lastTotal = 0;
    }
    return out;
  }
}

const _namespace = { StringDecoder };
export default _namespace;
