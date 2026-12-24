// `node:net`: TCP client sockets over `cloudflare:sockets`, matching Node's `Duplex` events and
// argument forms for database and cache clients.
import { connect as cfConnect, Socket as CfSocket, SocketInfo as CfSocketInfo } from "cloudflare:sockets";
import { Buffer } from "node:buffer";
import { EventEmitter } from "node:events";
import { coded, invalidArgType, invalidArgValue, outOfRange, AnyFn, VoidFn } from "node:internal/errors";
import { Duplex, DuplexOptions } from "node:internal/stream_duplex";

interface ConnectOptions {
  port?: number;
  host?: string;
  hostname?: string;
  path?: string;
  allowHalfOpen?: boolean;
  noDelay?: boolean;
  keepAlive?: boolean;
  keepAliveInitialDelay?: number;
  timeout?: number;
  family?: number;
}

interface NormalizedConnect {
  options: ConnectOptions;
  callback: VoidFn | undefined;
}

interface SocketAddrObj {
  address?: string;
  port?: number;
  family?: string;
}

interface ConnectStartFn {
  (port: number, host: string, secure: "off" | "on" | "starttls", allowHalfOpen: boolean): CfSocket;
}

/// Internal symbol allowing `node:tls` to upgrade an active `net.Socket` via `startTls`
/// without exposing internal transport fields on the public surface.
export const _cfSocketSym: unique symbol = Symbol("blade.net.cfSocket");
export const _cfConnectSym: unique symbol = Symbol("blade.net.cfConnect");
export const _detachSym: unique symbol = Symbol("blade.net.detach");

const _isStrictDec = (s: string): boolean => {
  if (s.length === 0) return false;
  if (s.length > 1 && s[0] === "0") return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
};

const _parseIPv4 = (input: string): number | null => {
  const parts = input.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (let i = 0; i < 4; i++) {
    const p = parts[i];
    if (!_isStrictDec(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
};

const _parseHextet = (s: string): number | null => {
  if (s.length < 1 || s.length > 4) return null;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ok = (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
    if (!ok) return null;
  }
  return parseInt(s, 16);
};

const _parseIPv6 = (input: string): bigint | null => {
  if (input.length === 0) return null;
  const dbl = input.indexOf("::");
  if (dbl !== -1 && input.indexOf("::", dbl + 2) !== -1) return null;
  const parseSide = (side: string, allowV4: boolean): number[] | null => {
    if (side.length === 0) return [];
    const parts = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (allowV4 && i === parts.length - 1 && p.includes(".")) {
        const v4 = _parseIPv4(p);
        if (v4 === null) return null;
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        const h = _parseHextet(p);
        if (h === null) return null;
        out.push(h);
      }
    }
    return out;
  };
  let groups: number[];
  if (dbl === -1) {
    const all = parseSide(input, true);
    if (all === null || all.length !== 8) return null;
    groups = all;
  } else {
    const left = parseSide(input.slice(0, dbl), false);
    const right = parseSide(input.slice(dbl + 2), true);
    if (left === null || right === null) return null;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [];
    for (const g of left) groups.push(g);
    for (let i = 0; i < missing; i++) groups.push(0);
    for (const g of right) groups.push(g);
  }
  let val = 0n;
  for (let i = 0; i < 8; i++) val = (val << 16n) | BigInt(groups[i]);
  return val;
};

export const isIPv4 = (input: unknown): boolean => typeof input === "string" && _parseIPv4(input) !== null;
export const isIPv6 = (input: unknown): boolean => typeof input === "string" && _parseIPv6(input) !== null;
export const isIP = (input: unknown): number => {
  if (typeof input !== "string") return 0;
  if (_parseIPv4(input) !== null) return 4;
  if (_parseIPv6(input) !== null) return 6;
  return 0;
};

const _formatIPv4 = (n: number): string =>
  ((n >>> 24) & 0xff) + "." + ((n >>> 16) & 0xff) + "." + ((n >>> 8) & 0xff) + "." + (n & 0xff);

const _normalizeFamily = (type: unknown): "ipv4" | "ipv6" => {
  if (type === undefined || type === null) return "ipv4";
  const s = String(type).toLowerCase();
  if (s === "ipv4" || s === "ipv6") return s;
  throw invalidArgValue("type", type, "must be 'ipv4' or 'ipv6'");
};

const _toBigIntAddr = (address: unknown, type: "ipv4" | "ipv6"): bigint => {
  if (typeof address !== "string") throw invalidArgType("address", "of type string", address);
  if (type === "ipv4") {
    const v4 = _parseIPv4(address);
    if (v4 === null) throw invalidArgValue("address", address, "is an invalid IPv4 address");
    return BigInt(v4);
  }
  const v6 = _parseIPv6(address);
  if (v6 === null) throw invalidArgValue("address", address, "is an invalid IPv6 address");
  return v6;
};

interface BlockRule {
  family: "ipv4" | "ipv6";
  start: bigint;
  end: bigint;
  text: string;
}

export class BlockList {
  declare _rules: BlockRule[];
  constructor() {
    this._rules = [];
  }
  static isBlockList(value: unknown): boolean {
    return value instanceof BlockList;
  }
  get rules(): string[] {
    return this._rules.map((r) => r.text);
  }
  addAddress(address: string, type?: string): void {
    const fam = _normalizeFamily(type);
    const val = _toBigIntAddr(address, fam);
    const label = fam === "ipv4" ? "IPv4" : "IPv6";
    this._rules.push({ family: fam, start: val, end: val, text: "Address: " + label + " " + address });
  }
  addRange(start: string, end: string, type?: string): void {
    const fam = _normalizeFamily(type);
    const lo = _toBigIntAddr(start, fam);
    const hi = _toBigIntAddr(end, fam);
    if (lo > hi) throw invalidArgValue("start", start, "must come before end");
    const label = fam === "ipv4" ? "IPv4" : "IPv6";
    this._rules.push({ family: fam, start: lo, end: hi, text: "Range: " + label + " " + start + "-" + end });
  }
  addSubnet(net: string, prefix: number, type?: string): void {
    const fam = _normalizeFamily(type);
    const bits = fam === "ipv4" ? 32 : 128;
    if (typeof prefix !== "number" || !Number.isInteger(prefix) || prefix < 0 || prefix > bits) {
      throw outOfRange("prefix", ">= 0 and <= " + bits, prefix);
    }
    const base = _toBigIntAddr(net, fam);
    const shift = BigInt(bits - prefix);
    const mask = prefix === 0 ? 0n : (((1n << BigInt(bits)) - 1n) >> shift) << shift;
    const start = base & mask;
    const end = start | ((1n << shift) - 1n);
    const label = fam === "ipv4" ? "IPv4" : "IPv6";
    const shown = fam === "ipv4" ? _formatIPv4(Number(start)) : net;
    this._rules.push({ family: fam, start, end, text: "Subnet: " + label + " " + shown + "/" + prefix });
  }
  check(address: string, type?: string): boolean {
    const fam = _normalizeFamily(type);
    const val = _toBigIntAddr(address, fam);
    for (const r of this._rules) {
      if (r.family === fam && val >= r.start && val <= r.end) return true;
      if (fam === "ipv6" && r.family === "ipv4" && (val >> 32n) === 0xffffn) {
        const mapped = val & 0xffffffffn;
        if (mapped >= r.start && mapped <= r.end) return true;
      }
    }
    return false;
  }
}

export class SocketAddress {
  declare address: string;
  declare family: "ipv4" | "ipv6";
  declare flowlabel: number;
  declare port: number;
  constructor(options?: { address?: string; family?: string; flowlabel?: number; port?: number }) {
    const o = options ?? {};
    const fam = _normalizeFamily(o.family);
    const addr = o.address ?? (fam === "ipv4" ? "127.0.0.1" : "::");
    _toBigIntAddr(addr, fam);
    const port = o.port ?? 0;
    if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535) {
      throw outOfRange("options.port", ">= 0 and <= 65535", port);
    }
    this.address = addr;
    this.family = fam;
    this.flowlabel = fam === "ipv6" ? (o.flowlabel ?? 0) : 0;
    this.port = port;
  }
}

const _parseRemoteAddr = (raw: string | undefined): { address?: string; port?: number; family?: string } => {
  if (!raw) return {};
  if (raw.startsWith("[")) {
    const close = raw.indexOf("]");
    if (close === -1) return { address: raw, family: "IPv6" };
    const address = raw.slice(1, close);
    const portStr = raw[close + 1] === ":" ? raw.slice(close + 2) : "";
    const port = portStr.length > 0 ? Number(portStr) : undefined;
    return { address, port: Number.isFinite(port) ? port : undefined, family: "IPv6" };
  }
  const colon = raw.lastIndexOf(":");
  if (colon === -1) return { address: raw, family: isIPv6(raw) ? "IPv6" : "IPv4" };
  const address = raw.slice(0, colon);
  const port = Number(raw.slice(colon + 1));
  return { address, port: Number.isFinite(port) ? port : undefined, family: isIPv6(address) ? "IPv6" : "IPv4" };
};

export const _normalizeArgs = (given: unknown): [ConnectOptions, VoidFn | null] => {
  const arr = Array.isArray(given) ? given : [given];
  if (arr.length === 0) return [{}, null];
  const arg0 = arr[0];
  let options: ConnectOptions = {};
  if (typeof arg0 === "object" && arg0 !== null) {
    options = { ...(arg0 as ConnectOptions) };
  } else if (typeof arg0 === "string" && !/^\d+$/.test(arg0)) {
    options.path = arg0;
  } else {
    options.port = Number(arg0);
    if (arr.length > 1 && typeof arr[1] === "string") options.host = arr[1];
  }
  const last = arr[arr.length - 1];
  const cb = typeof last === "function" ? (last as VoidFn) : null;
  return [options, cb];
};

const _parseConnectArgs = (args: unknown[]): NormalizedConnect => {
  const [options, cb] = _normalizeArgs(args.length === 1 && Array.isArray(args[0]) ? args[0] : args);
  return { options, callback: cb ?? undefined };
};

let _defaultAutoSelectFamily = true;
let _defaultAutoSelectFamilyAttemptTimeout = 250;

export const getDefaultAutoSelectFamily = (): boolean => _defaultAutoSelectFamily;
export const setDefaultAutoSelectFamily = (value: boolean): void => {
  _defaultAutoSelectFamily = Boolean(value);
};
export const getDefaultAutoSelectFamilyAttemptTimeout = (): number => _defaultAutoSelectFamilyAttemptTimeout;
export const setDefaultAutoSelectFamilyAttemptTimeout = (value: number): void => {
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalidArgType("value", "of type number", value);
  _defaultAutoSelectFamilyAttemptTimeout = Math.max(10, value);
};

interface SocketOptions extends DuplexOptions {
  fd?: number;
  readable?: boolean;
  writable?: boolean;
  allowHalfOpen?: boolean;
}

const _makeConnectError = (err: unknown, host: string, port: number): Error => {
  const base = err instanceof Error ? err : new Error(String(err));
  const msg = base.message || "";
  if (msg.includes("cannot connect") || msg.includes("refused")) {
    const e = coded("ECONNREFUSED", "connect ECONNREFUSED " + host + ":" + port, Error) as Error & { errno?: number; syscall?: string; address?: string; port?: number };
    e.syscall = "connect";
    e.address = host;
    e.port = port;
    return e;
  }
  return base;
};

export interface Socket extends Duplex {
  connecting: boolean;
  pending: boolean;
  bytesRead: number;
  bytesWritten: number;
  remoteAddress: string | undefined;
  remotePort: number | undefined;
  remoteFamily: string | undefined;
  localAddress: string | undefined;
  localPort: number | undefined;
  localFamily: string | undefined;
  timeout: number | undefined;
  autoSelectFamilyAttemptedAddresses: string[];
  readonly readyState: string;
  readonly bufferSize: number;
  [_cfSocketSym]: CfSocket | null;
  _cfReader: ReadableStreamDefaultReader | null;
  _cfWriter: WritableStreamDefaultWriter | null;
  _openPromise: Promise<CfSocketInfo> | null;
  _detached: boolean;
  _readLoopActive: boolean;
  _wantRead: boolean;
  _closedOnce: boolean;
  _hadError: boolean;
  _timeoutHandle: number | null;
  _timeoutMs: number;
  _sawEnd: boolean;
  _sawFinish: boolean;
  _allowHalfOpenOpt: boolean;
  _secureMode: "off" | "on" | "starttls";
  connect(...args: unknown[]): Socket;
  setTimeout(msecs: number, callback?: VoidFn): Socket;
  setNoDelay(noDelay?: boolean): Socket;
  setKeepAlive(enable?: boolean, initialDelay?: number): Socket;
  ref(): Socket;
  unref(): Socket;
  address(): SocketAddrObj;
  destroySoon(): void;
  resetAndDestroy(): Socket;
  [_cfConnectSym]: ConnectStartFn;
  [_detachSym](): CfSocket | null;
  _clearSocketTimeout(): void;
  _resetSocketTimeout(): void;
  _startReadLoop(): void;
  _bindCfSocket(cf: CfSocket, host: string, port: number, onReady?: VoidFn): void;
}

export interface SocketConstructor {
  new (options?: SocketOptions): Socket;
  (options?: SocketOptions): Socket;
  prototype: Socket;
}

export const Socket = function (this: Socket, options?: SocketOptions): Socket | undefined {
  if (!(this instanceof Socket)) return new Socket(options);
  const o: SocketOptions = options ?? {};
  const allowHalfOpen = o.allowHalfOpen === true;
  (Duplex as unknown as AnyFn).call(this, {
    ...o,
    allowHalfOpen,
    emitClose: false,
    autoDestroy: false,
  });
  this.connecting = false;
  this.pending = true;
  this.bytesRead = 0;
  this.bytesWritten = 0;
  this.remoteAddress = undefined;
  this.remotePort = undefined;
  this.remoteFamily = undefined;
  this.localAddress = undefined;
  this.localPort = undefined;
  this.localFamily = undefined;
  this.timeout = undefined;
  this.autoSelectFamilyAttemptedAddresses = [];
  this[_cfSocketSym] = null;
  this._cfReader = null;
  this._cfWriter = null;
  this._openPromise = null;
  this._detached = false;
  this._readLoopActive = false;
  this._wantRead = false;
  this._closedOnce = false;
  this._hadError = false;
  this._timeoutHandle = null;
  this._timeoutMs = 0;
  this._sawEnd = false;
  this._sawFinish = false;
  this._allowHalfOpenOpt = allowHalfOpen;
  this._secureMode = "starttls";

  this.on("end", () => {
    this._sawEnd = true;
    if (!this._allowHalfOpenOpt && this.writable && !this._writableState.ending) {
      this.end();
    }
    if (this._sawFinish && !this._detached) {
      this.destroy();
    }
  });
  this.on("finish", () => {
    this._sawFinish = true;
    if (this._sawEnd && !this._detached) {
      this.destroy();
    }
  });
  return undefined;
} as unknown as SocketConstructor;
Object.setPrototypeOf(Socket.prototype, Duplex.prototype);
Object.setPrototypeOf(Socket, Duplex);

Object.defineProperty(Socket.prototype, "readyState", {
  get(this: Socket): string {
    if (this.connecting) return "opening";
    if (this.readable && this.writable) return "open";
    if (this.readable && !this.writable) return "readOnly";
    if (!this.readable && this.writable) return "writeOnly";
    return "closed";
  },
  configurable: true,
});

Object.defineProperty(Socket.prototype, "bufferSize", {
  get(this: Socket): number {
    return this.writableLength ?? 0;
  },
  configurable: true,
});

Socket.prototype[_cfConnectSym] = (port: number, host: string, secure: "off" | "on" | "starttls", allowHalfOpen: boolean): CfSocket =>
  cfConnect({ hostname: host, port }, { secureTransport: secure, allowHalfOpen });

Socket.prototype[_detachSym] = function (this: Socket): CfSocket | null {
  this._detached = true;
  this._wantRead = false;
  this._clearSocketTimeout();
  const cf = this[_cfSocketSym];
  if (this._cfReader !== null) {
    try { this._cfReader.releaseLock(); } catch { /* ignore */ }
    this._cfReader = null;
  }
  if (this._cfWriter !== null) {
    try { this._cfWriter.releaseLock(); } catch { /* ignore */ }
    this._cfWriter = null;
  }
  this[_cfSocketSym] = null;
  return cf;
};

Socket.prototype._clearSocketTimeout = function (this: Socket): void {
  if (this._timeoutHandle !== null) {
    clearTimeout(this._timeoutHandle);
    this._timeoutHandle = null;
  }
};

Socket.prototype._resetSocketTimeout = function (this: Socket): void {
  this._clearSocketTimeout();
  if (this._timeoutMs > 0 && !this.destroyed) {
    this._timeoutHandle = setTimeout(() => {
      this._timeoutHandle = null;
      if (!this.destroyed) this.emit("timeout");
    }, this._timeoutMs);
  }
};

Socket.prototype._startReadLoop = function (this: Socket): void {
  if (this._readLoopActive || this._detached || this.destroyed) return;
  const reader = this._cfReader;
  if (reader === null) return;
  this._readLoopActive = true;
  const step = (): void => {
    if (this._detached || this.destroyed || !this._wantRead || this._cfReader !== reader) {
      this._readLoopActive = false;
      return;
    }
    reader.read().then((res) => {
      if (this._detached || this.destroyed || this._cfReader !== reader) {
        this._readLoopActive = false;
        return;
      }
      if (res.done) {
        this._readLoopActive = false;
        this._wantRead = false;
        this.push(null);
        return;
      }
      const chunk = res.value instanceof Uint8Array
        ? Buffer.from(res.value.buffer as ArrayBuffer, res.value.byteOffset, res.value.byteLength)
        : Buffer.from(res.value as ArrayBuffer);
      this.bytesRead += chunk.length;
      this._resetSocketTimeout();
      const more = this.push(chunk);
      if (more && this._wantRead) {
        step();
      } else {
        this._readLoopActive = false;
      }
    }, (err) => {
      this._readLoopActive = false;
      if (this._detached || this.destroyed || this._cfReader !== reader) return;
      this.destroy(err instanceof Error ? err : new Error(String(err)));
    });
  };
  step();
};

Socket.prototype._bindCfSocket = function (this: Socket, cf: CfSocket, host: string, port: number, onReady?: VoidFn): void {
  this[_cfSocketSym] = cf;
  this._cfReader = cf.readable.getReader();
  this._cfWriter = cf.writable.getWriter();
  this.connecting = true;
  this.pending = true;
  if (typeof onReady === "function") this.once("connect", onReady);
  this._openPromise = cf.opened;
  cf.opened.then((info) => {
    if (this._detached || this.destroyed || this[_cfSocketSym] !== cf) return;
    const parsed = _parseRemoteAddr(info.remoteAddress);
    this.remoteAddress = parsed.address ?? host;
    this.remotePort = parsed.port ?? port;
    this.remoteFamily = parsed.family ?? (isIPv6(host) ? "IPv6" : "IPv4");
    this.connecting = false;
    this.pending = false;
    this._resetSocketTimeout();
    this.emit("connect");
    this.emit("ready");
    if (this._wantRead) this._startReadLoop();
  }, (err) => {
    if (this._detached || this.destroyed || this[_cfSocketSym] !== cf) return;
    this.connecting = false;
    this.destroy(_makeConnectError(err, host, port));
  });
  cf.closed.then(() => {
    /* handled via reader/writer/destroy */
  }, () => {
    /* handled via opened/reader/writer */
  });
};

Socket.prototype.connect = function (this: Socket, ...args: unknown[]): Socket {
  const { options, callback } = _parseConnectArgs(args);
  if (options.path !== undefined) {
    const err = coded("ENOTSUP", "UNIX domain sockets are not supported", Error);
    if (typeof callback === "function") this.once("connect", callback);
    queueMicrotask(() => this.destroy(err));
    return this;
  }
  const port = options.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port >= 65536) {
    throw outOfRange("port", ">= 0 and < 65536", port);
  }
  const host = options.host ?? options.hostname ?? "localhost";
  const allowHalfOpen = options.allowHalfOpen ?? this._allowHalfOpenOpt;
  this._allowHalfOpenOpt = allowHalfOpen;
  this.autoSelectFamilyAttemptedAddresses = [host];
  if (typeof options.timeout === "number" && options.timeout > 0) this.setTimeout(options.timeout);
  let cf: CfSocket;
  try {
    cf = this[_cfConnectSym](port, host, this._secureMode, allowHalfOpen);
  } catch (err) {
    if (typeof callback === "function") this.once("connect", callback);
    queueMicrotask(() => this.destroy(err instanceof Error ? err : new Error(String(err))));
    return this;
  }
  this._bindCfSocket(cf, host, port, callback);
  return this;
};

Socket.prototype._read = function (this: Socket): void {
  if (this._detached || this.destroyed) return;
  this._wantRead = true;
  if (!this.connecting && this._cfReader !== null) this._startReadLoop();
};

Socket.prototype._write = function (this: Socket, chunk: unknown, encoding: string, callback: (err?: Error | null) => void): void {
  if (this._detached || this[_cfSocketSym] === null || this._cfWriter === null) {
    callback(new Error("This socket has been ended by the other party"));
    return;
  }
  const buf = typeof chunk === "string"
    ? Buffer.from(chunk, encoding || "utf8")
    : chunk instanceof Uint8Array
      ? chunk
      : Buffer.from(chunk as ArrayBuffer);
  const writer = this._cfWriter;
  const runWrite = (): void => {
    if (this._detached || this.destroyed || this._cfWriter !== writer) {
      callback(new Error("Socket is closed"));
      return;
    }
    this._resetSocketTimeout();
    writer.write(buf).then(() => {
      this.bytesWritten += buf.length;
      callback(null);
    }, (err) => {
      callback(err instanceof Error ? err : new Error(String(err)));
    });
  };
  if (this.connecting && this._openPromise !== null) {
    this._openPromise.then(runWrite, (err) => {
      callback(err instanceof Error ? err : new Error(String(err)));
    });
  } else {
    runWrite();
  }
};

Socket.prototype._final = function (this: Socket, callback: (err?: Error | null) => void): void {
  if (this._detached || this._cfWriter === null) {
    callback(null);
    return;
  }
  const writer = this._cfWriter;
  const runClose = (): void => {
    if (this._detached || this._cfWriter !== writer) {
      callback(null);
      return;
    }
    writer.close().then(() => callback(null), (err) => callback(err instanceof Error ? err : new Error(String(err))));
  };
  if (this.connecting && this._openPromise !== null) {
    this._openPromise.then(runClose, () => callback(null));
  } else {
    runClose();
  }
};

Socket.prototype._destroy = function (this: Socket, err: Error | null, callback: (err?: Error | null) => void): void {
  this._clearSocketTimeout();
  this._wantRead = false;
  this.connecting = false;
  if (err) this._hadError = true;
  const cf = this[_cfSocketSym];
  this[_cfSocketSym] = null;
  if (this._cfReader !== null) {
    try { this._cfReader.releaseLock(); } catch { /* ignore */ }
    this._cfReader = null;
  }
  if (this._cfWriter !== null) {
    try { this._cfWriter.releaseLock(); } catch { /* ignore */ }
    this._cfWriter = null;
  }
  const finish = (): void => {
    callback(err);
    if (!this._closedOnce) {
      this._closedOnce = true;
      queueMicrotask(() => this.emit("close", this._hadError));
    }
  };
  if (cf !== null && !this._detached) {
    cf.close().then(finish, finish);
  } else {
    finish();
  }
};

Socket.prototype.setTimeout = function (this: Socket, msecs: number, callback?: VoidFn): Socket {
  if (typeof msecs !== "number" || !Number.isFinite(msecs) || msecs < 0) {
    throw outOfRange("msecs", "a non-negative finite number", msecs);
  }
  this._timeoutMs = Math.floor(msecs);
  this.timeout = this._timeoutMs;
  if (typeof callback === "function") this.once("timeout", callback);
  if (this._timeoutMs === 0) this._clearSocketTimeout();
  else this._resetSocketTimeout();
  return this;
};

Socket.prototype.setNoDelay = function (this: Socket): Socket { return this; };
Socket.prototype.setKeepAlive = function (this: Socket): Socket { return this; };
Socket.prototype.ref = function (this: Socket): Socket { return this; };
Socket.prototype.unref = function (this: Socket): Socket { return this; };

Socket.prototype.address = function (this: Socket): SocketAddrObj {
  if (this.destroyed || !this.localAddress) return {};
  return { address: this.localAddress, family: this.localFamily ?? "IPv4", port: this.localPort ?? 0 };
};

Socket.prototype.destroySoon = function (this: Socket): void {
  if (this.writable && !this._writableState.ending) this.end();
  else this.destroy();
};

Socket.prototype.resetAndDestroy = function (this: Socket): Socket {
  this.destroy();
  return this;
};

export const Stream = Socket;

export class Server extends EventEmitter {
  constructor() {
    super();
    throw new Error("Not implemented");
  }
}

export class BoundSocket {
  constructor() {
    throw new Error("Not implemented");
  }
}

export const createServer = (): Server => {
  throw new Error("Not implemented");
};

export const createConnection = (...args: unknown[]): Socket => {
  const { options, callback } = _parseConnectArgs(args);
  const socket = new Socket({
    allowHalfOpen: options.allowHalfOpen,
  });
  return socket.connect(options, callback);
};

export const connect = createConnection;

export default {
  BlockList,
  BoundSocket,
  Server,
  Socket,
  SocketAddress,
  Stream,
  _normalizeArgs,
  connect,
  createConnection,
  createServer,
  getDefaultAutoSelectFamily,
  getDefaultAutoSelectFamilyAttemptTimeout,
  isIP,
  isIPv4,
  isIPv6,
  setDefaultAutoSelectFamily,
  setDefaultAutoSelectFamilyAttemptTimeout,
};
