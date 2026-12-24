// Request, Response and fetch.

const _NULL_BODY: number[] = [101, 204, 205, 304];

/// What `new Request` and `new Response` take besides the body.
interface RequestInit {
  body?: unknown;
  headers?: HeadersInit | null;
  method?: unknown;
  redirect?: string;
  signal?: AbortSignal;
}
interface ResponseInit {
  status?: number;
  statusText?: string;
  headers?: HeadersInit | null;
  webSocket?: unknown;
  encodeBody?: string;
}

type BodyData = string | Uint8Array | ReadableStream | null;
class _Body {
  declare _used: boolean;
  declare _data: BodyData;
  constructor(body: unknown, headers: Headers) {
    let type: string | null = null;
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
  get bodyUsed(): boolean { return this._used || (this._data instanceof ReadableStream && this._data.locked); }
  get body(): BodyData {
    if (this._data === null || this._data instanceof ReadableStream) return this._data;
    const bytes = _utf8(this._data);
    this._data = ReadableStream.from(bytes.length > 0 ? [bytes] : []);
    return this._data;
  }
  // Hands the body over: null, a string, bytes, or a stream.
  _take(): BodyData {
    if (this.bodyUsed) throw new TypeError("The body has already been used");
    this._used = this._data !== null;
    return this._data;
  }
  _split(): BodyData {
    if (this.bodyUsed) throw new TypeError("The body has already been used");
    if (!(this._data instanceof ReadableStream)) return this._data;
    const [mine, copy] = this._data.tee();
    this._data = mine;
    return copy;
  }
  async bytes(): Promise<Uint8Array> {
    const data = this._take();
    return typeof data === "string" ? _utf8(data) : _collect(data, Infinity);
  }
  async arrayBuffer(): Promise<ArrayBuffer> { return (await this.bytes()).slice().buffer; }
  async text(): Promise<string> {
    if (typeof this._data === "string") return this._take() as string;
    return new TextDecoder().decode(await this.bytes());
  }
  async json(): Promise<unknown> { return JSON.parse(await this.text()); }
  async blob(): Promise<Blob> { return new Blob([await this.bytes()], { type: (this as unknown as Request).headers.get("content-type") ?? "" }); }
  async formData(): Promise<FormData> { return _parseForm((this as unknown as Request).headers.get("content-type") ?? "", await this.bytes()); }
}

class Request extends _Body {
  declare url: string;
  declare method: string;
  declare headers: Headers;
  declare redirect: string;
  declare signal: AbortSignal;
  constructor(input: string | Request, init?: RequestInit) {
    const from = input instanceof Request ? input : null;
    const o: RequestInit = init ?? {};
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
  clone(): Request {
    const { method, headers, redirect, signal } = this;
    return new Request(this.url, { method, headers, redirect, signal, body: this._split() ?? undefined });
  }
}

// Responses whose body already is what `content-encoding` says. The others hold it decoded.
const _encoded = new WeakSet<Response>();
class Response extends _Body {
  declare status: number;
  declare statusText: string;
  declare headers: Headers;
  declare webSocket: unknown;
  declare url: string;
  declare redirected: boolean;
  declare type: string;
  constructor(body?: unknown, init?: ResponseInit) {
    const o: ResponseInit = init ?? {};
    const headers = new Headers(o.headers as HeadersInit);
    super(body, headers);
    this.status = o.status ?? 200;
    this.statusText = o.statusText ?? "";
    this.headers = headers;
    this.webSocket = o.webSocket ?? null;
    this.url = "";
    this.redirected = false;
    this.type = "default";
    const encode = init instanceof Response ? (_encoded.has(init) ? "manual" : "automatic") : o.encodeBody ?? "automatic";
    if (encode !== "automatic" && encode !== "manual") throw new TypeError(`encodeBody: unexpected value: ${encode}`);
    if (encode === "manual") _encoded.add(this);
    const upgrade = this.status === 101 && this.webSocket !== null;
    if (!upgrade && !(Number.isInteger(this.status) && this.status >= 200 && this.status <= 599)) {
      throw new RangeError("Invalid response status");
    }
    if (this._data !== null && _NULL_BODY.includes(this.status)) throw new TypeError("This response status cannot have a body");
  }
  get ok(): boolean { return this.status >= 200 && this.status < 300; }
  clone(): Response {
    const { status, statusText, headers } = this;
    return new Response(this._split(), { status, statusText, headers, encodeBody: _encoded.has(this) ? "manual" : "automatic" });
  }
  static json(data: unknown, init?: ResponseInit): Response {
    const headers = new Headers(init?.headers as HeadersInit);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    return new Response(JSON.stringify(data), { ...init, headers });
  }
  static redirect(url: unknown, status?: unknown): Response {
    return new Response(null, { status: status as number ?? 302, headers: { location: new URL(String(url)).href } });
  }
  static error(): Response {
    const response = new Response(null);
    response.status = 0;
    response.type = "error";
    return response;
  }
}

// Sends `request` and resolves to the Response. `to` is where the frame goes.
const _fetch = async (to: RpcTarget | string, request: Request, entrypoint?: string): Promise<Response> => {
  const { url, method, redirect, signal } = request;
  signal.throwIfAborted();
  const sent = _call((id) => {
    const head: FrameHead = { t: "req", id, to, kind: "http", url, method, redirect, headers: [...request.headers] };
    if (entrypoint) head.entrypoint = entrypoint;
    _sendBody(head, request._take());
  });
  const aborted = Promise.withResolvers();
  const onAbort = () => aborted.reject(signal.reason);
  signal.addEventListener("abort", onAbort);
  try {
    const { head, payload } = await Promise.race([sent, aborted.promise]) as FrameAnswer;
    return _responseOf(head, payload);
  } catch (e) {
    // An answer after the abort has nobody to read its body.
    if (signal.aborted) sent.then(({ head, payload }) => (_bodyOf(head, payload) as ReadableStream | null)?.cancel?.(), () => {});
    throw e;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
};
const _responseOf = (head: FrameHead, payload: string): Response => {
  const response = new Response(_bodyOf(head, payload), {
    status: head.status as number, headers: head.headers as HeadersInit, webSocket: head.ws ? new _RemoteSocket(head.ws as string) : null,
    encodeBody: head.encoded ? "manual" : "automatic",
  });
  response.url = head.url as string ?? "";
  response.redirected = head.redirected === true;
  return response;
};
const fetch = async (input: string | Request, init?: RequestInit): Promise<Response> => {
  const request = input instanceof Request && init === undefined ? input : new Request(input, init);
  if (!/^https?:/.test(request.url)) throw new TypeError("fetch needs an http or https URL");
  return _fetch("net", request);
};

const _isGzip = (headers: Headers): boolean => headers.get("content-encoding")?.trim().toLowerCase() === "gzip";

// Answers an `http` request with what `handle` makes of it.
const _serveHttp = async (head: FrameHead, payload: string, handle: (request: Request) => Promise<Response>): Promise<void> => {
  const bare = head.method === "GET" || head.method === "HEAD";
  const body = _bodyOf(head, payload);
  // A GET with a body is legal on the wire but not in a Request; it is dropped, as Workers does.
  if (bare) (body as ReadableStream | null)?.cancel?.();
  const request = new Request(head.url as string, { method: head.method, headers: head.headers as HeadersInit, body: bare ? undefined : body ?? undefined });
  try {
    const response = await handle(request);
    if (!(response instanceof Response)) throw new TypeError("The handler did not return a Response");
    const encoded = _encoded.has(response);
    let headers: [string, string][] = [...response.headers];
    // workerd compresses such a body here. Without the header it is as right, and nothing is compressed.
    if (_object === null && !encoded && response._data !== null && _isGzip(response.headers)) headers = headers.filter(([name]) => name !== "content-encoding");
    const answer: { t: string; id: unknown; status: number; headers: [string, string][]; encoded: boolean; ws?: unknown } = { t: "res", id: head.id, status: response.status, headers, encoded };
    if (response.webSocket !== null) answer.ws = _handOver(response.webSocket);
    _sendBody(answer, response._take());
  } finally {
    // Nobody will read the rest of a body the handler left alone.
    if (body instanceof ReadableStream && !body.locked) body.cancel().catch(() => {});
  }
};
