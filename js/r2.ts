// R2, kept by js/system/r2.ts.

const _MAX_R2_METADATA = 8192;
const _HTTP_METADATA = {
  contentType: "content-type", contentLanguage: "content-language", contentDisposition: "content-disposition",
  contentEncoding: "content-encoding", cacheControl: "cache-control", cacheExpiry: "expires",
};
const _R2_CHECKS = {
  md5: ["MD5", 16], sha1: ["SHA-1", 20], sha256: ["SHA-256", 32], sha384: ["SHA-384", 48], sha512: ["SHA-512", 64],
} as const;
const _R2_ALGORITHMS = ["md5", "sha1", "sha256", "sha384", "sha512"] as const;
type R2Algorithm = keyof typeof _R2_CHECKS;
interface R2Checksum { algorithm: R2Algorithm; hex: string }
type R2StringChecksums = Partial<Record<R2Algorithm, string>>;

const _r2Checksum = (options: R2Options): R2Checksum | null => {
  let check: R2Checksum | null = null;
  for (const algorithm of _R2_ALGORITHMS) {
    const value = options[algorithm];
    if (value === undefined) continue;
    if (check) throw new TypeError("You cannot specify multiple hashing algorithms.");
    const [name, size] = _R2_CHECKS[algorithm];
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
      if (value.byteLength !== size) throw new TypeError(`${name} is ${size} bytes, not ${value.byteLength}`);
      check = { algorithm, hex: _view(value).toHex() };
    } else {
      const hex = String(value);
      if (hex.length !== size * 2) throw new TypeError(`${name} is ${size * 2} hex characters, not ${hex.length}`);
      if (!/^[0-9a-f]+$/i.test(hex)) throw new TypeError(`Provided ${name} wasn't a valid hex string`);
      check = { algorithm, hex: hex.toLowerCase() };
    }
  }
  return check;
};

// The key crosses the call in base64. Only its fingerprint belongs to the stored object.
const _r2Ssec = (value: unknown): string | null => {
  if (value === undefined) return null;
  if (value === null || (typeof value === "string" && !/^[0-9a-f]*$/i.test(value))) throw new Error("SSE-C Key has invalid format");
  const bytes = typeof value === "string" && value.length === 64 ? _hexToBytes(value)
    : value instanceof ArrayBuffer || ArrayBuffer.isView(value) ? _view(value) : null;
  if (bytes?.length !== 32) throw new Error("SSE-C Key must be 32 bytes in length");
  // The experimental local workerd service validates the format at the
  // binding and sends no key to storage. Only the operator can select it.
  return _workerdStorage ? null : bytes.toBase64();
};

const _checkR2Key = (key: unknown, op: string): string => {
  if (typeof key !== "string" || key === "") throw new TypeError("A key must be a string that is not empty");
  if (new TextEncoder().encode(key).length > 1024) throw new RangeError("A key holds at most 1024 bytes");
  if (key.split("/").some((segment) => segment === "." || segment === "..")) {
    throw new Error(`${op}: The specified object name is not valid. (10020)`);
  }
  return key;
};

const _hexToBytes = (hex: string): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};

/// Options common to a put and a multipart upload.
interface R2Options {
  httpMetadata?: unknown;
  customMetadata?: unknown;
  onlyIf?: unknown;
  [check: string]: unknown;
}
type R2HttpMetadata = Partial<Record<Exclude<keyof typeof _HTTP_METADATA, "cacheExpiry">, string>> & { cacheExpiry?: Date };
const _httpMetadata = (from: unknown): R2HttpMetadata => {
  const found: R2HttpMetadata = {};
  if (!from || typeof from !== "object") return found;
  for (const [field, header] of Object.entries(_HTTP_METADATA)) {
    const value = from instanceof Headers ? from.get(header) ?? undefined : Reflect.get(from, field);
    if (value !== undefined) {
      if (field === "cacheExpiry") found.cacheExpiry = new Date(value);
      else Object.assign(found, { [field]: String(value) });
    }
  }
  return found;
};
const _customMetadata = (from: unknown): Record<string, string> =>
  Object.fromEntries(Object.entries(from ?? {}).map(([k, v]) => [k, String(v)]));
const _r2Options = (options: R2Options, op: string): { http: R2HttpMetadata; custom: Record<string, string> } => {
  const custom = _customMetadata(options.customMetadata);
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

class R2Checksums {
  declare md5?: ArrayBuffer;
  declare sha1?: ArrayBuffer;
  declare sha256?: ArrayBuffer;
  declare sha384?: ArrayBuffer;
  declare sha512?: ArrayBuffer;
  constructor(etag: string, check: R2Checksum | null) {
    if (/^[0-9a-f]{32}$/.test(etag)) this.md5 = _hexToBytes(etag).buffer;
    if (check) this[check.algorithm] = _hexToBytes(check.hex).buffer;
  }
  toJSON(): R2StringChecksums {
    const sums: R2StringChecksums = {};
    for (const algorithm of _R2_ALGORITHMS) {
      const bytes = this[algorithm];
      if (bytes) sums[algorithm] = new Uint8Array(bytes).toHex();
    }
    return sums;
  }
}

/// What the store answers an R2 read with: the object's fields and its range, if any.
interface R2ObjectData {
  key: string;
  version: string;
  size: number;
  etag: string;
  uploaded: Date;
  http: R2HttpMetadata;
  custom: Record<string, string>;
  range?: { offset: number; length: number };
  check: R2Checksum | null;
  ssecKeyMd5?: string;
}
class R2Object {
  declare key: string;
  declare version: string;
  declare size: number;
  declare etag: string;
  declare uploaded: Date;
  declare httpMetadata: R2HttpMetadata;
  declare customMetadata: Record<string, string>;
  declare httpEtag: string;
  declare checksums: R2Checksums;
  declare ssecKeyMd5?: string;
  declare storageClass: string;
  declare range?: { offset: number; length: number };
  constructor({ key, version, size, etag, uploaded, http, custom, range, check, ssecKeyMd5 }: R2ObjectData) {
    Object.assign(this, { key, version, size, etag, uploaded, httpMetadata: http, customMetadata: custom });
    this.httpEtag = "\"" + etag + "\"";
    this.checksums = new R2Checksums(etag, check);
    if (ssecKeyMd5 !== undefined) this.ssecKeyMd5 = ssecKeyMd5;
    this.storageClass = "Standard";
    if (range !== undefined) this.range = range;
  }
  writeHttpMetadata(headers: Pick<Headers, "set">): void {
    for (const [field, header] of Object.entries(_HTTP_METADATA)) {
      const value = Reflect.get(this.httpMetadata, field);
      if (value !== undefined) headers.set(header, value instanceof Date ? value.toUTCString() : String(value));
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
  blob(): Promise<Blob> { return this._response.blob(); }
}

interface R2UploadedPart { partNumber: number; etag: string }
interface R2MultipartUpload {
  key: string;
  uploadId: string;
  uploadPart: (number: unknown, value: unknown, options?: { ssecKey?: unknown }) => Promise<R2UploadedPart>;
  complete: (parts: unknown, options?: R2Options) => Promise<R2Object>;
  abort: () => Promise<void>;
}
const _r2Bucket = ({ bucket_name }: { bucket_name: string }) => {
  const stub = _systemStub("$R2", bucket_name, ["head", "remove", "list", "begin", "complete", "abort"]);
  const orNull = (object: unknown): R2Object | null => object === null ? null : new R2Object(object as R2ObjectData);
  const upload = (key: string, uploadId: string, ssec: string | null): R2MultipartUpload => ({
    key,
    uploadId,
    async uploadPart(number: unknown, value: unknown, options: { ssecKey?: unknown } = {}): Promise<R2UploadedPart> {
      if (typeof number !== "number" || !Number.isInteger(number) || number < 1 || number > 10000) throw new RangeError("Part numbers go from 1 to 10000");
      const secret = _r2Ssec(options.ssecKey) ?? ssec;
      const { result } = await _callStore(stub, "part", [key, uploadId, number, secret], _storable(value, Infinity));
      if (!result || typeof result !== "object" || !("etag" in result) || typeof result.etag !== "string") throw new Error("Missing part etag");
      ssec = secret;
      return { partNumber: number, etag: result.etag };
    },
    complete: async (parts: unknown, options: R2Options = {}): Promise<R2Object> =>
      new R2Object(await stub.complete(key, uploadId, parts, _r2Checksum(options), _r2Ssec(options.ssecKey) ?? ssec) as R2ObjectData),
    abort: async (): Promise<void> => { await stub.abort(key, uploadId); },
  });
  return {
    head: async (key: unknown, options?: R2Options): Promise<R2Object | null> => orNull(await stub.head(_checkR2Key(key, "head"), _workerdStorage ? null : _r2Ssec(options?.ssecKey))),
    async get(key: unknown, rawOptions?: unknown): Promise<R2Object | R2ObjectBody | null> {
      const options = _checkDict(rawOptions, "get", "R2Bucket", 2, "GetOptions");
      const { result, response } = await _callStore(stub, "read", [_checkR2Key(key, "get"), _r2Condition(options.onlyIf), _r2Range(options.range), _r2Ssec(options.ssecKey)]);
      // Without a range the condition was not met, and there is only the object to report.
      return (result as { range?: unknown } | null)?.range === undefined ? orNull(result) : new R2ObjectBody(result as R2ObjectData, response);
    },
    async put(key: unknown, value: unknown, rawOptions?: unknown): Promise<R2Object | null> {
      const options = _checkDict(rawOptions, "put", "R2Bucket", 3, "PutOptions");
      const { http, custom } = _r2Options(options, "put");
      const { result } = await _callStore(stub, "write", [_checkR2Key(key, "put"), http, custom, _r2Condition(options.onlyIf), _r2Checksum(options), _r2Ssec(options.ssecKey)], _storable(value ?? "", Infinity));
      return orNull(result);
    },
    delete: async (keys: unknown): Promise<void> => { await stub.remove([keys].flat().map((key) => _checkR2Key(key, "delete"))); },
    async list(rawOptions?: unknown): Promise<{ objects: R2Object[]; delimitedPrefixes: string[] } & ({ truncated: false; cursor: undefined } | { truncated: true; cursor: string })> {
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
      const objects = result.objects.map((object) => new R2Object(object));
      const { delimitedPrefixes } = result;
      if (result.truncated && result.cursor) return { objects, truncated: true, cursor: result.cursor, delimitedPrefixes };
      return { objects, truncated: false, cursor: undefined, delimitedPrefixes };
    },
    async createMultipartUpload(key: unknown, rawOptions?: unknown): Promise<R2MultipartUpload> {
      const options = _checkDict(rawOptions, "createMultipartUpload", "R2Bucket", 2, "MultipartOptions");
      const { http, custom } = _r2Options(options, "createMultipartUpload");
      const checked = _checkR2Key(key, "createMultipartUpload");
      const secret = _r2Ssec(options.ssecKey);
      return upload(checked, String(await stub.begin(checked, http, custom, _r2Checksum(options), secret)), secret);
    },
    resumeMultipartUpload: (key: unknown, uploadId: unknown, options?: R2Options): R2MultipartUpload =>
      upload(_checkR2Key(key, "resumeMultipartUpload"), String(uploadId), _workerdStorage ? null : _r2Ssec(options?.ssecKey)),
  };
};
_BINDINGS.r2 = _r2Bucket;
