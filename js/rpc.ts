// The payload is a structured clone. It names streams and handles by position, since
// every link on the way gives them different numbers.
// What a stub leads to is not held by it, so there is nothing to count. No plain object, or a clone would take its
// properties instead of asking what it is.
interface Binding { $: string; to?: string; cls?: string; [key: string]: unknown }
class Fetcher {
  constructor(to: Binding | ObjectAddress) { _bindings.set(this, to); }
  async fetch(...args: [input: string | Request, init?: RequestInit]): Promise<Response> {
    const to = _bindings.get(this);
    if (!to) throw _illegalInvocation();
    const [input, init] = args;
    if (!("$" in to)) return _fetch(to, _fetchRequest(input, init));
    const { to: service, entrypoint, props } = to as unknown as ServiceOptions & { to: string };
    return _fetch(service, _fetchRequest(input, init), { entrypoint, props });
  }
  connect(...args: Parameters<typeof _connect>): Socket {
    const to = _bindings.get(this);
    if (!to) throw _illegalInvocation();
    if (!arguments.length) throw new TypeError("Failed to execute 'connect' on 'Fetcher': parameter 1 is not of type 'SocketAddress or string'.");
    const [address, options] = args;
    if (!("$" in to)) return _dial(address, options, { to });
    const { to: service, entrypoint, props } = to as unknown as ServiceOptions & { to: string };
    return _dial(address, options, { to: service, service: { entrypoint, props } });
  }
  [Symbol.dispose](): void {}
  static binding(v: object): Binding | undefined {
    const to = _bindings.get(v);
    return to && !("$" in to) ? { $: "objectStub", ...to } : to;
  }
}
const _bindings = new WeakMap<object, Binding | ObjectAddress>();
const _bindingProxy = <T extends object>(stub: T, binding: Binding | ObjectAddress): T => {
  _bindings.set(stub, binding);
  return stub;
};
class DurableObjectStub extends Fetcher {
  declare readonly name: string | undefined;
  declare readonly id: DurableObjectId;
  constructor(to: ObjectAddress, id: DurableObjectId) {
    super(to);
    Object.defineProperty(this, "name", _ownField(id.name));
    Object.defineProperty(this, "id", _ownField(id));
  }
}
// One descriptor for all, as it is read at once.
const _OWN_FIELD: PropertyDescriptor = { value: undefined, enumerable: true, configurable: true };
const _ownField = (value: unknown): PropertyDescriptor => {
  _OWN_FIELD.value = value;
  return _OWN_FIELD;
};
class LoopbackServiceStub extends Fetcher {}
Object.defineProperty(DurableObjectStub, "name", { value: "DurableObject" });
_bindingClass(Fetcher);
_illegalConstructor(Fetcher);
_bindingClass(DurableObjectStub);
_illegalConstructor(DurableObjectStub);
_bindingClass(LoopbackServiceStub);
_illegalConstructor(LoopbackServiceStub);

// Byte streams and HTTP bodies go over the link as they are. In a stream of values the
// length of each chunk comes first, its high bit set for a Uint8Array sent as bytes.
const _valuePiece = (value: unknown): Uint8Array => {
  const raw = value instanceof Uint8Array;
  const bytes = raw ? value : _utf8(_encode(value));
  if (bytes.length > _MAX_TEXT) throw new RangeError("The stream chunk is too large");
  const piece = new Uint8Array(4 + bytes.length);
  new DataView(piece.buffer).setUint32(0, bytes.length + (raw ? 0x80000000 : 0));
  piece.set(bytes, 4);
  return piece;
};
const _valueStream = (bytes: ReadableStream<Uint8Array>): ReadableStream => {
  const reader = bytes.getReader();
  let rest: Uint8Array = new Uint8Array(0);
  // Neither a length nor a value has to fit in a piece, or in one grant of credit.
  const read = async (count: number): Promise<Uint8Array | null> => {
    const out = new Uint8Array(count);
    let at = 0;
    while (at < count) {
      if (!rest.length) {
        const part = await reader.read();
        if (part.done) {
          if (!at) return null;
          throw new TypeError("Truncated RPC stream");
        }
        rest = part.value;
      }
      const n = Math.min(count - at, rest.length);
      out.set(rest.subarray(0, n), at);
      rest = rest.subarray(n);
      at += n;
    }
    return out;
  };
  return new ReadableStream({
    async pull(controller: ReadableStreamDefaultController) {
      try {
        const prefix = await read(4);
        if (!prefix) return controller.close();
        const length = new DataView(prefix.buffer).getUint32(0);
        const size = length & 0x7fffffff;
        if (size > _MAX_TEXT) throw new RangeError("The stream chunk is too large");
        const value = await read(size);
        if (!value) throw new TypeError("Truncated RPC stream");
        controller.enqueue(length === size ? _decode(new TextDecoder().decode(value)) : value);
      } catch (e) {
        reader.cancel(e).catch(() => {});
        controller.error(e);
      }
    },
    cancel: (reason) => reader.cancel(reason),
  }, { highWaterMark: 0 });
};

const _MAX_ATTACHMENTS = 32;
interface StreamExport {
  sid: number;
  reader: ReadableStreamDefaultReader;
  values: boolean;
}
// What goes beside the text of a value. Most have nothing of that, so it is made when the first turns up.
interface Attachments {
  streams: StreamExport[];
  caps: { id: number; value: object }[];
  /// Who gets a stub may use it without a binding of its own. The cell checks that this VM may.
  grants: Set<string>;
}
let _attachments: Attachments | null = null;
const _swapAttachments = (next: Attachments | null): Attachments | null => {
  const last = _attachments;
  _attachments = next;
  return last;
};
const _attachedTo = (): Attachments => _attachments ??= { streams: [], caps: [], grants: new Set() };

const _attachStream = (stream: ReadableStream, body: boolean): number => {
  const { streams } = _attachedTo();
  if (streams.length >= _MAX_ATTACHMENTS) throw new RangeError("Too many RPC streams");
  if (stream.locked) throw new TypeError("The ReadableStream has been locked to a reader.");
  if (_disturbed(stream)) throw new TypeError("This ReadableStream is disturbed.");
  let values = false;
  if (!body) {
    try { stream.getReader({ mode: "byob" }).releaseLock(); } catch { values = true; }
  }
  streams.push({ sid: ++_lastId, reader: stream.getReader(), values });
  return streams.length - 1;
};
const _rpcWrite = (v: object) => {
  const binding = Fetcher.binding(v);
  if (binding) {
    _attachedTo().grants.add(binding.to ?? "class:" + binding.cls);
    return binding;
  }
  if (typeof v === "function" || v instanceof RpcTarget) {
    const { caps } = _attachedTo();
    if (caps.length >= _MAX_ATTACHMENTS || _capExports.size + caps.length >= _MAX_CAPS) throw new RangeError("Too many RPC capabilities");
    caps.push({ id: ++_lastId, value: _capStubs.get(v)?.dup() ?? v });
    return { $: "cap", index: caps.length - 1 };
  }
  if (v instanceof ReadableStream) {
    const index = _attachStream(v, false);
    return { $: _attachedTo().streams[index].values ? "values" : "bytes", index };
  }
  if (v instanceof Request || v instanceof Response) {
    if (v.bodyUsed) throw new TypeError("This ReadableStream is disturbed.");
    const body = v.body === null ? null : _attachStream(v.body, true);
    const headers = [...v.headers];
    if (v instanceof Request) return { $: "request", url: v.url, method: v.method, redirect: v.redirect, headers, body };
    if (v.webSocket !== null) throw new DOMException("Cannot clone a WebSocket", "DataCloneError");
    const { status, statusText, url, redirected, encoded } = _resStateOf(v);
    return { $: "response", status, statusText, url, redirected, encoded, headers, body };
  }
  if (v instanceof Headers) return { $: "headers", headers: [...v] };
  return undefined;
};
const _rpcEncode = (head: FrameHead, value: unknown): void => _rpcSend(head, () => _encode(value, _rpcWrite));
const _rpcSend = (head: FrameHead, write: () => string): void => {
  // A getter of the value may itself make a call.
  const outer = _swapAttachments(null);
  let mine: Attachments | null = null;
  try {
    let text;
    try { text = write(); } finally { mine = _swapAttachments(outer); }
    if (!mine) return _sendText(head, text);
    if (mine.streams.length) head.streams = mine.streams.map((s) => s.sid);
    if (mine.caps.length) head.caps = mine.caps.map((c) => c.id);
    if (mine.grants.size) head.grants = [...mine.grants];
    _sendText(head, text);
  } catch (e) {
    for (const stream of mine?.streams ?? []) stream.reader.releaseLock();
    for (const cap of mine?.caps ?? []) _capStubs.get(cap.value)?.dispose();
    throw e;
  }
  for (const cap of mine.caps) _exportCap(cap.id, cap.value);
  for (const stream of mine.streams) _pump(stream.sid, stream.reader, stream.values ? "values" : "bytes");
};

const _rpcHeaders = (value: unknown): Headers => {
  if (!Array.isArray(value)) throw new TypeError("Invalid RPC headers");
  const headers = new Headers();
  for (const pair of value) {
    if (!Array.isArray(pair) || pair.length !== 2) throw new TypeError("Invalid RPC header");
    headers.append(pair[0], pair[1]);
  }
  return headers;
};

interface RpcValue {
  value: unknown;
  dispose: () => void;
}
// What came beside the text that is being read.
interface Received {
  raw: ReadableStream<Uint8Array>[];
  streams: ReadableStream[];
  caps: RemoteHandle[];
}
const _NOTHING_RECEIVED: Received = { raw: [], streams: [], caps: [] };
let _reading = _NOTHING_RECEIVED;
const _rpcRead = (node: { $?: unknown }) => {
  const { raw, streams, caps } = _reading;
  if (node.$ === "workflow" && "cls" in node && typeof node.cls === "string" && node.cls.startsWith("$Workflow_")) {
    return "id" in node && typeof node.id === "string" ? _workflowInstance(node.cls, node.id) : _workflowBinding(node.cls);
  }
  if (node.$ === "objectStub" && "cls" in node && typeof node.cls === "string" && "obj" in node && typeof node.obj === "string") {
    const name = "name" in node && typeof node.name === "string" ? node.name : undefined;
    return _makeStub(node.cls, new DurableObjectId(node.obj, name));
  }
  if (node.$ === "service" && "to" in node && typeof node.to === "string" && "entrypoint" in node && typeof node.entrypoint === "string") {
    if (node.to !== "worker" && !node.to.startsWith("service:")) throw new TypeError("Invalid RPC service");
    return _makeServiceStub(node.to, node.entrypoint, "props" in node && typeof node.props === "string" ? _decode(node.props) : undefined);
  }
  if ("index" in node && typeof node.index === "number") {
    const i = node.index;
    if (node.$ === "cap") return caps[i];
    if (node.$ === "bytes") return streams[i];
    if (node.$ === "values" && streams[i]) return streams[i] = _valueStream(raw[i]);
  }
  if (!("headers" in node)) return;
  const headers = _rpcHeaders(node.headers);
  if (node.$ === "headers") return headers;
  if (!("body" in node) || !("url" in node) || typeof node.url !== "string") return;
  const body = node.body === null ? null : typeof node.body === "number" ? streams[node.body] : undefined;
  if (body === undefined) throw new TypeError("Invalid RPC body");
  if (node.$ === "request" && "method" in node && "redirect" in node) {
    return new Request(node.url, { method: node.method, redirect: node.redirect, headers, body });
  }
  if (node.$ === "response" && "status" in node && typeof node.status === "number" && "statusText" in node && typeof node.statusText === "string") {
    if (!node.status) return Response.error();
    const response = new Response(body, { status: node.status, statusText: node.statusText, headers });
    const state = _resStateOf(response);
    state.url = node.url;
    state.redirected = "redirected" in node && node.redirected === true;
    state.encoded = "encoded" in node && node.encoded === true;
    return response;
  }
};
const _rpcRevive = (text: string, received: Received): unknown => {
  const outer = _reading;
  _reading = received;
  try { return _decode(text, _rpcRead); } finally { _reading = outer; }
};
const _disposesNothing = (): void => {};

const _disposeReceived = (caps: RemoteHandle[], streams: ReadableStream[]): void => {
  for (const stub of caps) stub[Symbol.dispose]();
  for (const stream of streams) if (!stream.locked) stream.cancel().catch(() => {});
};

// Without a promise if everything is here already, as it mostly is.
const _rpcDecode = (head: FrameHead, payload: string, revive = _rpcRevive): RpcValue | Promise<RpcValue> => {
  if (!head.streams && !head.caps && head.body === undefined) return { value: revive(payload, _NOTHING_RECEIVED), dispose: _disposesNothing };
  // Register all readers now, before waiting for a long payload or blockConcurrencyWhile.
  const raw = (head.streams ?? []).map(_receive);
  const received: Received = { raw, streams: raw.slice(), caps: (head.caps ?? []).map(_capStub) };
  const dispose = () => _disposeReceived(received.caps, received.streams);
  return _textOf(head, payload).then((text) => ({ value: revive(text, received), dispose })).catch((e) => {
    dispose();
    throw e;
  });
};
// An answer can be given back as a whole.
const _rpcResult = ({ value, dispose }: RpcValue): unknown => {
  if (value !== null && (typeof value === "object" || typeof value === "function") && !_capStubs.has(value)) {
    Object.defineProperty(value, Symbol.dispose, dispose === _disposesNothing ? _DISPOSES_NOTHING : { value: dispose, configurable: true });
  }
  return value;
};

const _disposeResult = (value: unknown): void => {
  if (value === null || (typeof value !== "object" && typeof value !== "function") || !(Symbol.dispose in value)) return;
  const dispose = value[Symbol.dispose];
  if (typeof dispose === "function") dispose.call(value);
};

const _rpcExchange = async (fields: FrameHead, args: unknown[], revive = _rpcRevive): Promise<unknown> => {
  const { head, payload } = await _call((id) => _rpcEncode({ ...fields, id }, args), fields.to, true);
  const answer = _rpcDecode(head, payload, revive);
  return _rpcResult(answer instanceof Promise ? await answer : answer);
};

const _rpcCanceled = "The RPC call was canceled because its promise was disposed.";
const _rpcCall = (fields: FrameHead, args: unknown[]): Promise<unknown> =>
  _disposableCall(() => _afterInput(_rpcExchange(fields, args)), _rpcCanceled);
