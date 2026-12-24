// `node:punycode`, after Node's own: the RFC 3492 bootstring codec behind international domain
// names, plus the UCS-2 helpers. Pure arithmetic over code points; no platform in it.
import { invalidArgType } from "node:internal/errors";

const base = 36;
const tMin = 1;
const tMax = 26;
const skew = 38;
const damp = 700;
const initialBias = 72;
const initialN = 128;
const delimiter = "-";
const maxInt = 2147483647;

const _basic = (code: number): boolean => code < 128;

const _digit = (code: number): number => {
  if (code >= 48 && code <= 57) return code - 22;
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 97;
  return base;
};

const _encodeDigit = (digit: number): number => digit + 22 + 75 * (digit < 26 ? 1 : 0);

const _adapt = (delta: number, numPoints: number, firstTime: boolean): number => {
  let d = firstTime ? Math.floor(delta / damp) : delta >> 1;
  d += Math.floor(d / numPoints);
  let k = 0;
  while (d > ((base - tMin) * tMax) >> 1) {
    d = Math.floor(d / (base - tMin));
    k += base;
  }
  return k + Math.floor(((base - tMin + 1) * d) / (d + skew));
};

export const ucs2 = {
  decode(text: unknown): number[] {
    if (typeof text !== "string") throw invalidArgType("string", "of type string", text);
    const out: number[] = [];
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          out.push((code - 0xd800) * 0x400 + (next - 0xdc00) + 0x10000);
          i++;
          continue;
        }
      }
      out.push(code);
    }
    return out;
  },
  encode(codes: unknown): string {
    if (!Array.isArray(codes)) throw invalidArgType("codePoints", "an instance of Array", codes);
    return String.fromCodePoint(...(codes as number[]));
  },
};

export const decode = (input: unknown): string => {
  if (typeof input !== "string") throw invalidArgType("input", "of type string", input);
  const out: number[] = [];
  const basic = input.lastIndexOf(delimiter);
  for (let i = 0; i < (basic < 0 ? 0 : basic); i++) {
    const code = input.charCodeAt(i);
    if (!_basic(code)) throw new RangeError("Invalid punycode input");
    out.push(code);
  }
  let i = basic < 0 ? 0 : basic + 1;
  let n = initialN;
  let bias = initialBias;
  let pos = 0;
  while (i < input.length) {
    const oldi = pos;
    let w = 1;
    for (let k = base; ; k += base) {
      if (i >= input.length) throw new RangeError("Invalid punycode input");
      const digit = _digit(input.charCodeAt(i++));
      if (digit >= base) throw new RangeError("Invalid punycode input");
      if (digit > Math.floor((maxInt - pos) / w)) throw new RangeError("Integer overflow in punycode input");
      pos += digit * w;
      const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
      if (digit < t) break;
      if (w > Math.floor(maxInt / (base - t))) throw new RangeError("Integer overflow in punycode input");
      w *= base - t;
    }
    const count = out.length + 1;
    bias = _adapt(pos - oldi, count, oldi === 0);
    if (Math.floor(pos / count) > maxInt - n) throw new RangeError("Integer overflow in punycode input");
    n += Math.floor(pos / count);
    pos %= count;
    out.splice(pos++, 0, n);
  }
  return String.fromCodePoint(...out);
};

export const encode = (input: unknown): string => {
  if (typeof input !== "string") throw invalidArgType("input", "of type string", input);
  const codes = ucs2.decode(input);
  let basic = "";
  for (const code of codes) if (_basic(code)) basic += String.fromCharCode(code);
  let out = basic.length > 0 ? basic + delimiter : "";
  let n = initialN;
  let delta = 0;
  let bias = initialBias;
  let handled = basic.length;
  while (handled < codes.length) {
    let m = maxInt;
    for (const code of codes) if (code >= n && code < m) m = code;
    if (m - n > Math.floor((maxInt - delta) / (handled + 1))) throw new RangeError("Integer overflow in punycode input");
    delta += (m - n) * (handled + 1);
    n = m;
    for (const code of codes) {
      if (code < n) {
        delta++;
        if (delta > maxInt) throw new RangeError("Integer overflow in punycode input");
        continue;
      }
      if (code === n) {
        let q = delta;
        for (let k = base; ; k += base) {
          const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
          if (q < t) break;
          out += String.fromCharCode(_encodeDigit(t + ((q - t) % (base - t))));
          q = Math.floor((q - t) / (base - t));
        }
        out += String.fromCharCode(_encodeDigit(q));
        bias = _adapt(delta, handled + 1, handled === basic.length);
        delta = 0;
        handled++;
      }
    }
    delta++;
    n++;
  }
  return out;
};

const _mapDomain = (domain: unknown, fn: (label: string) => string): string => {
  if (typeof domain !== "string") throw invalidArgType("domain", "of type string", domain);
  const at = domain.lastIndexOf("@");
  const local = at < 0 ? "" : domain.slice(0, at + 1);
  const host = domain.slice(at + 1);
  return local + host.split(".").map((label) => (label === "" ? label : fn(label))).join(".");
};

export const toASCII = (domain: unknown): string => {
  const out = _mapDomain(domain, (label) => {
    if (/^[^\u0080-\uFFFF]*$/.test(label)) return label.toLowerCase();
    return "xn--" + encode(label.toLowerCase());
  });
  if (out.length === 0) return "";
  return out;
};

export const toUnicode = (domain: unknown): string => {
  return _mapDomain(domain, (label) => {
    if (!label.toLowerCase().startsWith("xn--")) return label;
    try {
      return decode(label.slice(4));
    } catch {
      return label;
    }
  });
};

export const version = "2.1.0";

const _namespace = { decode, encode, toASCII, toUnicode, ucs2, version };
export default _namespace;
