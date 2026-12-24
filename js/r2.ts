// R2, kept by js/system/r2.js.

const _MAX_R2_METADATA = 8192;
const _HTTP_METADATA = {
  contentType: "content-type", contentLanguage: "content-language", contentDisposition: "content-disposition",
  contentEncoding: "content-encoding", cacheControl: "cache-control", cacheExpiry: "expires",
};
const _R2_CHECKS = ["md5", "sha1", "sha256", "sha384", "sha512", "ssecKey"];

const _checkR2Key = (key: unknown, op: string): string => {
  if (typeof key !== "string" || key === "") throw new TypeError("A key must be a string that is not empty");
  if (new TextEncoder().encode(key).length > 1024) throw new RangeError("A key holds at most 1024 bytes");
  if (key.split("/").some((segment) => segment === "." || segment === "..")) {
    throw new Error(`${op}: The specified object name is not valid. (10020)`);
  }
  return key;
};

const _hexToBytes = (hex: string): Uint8Array => {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};

/// The options an R2 call takes: HTTP and custom metadata, and unsupported checksums refused.
interface R2Options {
  httpMetadata?: unknown;
  customMetadata?: unknown;
  onlyIf?: unknown;
  [check: string]: unknown;
}
const _httpMetadata = (from: unknown = {}): Record<string, unknown> => {
  const found = Object.entries(_HTTP_METADATA).map(([field, header]) => {
    const value = from instanceof Headers ? from.get(header) ?? undefined : (from as Record<string, unknown>)[field];
    return [field, field === "cacheExpiry" && value !== undefined ? new Date(value as string) : value];
  });
  return Object.fromEntries(found.filter(([, value]) => value !== undefined));
};
const _r2Options = (options: R2Options, op: string): { http: Record<string, unknown>; custom: Record<string, string> } => {
  for (const check of _R2_CHECKS) if (options[check] !== undefined) throw new TypeError("R2 option " + check + " is not supported");
  const custom = Object.fromEntries(Object.entries(options.customMetadata as Record<string, unknown> ?? {}).map(([k, v]) => [k, String(v)]));
  const enc = new TextEncoder();
  let metaBytes = 0;
  for (const [k, v] of Object.entries(custom)) metaBytes += enc.encode(k).length + enc.encode(v).length;
  if (metaBytes > _MAX_R2_METADATA) {
    throw new Error(`${op}: Your metadata headers exceed the maximum allowed metadata size. (10012)`);
  }
  return { http: _httpMetadata(options.httpMetadata), custom };
};

const _checkUnquotedEtag = (value: unknown): void => {
  if (value === undefined) return;
  for (const item of [value].flat()) {
    if (typeof item === "string" && item.length >= 2 && item.startsWith("\"") && item.endsWith("\"")) {
      throw new TypeError(`Conditional ETag should not be wrapped in quotes (${item}).`);
    }
  }
};

// Conditions as { etagMatches, etagDoesNotMatch, uploadedBefore, uploadedAfter }, from either form.
const _r2Condition = (from: unknown): unknown => {
  if (from === undefined || from === null) return null;
  if (!(from instanceof Headers)) {
    const cond = from as { etagMatches?: unknown; etagDoesNotMatch?: unknown };
    _checkUnquotedEtag(cond.etagMatches);
    _checkUnquotedEtag(cond.etagDoesNotMatch);
    return from;
  }
  const etags = (name: string): string[] | undefined => from.get(name)?.split(",").map((etag) => etag.trim().replace(/^(W\/)?"(.*)"$/, "$2"));
  const date = (name: string): Date | undefined => from.has(name) ? new Date(from.get(name) as string) : undefined;
  return {
    etagMatches: etags("if-match"), etagDoesNotMatch: etags("if-none-match"),
    uploadedBefore: date("if-unmodified-since"), uploadedAfter: date("if-modified-since"),
  };
};
const _r2Range = (from: unknown): unknown => {
  if (!(from instanceof Headers)) return from ?? null;
  const [, first, last] = /^bytes=(\d*)-(\d*)$/.exec(from.get("range") ?? "") ?? [];
  if (first === undefined || first + last === "") return null;
  if (first === "") return { suffix: Number(last) };
  return { offset: Number(first), length: last === "" ? undefined : Number(last) - Number(first) + 1 };
};

const _checkOptString = (value: unknown, field: string): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new TypeError(`Incorrect type for the '${field}' field on 'ListOptions': the provided value is not of type 'string'.`);
  }
  return value;
};

const _r2ListLimit = (value: unknown): number => {
  if (value === undefined) return 1000;
  const num = Number(value);
  if (Number.isFinite(num) && (num > 2147483647 || num < -2147483648)) {
    throw new TypeError("Value out of range. Must be between -2147483648 and 2147483647 (inclusive).");
  }
  const int = Number.isFinite(num) ? Math.trunc(num) : 0;
  if (int === -1) return 1000;
  if (int < 1 || int > 1000) throw new Error("list: MaxKeys params must be positive integer <= 1000. (10022)");
  return int;
};

/// What the store answers an R2 read with: the object's fields and its range, if any.
interface R2ObjectData {
  key: unknown;
  version: unknown;
  size: unknown;
  etag: unknown;
  uploaded: unknown;
  http: unknown;
  custom: unknown;
  range?: unknown;
}
class R2Object {
  declare key: unknown;
  declare version: unknown;
  declare size: unknown;
  declare etag: unknown;
  declare uploaded: unknown;
  declare httpMetadata: unknown;
  declare customMetadata: unknown;
  declare httpEtag: string;
  declare checksums: Record<string, unknown>;
  declare storageClass: string;
  declare range: unknown;
  constructor({ key, version, size, etag, uploaded, http, custom, range }: R2ObjectData) {
    Object.assign(this, { key, version, size, etag, uploaded, httpMetadata: http, customMetadata: custom });
    this.httpEtag = "\"" + (etag as string) + "\"";
    this.checksums = typeof etag === "string" && /^[0-9a-f]{32}$/.test(etag) ? { md5: _hexToBytes(etag).buffer } : {};
    this.storageClass = "Standard";
    if (range !== undefined) this.range = range;
  }
  writeHttpMetadata(headers: Headers): void {
    for (const [field, header] of Object.entries(_HTTP_METADATA)) {
      const value = (this.httpMetadata as Record<string, unknown>)[field];
      if (value !== undefined) headers.set(header, value instanceof Date ? value.toUTCString() : value as string);
    }
  }
}
class R2ObjectBody extends R2Object {
  declare _response: Response;
  constructor(object: R2ObjectData, response: Response) { super(object); this._response = response; }
  get body(): BodyData { return this._response.body; }
  get bodyUsed(): boolean { return this._response.bodyUsed; }
  arrayBuffer(): Promise<ArrayBuffer> { return this._response.arrayBuffer(); }
  bytes(): Promise<Uint8Array> { return this._response.bytes(); }
  text(): Promise<string> { return this._response.text(); }
  json(): Promise<unknown> { return this._response.json(); }
}

interface R2MultipartUpload {
  key: unknown;
  uploadId: unknown;
  uploadPart: (number: unknown, value: unknown) => Promise<unknown>;
  complete: (parts: unknown) => Promise<R2Object>;
  abort: () => Promise<void>;
}
_BINDINGS.r2 = ({ bucket_name }: { bucket_name: string }): unknown => {
  const stub = _systemStub("$R2", bucket_name, ["head", "remove", "list", "begin", "complete", "abort"]);
  const orNull = (object: unknown): R2Object | null => object === null ? null : new R2Object(object as R2ObjectData);
  const upload = (key: unknown, uploadId: unknown): R2MultipartUpload => ({
    key,
    uploadId,
    async uploadPart(number: unknown, value: unknown): Promise<unknown> {
      if (!Number.isInteger(number) || (number as number) < 1 || (number as number) > 10000) throw new RangeError("Part numbers go from 1 to 10000");
      return (await _callStore(stub, "part", [key, uploadId, number], _storable(value, Infinity))).result;
    },
    complete: async (parts: unknown): Promise<R2Object> => new R2Object(await stub.complete(key, uploadId, parts) as R2ObjectData),
    abort: async (): Promise<void> => { await stub.abort(key, uploadId); },
  });
  return {
    head: async (key: unknown): Promise<R2Object | null> => orNull(await stub.head(_checkR2Key(key, "head"))),
    async get(key: unknown, rawOptions?: unknown): Promise<R2Object | R2ObjectBody | null> {
      const options = _checkDict(rawOptions, "get", "R2Bucket", 2, "GetOptions");
      const { result, response } = await _callStore(stub, "read", [_checkR2Key(key, "get"), _r2Condition(options.onlyIf), _r2Range(options.range)]);
      // Without a range the condition was not met, and there is only the object to report.
      return (result as { range?: unknown } | null)?.range === undefined ? orNull(result) : new R2ObjectBody(result as R2ObjectData, response);
    },
    async put(key: unknown, value: unknown, rawOptions?: unknown): Promise<R2Object | null> {
      const options = _checkDict(rawOptions, "put", "R2Bucket", 3, "PutOptions");
      const { http, custom } = _r2Options(options, "put");
      const { result } = await _callStore(stub, "write", [_checkR2Key(key, "put"), http, custom, _r2Condition(options.onlyIf)], _storable(value ?? "", Infinity));
      return orNull(result);
    },
    delete: async (keys: unknown): Promise<void> => { await stub.remove([keys].flat().map((key) => _checkR2Key(key, "delete"))); },
    async list(rawOptions?: unknown): Promise<{ objects: R2Object[]; truncated: boolean; cursor: string | undefined; delimitedPrefixes: string[] }> {
      const options = _checkDict(rawOptions, "list", "R2Bucket", 1, "ListOptions");
      const prefix = _checkOptString(options.prefix, "prefix") ?? "";
      const delimiter = _checkOptString(options.delimiter, "delimiter") ?? null;
      const cursor = _checkOptString(options.cursor, "cursor") || null;
      const startAfter = _checkOptString(options.startAfter, "startAfter") ?? null;
      if (options.include !== undefined && !Array.isArray(options.include)) {
        throw new TypeError("Incorrect type for the 'include' field on 'ListOptions': the provided value is not of type 'Array'.");
      }
      const limit = _r2ListLimit(options.limit);
      const result = await stub.list(prefix, delimiter, limit, cursor, startAfter) as {
        objects: R2ObjectData[]; truncated: boolean; cursor?: string | null; delimitedPrefixes: string[];
      };
      return {
        objects: result.objects.map((object) => new R2Object(object)),
        truncated: result.truncated,
        cursor: result.truncated ? result.cursor ?? undefined : undefined,
        delimitedPrefixes: result.delimitedPrefixes,
      };
    },
    async createMultipartUpload(key: unknown, rawOptions?: unknown): Promise<R2MultipartUpload> {
      const options = _checkDict(rawOptions, "createMultipartUpload", "R2Bucket", 2, "MultipartOptions");
      const { http, custom } = _r2Options(options, "createMultipartUpload");
      const checked = _checkR2Key(key, "createMultipartUpload");
      return upload(checked, await stub.begin(checked, http, custom));
    },
    resumeMultipartUpload: (key: unknown, uploadId: unknown): R2MultipartUpload => upload(_checkR2Key(key, "resumeMultipartUpload"), uploadId),
  };
};
