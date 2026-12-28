// The HTTP boundary transports octets as strings of U+0000..U+00ff. Keep
// those bytes for forwarding, decoding them only when JavaScript reads a field.
// In Latin-1 mode native Headers already use the wire representation.
const _NativeHeaders = Headers;
const _headerBytes = (text: string): string => {
  if (!/[^\x00-\x7f]/.test(text)) return text;
  const bytes = _utf8(text);
  let result = "";
  for (let i = 0; i < bytes.length; i += 4096) result += String.fromCharCode(...bytes.subarray(i, i + 4096));
  return result;
};
const _headerText = (bytes: string): string => {
  if (!/[^\x00-\x7f]/.test(bytes)) return bytes;
  const view = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) view[i] = bytes.charCodeAt(i);
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(view);
};

// The native container validates HTTP tokens. Escape only non-ASCII and
// percent so an in-memory field can have a Unicode name without accepting
// a colon, whitespace or other invalid ASCII punctuation.
const _fieldName = (name: string): string => String(name).replace(/[%\u0080-\u{10ffff}]/gu, encodeURIComponent);
const _fields = new WeakMap<object, Headers>();
const _rawFields = (headers: Headers): Headers => {
  const fields = _fields.get(headers);
  if (!fields) throw new TypeError("Illegal invocation");
  return fields;
};
const _wireHeaders = (headers: Headers): [string, string][] =>
  _fields.has(headers) ? Array.from(_rawFields(headers), ([name, value]) => [decodeURIComponent(name), value]) : [...headers];
const _headerOctets = (headers: Headers, name: string): string | null =>
  _fields.has(headers) ? _rawFields(headers).get(_fieldName(name)) : headers.get(name);
const _receivedHeaders = (pairs: [string, string][] = []): Headers => {
  if (Headers === _NativeHeaders) return new Headers(pairs);
  const headers = new Headers();
  for (const [name, value] of pairs) _rawFields(headers).append(_fieldName(name), value);
  return headers;
};

const _WorkerHeaders = class Headers {
  constructor(...[init]: [HeadersInit?]) {
    if (init && typeof init === "object") {
      const copy = _fields.get(init);
      if (copy && Reflect.get(init, Symbol.iterator) === _WorkerHeaders.prototype[Symbol.iterator]) {
        _fields.set(this, new _NativeHeaders(copy));
        return;
      }
      const fields = new _NativeHeaders();
      _fields.set(this, fields);
      const pairs = Symbol.iterator in init ? init : Object.entries(init);
      for (const pair of pairs) {
        const entry = typeof pair === "object" && pair !== null ? [...pair] : [];
        if (entry.length !== 2) throw new TypeError("To initialize a Headers object from a sequence, each inner sequence must have exactly two elements.");
        fields.append(_fieldName(entry[0]), _headerBytes(String(entry[1])));
      }
    } else _fields.set(this, new _NativeHeaders(init));
  }
  append(name: string, value: string): void { _rawFields(this).append(_fieldName(name), _headerBytes(String(value))); }
  set(name: string, value: string): void { _rawFields(this).set(_fieldName(name), _headerBytes(String(value))); }
  delete(name: string): void { _rawFields(this).delete(_fieldName(name)); }
  has(name: string): boolean { return _rawFields(this).has(_fieldName(name)); }
  get(name: string): string | null {
    const value = _rawFields(this).get(_fieldName(name));
    return value === null ? null : _headerText(value);
  }
  getSetCookie(): string[] { return _rawFields(this).getSetCookie().map(_headerText); }
  getAll(name: string): string[] {
    if (String(name).toLowerCase() !== "set-cookie") throw new TypeError("getAll() can only be used with the header name \"Set-Cookie\".");
    return this.getSetCookie();
  }
  *entries(): IterableIterator<[string, string]> {
    for (const [name, value] of _rawFields(this)) yield [decodeURIComponent(name), _headerText(value)];
  }
  *keys(): IterableIterator<string> { for (const name of _rawFields(this).keys()) yield decodeURIComponent(name); }
  *values(): IterableIterator<string> { for (const value of _rawFields(this).values()) yield _headerText(value); }
  [Symbol.iterator](): IterableIterator<[string, string]> { return this.entries(); }
  forEach<This = unknown>(callback: (this: This, value: string, key: string, parent: Headers) => void, thisArg?: This): void {
    _rawFields(this).forEach((value, name) => Reflect.apply(callback, thisArg, [_headerText(value), decodeURIComponent(name), this]));
  }
};
_setTag(_WorkerHeaders.prototype, "Headers");
