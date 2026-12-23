// Request, Response and fetch.

const _NULL_BODY = [101, 204, 205, 304];

class _Body {
  constructor(body, headers) {
    let type = null;
    this._used = false;
    this._data = null;
    if (body === null || body === undefined) return;
    if (typeof body === "string") { this._data = body; type = "text/plain;charset=UTF-8"; }
    else if (body instanceof ReadableStream) {
      if (body.locked) throw new TypeError("The body stream is locked");
      this._data = body;
    }
    else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) this._data = _view(body).slice();
    else if (body instanceof Blob) { this._data = body._bytes; type = body.type || null; }
    else if (body instanceof FormData) [this._data, type] = _encodeForm(body);
    else if (body instanceof URLSearchParams) { this._data = body.toString(); type = "application/x-www-form-urlencoded;charset=UTF-8"; }
    else { this._data = String(body); type = "text/plain;charset=UTF-8"; }
    if (type !== null && !headers.has("content-type")) headers.set("content-type", type);
  }
  get bodyUsed() { return this._used || (this._data instanceof ReadableStream && this._data.locked); }
  get body() {
    if (this._data === null || this._data instanceof ReadableStream) return this._data;
    const bytes = _utf8(this._data);
    this._data = ReadableStream.from(bytes.length > 0 ? [bytes] : []);
    return this._data;
  }
  // Hands the body over: null, a string, bytes, or a stream.
  _take() {
    if (this.bodyUsed) throw new TypeError("The body has already been used");
    this._used = this._data !== null;
    return this._data;
  }
  _split() {
    if (this.bodyUsed) throw new TypeError("The body has already been used");
    if (!(this._data instanceof ReadableStream)) return this._data;
    const [mine, copy] = this._data.tee();
    this._data = mine;
    return copy;
  }
  async bytes() {
    const data = this._take();
    return typeof data === "string" ? _utf8(data) : _collect(data, Infinity);
  }
  async arrayBuffer() { return (await this.bytes()).slice().buffer; }
  async text() {
    if (typeof this._data === "string") return this._take();
    return new TextDecoder().decode(await this.bytes());
  }
  async json() { return JSON.parse(await this.text()); }
  async blob() { return new Blob([await this.bytes()], { type: this.headers.get("content-type") ?? "" }); }
  async formData() { return _parseForm(this.headers.get("content-type") ?? "", await this.bytes()); }
}

class Request extends _Body {
  constructor(input, init) {
    const from = input instanceof Request ? input : null;
    const o = init ?? {};
    const headers = new Headers(o.headers ?? from?.headers);
    super(o.body !== undefined ? o.body : from ? from._take() : null, headers);
    this.url = from ? from.url : new URL(String(input)).href;
    this.method = String(o.method ?? from?.method ?? "GET").toUpperCase();
    this.headers = headers;
    this.redirect = o.redirect ?? from?.redirect ?? "follow";
    this.signal = o.signal ?? from?.signal ?? new AbortController().signal;
    if (!/^[!#$%&'*+.^_`|~0-9A-Z-]+$/.test(this.method)) throw new TypeError("Invalid request method");
    if (!["follow", "manual", "error"].includes(this.redirect)) throw new TypeError("Invalid redirect mode");
    if (this._data !== null && (this.method === "GET" || this.method === "HEAD")) {
      throw new TypeError("A GET or HEAD request cannot have a body");
    }
  }
  clone() {
    const { method, headers, redirect, signal } = this;
    return new Request(this.url, { method, headers, redirect, signal, body: this._split() ?? undefined });
  }
}

class Response extends _Body {
  constructor(body, init) {
    const o = init ?? {};
    const headers = new Headers(o.headers);
    super(body, headers);
    this.status = o.status ?? 200;
    this.statusText = o.statusText ?? "";
    this.headers = headers;
    this.webSocket = o.webSocket ?? null;
    this.url = "";
    this.redirected = false;
    this.type = "default";
    const upgrade = this.status === 101 && this.webSocket !== null;
    if (!upgrade && !(Number.isInteger(this.status) && this.status >= 200 && this.status <= 599)) {
      throw new RangeError("Invalid response status");
    }
    if (this._data !== null && _NULL_BODY.includes(this.status)) throw new TypeError("This response status cannot have a body");
  }
  get ok() { return this.status >= 200 && this.status < 300; }
  clone() {
    const { status, statusText, headers } = this;
    return new Response(this._split(), { status, statusText, headers });
  }
  static json(data, init) {
    const headers = new Headers(init?.headers);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    return new Response(JSON.stringify(data), { ...init, headers });
  }
  static redirect(url, status) {
    return new Response(null, { status: status ?? 302, headers: { location: new URL(String(url)).href } });
  }
  static error() {
    const response = new Response(null);
    response.status = 0;
    response.type = "error";
    return response;
  }
}

// Sends `request` and resolves to the Response. `to` is where the frame goes.
const _fetch = async (to, request) => {
  const { url, method, redirect, signal } = request;
  signal.throwIfAborted();
  const sent = _call((id) => {
    _sendBody({ t: "req", id, to, kind: "http", url, method, redirect, headers: [...request.headers] }, request._take());
  });
  const aborted = Promise.withResolvers();
  const onAbort = () => aborted.reject(signal.reason);
  signal.addEventListener("abort", onAbort);
  try {
    const { head, payload } = await Promise.race([sent, aborted.promise]);
    return _responseOf(head, payload);
  } catch (e) {
    // An answer after the abort has nobody to read its body.
    if (signal.aborted) sent.then(({ head, payload }) => _bodyOf(head, payload)?.cancel?.(), () => {});
    throw e;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
};
const _responseOf = (head, payload) => {
  const response = new Response(_bodyOf(head, payload), {
    status: head.status, headers: head.headers, webSocket: head.ws ? new _RemoteSocket(head.ws) : null,
  });
  response.url = head.url ?? "";
  response.redirected = head.redirected === true;
  return response;
};
const fetch = async (input, init) => {
  const request = input instanceof Request && init === undefined ? input : new Request(input, init);
  if (!/^https?:/.test(request.url)) throw new TypeError("fetch needs an http or https URL");
  return _fetch("net", request);
};

// Answers an `http` request with what `handle` makes of it.
const _serveHttp = async (head, payload, handle) => {
  const bare = head.method === "GET" || head.method === "HEAD";
  const body = _bodyOf(head, payload);
  // A GET with a body is legal on the wire but not in a Request; it is dropped, as Workers does.
  if (bare) body?.cancel?.();
  const request = new Request(head.url, { method: head.method, headers: head.headers, body: bare ? undefined : body ?? undefined });
  try {
    const response = await handle(request);
    if (!(response instanceof Response)) throw new TypeError("The handler did not return a Response");
    const answer = { t: "res", id: head.id, status: response.status, headers: [...response.headers] };
    if (response.webSocket !== null) answer.ws = _handOver(response.webSocket);
    _sendBody(answer, response._take());
  } finally {
    // Nobody will read the rest of a body the handler left alone.
    if (body instanceof ReadableStream && !body.locked) body.cancel().catch(() => {});
  }
};
