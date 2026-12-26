// Cache, KV and R2 calls that carry bytes, to the objects in js/system/. The bytes are the body of a
// request or response, so they stream; everything beside them is encoded in a header.

const _CALL: string = "x-blade-call";
const _toHeader = (value: unknown): string => encodeURIComponent(_encode(value));
const _fromHeader = (headers: Headers): unknown => _decode(decodeURIComponent(headers.get(_CALL) as string));

interface StoreStub {
  fetch: (url: string, init: { method: string; headers: Record<string, string>; body?: unknown }) => Promise<Response>;
}
const _callStore = async (stub: StoreStub, method: string, args: unknown[], body?: unknown): Promise<{ result: unknown; response: Response }> => {
  const response = await stub.fetch("http://blade/", { method: "POST", headers: { [_CALL]: _toHeader([method, ...args]) }, body });
  return { result: _fromHeader(response.headers), response };
};

// What can be stored: a string, bytes or a stream. `limit` is for what has a length already; the
// store counts a stream.
const _storable = (value: unknown, limit: number): Uint8Array | ArrayBuffer | ArrayBufferView | ReadableStream => {
  if (value instanceof ReadableStream) return value;
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  if (!(bytes instanceof ArrayBuffer) && !ArrayBuffer.isView(bytes)) {
    throw new TypeError("A value must be a string, an ArrayBuffer, a view of one or a ReadableStream");
  }
  if (bytes.byteLength > limit) throw new RangeError("The value is larger than " + limit + " bytes");
  return bytes;
};

const _checkDict = (value: unknown, method: string, iface: string, param: number, type: string): Record<string, unknown> => {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" && typeof value !== "function") {
    throw new TypeError(`Failed to execute '${method}' on '${iface}': parameter ${param} is not of type '${type}'.`);
  }
  return value as Record<string, unknown>;
};

// Turns a large typed array into a chunked stream so `new Request()` does not copy the whole buffer.
const _asStream = (bytes: Uint8Array): ReadableStream => {
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      const end = Math.min(at + _PIECE, bytes.length);
      controller.enqueue(bytes.subarray(at, end));
      at = end;
    },
  });
};

const _checkStoreKey = (key: unknown, limit: number): string => {
  if (typeof key !== "string" || key === "") throw new TypeError("A key must be a string that is not empty");
  if (new TextEncoder().encode(key).length > limit) throw new RangeError("A key holds at most " + limit + " bytes");
  return key;
};
const _listLimit = (limit: number = 1000): number => {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit must be a whole number from 1 to 1000");
  return Math.min(limit, 1000);
};
