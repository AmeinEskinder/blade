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
const _cacheQuery = (request: Request, options?: CacheQueryOptions): CacheQuery => ({
  url: request.url.split("#")[0], headers: [...request.headers], head: request.method === "HEAD",
  ignoreSearch: Boolean(options?.ignoreSearch), ignoreVary: Boolean(options?.ignoreVary),
});

const _cacheNames = new WeakMap<Cache, string>();
const _cacheStub = (cache: Cache): StoreStub => {
  const name = _cacheNames.get(cache);
  if (name === undefined) throw new TypeError("Illegal invocation");
  return _systemStub("$Cache", name, []);
};
const _unsupportedCacheMethod = (owner: string, method: string): never => {
  throw new Error(`Failed to execute '${method}' on '${owner}': the method is not implemented.`);
};
class Cache {
  constructor(name: string) { _cacheNames.set(this, name); }
  get [Symbol.toStringTag](): string { return "Cache"; }
  add(): never { return _unsupportedCacheMethod("Cache", "add"); }
  addAll(): never { return _unsupportedCacheMethod("Cache", "addAll"); }
  keys(): never { return _unsupportedCacheMethod("Cache", "keys"); }
  matchAll(): never { return _unsupportedCacheMethod("Cache", "matchAll"); }
  async put(input: Request | string, response: Response): Promise<void> {
    const stub = _cacheStub(this);
    const request = _cacheRequest(input);
    if (request.method !== "GET") throw new TypeError("Cannot cache response to non-GET request.");
    if (!(response instanceof Response)) throw new TypeError("cache.put() requires a Response");
    if (response.status === 206) throw new TypeError("Cannot cache response to a range request (206 Partial Content).");
    const vary = (response.headers.get("vary") ?? "").toLowerCase().split(",").map((v) => v.trim()).filter(Boolean);
    if (vary.includes("*")) throw new TypeError("Cannot cache response with 'Vary: *' header.");
    const variant = [...new Set(vary)].sort().map((field) => [field, request.headers.get(field)]);
    const meta = { status: response.status, statusText: response.statusText, headers: [...response.headers] };
    const body = _takeBody(response);
    await _callStore(stub, "write", [request.url.split("#")[0], variant, meta], body instanceof Uint8Array ? _asStream(body) : body);
  }
  async match(input: Request | string, options?: CacheQueryOptions): Promise<Response | undefined> {
    const stub = _cacheStub(this);
    const request = _cacheRequest(input);
    if (request.method !== "GET" && request.method !== "HEAD" && !options?.ignoreMethod) return undefined;
    const { result, response } = await _callStore(stub, "read", [_cacheQuery(request, options)]);
    if (result === null) return undefined;
    if (typeof result !== "object") throw new Error("Invalid cache response");
    const hit = new Response(response.body, result);
    _freezeHeaders(hit.headers);
    return hit;
  }
  async delete(input: Request | string, options?: CacheQueryOptions): Promise<boolean> {
    const stub = _cacheStub(this);
    const request = _cacheRequest(input);
    if (request.method !== "GET" && !options?.ignoreMethod) return false;
    return (await _callStore(stub, "remove", [_cacheQuery(request, options)])).result === true;
  }
}

const _defaultCache = new Cache("default");
class CacheStorage {
  get [Symbol.toStringTag](): string { return "CacheStorage"; }
  get default(): Cache { return _defaultCache; }
  delete(): never { return _unsupportedCacheMethod("CacheStorage", "delete"); }
  has(): never { return _unsupportedCacheMethod("CacheStorage", "has"); }
  keys(): never { return _unsupportedCacheMethod("CacheStorage", "keys"); }
  match(): never { return _unsupportedCacheMethod("CacheStorage", "match"); }
  async open(cacheName: unknown): Promise<Cache> { return new Cache("named:" + String(cacheName)); }
}
const caches = new CacheStorage();
