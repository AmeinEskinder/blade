// Both sides of the bridge use Node streams over the Worker body. There is no
// transport here other than fetch, and no association between a port and a socket.
import { Buffer } from "node:buffer";
import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";
import { coded, invalidArgType, outOfRange } from "node:internal/errors";
import type { Done } from "node:internal/stream_state";

export const maxHeaderSize = 16384;
export const METHODS = (
  "ACL BIND CHECKOUT CONNECT COPY DELETE GET HEAD LINK LOCK M-SEARCH MERGE MKACTIVITY MKCALENDAR MKCOL MOVE NOTIFY " +
  "OPTIONS PATCH POST PROPFIND PROPPATCH PURGE PUT QUERY REBIND REPORT SEARCH SOURCE SUBSCRIBE TRACE UNBIND UNLINK UNLOCK UNSUBSCRIBE"
).split(" ");
export const STATUS_CODES: Record<number, string> = {
  100: "Continue", 101: "Switching Protocols", 102: "Processing", 103: "Early Hints", 200: "OK", 201: "Created",
  202: "Accepted", 203: "Non-Authoritative Information", 204: "No Content", 205: "Reset Content",
  206: "Partial Content", 207: "Multi-Status", 208: "Already Reported", 226: "IM Used", 300: "Multiple Choices",
  301: "Moved Permanently", 302: "Found", 303: "See Other", 304: "Not Modified", 305: "Use Proxy",
  307: "Temporary Redirect", 308: "Permanent Redirect", 400: "Bad Request", 401: "Unauthorized",
  402: "Payment Required", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 406: "Not Acceptable",
  407: "Proxy Authentication Required", 408: "Request Timeout", 409: "Conflict", 410: "Gone", 411: "Length Required",
  412: "Precondition Failed", 413: "Payload Too Large", 414: "URI Too Long", 415: "Unsupported Media Type",
  416: "Range Not Satisfiable", 417: "Expectation Failed", 418: "I'm a Teapot", 421: "Misdirected Request",
  422: "Unprocessable Entity", 423: "Locked", 424: "Failed Dependency", 425: "Too Early", 426: "Upgrade Required",
  428: "Precondition Required", 429: "Too Many Requests", 431: "Request Header Fields Too Large",
  451: "Unavailable For Legal Reasons", 500: "Internal Server Error", 501: "Not Implemented", 502: "Bad Gateway",
  503: "Service Unavailable", 504: "Gateway Timeout", 505: "HTTP Version Not Supported",
  506: "Variant Also Negotiates", 507: "Insufficient Storage", 508: "Loop Detected", 509: "Bandwidth Limit Exceeded",
  510: "Not Extended", 511: "Network Authentication Required",
};

type HeaderValue = string | number | string[];
type Fields = Record<string, HeaderValue>;
type HeaderList = Fields | string[];
type Listener = () => void;

export function validateHeaderName(name: string): void {
  if (typeof name !== "string" || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) {
    throw coded("ERR_INVALID_HTTP_TOKEN", 'Header name must be a valid HTTP token ["' + name + '"]', TypeError);
  }
}
export function validateHeaderValue(name: string, value: HeaderValue): void {
  if (value === undefined) throw coded("ERR_HTTP_INVALID_HEADER_VALUE", 'Invalid value "undefined" for header "' + name + '"', TypeError);
  if (/[^\t\x20-\x7e\x80-\xff]/.test(String(value))) throw coded("ERR_INVALID_CHAR", 'Invalid character in header content ["' + name + '"]', TypeError);
}

interface AgentOptions {
  keepAlive?: boolean;
  keepAliveMsecs?: number;
  maxSockets?: number;
  maxFreeSockets?: number;
  maxTotalSockets?: number;
  scheduling?: string;
}
export class Agent extends EventEmitter {
  static defaultMaxSockets = Infinity;
  defaultPort = 80;
  protocol = "http:";
  options: AgentOptions;
  keepAlive: boolean;
  keepAliveMsecs: number;
  maxSockets: number;
  maxFreeSockets: number;
  maxTotalSockets: number;
  scheduling: string;
  sockets = Object.create(null);
  freeSockets = Object.create(null);
  requests = Object.create(null);
  totalSocketCount = 0;
  constructor(options: AgentOptions = {}) {
    super();
    this.options = { ...options };
    this.keepAlive = options.keepAlive ?? false;
    this.keepAliveMsecs = options.keepAliveMsecs ?? 1000;
    this.maxSockets = options.maxSockets ?? Agent.defaultMaxSockets;
    this.maxFreeSockets = options.maxFreeSockets ?? 256;
    this.maxTotalSockets = options.maxTotalSockets ?? Infinity;
    this.scheduling = options.scheduling ?? "lifo";
  }
  getName(options: RequestOptions = {}): string {
    return (options.host ?? "localhost") + ":" + (options.port ?? "") + ":" + (options.localAddress ?? "");
  }
  destroy(): void {}
}
export const globalAgent = new Agent({ keepAlive: true });

class HttpSocket extends EventEmitter {
  remoteAddress = "127.0.0.1";
  remoteFamily = "IPv4";
  encrypted = false;
  destroyed = false;
  setTimeout(_ms: number, done?: Listener): this { if (done) this.once("timeout", done); return this; }
  setNoDelay(): this { return this; }
  setKeepAlive(): this { return this; }
  ref(): this { return this; }
  unref(): this { return this; }
  destroy(): void { this.destroyed = true; this.emit("close"); }
}

export class IncomingMessage extends Readable {
  socket: HttpSocket;
  httpVersion = "1.1";
  httpVersionMajor = 1;
  httpVersionMinor = 1;
  complete = false;
  aborted = false;
  url = "";
  method?: string;
  statusCode?: number;
  statusMessage?: string;
  headers: Record<string, string | string[]> = Object.create(null);
  rawHeaders: string[] = [];
  trailers = {};
  rawTrailers: string[] = [];
  #reader?: ReadableStreamDefaultReader;
  constructor(socket = new HttpSocket(), source?: Request | Response) {
    super();
    this.socket = socket;
    if (!source) return;
    if (source instanceof Request) {
      this.method = source.method;
      const url = new URL(source.url);
      this.url = url.pathname + url.search;
    } else {
      this.statusCode = source.status;
      this.statusMessage = source.statusText || STATUS_CODES[source.status] || "";
    }
    for (const [name, value] of source.headers) {
      const key = name.toLowerCase();
      this.rawHeaders.push(name, value);
      const old = this.headers[key];
      if (key === "set-cookie") this.headers[key] = Array.isArray(old) ? [...old, value] : [value];
      else this.headers[key] = old === undefined ? value : old + (key === "cookie" ? "; " : ", ") + value;
    }
    this.#reader = source.body?.getReader();
  }
  get connection(): HttpSocket { return this.socket; }
  setTimeout(ms: number, done?: Listener): this { this.socket.setTimeout(ms, done); return this; }
  _read(): void {
    if (!this.#reader) {
      this.complete = true;
      this.push(null);
      return;
    }
    this.#reader.read().then(({ done, value }) => {
      if (done) this.complete = true;
      this.push(done ? null : Buffer.from(value));
    }).catch((e) => this.destroy(e));
  }
  _destroy(error: Error | null, done: Done): void {
    if (!this.complete) {
      this.aborted = true;
      this.emit("aborted");
      this.#reader?.cancel(error).catch(() => {});
    }
    done(error);
  }
}

export class OutgoingMessage extends Writable {
  socket = new HttpSocket();
  headersSent = false;
  #fields = new Map<string, { name: string; value: HeaderValue }>();
  #writer?: WritableStreamDefaultWriter<Uint8Array>;
  constructor() { super({ autoDestroy: false }); }
  get connection(): HttpSocket { return this.socket; }
  get finished(): boolean { return this.writableEnded === true; }
  setHeader(name: string, value: HeaderValue): this {
    if (this.headersSent) throw coded("ERR_HTTP_HEADERS_SENT", "Cannot set headers after they are sent to the client");
    validateHeaderName(name);
    validateHeaderValue(name, value);
    this.#fields.set(name.toLowerCase(), { name, value });
    return this;
  }
  appendHeader(name: string, value: HeaderValue): this {
    const current = this.getHeader(name);
    return this.setHeader(name, current === undefined ? value : [current, value].flat().map(String));
  }
  setHeaders(headers: Iterable<[string, HeaderValue]>): this {
    for (const [name, value] of headers) this.setHeader(name, value);
    return this;
  }
  getHeader(name: string): HeaderValue | undefined { return this.#fields.get(name.toLowerCase())?.value; }
  hasHeader(name: string): boolean { return this.#fields.has(name.toLowerCase()); }
  removeHeader(name: string): void {
    if (this.headersSent) throw coded("ERR_HTTP_HEADERS_SENT", "Cannot remove headers after they are sent to the client");
    this.#fields.delete(name.toLowerCase());
  }
  getHeaderNames(): string[] { return [...this.#fields.keys()]; }
  getRawHeaderNames(): string[] { return [...this.#fields.values()].map(field => field.name); }
  getHeaders(): Fields {
    const headers = Object.create(null);
    for (const [key, field] of this.#fields) headers[key] = field.value;
    return headers;
  }
  _setFields(fields?: HeaderList): void {
    if (Array.isArray(fields)) {
      for (let i = 0; i < fields.length; i += 2) this.appendHeader(fields[i], fields[i + 1]);
    } else if (fields) this.setHeaders(Object.entries(fields));
  }
  _send(_headers: Headers, _body: ReadableStream | null): void {}
  _hasBody(): boolean { return true; }
  #send(stream: boolean): void {
    if (this.headersSent) return;
    const headers = new Headers();
    for (const { name, value } of this.#fields.values()) {
      if (Array.isArray(value)) for (const item of value) headers.append(name, item);
      else headers.set(name, String(value));
    }
    this.headersSent = true;
    if (!stream || !this._hasBody()) return this._send(headers, null);
    const pipe = new TransformStream<Uint8Array, Uint8Array>();
    this.#writer = pipe.writable.getWriter();
    this._send(headers, pipe.readable);
  }
  flushHeaders(): void { this.#send(true); }
  _write(chunk: Uint8Array, _encoding: string, done: Done): void {
    this.#send(true);
    // A write completes when the consumer takes the chunk. Node's high water
    // mark therefore bounds a producer even if the other end stops reading.
    if (!this.#writer) { done(); return; }
    this.#writer.write(Buffer.from(chunk)).then(() => done(), done);
  }
  _final(done: Done): void {
    this.#send(false);
    if (!this.#writer) { done(); return; }
    this.#writer.close().then(() => done(), done);
  }
  _destroy(error: Error | null, done: Done): void {
    this.#writer?.abort(error).catch(() => {});
    done(error);
  }
  setTimeout(ms: number, done?: Listener): this { this.socket.setTimeout(ms, done); return this; }
}

export interface RequestOptions {
  protocol?: string;
  host?: string;
  hostname?: string;
  port?: string | number;
  localAddress?: string;
  method?: string;
  path?: string;
  auth?: string;
  headers?: HeaderList;
  agent?: Agent | false;
  setHost?: boolean;
  signal?: AbortSignal;
  timeout?: number;
}
type ResponseListener = (response: IncomingMessage) => void;
export type RequestArgs = [string | URL | RequestOptions, (RequestOptions | ResponseListener)?, ResponseListener?];

export class ClientRequest extends OutgoingMessage {
  method: string;
  path: string;
  protocol: string;
  host: string;
  agent: Agent | false;
  aborted = false;
  reusedSocket = false;
  res?: IncomingMessage;
  #url: string;
  #abort = new AbortController();
  #timeout?: number;
  constructor(input: RequestArgs[0], options?: RequestOptions | ResponseListener, callback?: ResponseListener, agent = globalAgent) {
    super();
    const url = typeof input === "string" ? new URL(input) : input instanceof URL ? input : undefined;
    const opts: RequestOptions = Object.assign({}, url ? {} : input, typeof options === "object" ? options : {});
    const listener = typeof options === "function" ? options : callback;
    if (listener) this.once("response", listener);
    this.agent = opts.agent ?? agent;
    this.protocol = opts.protocol ?? url?.protocol ?? agent.protocol;
    if (this.protocol !== agent.protocol) {
      throw coded("ERR_INVALID_PROTOCOL", 'Protocol "' + this.protocol + '" not supported. Expected "' + agent.protocol + '"', TypeError);
    }
    this.socket.encrypted = this.protocol === "https:";
    this.method = (opts.method || "GET").toUpperCase();
    validateHeaderName(this.method);
    this.host = opts.hostname || opts.host || url?.hostname || "localhost";
    const host = this.host.includes(":") && !this.host.startsWith("[") ? "[" + this.host + "]" : this.host;
    const port = opts.port ?? url?.port;
    const authority = host + (port && Number(port) !== agent.defaultPort ? ":" + port : "");
    this.path = opts.path ?? (url ? url.pathname + url.search : "/");
    if (/[^\x21-\xff]/.test(this.path)) throw coded("ERR_UNESCAPED_CHARACTERS", "Request path contains unescaped characters", TypeError);
    this.#url = this.protocol + "//" + authority + (this.path.startsWith("/") ? "" : "/") + this.path;
    this._setFields(opts.headers);
    if (opts.setHost !== false && !this.hasHeader("host")) this.setHeader("Host", authority);
    const auth = opts.auth ?? (url?.username ? decodeURIComponent(url.username) + ":" + decodeURIComponent(url.password) : null);
    if (auth && !this.hasHeader("authorization")) this.setHeader("Authorization", "Basic " + Buffer.from(auth).toString("base64"));
    if (opts.timeout) this.setTimeout(opts.timeout);
    if (opts.signal) {
      const abort = () => this.destroy(coded("ABORT_ERR", "The operation was aborted"));
      if (opts.signal.aborted) queueMicrotask(abort);
      else {
        const signal = opts.signal;
        signal.addEventListener("abort", abort, { once: true });
        this.once("close", () => signal.removeEventListener("abort", abort));
      }
    }
    queueMicrotask(() => { if (!this.destroyed) this.emit("socket", this.socket); });
  }
  setTimeout(ms: number, done?: Listener): this {
    if (done) this.once("timeout", done);
    if (this.#timeout !== undefined) clearTimeout(this.#timeout);
    if (ms > 0) this.#timeout = setTimeout(() => this.emit("timeout"), ms);
    return this;
  }
  setNoDelay(): this { return this; }
  setSocketKeepAlive(): this { return this; }
  abort(): void {
    if (this.aborted) return;
    this.aborted = true;
    queueMicrotask(() => this.emit("abort"));
    this.destroy();
  }
  _hasBody(): boolean { return this.method !== "GET" && this.method !== "HEAD"; }
  _send(headers: Headers, body: ReadableStream | null): void {
    // All policy (DNS, address checks and the allowlist) stays in egress. Node
    // returns redirects to its caller, even if a Location names another host.
    fetch(this.#url, { method: this.method, headers, body, redirect: "manual", signal: this.#abort.signal }).then(response => {
      if (this.#timeout !== undefined) clearTimeout(this.#timeout);
      if (this.destroyed) { response.body?.cancel().catch(() => {}); return; }
      const message = new IncomingMessage(this.socket, response);
      this.res = message;
      message.once("close", () => this.destroy());
      if (!this.emit("response", message)) message.resume();
    }, (error) => this.destroy(error));
  }
  _destroy(error: Error | null, done: Done): void {
    if (this.#timeout !== undefined) clearTimeout(this.#timeout);
    this.#abort.abort(error);
    if (this.res && !this.res.complete) this.res.destroy(error);
    super._destroy(error, done);
  }
}

export function client(agent: Agent) {
  function request(input: RequestArgs[0], options?: RequestArgs[1], callback?: ResponseListener): ClientRequest {
    return new ClientRequest(input, options, callback, agent);
  }
  function get(...args: RequestArgs): ClientRequest { return request(...args).end(); }
  return { request, get };
}

export class ServerResponse extends OutgoingMessage {
  req: IncomingMessage;
  statusCode = 200;
  statusMessage?: string;
  sendDate = true;
  #respond: (response: Response) => void;
  constructor(req: IncomingMessage, respond: (response: Response) => void = () => {}) {
    super();
    this.req = req;
    this.socket = req.socket;
    this.#respond = respond;
    this.once("finish", () => this.destroy());
  }
  writeHead(status: number, reason?: string | HeaderList, headers?: HeaderList): this {
    if (this.headersSent) throw coded("ERR_HTTP_HEADERS_SENT", "Cannot write headers after they are sent to the client");
    if (!Number.isInteger(status) || status < 100 || status > 999) throw coded("ERR_HTTP_INVALID_STATUS_CODE", "Invalid status code: " + status, RangeError);
    this.statusCode = status;
    if (typeof reason === "string") this.statusMessage = reason;
    this._setFields(typeof reason === "object" ? reason : headers);
    this.flushHeaders();
    return this;
  }
  _hasBody(): boolean { return this.req.method !== "HEAD" && ![204, 205, 304].includes(this.statusCode); }
  _send(headers: Headers, body: ReadableStream | null): void {
    this.statusMessage ??= STATUS_CODES[this.statusCode] ?? "unknown";
    this.#respond(new Response(body, { status: this.statusCode, statusText: this.statusMessage, headers }));
  }
}

type RequestListener = (request: IncomingMessage, response: ServerResponse) => unknown;
interface Address { address: string; family: string; port: number }
type ListenOptions = number | string | { port?: number; host?: string };
const servers = new Map<number, Server>();
let nextPort = 49152;

export class Server extends EventEmitter {
  #address: Address | null = null;
  timeout = 0;
  constructor(options?: object | RequestListener, handler?: RequestListener) {
    super();
    if (typeof options === "function") this.on("request", options as RequestListener);
    else if (handler) this.on("request", handler);
  }
  get listening(): boolean { return this.#address !== null; }
  address(): Address | null { return this.#address && { ...this.#address }; }
  listen(options: ListenOptions | Listener = 0, host?: string | Listener, callback?: Listener): this {
    if (this.listening) throw coded("ERR_SERVER_ALREADY_LISTEN", "Listen method has been called more than once without closing.");
    const done = typeof options === "function" ? options : typeof host === "function" ? host : callback;
    if (done) this.once("listening", done);
    let port = typeof options === "function" ? 0 : typeof options === "object" ? options.port ?? 0 : Number(options);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw outOfRange("port", ">= 0 and < 65536", port);
    if (port === 0) {
      do {
        port = nextPort++;
        if (nextPort > 65535) nextPort = 49152;
        if (port === 65535 && servers.size >= 16384) throw coded("EADDRINUSE", "No free ports");
      } while (servers.has(port));
    }
    if (servers.has(port)) throw coded("EADDRINUSE", "Address already in use: " + port);
    this.#address = { port, family: "IPv4", address: "127.0.0.1" };
    servers.set(port, this);
    queueMicrotask(() => this.emit("listening"));
    return this;
  }
  close(callback?: Listener): this {
    if (callback) this.once("close", callback);
    if (this.#address) servers.delete(this.#address.port);
    this.#address = null;
    queueMicrotask(() => this.emit("close"));
    return this;
  }
  ref(): this { return this; }
  unref(): this { return this; }
  setTimeout(ms: number, done?: Listener): this { this.timeout = ms; if (done) this.on("timeout", done); return this; }
}

export function createServer(options?: object | RequestListener, handler?: RequestListener): Server {
  return new Server(options, handler);
}

type ServerDescriptor = Server | number | { port: number };
function resolvePort(desc: ServerDescriptor): number {
  if (desc instanceof Server) {
    if (!desc.listening) desc.listen();
    return desc.address()!.port;
  }
  if (typeof desc === "number") return desc;
  if (typeof desc?.port === "number") return desc.port;
  throw invalidArgType("server", "Server or port", desc);
}

export async function handleAsNodeRequest(desc: ServerDescriptor, request: Request, _env?: unknown, _ctx?: unknown): Promise<Response> {
  const port = resolvePort(desc);
  const server = servers.get(port);
  if (!server) throw new Error("Http server with port " + port + " not found. This is likely a bug with your code. You should check if server.listen() was called with the same port (" + port + ")");
  return new Promise((resolve, reject) => {
    const req = new IncomingMessage(new HttpSocket(), request);
    const res = new ServerResponse(req, resolve);
    res.once("error", reject);
    res.once("close", () => {
      if (!res.headersSent) reject(new Error("Server closed without sending a response"));
      if (!req.complete) req.resume();
    });
    if (!server.emit("request", req, res)) reject(new Error("No request listener"));
  });
}
export function httpServerHandler(desc: ServerDescriptor) {
  const port = resolvePort(desc);
  return { fetch: (req: Request, env?: unknown, ctx?: unknown) => handleAsNodeRequest({ port }, req, env, ctx) };
}
