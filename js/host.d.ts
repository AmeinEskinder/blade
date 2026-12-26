// The host functions that `pkg/cell/vm.blood` registers for BLADE itself, beside those of Bless's runtime
// (`vendor/bless/js/host.d.ts`). It holds types only, and is never part of a program.

/// The cursor `__blade_sql` answers with: column names, rows of cells, how
/// many rows it wrote, whether the database changed, and how many statements ran.
interface SqlCursorData {
  c: string[];
  r: unknown[][];
  w: number;
  d: boolean;
  n: number;
  cursor?: number;
  read?: number;
}
/// Runs `query` with `params` in the running object's database, or answers its
/// size in bytes when `params` is null.
declare function __blade_sql(query: string, params: unknown[], cursor?: number): SqlCursorData;
declare function __blade_sql(query: "", params: null): number;
declare function __blade_sql(cursor: number, advance: boolean): unknown[] | null;
/// Each facet is a private database stored in the root object's transaction.
declare function __blade_facet(path: string, op: "delete"): null;
declare function __blade_facet(path: string, op: "sql", query: string, params: unknown[]): SqlCursorData;
declare function __blade_facet(path: string, op: "sql", query: "", params: null): number;
declare function __blade_facet(path: string, op: "kv", action: "get", key: string): string | null;
declare function __blade_facet(path: string, op: "kv", action: "put", key: string, value: string): null;
declare function __blade_facet(path: string, op: "kv", action: "delete", key: string): boolean;
declare function __blade_facet(path: string, op: "kv", action: "deleteAll"): null;
declare function __blade_facet(path: string, op: "kv", action: "list", prefix: unknown, start: unknown, after: unknown, end: unknown, limit: unknown, reverse: boolean): [string, string][];
declare function __blade_facet(path: string, op: "savepoint", action: "begin" | "release" | "rollback"): null;
/// The running object's key-value storage: `get` answers the encoded value
/// or null, `list` answers `[key, encoded][]`, the rest answer whether they
/// changed anything.
declare function __blade_kv(op: "get", key: string): string | null;
declare function __blade_kv(op: "put", key: string, value: string): boolean;
declare function __blade_kv(op: "delete", key: string): boolean;
declare function __blade_kv(
  op: "list",
  prefix: unknown,
  start: unknown,
  startAfter: unknown,
  end: unknown,
  limit: unknown,
  reverse: boolean,
): [string, string][];
declare function __blade_kv(op: "deleteAll"): null;
/// The running object's alarm: what `setAlarm` wrote, or null. Values pass
/// through to the host, which refuses what is not a time or null.
declare function __blade_alarm(op: "set", at: unknown): null;
declare function __blade_alarm(op: "get"): number | null;
declare function __blade_alarm(op: "delete"): null;
/// Runs `run` with storage writes held back until it returns.
declare function __blade_savepoint(op: "begin" | "release" | "rollback"): null;
/// The id `idFromName` gives for `name` under class `cls`.
declare function __blade_id(cls: string, name: string): string;
/// Metadata, then at most 64 KiB of the same file, in base64.
interface AssetFile { is_dir: false; tag: string; size: number }
declare function __blade_asset(path: string): AssetFile | { is_dir: true } | null;
declare function __blade_asset(path: string, offset: number, length: number, tag: string): string | null;
/// Sends one frame on the cell's link: the payload, then the head as JSON.
declare function __blade_send(body: Uint8Array | string | null, head: string): void;

/// Ambient type declarations for `cloudflare:sockets`, implemented in `js/sockets.ts`.
declare module "cloudflare:sockets" {
  export interface SocketAddress {
    hostname: string;
    port: number;
  }
  export interface SocketOptions {
    secureTransport?: "off" | "on" | "starttls";
    allowHalfOpen?: boolean;
    highWaterMark?: number | bigint;
  }
  export interface TlsOptions {
    expectedServerHostname?: string;
  }
  export interface SocketInfo {
    remoteAddress?: string;
    localAddress?: string;
  }
  export interface Socket {
    readonly readable: ReadableStream;
    readonly writable: WritableStream;
    readonly opened: Promise<SocketInfo>;
    readonly closed: Promise<void>;
    readonly upgraded: boolean;
    readonly secureTransport: "off" | "on" | "starttls";
    readonly protocol: "tcp";
    close(): Promise<void>;
    startTls(options?: TlsOptions): Socket;
  }
  export function connect(address: string | SocketAddress, options?: SocketOptions): Socket;
}
