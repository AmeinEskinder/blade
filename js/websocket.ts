// Client WebSockets, server ends and in-process WebSocketPairs.
// Egress dials clients, front owns incoming connections and this VM owns the objects.

type SocketQueueItem =
  | { kind: "msg"; text: boolean; data: string | Uint8Array }
  | { kind: "close"; code: number; reason: string; wasClean: boolean };

const _MAX_WS_QUEUE_ITEMS = 1024;
const _MAX_WS_QUEUE_BYTES = 67108864;

type WsBinaryType = "blob" | "arraybuffer";

interface SocketState {
  number: number;
  /// The other end of a pair.
  peer: WebSocket | null;
  // null (unaccepted), "events" (accept()), "object" (acceptWebSocket()), "sent" (handed off in 101).
  mode: string | null;
  readyState: number;
  binaryType: WsBinaryType;
  allowHalfOpen: boolean;
  remote: boolean;
  remoteName: string | null;
  url: string;
  extensions: string | null;
  protocol: string | null;
  /// What was sent after the close, and in the event `sentIn`.
  bufferedAmount: number;
  sentIn: number;
  sent: number;
  dialing: boolean;
  released: boolean;
  constructed: boolean;
  failedDial: boolean;
  tags: string[];
  attachment: string | null;
  autoStamp: Date | null;
  /// Sent before the connection was there.
  early: SocketQueueItem[];
  queue: SocketQueueItem[];
  queueBytes: number;
  draining: boolean;
  closed: boolean;
  tagsDropped: boolean;
  receivedClose: boolean;
  sentClose: boolean;
  held: boolean;
}

// Accepted sockets by number, and outbound net/* sockets.
const _sockets = new Map<number, WebSocket>();
const _remoteSockets = new Map<string, WebSocket>();
const _wsStates = new WeakMap<WebSocket, SocketState>();

// Keep the native listener record and its position, but invoke IDL handlers
// with the global receiver used by Workers. Reads expose the assigned value.
const _assignedHandlers = new WeakMap<object, unknown>();
const _readHandler = (target: EventTarget, type: string): unknown => {
  const listener = _getHandler(target, type);
  return typeof listener === "function" ? _assignedHandlers.get(listener) ?? listener : listener;
};
const _writeHandler = (target: EventTarget, type: string, value: unknown): void => {
  if (typeof value !== "function") return _setHandler(target, type, value);
  const listener = (event: Event) => Reflect.apply(value, _globalThis, [event]);
  _assignedHandlers.set(listener, value);
  _setHandler(target, type, listener);
};
Object.defineProperty(AbortSignal.prototype, "onabort", {
  get(this: AbortSignal) { return _readHandler(this, "abort"); },
  set(this: AbortSignal, value: unknown) { _writeHandler(this, "abort", value); },
  enumerable: true, configurable: true,
});

const _defaultBinaryType = (): WsBinaryType => (_compatDate !== "" && _compatDate < "2026-03-17") ? "arraybuffer" : "blob";

const _wsState = (ws: WebSocket): SocketState => {
  const s = _wsStates.get(ws);
  if (s === undefined) throw new TypeError("Illegal invocation");
  return s;
};

const _wsName = (s: SocketState): string => s.remoteName ?? ((_self as string) + "/" + s.number);

const _standardWsUrls = (): boolean => !_flags.has("websocket_legacy_url_and_extensions");

const _FAILED_WS_CLOSE = "Failed to establish websocket connection";

const _parseWsUrl = (raw: unknown): string => {
  const input = String(raw);
  const std = _standardWsUrls();
  if (input === "" || input.startsWith("/") || input.startsWith("?")) {
    throw new DOMException("WebSocket Constructor: The url is invalid.", "SyntaxError");
  }
  if (std) {
    const trimmed = input.trim();
    const normalizedInput = /^ws:(?!\/\/)/i.test(trimmed) ? "ws://" + trimmed.slice(3)
      : /^wss:(?!\/\/)/i.test(trimmed) ? "wss://" + trimmed.slice(4)
      : trimmed;
    let parsed: URL;
    try {
      parsed = new URL(normalizedInput);
    } catch {
      throw new DOMException("WebSocket Constructor: The url is invalid.", "SyntaxError");
    }
    if (parsed.hash !== "" || normalizedInput.endsWith("#")) {
      throw new DOMException("WebSocket Constructor: The url fragment must be empty.", "SyntaxError");
    }
    if (parsed.protocol === "http:") parsed.protocol = "ws:";
    else if (parsed.protocol === "https:") parsed.protocol = "wss:";
    else if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      throw new DOMException("WebSocket Constructor: The url scheme must be ws, wss, http or https.", "SyntaxError");
    }
    return parsed.href;
  }
  // Legacy parser checks the raw string without WHATWG URL normalization or whitespace trimming.
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(input)) {
    throw new DOMException("WebSocket Constructor: The url is invalid.", "SyntaxError");
  }
  if (input.includes("#")) {
    throw new DOMException("WebSocket Constructor: The url fragment must be empty.", "SyntaxError");
  }
  const scheme = input.slice(0, input.indexOf(":")).toLowerCase();
  if (scheme === "data") throw new DOMException("WebSocket Constructor: The url is invalid.", "SyntaxError");
  if (scheme !== "ws" && scheme !== "wss") {
    throw new DOMException("WebSocket Constructor: The url scheme must be ws or wss.", "SyntaxError");
  }
  if (!/^(ws|wss):\/\//i.test(input) || /[^\x00-\x7f]/.test(input.slice(scheme.length + 3).split("/")[0])) {
    throw new DOMException("WebSocket Constructor: The url is invalid.", "SyntaxError");
  }
  return input;
};

const _parseWsProtocols = (protocols: unknown): string[] => {
  if (protocols === undefined) return [];
  const isList = Array.isArray(protocols);
  const list = isList ? protocols.map(String) : [String(protocols)];
  const seen = new Set<string>();
  const token = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
  for (const proto of list) {
    if (!token.test(proto)) {
      throw new DOMException(
        isList ? "WebSocket Constructor: One of the protocol header tokens is invalid."
          : "WebSocket Constructor: The protocol header token is invalid.",
        "SyntaxError",
      );
    }
    const key = _standardWsUrls() ? proto.toLowerCase() : proto;
    if (seen.has(key)) {
      throw new DOMException("WebSocket Constructor: The protocols header cannot have repeating values.", "SyntaxError");
    }
    seen.add(key);
  }
  return list;
};

// Only a pair or an already upgraded fetch can create a socket without dialing.
const _WS_INTERNAL = Symbol();
const _outboundSocket = (name: string, url: string, protocol: string): WebSocket => {
  const ws = new WebSocket(_WS_INTERNAL);
  const s = _wsState(ws);
  s.remote = true;
  s.remoteName = name;
  s.url = url;
  s.protocol = protocol;
  s.readyState = WebSocket.OPEN;
  _remoteSockets.set(name, ws);
  return ws;
};

const _wsHold = (s: SocketState): void => {
  if (!s.held && s.remote && s.mode === "events") {
    s.held = true;
    __bless_hold(true);
  }
};
const _wsRelease = (s: SocketState): void => {
  if (s.held) {
    s.held = false;
    __bless_hold(false);
  }
};

const _ACCEPT_REQUIRED = "You must call one of accept() or state.acceptWebSocket() on this WebSocket before sending messages.";

const _validCloseCode = (num: number): boolean =>
  num >= 1000 && num <= 4999 && num !== 1004 && num !== 1005 && num !== 1006 && num !== 1015;

const _validateClose = (code: unknown, reason: unknown): { code: number; reason: string } => {
  let num = 1000;
  if (code !== undefined) {
    const raw = Number(code);
    num = Number.isFinite(raw) ? Math.trunc(raw) % 65536 : 0;
    if (num < 0) num += 65536;
    if (!_validCloseCode(num)) {
      throw new DOMException(`Invalid WebSocket close code: ${num}.`, "InvalidAccessError");
    }
  }
  const text = reason === undefined ? "" : String(reason);
  if (reason !== undefined && new TextEncoder().encode(text).length > 123) {
    throw new DOMException("WebSocket close reason must not be longer than 123 bytes when UTF-8 encoded.", "SyntaxError");
  }
  if (code === undefined && reason !== undefined) {
    throw new DOMException("If you specify a WebSocket close reason, you must also specify a code.", "InvalidAccessError");
  }
  return { code: num, reason: text };
};

const _formatBinary = (ws: WebSocket, s: SocketState, bytes: Uint8Array): unknown => {
  if (s.mode === "object" || s.binaryType === "arraybuffer") return bytes.slice().buffer;
  return new Blob([bytes.slice()]);
};

const _itemBytes = (item: SocketQueueItem): number => item.kind === "msg" ? item.data.length : 0;

const _enqueuePeer = (peer: WebSocket, item: SocketQueueItem): void => {
  const ps = _wsStates.get(peer);
  if (!ps) return;
  const bytes = _itemBytes(item);
  if (ps.queue.length >= _MAX_WS_QUEUE_ITEMS || ps.queueBytes + bytes > _MAX_WS_QUEUE_BYTES) {
    throw new RangeError("WebSocket peer queue limit exceeded");
  }
  ps.queue.push(item);
  ps.queueBytes += bytes;
  if (ps.mode === "events" || ps.mode === "object") _scheduleDrain(peer, ps);
};

const _sendEarly = (s: SocketState, ws: string): void => {
  for (const item of s.early) {
    if (item.kind === "msg") {
      _send({ t: "ws-msg", ws, text: item.text }, typeof item.data === "string" ? _utf8(item.data) : item.data);
    } else {
      s.readyState = WebSocket.CLOSING;
      _send({ t: "ws-close", ws, code: item.code, reason: item.reason });
    }
  }
  s.early = [];
};

const _scheduleDrain = (ws: WebSocket, s: SocketState): void => {
  if (s.draining || s.queue.length === 0) return;
  s.draining = true;
  queueMicrotask(() => { _drainPeer(ws, s); });
};

const _drainPeer = (ws: WebSocket, s: SocketState): void => {
  s.draining = false;
  if (s.mode !== "events" && s.mode !== "object") return;
  const item = s.queue.shift();
  if (item === undefined) return;
  s.queueBytes -= _itemBytes(item);
  if (item.kind === "msg") {
    if (s.readyState !== WebSocket.CLOSED && !s.receivedClose) {
      if (s.mode === "object" && item.text && _autoResponse !== null && item.data === _autoResponse.request) {
        s.autoStamp = new Date();
        const peer = s.peer;
        if (peer) _enqueuePeer(peer, { kind: "msg", text: true, data: _autoResponse.response });
      } else {
        const payload = item.text ? (item.data as string) : _formatBinary(ws, s, item.data as Uint8Array);
        if (s.mode === "events") ws.dispatchEvent(new MessageEvent("message", { data: payload }));
        else _objectEvent("webSocketMessage", ws, payload);
      }
    }
    if (s.queue.length > 0) _scheduleDrain(ws, s);
    return;
  }
  if (s.readyState === WebSocket.CLOSED) {
    if (s.queue.length > 0) _scheduleDrain(ws, s);
    return;
  }
  s.receivedClose = true;
  const autoReply = s.mode === "events" && !s.allowHalfOpen && !s.sentClose;
  if (autoReply || s.sentClose) {
    s.readyState = WebSocket.CLOSED;
    _sockets.delete(s.number);
    _wsRelease(s);
    if (autoReply && s.peer) _enqueuePeer(s.peer, { kind: "close", code: item.code, reason: item.reason, wasClean: true });
  } else {
    s.readyState = WebSocket.CLOSING;
  }
  if (s.mode === "events") {
    ws.dispatchEvent(new CloseEvent("close", { code: item.code, reason: item.reason, wasClean: item.wasClean }));
  } else {
    _objectEvent("webSocketClose", ws, item.code, item.reason, item.wasClean);
  }
  if (s.queue.length > 0) _scheduleDrain(ws, s);
};

class WebSocket extends EventTarget {
  declare static CONNECTING: number;
  declare static READY_STATE_CONNECTING: number;
  declare static OPEN: number;
  declare static READY_STATE_OPEN: number;
  declare static CLOSING: number;
  declare static READY_STATE_CLOSING: number;
  declare static CLOSED: number;
  declare static READY_STATE_CLOSED: number;
  declare CONNECTING: number;
  declare READY_STATE_CONNECTING: number;
  declare OPEN: number;
  declare READY_STATE_OPEN: number;
  declare CLOSING: number;
  declare READY_STATE_CLOSING: number;
  declare CLOSED: number;
  declare READY_STATE_CLOSED: number;
  constructor(url: unknown, protocols?: unknown) {
    super();
    if (!arguments.length) throw new TypeError("Failed to construct 'WebSocket': 1 argument required, but only 0 present.");
    const state: SocketState = {
      number: ++_lastId,
      peer: null,
      mode: null,
      readyState: WebSocket.OPEN,
      binaryType: _defaultBinaryType(),
      allowHalfOpen: false,
      remote: false,
      remoteName: null,
      url: "",
      protocol: "",
      extensions: "",
      bufferedAmount: 0,
      sentIn: 0,
      sent: 0,
      dialing: false,
      released: false,
      constructed: false,
      failedDial: false,
      tags: [],
      attachment: null,
      autoStamp: null,
      early: [],
      queue: [],
      queueBytes: 0,
      draining: false,
      closed: false,
      tagsDropped: false,
      receivedClose: false,
      sentClose: false,
      held: false,
    };
    _wsStates.set(this, state);
    if (url !== _WS_INTERNAL) {
      const target = _parseWsUrl(url);
      const protos = _parseWsProtocols(protocols);
      state.remote = true;
      state.dialing = true;
      state.constructed = true;
      state.mode = "events";
      state.url = target;
      state.readyState = WebSocket.CONNECTING;
      _sockets.set(state.number, this);
      _wsHold(state);
      const reqHeaders: [string, string][] = protos.length > 0 ? [["sec-websocket-protocol", protos.join(", ")]] : [];
      _call((id) => {
        _send({ t: "req", id, to: "net", kind: "ws", url: target, headers: reqHeaders });
      }).then(
        ({ head }) => {
          state.dialing = false;
          const wsName = head.ws as string;
          if (state.released) {
            _send({ t: "ws-close", ws: wsName, code: 1000, reason: "" });
            state.readyState = WebSocket.CLOSED;
            _sockets.delete(state.number);
            _wsRelease(state);
            const err = new Error("Network connection lost.");
            this.dispatchEvent(new ErrorEvent("error", { message: "Uncaught Error: " + err.message, error: err }));
            this.dispatchEvent(new CloseEvent("close", { code: 1006, reason: _FAILED_WS_CLOSE, wasClean: false }));
            return;
          }
          state.remoteName = wsName;
          state.protocol = typeof head.protocol === "string" ? head.protocol : (_standardWsUrls() ? "" : null);
          state.extensions = _standardWsUrls() ? "" : null;
          state.readyState = WebSocket.OPEN;
          _remoteSockets.set(wsName, this);
          _sendEarly(state, wsName);
          this.dispatchEvent(new Event("open"));
        },
        (err: unknown) => {
          state.dialing = false;
          state.failedDial = true;
          state.readyState = WebSocket.CLOSED;
          _sockets.delete(state.number);
          _wsRelease(state);
          const ename = err instanceof Error ? err.name : "Error";
          const emsg = err instanceof Error ? err.message : String(err);
          const wrapped = ename === "TypeError" ? new TypeError(emsg) : new Error(emsg);
          this.dispatchEvent(new ErrorEvent("error", { message: `Uncaught ${ename}: ${emsg}`, error: wrapped }));
          this.dispatchEvent(new CloseEvent("close", { code: 1006, reason: _FAILED_WS_CLOSE, wasClean: false }));
        },
      );
    }
  }
  get readyState(): number { return _wsState(this).readyState; }
  get binaryType(): WsBinaryType { return _wsState(this).binaryType; }
  set binaryType(value: unknown) {
    const s = _wsState(this);
    const v = String(value);
    if (v === "blob" || v === "arraybuffer") s.binaryType = v;
  }
  get bufferedAmount(): number {
    const s = _wsState(this);
    return s.bufferedAmount + (s.sentIn === _turn ? s.sent : 0);
  }
  get extensions(): string | null { return _wsState(this).extensions; }
  get protocol(): string | null { return _wsState(this).protocol; }
  get url(): string { return _wsState(this).url; }
  get onopen(): unknown { return _readHandler(this, "open"); }
  set onopen(fn: unknown) { _writeHandler(this, "open", fn); }
  get onmessage(): unknown { return _readHandler(this, "message"); }
  set onmessage(fn: unknown) { _writeHandler(this, "message", fn); }
  get onclose(): unknown { return _readHandler(this, "close"); }
  set onclose(fn: unknown) { _writeHandler(this, "close", fn); }
  get onerror(): unknown { return _readHandler(this, "error"); }
  set onerror(fn: unknown) { _writeHandler(this, "error", fn); }
  [Symbol.for("nodejs.util.inspect.custom")](_depth: number, options: object, inspect: (value: unknown, options: object) => string): string {
    const { readyState, bufferedAmount, url, protocol, extensions, binaryType, onopen, onmessage, onclose, onerror } = this;
    return "WebSocket " + inspect({ readyState, bufferedAmount, url, protocol, extensions, binaryType, onopen, onmessage, onclose, onerror }, options);
  }
  accept(options?: { allowHalfOpen?: unknown }): void {
    const s = _wsState(this);
    if (s.constructed) {
      if (s.released || s.failedDial) throw new TypeError("Can't accept() WebSocket that was already used in a response.");
      throw new TypeError("Websockets obtained from the 'new WebSocket()' constructor cannot call accept");
    }
    if (s.mode !== null) throw new TypeError("The WebSocket was already accepted");
    s.mode = "events";
    s.allowHalfOpen = Boolean(options?.allowHalfOpen);
    _sockets.set(s.number, this);
    _wsHold(s);
    if (s.queue.length > 0) _scheduleDrain(this, s);
  }
  send(data: unknown): void {
    const s = _wsState(this);
    if (s.mode === "sent") return;
    if (s.released) {
      const len = typeof data === "string" ? _utf8(data).length : (data instanceof Blob ? _blobBytes(data).length : _view(data as ArrayBuffer | ArrayBufferView).length);
      s.bufferedAmount += len;
      return;
    }
    if (s.dialing || s.mode === null) throw new TypeError(_ACCEPT_REQUIRED);
    if (s.readyState === WebSocket.CLOSING || s.readyState === WebSocket.CLOSED) {
      throw new TypeError("Can't call WebSocket send() after close().");
    }
    if (s.constructed && !(data instanceof Blob || data instanceof ArrayBuffer || ArrayBuffer.isView(data))) data = String(data);
    const text = typeof data === "string";
    let payload: string | Uint8Array;
    let size: number;
    if (text) {
      payload = data as string;
      size = payload.length;
    } else if (data instanceof Blob) {
      payload = _blobBytes(data).slice();
      size = payload.length;
    } else {
      payload = _view(data as ArrayBuffer | ArrayBufferView).slice();
      size = payload.length;
    }
    if (size > _INLINE) throw new RangeError("A WebSocket message is at most 1 MiB");
    if (s.remote) {
      const bytes = text ? _utf8(payload as string) : payload as Uint8Array;
      if (bytes.length > _INLINE) throw new RangeError("A WebSocket message is at most 1 MiB");
      if (s.readyState === WebSocket.CONNECTING) s.early.push({ kind: "msg", text, data: bytes.slice() });
      else {
        _send({ t: "ws-msg", ws: _wsName(s), text }, bytes);
        if (s.constructed) {
          if (s.sentIn !== _turn) { s.sentIn = _turn; s.sent = 0; }
          s.sent += bytes.length;
        }
      }
      return;
    }
    const peer = s.peer;
    if (peer) _enqueuePeer(peer, { kind: "msg", text, data: payload });
  }
  close(code?: unknown, reason?: unknown): void {
    const s = _wsState(this);
    const closing = _validateClose(code, reason);
    if (s.mode === "sent" || s.released) return;
    if (s.constructed && !s.dialing) {
      // 1005 denotes a close frame with no status, never a status sent on the wire.
      if (code === undefined) closing.code = 1005;
      else if (closing.code !== 1000 && closing.code < 3000) {
        throw new DOMException(`Invalid WebSocket close code: ${closing.code}.`, "InvalidAccessError");
      }
    }
    if (s.dialing) {
      // Closing a dialing socket enters workerd's Released state until the handshake settles.
      s.released = true;
      s.readyState = WebSocket.OPEN;
      return;
    }
    if (s.mode === null) throw new TypeError(_ACCEPT_REQUIRED);
    if (s.readyState === WebSocket.CLOSED) return;
    if (s.sentClose) return;
    if (s.receivedClose) {
      // Replying to a peer-initiated close completes the handshake immediately.
      s.sentClose = true;
      s.tagsDropped = true;
      s.readyState = WebSocket.CLOSED;
      _sockets.delete(s.number);
      _wsRelease(s);
      if (s.remote) {
        _send({ t: "ws-close", ws: _wsName(s), ...closing });
      } else {
        const peer = s.peer;
        if (peer) _enqueuePeer(peer, { kind: "close", code: closing.code, reason: closing.reason, wasClean: true });
      }
      return;
    }
    s.sentClose = true;
    s.readyState = WebSocket.CLOSING;
    if (s.remote) {
      _send({ t: "ws-close", ws: _wsName(s), ...closing });
      if (s.remoteName === null) _socketFinishClose(this, s, closing.code, closing.reason, true);
      return;
    }
    const peer = s.peer;
    if (peer) _enqueuePeer(peer, { kind: "close", code: closing.code, reason: closing.reason, wasClean: true });
  }
  serializeAttachment(value: unknown): void { _wsState(this).attachment = _encode(value); }
  deserializeAttachment(): unknown {
    const raw = _wsState(this).attachment;
    return raw === null ? null : _decode(raw);
  }
}

const _socketFinishClose = (ws: WebSocket, s: SocketState, code: number, reason: string, wasClean: boolean): void => {
  s.readyState = WebSocket.CLOSED;
  _sockets.delete(s.number);
  if (s.remoteName !== null) _remoteSockets.delete(s.remoteName);
  _wsRelease(s);
  if (s.mode === "events") ws.dispatchEvent(new CloseEvent("close", { code, reason, wasClean }));
  else if (s.mode === "object") _objectEvent("webSocketClose", ws, code, reason, wasClean);
};

// Match workerd's enumerable prototype surface and non-enumerable Symbol.toStringTag.
Object.defineProperty(WebSocket.prototype, Symbol.toStringTag, { value: "WebSocket", writable: true, enumerable: false, configurable: true });
for (const name of [
  "accept", "binaryType", "bufferedAmount", "close", "deserializeAttachment", "extensions",
  "onclose", "onerror", "onmessage", "onopen", "protocol", "readyState", "send", "serializeAttachment", "url",
]) {
  const desc = Object.getOwnPropertyDescriptor(WebSocket.prototype, name);
  if (desc) Object.defineProperty(WebSocket.prototype, name, { ...desc, enumerable: true });
}
const _WS_CONSTS: [string, number][] = [
  ["CONNECTING", 0], ["OPEN", 1], ["CLOSING", 2], ["CLOSED", 3],
  ["READY_STATE_CONNECTING", 0], ["READY_STATE_OPEN", 1], ["READY_STATE_CLOSING", 2], ["READY_STATE_CLOSED", 3],
];
for (const [name, value] of _WS_CONSTS) {
  Object.defineProperty(WebSocket, name, { value, writable: true, enumerable: true, configurable: true });
  Object.defineProperty(WebSocket.prototype, name, { value, writable: true, enumerable: true, configurable: true });
}

class WebSocketPair {
  [index: number]: WebSocket;
  constructor() {
    const a = new WebSocket(_WS_INTERNAL);
    const b = new WebSocket(_WS_INTERNAL);
    _wsState(a).peer = b;
    _wsState(b).peer = a;
    this[0] = a;
    this[1] = b;
  }
}

// A socket another VM owns, on its way through this one to the client.
class _RemoteSocket {
  declare _remote: string;
  constructor(name: string) { this._remote = name; }
  accept(): void { throw new TypeError("This WebSocket can only be returned in a Response"); }
}

// The client's end leaves in a Response: from here on this VM owns the other one.
const _handOver = (socket: unknown): string => {
  if (socket instanceof _RemoteSocket) return socket._remote;
  if (!(socket instanceof WebSocket)) throw new TypeError("webSocket must be an unused end of a WebSocketPair");
  const s = _wsState(socket);
  if (s.mode !== null) throw new TypeError("webSocket must be an unused end of a WebSocketPair");
  const mine = s.peer;
  if (!mine || !_sockets.has(_wsState(mine).number)) throw new TypeError("accept() the other end of the WebSocketPair first");
  const ms = _wsState(mine);
  ms.remote = true;
  ms.readyState = WebSocket.CONNECTING;
  ms.early = s.queue;
  s.queue = [];
  _wsHold(ms);
  s.mode = "sent";
  s.readyState = WebSocket.OPEN;
  return _wsName(ms);
};

const _socketOf = ({ ws }: FrameHead): WebSocket | undefined => {
  const name = ws as string;
  if (name.startsWith("net/")) return _remoteSockets.get(name);
  return _sockets.get(Number(name.slice(name.lastIndexOf("/") + 1)));
};
const _socketOpened = (head: FrameHead): void => {
  const socket = _socketOf(head);
  if (!socket) return;
  const s = _wsState(socket);
  s.readyState = WebSocket.OPEN;
  _sendEarly(s, head.ws as string);
};
const _socketMessage = async (head: FrameHead, payload: string): Promise<unknown> => {
  const socket = _socketOf(head);
  // The VM that knew this socket is gone, its memory with it.
  if (!socket) return _send({ t: "ws-close", ws: head.ws, code: 1012, reason: "The server restarted" });
  const s = _wsState(socket);
  const bytes = head.text ? null : Uint8Array.fromBase64(payload);
  if (s.mode === "events") {
    const data = head.text ? payload : _formatBinary(socket, s, bytes as Uint8Array);
    return socket.dispatchEvent(new MessageEvent("message", { data }));
  }
  if (head.text && _autoResponse !== null && payload === _autoResponse.request) {
    s.autoStamp = new Date();
    return socket.send(_autoResponse.response);
  }
  await _objectEvent("webSocketMessage", socket, head.text ? payload : (bytes as Uint8Array).buffer);
};
const _socketClosed = async (head: FrameHead): Promise<unknown> => {
  const socket = _socketOf(head);
  if (!socket) return;
  const s = _wsState(socket);
  const { code, reason } = head;
  const wasClean = code !== 1006 && code !== 1012;
  s.readyState = WebSocket.CLOSED;
  _sockets.delete(s.number);
  if (s.remoteName !== null) _remoteSockets.delete(s.remoteName);
  _wsRelease(s);
  if (s.mode === "events") return socket.dispatchEvent(new CloseEvent("close", { code, reason, wasClean }));
  await _objectEvent("webSocketClose", socket, code, reason, wasClean);
};

// The part of a Durable Object's `ctx` that takes sockets which survive hibernation.
let _autoResponse: WebSocketRequestResponsePair | null = null;
class WebSocketRequestResponsePair {
  declare request: string;
  declare response: string;
  constructor(request: unknown, response: unknown) { this.request = String(request); this.response = String(response); }
}
const _socketContext = {
  acceptWebSocket(socket: unknown, tags?: unknown): void {
    if (!(socket instanceof WebSocket)) {
      throw new TypeError("Failed to execute 'acceptWebSocket' on 'DurableObjectState': parameter 1 is not of type 'WebSocket'.");
    }
    const s = _wsState(socket);
    if (s.mode === "events" || s.mode === "object") {
      throw new Error("Cannot call `acceptWebSocket()` if the WebSocket was already accepted via `accept()`");
    }
    if (s.mode !== null) throw new TypeError("acceptWebSocket() takes an unused end of a WebSocketPair");
    const peer = s.peer;
    if (peer !== null && _wsState(peer).mode !== null) {
      throw new Error("Cannot call `acceptWebSocket()` on this WebSocket because its pair has already been accepted or used in a Response.");
    }
    const names: string[] = [...new Set(tags as string[] ?? [])];
    if (names.length > 10 || names.some((t) => typeof t !== "string" || t.length > 256)) {
      throw new TypeError("A WebSocket has at most 10 tags of 256 characters");
    }
    s.mode = "object";
    s.tags = names;
    _sockets.set(s.number, socket);
    if (s.queue.length > 0) _scheduleDrain(socket, s);
  },
  getWebSockets(tag?: unknown): WebSocket[] {
    return [..._sockets.values()].filter((ws) => {
      const s = _wsState(ws);
      return s.mode === "object" && s.readyState !== WebSocket.CLOSING && s.readyState !== WebSocket.CLOSED &&
        (tag === undefined || s.tags.includes(tag as string));
    });
  },
  getTags(socket: unknown): string[] {
    if (!(socket instanceof WebSocket)) {
      throw new TypeError("Failed to execute 'getTags' on 'DurableObjectState': parameter 1 is not of type 'WebSocket'.");
    }
    const s = _wsState(socket);
    if (s.mode === "events") throw new Error("only hibernatable websockets can have tags.");
    if (s.mode !== "object" || s.tagsDropped) {
      throw new Error("you must call 'acceptWebSocket()' before attempting to access the tags of a WebSocket.");
    }
    return [...s.tags];
  },
  setWebSocketAutoResponse(pair: unknown): void {
    if (pair !== undefined && !(pair instanceof WebSocketRequestResponsePair)) {
      throw new TypeError("Failed to execute 'setWebSocketAutoResponse' on 'DurableObjectState': parameter 1 is not of type 'WebSocketRequestResponsePair'.");
    }
    _autoResponse = pair ?? null;
  },
  getWebSocketAutoResponse: (): WebSocketRequestResponsePair | null => _autoResponse,
  getWebSocketAutoResponseTimestamp(socket: unknown): Date | null {
    if (!(socket instanceof WebSocket)) {
      throw new TypeError("Failed to execute 'getWebSocketAutoResponseTimestamp' on 'DurableObjectState': parameter 1 is not of type 'WebSocket'.");
    }
    return _wsState(socket).autoStamp;
  },
};
