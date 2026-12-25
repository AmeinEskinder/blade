// Compatibility flags and date enabled for this app (`pkg/config` populates these via `_start`).
const _flags = new Set<string>();
let _compatDate = "";

// Console, randomness and timers: the globals that need the cell process.

const _show = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (v instanceof Error) return v.stack || String(v);
  try { return JSON.stringify(v) ?? String(v); } catch { return String(v); }
};
const _print = (level: string) => (...args: unknown[]): void => { __blade_log(level, args.map(_show).join(" ")); };
const _consoleCounts = new Map<string, number>();
const _consoleTimers = new Map<string, number>();
const _noop = (): void => {};
const console = {
  log: _print("log"),
  info: _print("info"),
  debug: _print("debug"),
  warn: _print("warn"),
  error: _print("error"),
  assert(condition?: unknown, ...args: unknown[]): void {
    if (!condition) _print("error")("Assertion failed:", ...args);
  },
  clear: _noop,
  count(label?: unknown): void {
    const k = label === undefined ? "default" : String(label);
    const n = (_consoleCounts.get(k) ?? 0) + 1;
    _consoleCounts.set(k, n);
    _print("log")(`${k}: ${n}`);
  },
  countReset(label?: unknown): void {
    const k = label === undefined ? "default" : String(label);
    _consoleCounts.delete(k);
  },
  dir: _print("log"),
  dirxml: _print("log"),
  group: _print("log"),
  groupCollapsed: _print("log"),
  groupEnd: _noop,
  table: _print("log"),
  time(label?: unknown): void {
    const k = label === undefined ? "default" : String(label);
    _consoleTimers.set(k, Date.now());
  },
  timeEnd(label?: unknown): void {
    const k = label === undefined ? "default" : String(label);
    const start = _consoleTimers.get(k);
    if (start !== undefined) {
      _consoleTimers.delete(k);
      _print("log")(`${k}: ${Date.now() - start}ms`);
    }
  },
  timeLog(label?: unknown, ...args: unknown[]): void {
    const k = label === undefined ? "default" : String(label);
    const start = _consoleTimers.get(k);
    if (start !== undefined) _print("log")(`${k}: ${Date.now() - start}ms`, ...args);
  },
  trace: _print("log"),
};
const reportError = (error: unknown): void => { console.error(error); };

const _utf8 = (data: string | Uint8Array): Uint8Array => typeof data === "string" ? new TextEncoder().encode(data) : data;
// The bytes of an ArrayBuffer or of a view of one. They are shared, not copied.
const _view = (data: ArrayBuffer | ArrayBufferView): Uint8Array => {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new TypeError("Expected an ArrayBuffer or a view of one");
};
const _join = (pieces: (Uint8Array | number[])[]): Uint8Array => {
  const all = new Uint8Array(pieces.reduce((length, piece) => length + piece.length, 0));
  let at = 0;
  for (const piece of pieces) { all.set(piece, at); at += piece.length; }
  return all;
};

// The VM's own generator is a clock-seeded xorshift; these bytes come from the OS.
type TimerFn = (...args: unknown[]) => void;
const crypto: {
  getRandomValues: <T extends ArrayBufferView>(view: T) => T;
  randomUUID: () => string;
  subtle?: SubtleCrypto;
  DigestStream?: typeof DigestStream;
} = {
  getRandomValues<T extends ArrayBufferView>(view: T): T {
    const bytes = _view(view);
    if (bytes.length > 65536) throw new DOMException("getRandomValues fills at most 65536 bytes", "QuotaExceededError");
    if (bytes.length > 0) bytes.set(Uint8Array.fromBase64(__blade_random(bytes.length)));
    return view;
  },
  randomUUID(): string {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    const h = b.toHex();
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  },
};

interface TimerEntry {
  run: TimerFn;
  args: unknown[];
  every: number | null;
}
const _timers = new Map<number, TimerEntry>();
let _lastTimer = 0;
const _startTimer = (run: unknown, delay: number, every: boolean, args: unknown[]): number => {
  if (typeof run !== "function") throw new TypeError("A timer needs a function");
  // The context of the call: the timer fires in a later event, whose own context is empty.
  const ctx = __ps_async_ctx_get();
  const atCall = run as TimerFn;
  run = (...atFire: unknown[]): unknown => {
    const prev = __ps_async_ctx_swap(ctx);
    try {
      return atCall(...atFire);
    } finally {
      __ps_async_ctx_swap(prev);
    }
  };
  const id = ++_lastTimer;
  // The range of setTimeout everywhere else; a longer delay fires at once there too.
  const ms = delay >= 0 && delay < 2 ** 31 ? Math.floor(delay) : 0;
  _timers.set(id, { run, args, every: every ? ms : null } as TimerEntry);
  __blade_timer(id, ms);
  return id;
};
const setTimeout = (run: TimerFn, delay?: number, ...args: unknown[]): number => _startTimer(run, delay ?? 0, false, args);
const setInterval = (run: TimerFn, delay?: number, ...args: unknown[]): number => _startTimer(run, delay ?? 0, true, args);
const clearTimeout = (id: number): void => { if (_timers.delete(id)) __blade_timer(id, null); };
const clearInterval = clearTimeout;
const scheduler = { wait: (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve as TimerFn, ms); }) };

const _fireTimer = ({ id }: FrameHead): void => {
  const timer = _timers.get(id as number);
  if (!timer) return;
  if (timer.every === null) _timers.delete(id as number);
  else __blade_timer(id as number, timer.every);
  timer.run(...timer.args);
};
