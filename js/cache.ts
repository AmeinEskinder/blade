// The Cache API (`caches.default`, `caches.open`). Entries live per VM with global bounds on
// stores, entry count, and total bytes, all inside the VM heap limit.

const _MAX_CACHE_STORES = 64;
const _MAX_CACHE_ENTRIES = 1024;
const _MAX_CACHE_BYTES = 8388608;

interface CacheEntry {
  store: string;
  url: string;
  status: number;
  statusText: string;
  headers: [string, string][];
  bytes: Uint8Array;
  expires: number | null;
}

interface CacheQueryOptions {
  ignoreMethod?: boolean;
  ignoreSearch?: unknown;
  ignoreVary?: unknown;
}

const _cacheStores = new Map<string, Map<string, CacheEntry>>();
// Insertion-ordered index across all stores for global LRU/FIFO eviction.
const _cacheOrder = new Map<string, CacheEntry>();
let _cacheTotalBytes = 0;

const _cacheKey = (store: string, url: string): string => store + "\0" + url;

const _cacheRemove = (entry: CacheEntry): void => {
  const store = _cacheStores.get(entry.store);
  if (store !== undefined) {
    store.delete(entry.url);
    if (store.size === 0) _cacheStores.delete(entry.store);
  }
  if (_cacheOrder.delete(_cacheKey(entry.store, entry.url))) {
    _cacheTotalBytes -= entry.bytes.length;
  }
};

const _cacheStore = (name: string): Map<string, CacheEntry> => {
  let store = _cacheStores.get(name);
  if (store === undefined) {
    while (_cacheStores.size >= _MAX_CACHE_STORES) {
      const oldest = _cacheOrder.values().next();
      if (oldest.done) break;
      _cacheRemove(oldest.value);
    }
    store = new Map();
    _cacheStores.set(name, store);
  }
  return store;
};

const _cacheRequest = (input: Request | string): Request =>
  input instanceof Request ? input : new Request(String(input));

const _checkCacheOptions = (options?: CacheQueryOptions): CacheQueryOptions => {
  const opts = options ?? {};
  if (opts.ignoreSearch !== undefined) {
    throw new Error("The 'ignoreSearch' field on 'CacheQueryOptions' is not implemented.");
  }
  if (opts.ignoreVary !== undefined) {
    throw new Error("The 'ignoreVary' field on 'CacheQueryOptions' is not implemented.");
  }
  return opts;
};

const _cacheExpiry = (headers: Headers): number | null => {
  const cc = headers.get("cache-control") ?? "";
  if (/\bno-store\b/i.test(cc)) return -1;
  const maxAge = /(?:^|,)\s*(?:s-maxage|max-age)\s*=\s*(\d+)/i.exec(cc);
  if (maxAge !== null) return Date.now() + Number(maxAge[1]) * 1000;
  const expires = headers.get("expires");
  if (expires !== null) {
    const at = Date.parse(expires);
    if (!Number.isNaN(at)) return at;
  }
  return null;
};

// Reads a response body into owned bytes, encoding string chunks as UTF-8 and copying views.
const _readCacheBody = async (response: Response): Promise<Uint8Array> => {
  const data = _takeBody(response);
  if (data === null) return new Uint8Array(0);
  if (typeof data === "string") return _utf8(data);
  if (data instanceof Uint8Array) return data.slice();
  const reader = data.getReader();
  const pieces: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = typeof value === "string"
      ? _utf8(value)
      : _view(value as ArrayBuffer | ArrayBufferView).slice();
    total += chunk.length;
    if (total > _MAX_CACHE_BYTES) throw new RangeError("The cached response body is too large");
    pieces.push(chunk);
  }
  return pieces.length === 1 ? pieces[0] : _join(pieces);
};

const _cacheRange = (header: string | null, size: number): [number, number] | null => {
  if (header === null) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null || (match[1] === "" && match[2] === "") || size === 0) return null;
  let start = 0;
  let end = size - 1;
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (suffix <= 0) return null;
    start = Math.max(0, size - suffix);
  } else {
    start = Number(match[1]);
    if (match[2] !== "") end = Math.min(Number(match[2]), size - 1);
  }
  if (start > end || start >= size) return null;
  return [start, end];
};

const _cacheNames = new WeakMap<Cache, string>();
class Cache {
  constructor(name: string) { _cacheNames.set(this, name); }
  get [Symbol.toStringTag](): string { return "Cache"; }
  async put(input: Request | string, response: Response): Promise<void> {
    const name = _cacheNames.get(this);
    if (name === undefined) throw new TypeError("Illegal invocation");
    const request = _cacheRequest(input);
    if (request.method !== "GET") throw new TypeError("Cannot cache response to non-GET request.");
    if (!(response instanceof Response)) throw new TypeError("cache.put() requires a Response");
    if (response.status === 206) throw new TypeError("Cannot cache response to a range request (206 Partial Content).");
    const vary = response.headers.get("vary") ?? "";
    if (vary.split(",").some((v) => v.trim() === "*")) {
      throw new TypeError("Cannot cache response with 'Vary: *' header.");
    }
    const bytes = await _readCacheBody(response);
    const expires = _cacheExpiry(response.headers);
    if (expires === -1) return;
    const store = _cacheStore(name);
    const prev = store.get(request.url);
    if (prev !== undefined) _cacheRemove(prev);
    while (_cacheOrder.size >= _MAX_CACHE_ENTRIES || _cacheTotalBytes + bytes.length > _MAX_CACHE_BYTES) {
      const oldest = _cacheOrder.values().next();
      if (oldest.done) break;
      _cacheRemove(oldest.value);
    }
    const entry: CacheEntry = {
      store: name,
      url: request.url,
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers],
      bytes,
      expires,
    };
    store.set(request.url, entry);
    _cacheOrder.set(_cacheKey(name, request.url), entry);
    _cacheTotalBytes += bytes.length;
  }
  async match(input: Request | string, options?: CacheQueryOptions): Promise<Response | undefined> {
    const name = _cacheNames.get(this);
    if (name === undefined) throw new TypeError("Illegal invocation");
    const opts = _checkCacheOptions(options);
    const request = _cacheRequest(input);
    if (request.method !== "GET" && !opts.ignoreMethod) return undefined;
    const store = _cacheStores.get(name);
    const entry = store?.get(request.url);
    if (entry === undefined) return undefined;
    if (entry.expires !== null && entry.expires <= Date.now()) {
      _cacheRemove(entry);
      return undefined;
    }
    const headers = new Headers(entry.headers);
    const range = _cacheRange(request.headers.get("range"), entry.bytes.length);
    if (range !== null) {
      const [start, end] = range;
      headers.set("content-range", `bytes ${start}-${end}/${entry.bytes.length}`);
      return new Response(entry.bytes.slice(start, end + 1), { status: 206, statusText: entry.statusText, headers });
    }
    return new Response(entry.bytes.slice(), { status: entry.status, statusText: entry.statusText, headers });
  }
  async delete(input: Request | string, options?: CacheQueryOptions): Promise<boolean> {
    const name = _cacheNames.get(this);
    if (name === undefined) throw new TypeError("Illegal invocation");
    const opts = _checkCacheOptions(options);
    const request = _cacheRequest(input);
    if (request.method !== "GET" && !opts.ignoreMethod) return false;
    const store = _cacheStores.get(name);
    const entry = store?.get(request.url);
    if (entry === undefined) return false;
    _cacheRemove(entry);
    return true;
  }
}

const _defaultCache = new Cache("default");
class CacheStorage {
  get [Symbol.toStringTag](): string { return "CacheStorage"; }
  get default(): Cache { return _defaultCache; }
  async open(cacheName: unknown): Promise<Cache> {
    // Workerd returns a distinct Cache handle per open(), even for "default" or the same name.
    return new Cache("named:" + String(cacheName));
  }
}
const caches = new CacheStorage();
