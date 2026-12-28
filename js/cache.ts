// One $Cache per name. The default cache has a name no open() can give one.
interface CacheQueryOptions {
  ignoreMethod?: boolean;
  ignoreSearch?: boolean;
  ignoreVary?: boolean;
}
interface CacheQuery {
  url: string;
  headers: [string, string][];
  ignoreSearch: boolean;
  ignoreVary: boolean;
  head: boolean;
}
interface CacheResponse {
  status: number;
  statusText: string;
  headers: [string, string][];
}
const _cacheRequest = (input: Request | string): Request => {
  const request = input instanceof Request ? input : new Request(String(input));
  if (!/^https?:\/\//i.test(request.url)) throw new TypeError("Invalid URL: " + request.url);
  return request;
};
const _cacheOptions = (options?: CacheQueryOptions): void => {
  if (!_workerdStorage) return;
  for (const field of ["ignoreSearch", "ignoreVary"] as const) {
    if (options?.[field] !== undefined) throw new Error(`The '${field}' field on 'CacheQueryOptions' is not implemented.`);
  }
};
const _cacheMissing = (name: string, type: string): never => {
  throw new Error(`Failed to execute '${name}' on '${type}': the method is not implemented.`);
};
const _cacheQuery = (request: Request, options?: CacheQueryOptions): CacheQuery => ({
  url: request.url.split("#")[0], headers: _wireHeaders(request.headers), head: !_workerdStorage && request.method === "HEAD",
  ignoreSearch: Boolean(options?.ignoreSearch), ignoreVary: Boolean(options?.ignoreVary),
});

const _cacheNames = new WeakMap<Cache, string>();
const _cacheStub = (cache: Cache): StoreStub => {
  const name = _cacheNames.get(cache);
  if (name === undefined) throw new TypeError("Illegal invocation");
  return _systemStub("$Cache", name, []);
};
class Cache {
  constructor(name: string) { _cacheNames.set(this, name); }
  get [Symbol.toStringTag](): string { return "Cache"; }
  add(): never { return _cacheMissing("add", "Cache"); }
  addAll(): never { return _cacheMissing("addAll", "Cache"); }
  matchAll(): never { return _cacheMissing("matchAll", "Cache"); }
  keys(): never { return _cacheMissing("keys", "Cache"); }
  async put(...[input, response]: [Request | string, Response]): Promise<void> {
    const stub = _cacheStub(this);
    const request = _cacheRequest(input);
    if (request.method !== "GET") throw new TypeError("Cannot cache response to non-GET request.");
    if (!(response instanceof Response)) throw new TypeError("cache.put() requires a Response");
    if (response.status === 206) throw new TypeError("Cannot cache response to a range request (206 Partial Content).");
    const vary = (response.headers.get("vary") ?? "").toLowerCase().split(",").map((v) => v.trim()).filter(Boolean);
    if (vary.includes("*")) throw new TypeError("Cannot cache response with 'Vary: *' header.");
    const variant = [...new Set(vary)].sort().map((field) => [field, _headerOctets(request.headers, field)]);
    const meta = { status: response.status, statusText: response.statusText, headers: _wireHeaders(response.headers) };
    const body = _takeBody(response);
    await _callStore(stub, "write", [request.url.split("#")[0], variant, meta], body instanceof Uint8Array ? _asStream(body) : body);
  }
  async match(...[input, options]: [Request | string, CacheQueryOptions?]): Promise<Response | undefined> {
    const stub = _cacheStub(this);
    const request = _cacheRequest(input);
    _cacheOptions(options);
    if (request.method !== "GET" && (_workerdStorage || request.method !== "HEAD") && !options?.ignoreMethod) return undefined;
    const { result, response } = await _callStore(stub, "read", [_cacheQuery(request, options)]);
    if (result === null) return undefined;
    if (typeof result !== "object") throw new Error("Invalid cache response");
    const meta = result as CacheResponse;
    const hit = new Response(response.body, { ...meta, headers: _receivedHeaders(meta.headers) });
    _freezeHeaders(hit.headers);
    return hit;
  }
  async delete(...[input, options]: [Request | string, CacheQueryOptions?]): Promise<boolean> {
    const stub = _cacheStub(this);
    const request = _cacheRequest(input);
    _cacheOptions(options);
    if (request.method !== "GET" && !options?.ignoreMethod) return false;
    return (await _callStore(stub, "remove", [_cacheQuery(request, options)])).result === true;
  }
}

const _defaultCache = new Cache("default");
class CacheStorage {
  get [Symbol.toStringTag](): string { return "CacheStorage"; }
  get default(): Cache { return _defaultCache; }
  delete(): never { return _cacheMissing("delete", "CacheStorage"); }
  match(): never { return _cacheMissing("match", "CacheStorage"); }
  has(): never { return _cacheMissing("has", "CacheStorage"); }
  keys(): never { return _cacheMissing("keys", "CacheStorage"); }
  async open(...[cacheName]: [unknown]): Promise<Cache> { return new Cache("named:" + String(cacheName)); }
}
const caches = new CacheStorage();
