// R2, kept by js/system/r2.js.
//
// An etag here names one upload. It is not the MD5 of the content, and no checksum is made.

const _MAX_R2_METADATA = 8192;
const _HTTP_METADATA = {
  contentType: "content-type", contentLanguage: "content-language", contentDisposition: "content-disposition",
  contentEncoding: "content-encoding", cacheControl: "cache-control", cacheExpiry: "expires",
};
const _R2_CHECKS = ["md5", "sha1", "sha256", "sha384", "sha512", "ssecKey"];

const _httpMetadata = (from = {}) => {
  const found = Object.entries(_HTTP_METADATA).map(([field, header]) => {
    const value = from instanceof Headers ? from.get(header) ?? undefined : from[field];
    return [field, field === "cacheExpiry" && value !== undefined ? new Date(value) : value];
  });
  return Object.fromEntries(found.filter(([, value]) => value !== undefined));
};
const _r2Options = (options = {}) => {
  for (const check of _R2_CHECKS) if (options[check] !== undefined) throw new TypeError("R2 option " + check + " is not supported");
  const custom = Object.fromEntries(Object.entries(options.customMetadata ?? {}).map(([k, v]) => [k, String(v)]));
  if (new TextEncoder().encode(JSON.stringify(custom)).length > _MAX_R2_METADATA) throw new RangeError("Custom metadata holds at most 8192 bytes");
  return { http: _httpMetadata(options.httpMetadata), custom };
};

// Conditions as { etagMatches, etagDoesNotMatch, uploadedBefore, uploadedAfter }, from either form.
const _r2Condition = (from) => {
  if (!(from instanceof Headers)) return from ?? null;
  const etags = (name) => from.get(name)?.split(",").map((etag) => etag.trim().replace(/^(W\/)?"(.*)"$/, "$2"));
  const date = (name) => from.has(name) ? new Date(from.get(name)) : undefined;
  return {
    etagMatches: etags("if-match"), etagDoesNotMatch: etags("if-none-match"),
    uploadedBefore: date("if-unmodified-since"), uploadedAfter: date("if-modified-since"),
  };
};
const _r2Range = (from) => {
  if (!(from instanceof Headers)) return from ?? null;
  const [, first, last] = /^bytes=(\d*)-(\d*)$/.exec(from.get("range") ?? "") ?? [];
  if (first === undefined || first + last === "") return null;
  if (first === "") return { suffix: Number(last) };
  return { offset: Number(first), length: last === "" ? undefined : Number(last) - Number(first) + 1 };
};

class R2Object {
  constructor({ key, version, size, etag, uploaded, http, custom, range }) {
    Object.assign(this, { key, version, size, etag, uploaded, httpMetadata: http, customMetadata: custom });
    this.httpEtag = "\"" + etag + "\"";
    this.checksums = {};
    this.storageClass = "Standard";
    if (range !== undefined) this.range = range;
  }
  writeHttpMetadata(headers) {
    for (const [field, header] of Object.entries(_HTTP_METADATA)) {
      const value = this.httpMetadata[field];
      if (value !== undefined) headers.set(header, value instanceof Date ? value.toUTCString() : value);
    }
  }
}
class R2ObjectBody extends R2Object {
  constructor(object, response) { super(object); this._response = response; }
  get body() { return this._response.body; }
  get bodyUsed() { return this._response.bodyUsed; }
  arrayBuffer() { return this._response.arrayBuffer(); }
  bytes() { return this._response.bytes(); }
  text() { return this._response.text(); }
  json() { return this._response.json(); }
}

_BINDINGS.r2 = ({ bucket_name }) => {
  const stub = _systemStub("$R2", bucket_name, ["head", "remove", "list", "begin", "complete", "abort"]);
  const checkKey = (key) => _checkStoreKey(key, 1024);
  const orNull = (object) => object === null ? null : new R2Object(object);
  const upload = (key, uploadId) => ({
    key,
    uploadId,
    async uploadPart(number, value) {
      if (!Number.isInteger(number) || number < 1 || number > 10000) throw new RangeError("Part numbers go from 1 to 10000");
      return (await _callStore(stub, "part", [key, uploadId, number], _storable(value, Infinity))).result;
    },
    complete: async (parts) => new R2Object(await stub.complete(key, uploadId, parts)),
    abort: async () => { await stub.abort(key, uploadId); },
  });
  return {
    head: async (key) => orNull(await stub.head(checkKey(key))),
    async get(key, options = {}) {
      const { result, response } = await _callStore(stub, "read", [checkKey(key), _r2Condition(options.onlyIf), _r2Range(options.range)]);
      // Without a range the condition was not met, and there is only the object to report.
      return result?.range === undefined ? orNull(result) : new R2ObjectBody(result, response);
    },
    async put(key, value, options = {}) {
      const { http, custom } = _r2Options(options);
      const { result } = await _callStore(stub, "write", [checkKey(key), http, custom, _r2Condition(options.onlyIf)], _storable(value ?? "", Infinity));
      return orNull(result);
    },
    delete: async (keys) => { await stub.remove([keys].flat().map(checkKey)); },
    async list({ prefix = "", delimiter = null, limit, cursor = null } = {}) {
      const { objects, ...rest } = await stub.list(prefix, delimiter, _listLimit(limit), cursor);
      return { objects: objects.map((object) => new R2Object(object)), ...rest };
    },
    async createMultipartUpload(key, options) {
      const { http, custom } = _r2Options(options);
      return upload(key, await stub.begin(checkKey(key), http, custom));
    },
    resumeMultipartUpload: (key, uploadId) => upload(checkKey(key), uploadId),
  };
};
