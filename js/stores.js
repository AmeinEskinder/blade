// KV and R2 calls that carry bytes, to the objects in js/system/. The bytes are the body of a
// request or response, so they stream; everything beside them is encoded in a header.

const _CALL = "x-blade-call";
const _toHeader = (value) => encodeURIComponent(_encode(value));
const _fromHeader = (headers) => _decode(decodeURIComponent(headers.get(_CALL)));

const _callStore = async (stub, method, args, body) => {
  const response = await stub.fetch("http://blade/", { method: "POST", headers: { [_CALL]: _toHeader([method, ...args]) }, body });
  return { result: _fromHeader(response.headers), response };
};

// What can be stored: a string, bytes or a stream. `limit` is for what has a length already; the
// store counts a stream.
const _storable = (value, limit) => {
  if (value instanceof ReadableStream) return value;
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  if (!(bytes instanceof ArrayBuffer) && !ArrayBuffer.isView(bytes)) {
    throw new TypeError("A value must be a string, an ArrayBuffer, a view of one or a ReadableStream");
  }
  if (bytes.byteLength > limit) throw new RangeError("The value is larger than " + limit + " bytes");
  return bytes;
};

const _checkStoreKey = (key, limit) => {
  if (typeof key !== "string" || key === "") throw new TypeError("A key must be a string that is not empty");
  if (new TextEncoder().encode(key).length > limit) throw new RangeError("A key holds at most " + limit + " bytes");
  return key;
};
const _listLimit = (limit = 1000) => {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit must be a whole number from 1 to 1000");
  return Math.min(limit, 1000);
};
