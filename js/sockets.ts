// `cloudflare:sockets`. `egress` has the connection; a socket here is a stream of frames to it (`txSid`)
// and one from it (`rxSid`), each with its credits.

interface SocketAddressInput {
  hostname?: unknown;
  port?: unknown;
}
interface SocketOptionsInput {
  secureTransport?: unknown;
  allowHalfOpen?: unknown;
  highWaterMark?: unknown;
}
interface TlsOptionsInput {
  expectedServerHostname?: unknown;
}
type WakeFn = (value?: unknown) => void;
type SocketInfoRes = (info: SocketInfoData) => void;
type ErrRej = (err: unknown) => void;

interface SocketInfoData {
  remoteAddress: string;
}
interface TcpRxTarget {
  pieces: Uint8Array[];
  ended: boolean;
  error: string | null;
  cancelled: boolean;
  wake: WakeFn | null;
}

interface TcpState {
  txSid: number;
  rxSid: number;
  allowHalfOpen: boolean;
  // Credit-based backpressure for client->egress writes.
  txCredit: number;
  txEnded: boolean;
  txCancelled: boolean;
  txWake: WakeFn | null;
  // Ordering queue for writes and `starttls` on `txSid`.
  txQueue: Promise<unknown>;
  // Active receive target (`startTls` swaps this when egress confirms the upgrade).
  rx: TcpRxTarget;
  nextRx: TcpRxTarget | null;
  opened: Promise<SocketInfoData>;
  openedRes: SocketInfoRes;
  openedRej: ErrRej;
  closed: Promise<void>;
  closedRes: () => void;
  closedRej: ErrRej;
  closedSettled: boolean;
  holdReleased: boolean;
  startTlsSocket: Socket | null;
  startTlsRes: SocketInfoRes | null;
  startTlsRej: ErrRej | null;
  remoteAddress: string;
  // `close()` promise cache.
  closePromise: Promise<void> | null;
}

const _tcpTx = new Map<number, TcpState>();
const _tcpRx = new Map<number, TcpState>();

const _tcpReleaseHold = (st: TcpState): void => {
  if (st.holdReleased) return;
  st.holdReleased = true;
  __blade_hold(false);
};

const _tcpSettleClose = (st: TcpState, err?: Error): void => {
  if (!st.closedSettled) {
    st.closedSettled = true;
    if (err !== undefined) st.closedRej(err);
    else st.closedRes();
  }
  _tcpTx.delete(st.txSid);
  _tcpRx.delete(st.rxSid);
  _tcpReleaseHold(st);
};

const _tcpCleanupRx = (rx: TcpRxTarget, err?: Error): void => {
  rx.ended = true;
  if (err !== undefined) rx.error = err.message;
  rx.wake?.();
};

const _tcpHandleCredit = (sid: number, bytes: number): boolean => {
  const st = _tcpTx.get(sid);
  if (!st) return false;
  st.txCredit += bytes;
  const w = st.txWake;
  st.txWake = null;
  w?.();
  return true;
};

const _tcpHandleCancel = (sid: number): boolean => {
  const st = _tcpTx.get(sid);
  if (!st) return false;
  st.txCancelled = true;
  const w = st.txWake;
  st.txWake = null;
  w?.();
  return true;
};

const _tcpHandleData = (sid: number, payload: string): boolean => {
  const st = _tcpRx.get(sid);
  if (!st) return false;
  const rx = st.rx;
  if (rx.cancelled || rx.ended) return true;
  rx.pieces.push(Uint8Array.fromBase64(payload));
  const w = rx.wake;
  rx.wake = null;
  w?.();
  return true;
};

const _tcpHandleStartTls = (sid: number): void => {
  const st = _tcpRx.get(sid);
  if (!st || st.nextRx === null) return;
  const oldRx = st.rx;
  const newRx = st.nextRx;
  st.nextRx = null;
  st.rx = newRx;
  if (st.startTlsSocket !== null) st.startTlsSocket._upgraded = true;
  if (st.startTlsRes !== null) {
    const res = st.startTlsRes;
    st.startTlsRes = null;
    st.startTlsRej = null;
    res({ remoteAddress: st.remoteAddress });
  }
  _tcpCleanupRx(oldRx);
};

const _tcpHandleEnd = (sid: number, error: string | null): boolean => {
  const st = _tcpRx.get(sid);
  if (!st) return false;
  const err = error !== null ? new Error(error) : undefined;
  if (st.startTlsRej !== null) {
    const rej = st.startTlsRej;
    st.startTlsRes = null;
    st.startTlsRej = null;
    rej(err ?? new Error("TLS connection closed"));
  }
  _tcpCleanupRx(st.rx, err);
  if (st.nextRx !== null) {
    _tcpCleanupRx(st.nextRx, err);
    st.nextRx = null;
  }
  _tcpSettleClose(st, err);
  return true;
};

const _tcpWaitCredit = (st: TcpState, need: number): Promise<void> => {
  if (st.txCredit >= need || st.txCancelled || st.txEnded || st.closedSettled) return Promise.resolve();
  return new Promise<void>((resolve) => { st.txWake = () => resolve(); });
};

const _tcpSendBytes = async (st: TcpState, data: Uint8Array): Promise<void> => {
  if (st.txCancelled || st.txEnded || st.closedSettled) {
    throw new Error("The socket is closed");
  }
  for (let at = 0; at < data.length;) {
    const n = Math.min(_PIECE, data.length - at);
    while (st.txCredit < n) {
      if (st.txCancelled || st.txEnded || st.closedSettled) {
        throw new Error("The socket is closed");
      }
      await _tcpWaitCredit(st, n);
    }
    if (st.txCancelled || st.txEnded || st.closedSettled) {
      throw new Error("The socket is closed");
    }
    _send({ t: "data", sid: st.txSid }, data.subarray(at, at + n));
    st.txCredit -= n;
    at += n;
  }
};

const _tcpEndTx = (st: TcpState): void => {
  if (st.txEnded || st.txCancelled) return;
  st.txEnded = true;
  _send({ t: "end", sid: st.txSid });
  const w = st.txWake;
  st.txWake = null;
  w?.();
};

const _tcpMakeReadable = (st: TcpState, rx: TcpRxTarget): ReadableStream =>
  new ReadableStream({
    async pull(controller) {
      for (;;) {
        if (rx.pieces.length > 0) {
          const piece = rx.pieces.shift() as Uint8Array;
          controller.enqueue(piece);
          if (!rx.ended && !rx.cancelled && !st.closedSettled) _send({ t: "credit", sid: st.rxSid, bytes: piece.length });
          return;
        }
        if (rx.ended) {
          if (rx.error !== null) controller.error(new Error(rx.error));
          else controller.close();
          return;
        }
        await new Promise((resolve) => { rx.wake = resolve; });
      }
    },
    cancel() {
      if (rx.cancelled) return;
      rx.cancelled = true;
      rx.pieces = [];
      if (st.rx === rx && !st.closedSettled) {
        _send({ t: "cancel", sid: st.rxSid });
        if (!st.allowHalfOpen) {
          _tcpEndTx(st);
          _tcpSettleClose(st);
        } else if (st.txEnded) {
          _tcpSettleClose(st);
        }
      }
    },
  }, { highWaterMark: 0 });

const _tcpMakeWritable = (st: TcpState, owner: Socket): WritableStream =>
  new WritableStream({
    write(chunk) {
      if (owner._transferred) return Promise.reject(new TypeError("Socket has been upgraded with startTls"));
      let bytes: Uint8Array;
      if (chunk instanceof Uint8Array) bytes = chunk;
      else if (chunk instanceof ArrayBuffer || ArrayBuffer.isView(chunk)) bytes = _view(chunk);
      else return Promise.reject(new TypeError("Socket writable stream expects bytes"));
      if (bytes.length === 0) return Promise.resolve();
      const copy = bytes.slice();
      const next = st.txQueue.then(() => _tcpSendBytes(st, copy));
      st.txQueue = next.catch(() => {});
      return next;
    },
    close() {
      if (owner._transferred) return Promise.resolve();
      const next = st.txQueue.then(() => {
        _tcpEndTx(st);
        if (st.rx.ended || st.rx.cancelled) _tcpSettleClose(st);
      });
      st.txQueue = next.catch(() => {});
      return next;
    },
    abort() {
      if (owner._transferred) return Promise.resolve();
      if (!st.txEnded && !st.txCancelled) {
        st.txEnded = true;
        _send({ t: "end", sid: st.txSid, error: "aborted" });
      }
      _tcpSettleClose(st);
      return Promise.resolve();
    },
  });

const _parseTcpPort = (value: unknown): number => {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n)) throw new TypeError("The value cannot be converted because it is not an integer.");
  if (n < 0) throw new TypeError("The value cannot be converted because it is negative and this API expects a positive number.");
  if (n > 65535) throw new TypeError("Value out of range. Must be less than or equal to 65535.");
  if (n === 0) throw new TypeError("Specified address is missing port.");
  return n;
};

const _parseTcpAddress = (address: unknown): { hostname: string; port: number } => {
  if (typeof address === "string") {
    if (address.length === 0) throw new TypeError("Specified address is missing hostname.");
    let hostname: string;
    let portStr: string;
    if (address.startsWith("[")) {
      const close = address.indexOf("]");
      if (close < 0) throw new TypeError("Specified address is missing hostname.");
      if (close + 1 >= address.length || address[close + 1] !== ":") throw new TypeError("Specified address is missing port.");
      hostname = address.slice(1, close);
      portStr = address.slice(close + 2);
    } else {
      const colon = address.lastIndexOf(":");
      if (colon < 0) throw new TypeError("Specified address is missing port.");
      hostname = address.slice(0, colon);
      portStr = address.slice(colon + 1);
    }
    if (hostname.length === 0) throw new TypeError("Specified address is missing hostname.");
    if (portStr.length === 0) throw new TypeError("Specified address is missing port.");
    if (!/^\d+$/.test(portStr)) throw new TypeError("Specified address is missing port.");
    return { hostname, port: _parseTcpPort(Number(portStr)) };
  }
  if (address !== null && typeof address === "object") {
    const obj = address as SocketAddressInput;
    const hostname = typeof obj.hostname === "string" ? obj.hostname : "";
    if (hostname.length === 0) throw new TypeError("Specified address is missing hostname.");
    if (obj.port === undefined || obj.port === null) throw new TypeError("Specified address is missing port.");
    return { hostname, port: _parseTcpPort(obj.port) };
  }
  throw new TypeError("Specified address is missing hostname.");
};

const _newRxTarget = (): TcpRxTarget => ({
  pieces: [], ended: false, error: null, cancelled: false, wake: null,
});

class Socket {
  declare _state: TcpState;
  declare _secureTransport: "off" | "on" | "starttls";
  declare _readable: ReadableStream;
  declare _writable: WritableStream;
  declare _upgraded: boolean;
  declare _transferred: boolean;
  declare _startTlsCalled: boolean;
  declare _opened: Promise<SocketInfoData>;
  declare _closed: Promise<void>;

  constructor(st: TcpState, secureTransport: "off" | "on" | "starttls", rx: TcpRxTarget) {
    this._state = st;
    this._secureTransport = secureTransport;
    this._upgraded = false;
    this._transferred = false;
    this._startTlsCalled = false;
    this._opened = st.opened;
    this._closed = st.closed;
    this._readable = _tcpMakeReadable(st, rx);
    this._writable = _tcpMakeWritable(st, this);
  }
  get readable(): ReadableStream { return this._readable; }
  get writable(): WritableStream { return this._writable; }
  get opened(): Promise<SocketInfoData> { return this._opened; }
  get closed(): Promise<void> { return this._closed; }
  get upgraded(): boolean { return this._upgraded; }
  get secureTransport(): "off" | "on" | "starttls" { return this._secureTransport; }
  get protocol(): "tcp" { return "tcp"; }
  close(): Promise<void> {
    const st = this._state;
    if (st.closePromise !== null) return st.closePromise;
    st.closePromise = (async () => {
      try {
        await st.txQueue;
      } catch {
        // Ignore prior write errors while closing.
      }
      _tcpEndTx(st);
      if (!st.rx.cancelled && !st.rx.ended) {
        st.rx.cancelled = true;
        st.rx.pieces = [];
        _send({ t: "cancel", sid: st.rxSid });
        _tcpCleanupRx(st.rx);
      }
      if (st.nextRx !== null) {
        _tcpCleanupRx(st.nextRx);
        st.nextRx = null;
      }
      _tcpSettleClose(st);
    })();
    return st.closePromise;
  }
  startTls(options?: TlsOptionsInput): Socket {
    if (this._secureTransport === "on") throw new TypeError("Cannot startTls on a TLS socket.");
    if (this._secureTransport !== "starttls") throw new TypeError("The `secureTransport` socket option must be set to 'starttls' for startTls to be used.");
    if (this._startTlsCalled) throw new TypeError("startTls has already been called on this socket, or the socket was transferred over RPC.");
    this._startTlsCalled = true;
    this._transferred = true;
    const serverName = typeof options?.expectedServerHostname === "string" ? options.expectedServerHostname : "";
    const st = this._state;
    const newRx = _newRxTarget();
    st.nextRx = newRx;
    const tlsOpenedD = Promise.withResolvers<SocketInfoData>();
    tlsOpenedD.promise.then(undefined, () => {});
    st.startTlsRes = tlsOpenedD.resolve;
    st.startTlsRej = tlsOpenedD.reject;
    const upgraded = new Socket(st, "on", newRx);
    upgraded._opened = tlsOpenedD.promise;
    st.startTlsSocket = upgraded;
    st.txQueue = st.txQueue.then(() => {
      if (!st.txCancelled && !st.txEnded && !st.closedSettled) {
        _send({ t: "starttls", sid: st.txSid, serverName });
      }
    }).catch(() => {});
    return upgraded;
  }
}

const _connect = (address: string | SocketAddressInput, options?: SocketOptionsInput): Socket => {
  // Rejects in global scope with workerd's exact error, and prevents DO hibernation while open.
  __blade_hold(true);
  let addr: { hostname: string; port: number };
  let secure: "off" | "on" | "starttls";
  let allowHalfOpen: boolean;
  try {
    addr = _parseTcpAddress(address);
    const rawSecure = options?.secureTransport ?? "off";
    if (rawSecure !== "off" && rawSecure !== "on" && rawSecure !== "starttls") {
      throw new TypeError("Unsupported value in secureTransport socket option: " + String(rawSecure));
    }
    secure = rawSecure;
    allowHalfOpen = Boolean(options?.allowHalfOpen);
  } catch (e) {
    __blade_hold(false);
    throw e;
  }
  const openedD = Promise.withResolvers<SocketInfoData>();
  const closedD = Promise.withResolvers<void>();
  openedD.promise.then(undefined, () => {});
  closedD.promise.then(undefined, () => {});
  const txSid = ++_lastId;
  const rx = _newRxTarget();
  const st: TcpState = {
    txSid, rxSid: 0, allowHalfOpen,
    txCredit: _CREDIT, txEnded: false, txCancelled: false, txWake: null,
    txQueue: Promise.resolve(),
    rx, nextRx: null,
    opened: openedD.promise, openedRes: openedD.resolve, openedRej: openedD.reject,
    closed: closedD.promise, closedRes: closedD.resolve, closedRej: closedD.reject,
    closedSettled: false, holdReleased: false, startTlsSocket: null,
    startTlsRes: null, startTlsRej: null, remoteAddress: addr.hostname + ":" + addr.port, closePromise: null,
  };
  _tcpTx.set(txSid, st);
  const sock = new Socket(st, secure, rx);
  const sent = _call((id) => {
    st.rxSid = id;
    _send({ t: "req", id, to: "net", kind: "tcp", host: addr.hostname, port: addr.port, secure, allowHalfOpen, body: txSid });
  });
  sent.then(({ head }) => {
    const sid = head.body;
    if (typeof sid === "number") {
      st.rxSid = sid;
      _tcpRx.set(sid, st);
    }
    const remote = typeof head.remoteAddress === "string" ? head.remoteAddress : addr.hostname + ":" + addr.port;
    st.remoteAddress = remote;
    st.openedRes({ remoteAddress: remote });
  }, (err) => {
    st.openedRej(err);
    if (st.startTlsRej !== null) {
      const rej = st.startTlsRej;
      st.startTlsRes = null;
      st.startTlsRej = null;
      rej(err);
    }
    _tcpCleanupRx(st.rx, err instanceof Error ? err : new Error(String(err)));
    if (st.nextRx !== null) {
      _tcpCleanupRx(st.nextRx, err instanceof Error ? err : new Error(String(err)));
      st.nextRx = null;
    }
    _tcpSettleClose(st, err instanceof Error ? err : new Error(String(err)));
  });
  return sock;
};

const _SOCKETS_MODULE = { connect: _connect };
