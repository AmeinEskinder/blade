// The world outside the VM: its own globals, and the host functions that
// `pkg/cell/vm.blood` registers. Every `js/*.ts` file sees these; `tsc`
// checks them, PsychoScript's type stripping erases this file's contents
// (it holds no runtime code), and `scripts/js.sh` never embeds it.

/// What the VM provides itself, beside the language. PsychoScript has these
/// but TypeScript's `ESNext` library does not, and `js/` must not load the
/// DOM library (it defines its own `Headers`, `Request`, ... globally).
declare class TextEncoder {
  encode(input?: string): Uint8Array;
}
interface TextDecoderOptions {
  fatal?: boolean;
  ignoreBOM?: boolean;
}
declare class TextDecoder {
  constructor(label?: string, options?: TextDecoderOptions);
  readonly encoding: string;
  readonly fatal: boolean;
  readonly ignoreBOM: boolean;
  decode(input?: ArrayBuffer | ArrayBufferView, options?: { stream?: boolean }): string;
}
declare class URL {
  constructor(url: string, base?: string);
  readonly href: string;
  readonly origin: string;
  protocol: string;
  username: string;
  password: string;
  host: string;
  hostname: string;
  port: string;
  pathname: string;
  search: string;
  readonly searchParams: URLSearchParams;
  hash: string;
  toString(): string;
  toJSON(): string;
}
declare class URLSearchParams {
  constructor(init?: string | [string, string][] | Record<string, string>);
  readonly size: number;
  append(name: string, value: string): void;
  delete(name: string, value?: string): void;
  get(name: string): string | null;
  getAll(name: string): string[];
  has(name: string, value?: string): boolean;
  set(name: string, value: string): void;
  sort(): void;
  toString(): string;
  keys(): IterableIterator<string>;
  values(): IterableIterator<string>;
  entries(): IterableIterator<[string, string]>;
  forEach(callback: (value: string, key: string, parent: URLSearchParams) => void): void;
  [Symbol.iterator](): IterableIterator<[string, string]>;
}
declare function structuredClone<T>(value: T): T;
declare function atob(text: string): string;
declare function btoa(text: string): string;
/// Base64 and hex on bytes: the VM's own, beyond TypeScript's `ESNext` library.
interface Uint8ArrayBase64Options {
  alphabet?: "base64" | "base64url";
  omitPadding?: boolean;
  lastChunkHandling?: "loose" | "strict" | "stop-before-partial";
}
interface Uint8ArrayConstructor {
  fromBase64(input: string, options?: Uint8ArrayBase64Options): Uint8Array;
  fromHex(input: string): Uint8Array;
}
interface Uint8Array {
  toBase64(options?: Uint8ArrayBase64Options): string;
  toHex(): string;
}
/// What `js/http.ts` builds requests and responses from. Like the others above,
/// the VM provides it: `js/` uses it but never defines it.
type HeadersInit = Headers | [string, string][] | Record<string, string>;
declare class Headers {
  constructor(init?: HeadersInit);
  get(name: string): string | null;
  set(name: string, value: string): void;
  has(name: string): boolean;
  append(name: string, value: string): void;
  delete(name: string): void;
  [Symbol.iterator](): IterableIterator<[string, string]>;
}

/// The cursor `__blade_sql` answers with: column names, rows of cells, how
/// many rows it wrote, whether the database changed, and how many statements ran.
interface SqlCursorData {
  c: string[];
  r: unknown[][];
  w: number;
  d: boolean;
  n: number;
}
/// Runs `query` with `params` in the running object's database, or answers its
/// size in bytes when `params` is null.
declare function __blade_sql(query: string, params: unknown[]): SqlCursorData;
declare function __blade_sql(query: "", params: null): number;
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
/// `count` bytes of OS randomness, as base64.
declare function __blade_random(count: number): string;
/// One log line for the cell process, of `level`.
declare function __blade_log(level: string, message: string): void;
/// Sends one frame on the cell's link: the payload, then the head as JSON.
declare function __blade_send(body: Uint8Array | string | null, head: string): void;
/// The VM's current async context: what `AsyncLocalStorage` runs install. `js/context.ts`
/// closes over these two; nothing else names them.
declare function __ps_async_ctx_get(): unknown;
declare function __ps_async_ctx_swap(next: unknown): unknown;
/// Runs the timer `id` after `delayMs`, or never when null.
declare function __blade_timer(id: number, delayMs: number | null): void;
/// Whether this VM holds something a snapshot cannot keep.
declare function __blade_hold(on: boolean): void;
/// The arithmetic of `crypto.subtle` in `pkg/crypto`: bytes as base64, a
/// boolean, or null when it cannot do that with these.
declare function __blade_crypto(
  data: Uint8Array,
  operation: string,
  ...params: unknown[]
): string | boolean | null;
/// Streaming `gzip`, `deflate` and `deflate-raw` in `pkg/compress`: `open` answers a slot
/// handle, `close` whether a closed decoder completed, `push` and `finish` a JSON
/// `{"d": base64 output, "m": more output waits}` answer, or `{e, m}` on refusal.
declare function __blade_compress(
  data: Uint8Array,
  operation: "open" | "push" | "finish" | "close",
  a?: string,
  b?: string,
): number | boolean | { d: string; m: boolean } | { e: string; m: string };

/// A line of the tables of `Intl`, js/intl/data.txt; whether there is such a table if `key` is empty.
/// With the table `=sort` the sort key of `text` for a collator, and with `=cut` where its characters, words or sentences end.
declare function __blade_intl(table: string, key: string, text?: string): unknown;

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

/// The timers of the runtime itself, for `node:timers`, which takes their place among the globals.
declare module "node:internal/timers" {
  export function setTimeout(run: (...args: unknown[]) => unknown, delay: number, ...args: unknown[]): number;
  export function setInterval(run: (...args: unknown[]) => unknown, delay: number, ...args: unknown[]): number;
  export function clearTimeout(id: number): void;
}
