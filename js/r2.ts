// R2, kept by js/system/r2.js.
//
// An etag here names one upload. It is not the MD5 of the content, and no checksum is made.

const _MAX_R2_METADATA = 8192;
const _HTTP_METADATA = {
  contentType: "content-type", contentLanguage: "content-language", contentDisposition: "content-disposition",
  contentEncoding: "content-encoding", cacheControl: "cache-control", cacheExpiry: "expires",
};
const _R2_CHECKS = ["md5", "sha1", "sha256", "sha384", "sha512", "ssecKey"];

/// The options an R2 call takes: HTTP and custom metadata, and unsupported checksums refused.
interface R2Options {
  httpMetadata?: unknown;
  customMetadata?: unknown;
  [check: string]: unknown;
}
const _httpMetadata = (from: unknown = {}): Record<string, unknown> => {
  const found = Object.entries(_HTTP_METADATA).map(([field, header]) => {
    const value = from instanceof Headers ? from.get(header) ?? undefined : (from as Record<string, unknown>)[field];
    return [field, field === "cacheExpiry" && value !== undefined ? new Date(value as string) : value];
  });
  return Object.fromEntries(found.filter(([, value]) => value !== undefined));
};
const _r2Options = (options: R2Options = {}): { http: Record<string, unknown>; custom: Record<string, string> } => {
  for (const check of _R2_CHECKS) if (options[check] !== undefined) throw new TypeError("R2 option " + check + " is not supported");
  const custom = Object.fromEntries(Object.entries(options.customMetadata as Record<string, unknown> ?? {}).map(([k, v]) => [k, String(v)]));
  if (new TextEncoder().encode(JSON.stringify(custom)).length > _MAX_R2_METADATA) throw new RangeError("Custom metadata holds at most 8192 bytes");
  return { http: _httpMetadata(options.httpMetadata), custom };
};

// Conditions as { etagMatches, etagDoesNotMatch, uploadedBefore, uploadedAfter }, from either form.
const _r2Condition = (from: unknown): unknown => {
  if (!(from instanceof Headers)) return from ?? null;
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
    this.checksums = {};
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

interface R2GetOptions {
  onlyIf?: unknown;
  range?: unknown;
}
interface R2ListOptions {
  prefix?: unknown;
  delimiter?: unknown;
  limit?: unknown;
  cursor?: unknown;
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
  const checkKey = (key: unknown): string => _checkStoreKey(key, 1024);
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
    head: async (key: unknown): Promise<R2Object | null> => orNull(await stub.head(checkKey(key))),
    async get(key: unknown, options: R2GetOptions = {}): Promise<R2Object | R2ObjectBody | null> {
      const { result, response } = await _callStore(stub, "read", [checkKey(key), _r2Condition(options.onlyIf), _r2Range(options.range)]);
      // Without a range the condition was not met, and there is only the object to report.
      return (result as { range?: unknown } | null)?.range === undefined ? orNull(result) : new R2ObjectBody(result as R2ObjectData, response);
    },
    async put(key: unknown, value: unknown, options: R2Options = {}): Promise<R2Object | null> {
      const { http, custom } = _r2Options(options);
      const { result } = await _callStore(stub, "write", [checkKey(key), http, custom, _r2Condition(options.onlyIf)], _storable(value ?? "", Infinity));
      return orNull(result);
    },
    delete: async (keys: unknown): Promise<void> => { await stub.remove([keys].flat().map(checkKey)); },
    async list({ prefix = "", delimiter = null, limit, cursor = null }: R2ListOptions = {}): Promise<{ objects: R2Object[]; [key: string]: unknown }> {
      const { objects, ...rest } = await stub.list(prefix, delimiter, _listLimit(limit as number), cursor) as { objects: R2ObjectData[] };
      return { objects: objects.map((object) => new R2Object(object)), ...rest };
    },
    async createMultipartUpload(key: unknown, options?: R2Options): Promise<R2MultipartUpload> {
      const { http, custom } = _r2Options(options);
      return upload(key, await stub.begin(checkKey(key), http, custom));
    },
    resumeMultipartUpload: (key: unknown, uploadId: unknown): R2MultipartUpload => upload(checkKey(key), uploadId),
  };
};
