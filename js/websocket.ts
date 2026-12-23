// The server end of WebSockets. `front` holds the connection; this VM holds an object per socket.

// Accepted sockets, by number.
const _sockets = new Map<number, WebSocket>();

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
  declare readyState: number;
  declare _number: number;
  declare _peer: number | null;
  declare _mode: string | null;
  declare _tags: string[];
  declare _attachment: string | null;
  declare _early: [boolean, Uint8Array][];
  declare _closing: { code: number; reason: string };
  constructor() {
    super();
    this.readyState = WebSocket.CONNECTING;
    this._number = ++_lastId;
    // The other end's number: the VM allows no cycles between objects.
    this._peer = null;
    // How events reach the program, once accepted: "events" or "object". "sent" is the client's end.
    this._mode = null;
    this._tags = [];
    this._attachment = null;
    // Messages from before the client's end was connected.
    this._early = [];
  }
  accept(): void {
    if (this._mode !== null) throw new TypeError("The WebSocket was already accepted");
    this._mode = "events";
    _sockets.set(this._number, this);
    // Listeners live in memory only, so the VM must stay.
    __blade_hold(true);
  }
  send(data: unknown): void {
    if (this._mode === null) throw new TypeError("accept() the WebSocket before using it");
    if (this.readyState === WebSocket.CLOSING || this.readyState === WebSocket.CLOSED) {
      throw new DOMException("The WebSocket is closed", "InvalidStateError");
    }
    const text = typeof data === "string";
    const bytes = text ? _utf8(data as string) : _view(data as ArrayBuffer | ArrayBufferView);
    if (bytes.length > _INLINE) throw new RangeError("A WebSocket message is at most 1 MiB");
    if (this.readyState === WebSocket.CONNECTING) this._early.push([text, bytes.slice()]);
    else _send({ t: "ws-msg", ws: this._name(), text }, bytes);
  }
  close(code?: number, reason?: unknown): void {
    if (this.readyState === WebSocket.CLOSED || this.readyState === WebSocket.CLOSING) return;
    if (code !== undefined && code !== 1000 && !(code >= 3000 && code <= 4999)) {
      throw new DOMException("A close code is 1000 or 3000 to 4999", "InvalidAccessError");
    }
    const closing = { code: code ?? 1000, reason: String(reason ?? "") };
    if (new TextEncoder().encode(closing.reason).length > 123) throw new DOMException("The close reason is too long", "SyntaxError");
    if (this.readyState === WebSocket.CONNECTING) this._closing = closing;
    else _send({ t: "ws-close", ws: this._name(), ...closing });
    this._closed();
  }
  serializeAttachment(value: unknown): void { this._attachment = _encode(value); }
  deserializeAttachment(): unknown { return this._attachment === null ? null : _decode(this._attachment); }
  _name(): string { return (_self as string) + "/" + this._number; }
  _closed(): void {
    this.readyState = WebSocket.CLOSED;
    _sockets.delete(this._number);
    if (this._mode === "events") __blade_hold(false);
  }
}
WebSocket.CONNECTING = WebSocket.READY_STATE_CONNECTING = 0;
WebSocket.OPEN = WebSocket.READY_STATE_OPEN = 1;
WebSocket.CLOSING = WebSocket.READY_STATE_CLOSING = 2;
WebSocket.CLOSED = WebSocket.READY_STATE_CLOSED = 3;

class WebSocketPair {
  [index: number]: WebSocket;
  constructor() {
    this[0] = new WebSocket();
    this[1] = new WebSocket();
    this[0]._peer = this[1]._number;
    this[1]._peer = this[0]._number;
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
  if (!(socket instanceof WebSocket) || socket._mode !== null) throw new TypeError("webSocket must be an unused end of a WebSocketPair");
  const mine = _sockets.get(socket._peer as number);
  if (!mine) throw new TypeError("accept() the other end of the WebSocketPair first");
  socket._mode = "sent";
  return mine._name();
};

const _socketOf = ({ ws }: FrameHead): WebSocket | undefined => _sockets.get(Number((ws as string).slice((ws as string).lastIndexOf("/") + 1)));
const _socketOpened = (head: FrameHead): void => {
  const socket = _socketOf(head);
  if (!socket) return;
  socket.readyState = WebSocket.OPEN;
  for (const [text, bytes] of socket._early) _send({ t: "ws-msg", ws: head.ws, text }, bytes);
  socket._early = [];
};
const _socketMessage = async (head: FrameHead, payload: string): Promise<unknown> => {
  const socket = _socketOf(head);
  // The VM that knew this socket is gone, its memory with it.
  if (!socket) return _send({ t: "ws-close", ws: head.ws, code: 1012, reason: "The server restarted" });
  const data = head.text ? payload : Uint8Array.fromBase64(payload).buffer;
  if (socket._mode === "events") return socket.dispatchEvent(new MessageEvent("message", { data }));
  if (head.text && _autoResponse !== null && data === _autoResponse.request) return socket.send(_autoResponse.response);
  await _objectEvent("webSocketMessage", socket, data);
};
const _socketClosed = async (head: FrameHead): Promise<unknown> => {
  const socket = _socketOf(head);
  if (!socket) return;
  const { code, reason } = head;
  const wasClean = code !== 1006 && code !== 1012;
  socket._closed();
  if (socket._mode === "events") return socket.dispatchEvent(new CloseEvent("close", { code, reason, wasClean }));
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
    if (!(socket instanceof WebSocket) || socket._mode !== null) throw new TypeError("acceptWebSocket() takes an unused end of a WebSocketPair");
    const names: string[] = [...new Set(tags as string[] ?? [])];
    if (names.length > 10 || names.some((t) => typeof t !== "string" || t.length > 256)) {
      throw new TypeError("A WebSocket has at most 10 tags of 256 characters");
    }
    socket._mode = "object";
    socket._tags = names;
    _sockets.set(socket._number, socket);
  },
  getWebSockets(tag?: unknown): WebSocket[] {
    return [..._sockets.values()].filter((s) => s._mode === "object" && (tag === undefined || s._tags.includes(tag as string)));
  },
  getTags: (socket: WebSocket): string[] => [...socket._tags],
  setWebSocketAutoResponse(pair: unknown): void { _autoResponse = pair as WebSocketRequestResponsePair | null ?? null; },
  getWebSocketAutoResponse: (): WebSocketRequestResponsePair | null => _autoResponse,
};
