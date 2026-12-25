// `node:tls`: TLS client sockets over `cloudflare:sockets` and `node:net`.
// Certificates are always verified by egress.
import { type Socket as CfSocket } from "cloudflare:sockets";
import { type VoidFn } from "node:internal/errors";
import { _cfConnectSym, _cfSocketSym, _detachSym, _normalizeArgs, isIP, Socket } from "node:net";

interface TlsConnectOptions {
  port?: number;
  host?: string;
  hostname?: string;
  servername?: string;
  socket?: Socket;
  allowHalfOpen?: boolean;
  timeout?: number;
  ALPNProtocols?: unknown;
  rejectUnauthorized?: boolean;
}

export const DEFAULT_MIN_VERSION = "TLSv1.2";
export const DEFAULT_MAX_VERSION = "TLSv1.3";
export const DEFAULT_ECDH_CURVE = "auto";
export const DEFAULT_CIPHERS = "";
export const CLIENT_RENEG_LIMIT = 3;
export const CLIENT_RENEG_WINDOW = 600;
export const rootCertificates: string[] = [];

export const getCiphers = (): string[] => [];
export const convertALPNProtocols = (): undefined => undefined;
export const checkServerIdentity = (): undefined => undefined;

export class SecureContext {
  constructor() {}
}

export const createSecureContext = (): SecureContext => new SecureContext();

export class Server {
  constructor() {
    throw new Error("Not implemented");
  }
}

export const createServer = (): Server => {
  throw new Error("Not implemented");
};

export const createSecurePair = (): never => {
  throw new Error("Not implemented");
};

export interface TLSSocket extends Socket {
  encrypted: boolean;
  authorized: boolean;
  authorizationError: Error | undefined;
  servername: string | false;
  alpnProtocol: string | false;
  getProtocol(): string | null;
  getPeerCertificate(): Record<string, unknown>;
  getCipher(): Record<string, unknown>;
  setServername(name: string): void;
  setMaxSendFragment(): boolean;
  disableRenegotiation(): void;
  renegotiate(_opts: unknown, cb?: VoidFn): undefined;
}

export interface TLSSocketConstructor {
  new (socket?: Socket | null, options?: TlsConnectOptions): TLSSocket;
  prototype: TLSSocket;
}

export const TLSSocket = function (this: TLSSocket, _socket?: Socket | null, options?: TlsConnectOptions): TLSSocket | undefined {
  if (!(this instanceof TLSSocket)) return new TLSSocket(_socket, options);
  Socket.call(this, { allowHalfOpen: options?.allowHalfOpen });
  this._secureMode = "on";
  this.encrypted = true;
  this.authorized = false;
  this.authorizationError = undefined;
  this.servername = options?.servername ?? false;
  this.alpnProtocol = false;
  this.on("connect", () => {
    this.authorized = true;
    this.emit("secureConnect");
  });
  return undefined;
} as unknown as TLSSocketConstructor;
Object.setPrototypeOf(TLSSocket.prototype, Socket.prototype);
Object.setPrototypeOf(TLSSocket, Socket);

TLSSocket.prototype[_cfConnectSym] = function (this: TLSSocket, port: number, host: string, _secure: "off" | "on" | "starttls", allowHalfOpen: boolean): CfSocket {
  const sni = typeof this.servername === "string" && this.servername.length > 0 ? this.servername : host;
  // Direct TLS connection: if `servername` differs from `host`, we still connect to `host`
  // via `starttls` -> `startTls({ expectedServerHostname: sni })` so egress verifies `sni`.
  if (sni !== host) {
    const plain = Socket.prototype[_cfConnectSym].call(this, port, host, "starttls", allowHalfOpen);
    return plain.startTls({ expectedServerHostname: sni });
  }
  return Socket.prototype[_cfConnectSym].call(this, port, host, "on", allowHalfOpen);
};

TLSSocket.prototype.getProtocol = function (): string | null { return "TLSv1.3"; };
TLSSocket.prototype.getPeerCertificate = function (): Record<string, unknown> { return {}; };
TLSSocket.prototype.getCipher = function (): Record<string, unknown> { return { name: "TLS_AES_256_GCM_SHA384", version: "TLSv1.3" }; };
TLSSocket.prototype.setServername = function (this: TLSSocket, name: string): void { this.servername = name; };
TLSSocket.prototype.setMaxSendFragment = function (): boolean { return false; };
TLSSocket.prototype.disableRenegotiation = function (): void {};
TLSSocket.prototype.renegotiate = function (_opts: unknown, cb?: VoidFn): undefined {
  if (typeof cb === "function") queueMicrotask(() => cb(new Error("TLS renegotiation is not supported")));
  return undefined;
};

export const connect = (...args: unknown[]): TLSSocket => {
  const [rawOpts, cb] = _normalizeArgs(args);
  const opts = rawOpts as TlsConnectOptions;
  const existing = opts.socket;
  const host = opts.host ?? opts.hostname ?? existing?.remoteAddress ?? "localhost";
  const defaultSni = isIP(host) === 0 ? host : undefined;
  const servername = opts.servername ?? defaultSni;
  const tlsSock = new TLSSocket(null, { ...opts, servername });
  if (typeof cb === "function") tlsSock.once("secureConnect", cb);
  if (existing instanceof Socket) {
    const port = opts.port ?? existing.remotePort ?? 443;
    const rawCf = existing[_detachSym]();
    if (rawCf === null) {
      queueMicrotask(() => tlsSock.destroy(new Error("Underlying socket is closed")));
      return tlsSock;
    }
    let upgraded: CfSocket;
    try {
      upgraded = rawCf.startTls(servername ? { expectedServerHostname: servername } : undefined);
    } catch (err) {
      queueMicrotask(() => tlsSock.destroy(err instanceof Error ? err : new Error(String(err))));
      return tlsSock;
    }
    tlsSock._bindCfSocket(upgraded, host, port);
    return tlsSock;
  }
  const port = opts.port ?? 443;
  tlsSock.connect({ port, host, allowHalfOpen: opts.allowHalfOpen, timeout: opts.timeout });
  return tlsSock;
};

export default {
  CLIENT_RENEG_LIMIT,
  CLIENT_RENEG_WINDOW,
  DEFAULT_CIPHERS,
  DEFAULT_ECDH_CURVE,
  DEFAULT_MAX_VERSION,
  DEFAULT_MIN_VERSION,
  SecureContext,
  Server,
  TLSSocket,
  checkServerIdentity,
  connect,
  convertALPNProtocols,
  createSecureContext,
  createSecurePair,
  createServer,
  getCiphers,
  rootCertificates,
};
