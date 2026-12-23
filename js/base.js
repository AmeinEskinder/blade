// Console, randomness and timers: the globals that need the cell process.

const _show = (v) => {
  if (typeof v === "string") return v;
  if (v instanceof Error) return v.stack || String(v);
  try { return JSON.stringify(v) ?? String(v); } catch { return String(v); }
};
const _print = (level) => (...args) => { __blade_log(level, args.map(_show).join(" ")); };
const console = {
  log: _print("log"), info: _print("info"), debug: _print("debug"), warn: _print("warn"), error: _print("error"),
};

const _utf8 = (data) => typeof data === "string" ? new TextEncoder().encode(data) : data;
// The bytes of an ArrayBuffer or of a view of one. They are shared, not copied.
const _view = (data) => {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new TypeError("Expected an ArrayBuffer or a view of one");
};
const _join = (pieces) => {
  const all = new Uint8Array(pieces.reduce((length, piece) => length + piece.length, 0));
  let at = 0;
  for (const piece of pieces) { all.set(piece, at); at += piece.length; }
  return all;
};

// The VM's own generator is a clock-seeded xorshift; these bytes come from the OS.
const crypto = {
  getRandomValues(view) {
    const bytes = _view(view);
    if (bytes.length > 65536) throw new DOMException("getRandomValues fills at most 65536 bytes", "QuotaExceededError");
    if (bytes.length > 0) bytes.set(Uint8Array.fromBase64(__blade_random(bytes.length)));
    return view;
  },
  randomUUID() {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    const h = b.toHex();
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  },
};

const _timers = new Map();
let _lastTimer = 0;
const _startTimer = (run, delay, every, args) => {
  if (typeof run !== "function") throw new TypeError("A timer needs a function");
  const id = ++_lastTimer;
  // The range of setTimeout everywhere else; a longer delay fires at once there too.
  const ms = delay >= 0 && delay < 2 ** 31 ? Math.floor(delay) : 0;
  _timers.set(id, { run, args, every: every ? ms : null });
  __blade_timer(id, ms);
  return id;
};
const setTimeout = (run, delay, ...args) => _startTimer(run, delay ?? 0, false, args);
const setInterval = (run, delay, ...args) => _startTimer(run, delay ?? 0, true, args);
const clearTimeout = (id) => { if (_timers.delete(id)) __blade_timer(id, null); };
const clearInterval = clearTimeout;
const scheduler = { wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }) };

const _fireTimer = ({ id }) => {
  const timer = _timers.get(id);
  if (!timer) return;
  if (timer.every === null) _timers.delete(id);
  else __blade_timer(id, timer.every);
  timer.run(...timer.args);
};
