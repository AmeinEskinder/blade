// `node:querystring`, after Node's own: parsing and printing URL query strings. Parsed objects
// have no prototype, like Node's; `+` is a space in values, and `%` alone passes through.
import { Buffer } from "node:buffer";
import { validateFunction, validateNumber, validateString } from "node:internal/errors";

const _plus = (text: string): string => text.replace(/\+/g, " ");

const _decode = (text: string): string => {
  try {
    return decodeURIComponent(_plus(text));
  } catch {
    return text;
  }
};

const _encode = (text: string): string => encodeURIComponent(text);

export const escape = (text: unknown): string => {
  if (typeof text !== "string") return "";
  return _encode(text);
};

export const unescape = (text: unknown): string => {
  if (typeof text !== "string") return "";
  try {
    return decodeURIComponent(text as string);
  } catch {
    return text as string;
  }
};

export const unescapeBuffer = (text: unknown): Uint8Array => {
  if (typeof text !== "string") return Buffer.from([]);
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "%" && /^[0-9a-fA-F]{2}$/.test(text.slice(i + 1, i + 3))) {
      out.push(parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      out.push(text.charCodeAt(i) & 255);
    }
  }
  return Buffer.from(out);
};

export const stringify = (
  obj?: Record<string, unknown> | null, sep: string | null = "&", eq: string | null = "=", options?: { encodeURIComponent?: (text: string) => string },
): string => {
  const encode = options?.encodeURIComponent ?? _encode;
  validateFunction(encode, "encodeURIComponent");
  if (obj === null || obj === undefined) return "";
  if (sep === null || sep === undefined) sep = "&";
  if (eq === null || eq === undefined) eq = "=";
  const parts: string[] = [];
  const encodeKey = (key: string): string => encode(key);
  for (const key of Object.keys(Object(obj))) {
    const value = (obj as Record<string, unknown>)[key];
    const encoded = encodeKey(key);
    if (Array.isArray(value)) {
      for (const item of value) parts.push(encoded + eq + encode(_stringifyPrimitive(item)));
    } else {
      parts.push(encoded + eq + encode(_stringifyPrimitive(value)));
    }
  }
  return parts.join(sep);
};

const _stringifyPrimitive = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  return "";
};

export const encode = stringify;

export const parse = (
  text?: string, sep: string | null = "&", eq: string | null = "=", options?: { decodeURIComponent?: (text: string) => string; maxKeys?: number },
): Record<string, string | string[]> => {
  const decode = options?.decodeURIComponent ?? _decode;
  if (options?.decodeURIComponent !== undefined) validateFunction(decode, "decodeURIComponent");
  const maxKeys = options?.maxKeys ?? 1000;
  validateNumber(maxKeys, "maxKeys");
  const out = Object.create(null) as Record<string, string | string[]>;
  if (typeof text !== "string" || text === "") return out;
  if (sep === null || sep === undefined) sep = "&";
  if (eq === null || eq === undefined) eq = "=";
  validateString(sep, "sep");
  validateString(eq, "eq");
  const pairs = text.split(sep);
  const limit = maxKeys > 0 ? Math.min(pairs.length, maxKeys) : pairs.length;
  for (let i = 0; i < limit; i++) {
    const pair = pairs[i];
    const at = pair.indexOf(eq);
    const key = at < 0 ? pair : pair.slice(0, at);
    const value = at < 0 ? "" : pair.slice(at + eq.length);
    const decodedKey = decode(key);
    const decoded = decode(value);
    if (Object.hasOwn(out, decodedKey)) {
      const prior = out[decodedKey];
      if (Array.isArray(prior)) prior.push(decoded);
      else out[decodedKey] = [prior as string, decoded];
    } else {
      out[decodedKey] = decoded;
    }
  }
  return out;
};

export const decode = parse;

const _namespace = { decode, encode, escape, parse, stringify, unescape, unescapeBuffer };
export default _namespace;
