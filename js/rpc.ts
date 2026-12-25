// The payload is a structured clone. It names streams and handles by position, since
// every link on the way gives them different numbers.
const _bindingStubs = new WeakMap<object, { $: string }>();
const _bindingStub = <T extends object, V extends { $: string }>(stub: T, description: V): T => {
  _bindingStubs.set(stub, description);
  return stub;
};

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
const _rpcEncode = (head: FrameHead, value: unknown): void => {
  const streams: StreamExport[] = [];
  const caps: { id: number; value: object }[] = [];
  const attach = (stream: ReadableStream, body: boolean): number => {
    if (streams.length >= _MAX_ATTACHMENTS) throw new RangeError("Too many RPC streams");
    if (stream.locked) throw new TypeError("The ReadableStream has been locked to a reader.");
    if (_disturbed(stream)) throw new TypeError("This ReadableStream is disturbed.");
    let values = false;
    if (!body) {
      try { stream.getReader({ mode: "byob" }).releaseLock(); } catch { values = true; }
    }
    const index = streams.length;
    streams.push({ sid: ++_lastId, reader: stream.getReader(), values });
    return index;
  };
  const special = (v: object) => {
    const binding = _bindingStubs.get(v);
    if (binding) return binding;
    if (v instanceof ReadableStream) {
      const index = attach(v, false);
      return { $: streams[index].values ? "values" : "bytes", index };
    }
    if (v instanceof Request || v instanceof Response) {
      if (v.bodyUsed) throw new TypeError("This ReadableStream is disturbed.");
      const body = v.body === null ? null : attach(v.body, true);
      const headers = [...v.headers];
      if (v instanceof Request) return { $: "request", url: v.url, method: v.method, redirect: v.redirect, headers, body };
      if (v.webSocket !== null) throw new DOMException("Cannot clone a WebSocket", "DataCloneError");
      const { status, statusText, url, redirected, encoded } = _resStateOf(v);
      return { $: "response", status, statusText, url, redirected, encoded, headers, body };
    }
    if (v instanceof Headers) return { $: "headers", headers: [...v] };
    if (typeof v === "function" || v instanceof RpcTarget) {
      if (caps.length >= _MAX_ATTACHMENTS || _capExports.size + caps.length >= _MAX_CAPS) throw new RangeError("Too many RPC capabilities");
      const index = caps.length;
      caps.push({ id: ++_lastId, value: _capStubs.get(v)?.dup() ?? v });
      return { $: "cap", index };
    }
    return undefined;
  };
  try {
    const text = _encode(value, special);
    if (streams.length) head.streams = streams.map((s) => s.sid);
    if (caps.length) head.caps = caps.map((c) => c.id);
    _sendText(head, text);
  } catch (e) {
    for (const stream of streams) stream.reader.releaseLock();
    for (const cap of caps) _capStubs.get(cap.value)?.dispose();
    throw e;
  }
  for (const cap of caps) _exportCap(cap.id, cap.value);
  for (const stream of streams) _pump(stream.sid, stream.reader, stream.values);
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
const _rpcDecode = async (head: FrameHead, payload: string): Promise<RpcValue> => {
  // Register all readers now, before waiting for a long payload or blockConcurrencyWhile.
  const raw = (head.streams ?? []).map(_receive);
  const streams: ReadableStream[] = raw.slice();
  const caps = (head.caps ?? []).map(_capStub);
  const dispose = (): void => {
    for (const stub of caps) stub[Symbol.dispose]();
    for (const stream of streams) if (!stream.locked) stream.cancel().catch(() => {});
  };
  const special = (node: { $?: unknown }) => {
    if (node.$ === "objectStub" && "cls" in node && typeof node.cls === "string" && "obj" in node && typeof node.obj === "string") {
      const name = "name" in node && typeof node.name === "string" ? node.name : undefined;
      return _makeStub(node.cls, new DurableObjectId(node.obj, name), undefined);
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
  try {
    const value = _decode(await _textOf(head, payload), special);
    if (value !== null && (typeof value === "object" || typeof value === "function") && !_capStubs.has(value)) {
      Object.defineProperty(value, Symbol.dispose, caps.length || streams.length ? { value: dispose, configurable: true } : _DISPOSES_NOTHING);
    }
    return { value, dispose };
  } catch (e) {
    dispose();
    throw e;
  }
};

const _disposeResult = (value: unknown): void => {
  if (value === null || (typeof value !== "object" && typeof value !== "function") || !(Symbol.dispose in value)) return;
  const dispose = value[Symbol.dispose];
  if (typeof dispose === "function") dispose.call(value);
};

const _rpcCall = (fields: Record<string, unknown>, args: unknown[]): Promise<unknown> =>
  _disposableCall(async () => {
    const { head, payload } = await _call((id) => _rpcEncode({ t: "req", id, ...fields }, args));
    return (await _rpcDecode(head, payload)).value;
  }, "The RPC call was canceled because its promise was disposed.");
