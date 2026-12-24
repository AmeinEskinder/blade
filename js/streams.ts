/// WHATWG-style streams. The queue links run one way only (the stream holds its reader and
/// its controllers; they reach back through closures), because the VM refuses cycles made by
/// property assignment. A stream starts pushing only when read: pull runs while the queue has
/// room or a read is waiting, so a body costs one enqueue and one read per piece.

/// A promise with its resolvers; `resolve` takes nothing to settle with undefined.
interface Deferred {
  promise: Promise<unknown>;
  resolve: (value?: unknown) => void;
  reject: (reason?: unknown) => void;
}
/// A queuing strategy: how many chunks to hold, and how big a chunk is.
interface QueuingStrategy {
  highWaterMark?: unknown;
  size?: unknown;
}
/// What `pipeTo` takes: what to leave open, and a signal aborting the pump.
interface PipeOptions {
  preventClose?: unknown;
  preventAbort?: unknown;
  preventCancel?: unknown;
  signal?: unknown;
}
/// The controller a readable stream hands its source: room left, and pushing, closing, erroring.
interface ReadableController {
  readonly desiredSize: number | null;
  enqueue: (chunk: unknown) => void;
  close: () => void;
  error: (reason: unknown) => void;
}
/// What `new ReadableStream` takes: how it starts, pulls, and cancels.
interface ReadableSource {
  type?: unknown;
  start?: (controller: ReadableController) => unknown;
  pull?: (controller: ReadableController) => unknown;
  cancel?: (reason: unknown) => unknown;
}
/// The state of a readable stream: its queue, its pulls, and its reader.
interface ReadableState {
  state: string;
  queue: ({ value: unknown; size: number } | undefined)[];
  head: number;
  total: number;
  closeReq: boolean;
  stored: unknown;
  reads: { res: (result: { value: unknown; done: boolean }) => void; rej: (reason: unknown) => void; ctx: unknown }[];
  reader: ReadableStreamDefaultReader | null;
  disturbed: boolean;
  pulling: boolean;
  pullScheduled: boolean;
  started: boolean;
  hwm: number;
  sizeFn: (chunk: unknown) => number;
  // The context of the latest public operation (or of construction): what a pull runs with
  // when no read of its own is waiting.
  pullCtx: unknown;
  srcPull: ((controller: ReadableController) => unknown) | null;
  srcCancel: ((reason: unknown) => unknown) | null;
  ctrl: ReadableController;
  drain: (() => void)[];
  waitPull: ((value?: unknown) => void) | null;
  internal: boolean;
}
/// A read's answer: its chunk, or nothing when done.
interface ReadResult {
  value: unknown;
  done: boolean;
}
/// What `values` answers: the stream's async iterator.
interface ReadableIterator {
  next: () => Promise<ReadResult>;
  return: (value?: unknown) => Promise<ReadResult>;
  [Symbol.asyncIterator]: () => ReadableIterator;
}

/// Runs `fn` with the stream operation's context installed, putting back the old one
/// afterwards. User callbacks (pull, transform, cancel, ...) run with the context of the
/// operation that triggered them, not of whatever internal step scheduled them.
const _streamIn = (ctx: unknown, fn: () => unknown): unknown => {
  const prev = __ps_async_ctx_swap(ctx);
  try {
    return fn();
  } finally {
    __ps_async_ctx_swap(prev);
  }
};

/// Runs `fn` after the current work. The global comes from web.js; the fallback keeps this
/// file usable wherever only promises exist.
const _later = (fn: () => void): void => {
  if (typeof queueMicrotask === "function") queueMicrotask(fn);
  else Promise.resolve().then(fn);
};

/// A deferred whose rejection never warns: every internal waiter is observed by its maker,
/// and the user still sees the same rejection through the same promise.
const _defer = (): Deferred => {
  const d = Promise.withResolvers<unknown>();
  d.promise.then(undefined, () => {});
  return d as unknown as Deferred;
};

/// Reads a queuing strategy: a high-water mark defaulting to one and a size defaulting to one.
const _qs = (strategy?: QueuingStrategy | null): { hwm: number; size: (chunk: unknown) => number } => {
  const o: QueuingStrategy = strategy ?? {};
  const hwm = o.highWaterMark === undefined ? 1 : Number(o.highWaterMark);
  if (!(hwm >= 0)) throw new RangeError("highWaterMark must be a non-negative number");
  const size = o.size === undefined ? (() => 1) : o.size;
  if (typeof size !== "function") throw new TypeError("size must be a function");
  return { hwm, size } as { hwm: number; size: (chunk: unknown) => number };
};

/// A chunk size that errors the stream when the strategy throws or answers badly.
const _rsSize = (s: ReadableState, chunk: unknown): number => {
  let size;
  try {
    size = s.sizeFn(chunk);
  } catch (e) {
    _rsError(s, e);
    throw e;
  }
  if (typeof size !== "number" || !(size >= 0)) {
    const e = new RangeError("Invalid chunk size");
    _rsError(s, e);
    throw e;
  }
  return size;
};

/// Pulls while the queue has room or a read is waiting, one pull at a time, off the stack.
const _rsMaybePull = (s: ReadableState): void => {
  if (s.pulling || s.pullScheduled || !s.started || s.state !== "readable" || s.closeReq) return;
  if (s.reads.length === 0 && !(s.total < s.hwm)) return;
  if (s.srcPull === null) return;
  s.pullScheduled = true;
  _later(() => {
    s.pullScheduled = false;
    if (s.pulling || !s.started || s.state !== "readable" || s.closeReq) return;
    if (s.reads.length === 0 && !(s.total < s.hwm)) return;
    if (s.srcPull === null) return;
    s.pulling = true;
    let out: unknown;
    // The oldest waiting read owns this pull when there is one; otherwise the latest
    // public operation (or construction) does.
    const forPull = s.reads.length > 0 ? s.reads[0].ctx : s.pullCtx;
    try {
      out = _streamIn(forPull, () => (s.srcPull as (controller: ReadableController) => unknown)(s.ctrl));
    } catch (e) {
      s.pulling = false;
      _rsError(s, e);
      return;
    }
    Promise.resolve(out).then(() => {
      s.pulling = false;
      _rsMaybePull(s);
    }, (e) => {
      s.pulling = false;
      _rsError(s, e);
    });
  });
};

/// Wakes the writers waiting on the readable side having room (TransformStream backpressure).
const _rsDrainWaiters = (s: ReadableState): void => {
  if (s.drain.length === 0) return;
  const waiters = s.drain;
  s.drain = [];
  for (const w of waiters) w();
};

const _rsFinalize = (s: ReadableState): void => {
  if (s.state !== "readable" || !s.closeReq) return;
  s.state = "closed";
  s.closeReq = false;
  for (const r of s.reads) r.res({ value: undefined, done: true });
  s.reads = [];
  _rsSettleReader(s, true);
  _rsDrainWaiters(s);
};

const _rsError = (s: ReadableState, e: unknown): void => {
  if (s.state !== "readable") return;
  s.state = "errored";
  s.stored = e;
  s.queue = [];
  s.head = 0;
  s.total = 0;
  s.closeReq = false;
  for (const r of s.reads) r.rej(e);
  s.reads = [];
  _rsSettleReader(s, false);
  _rsDrainWaiters(s);
};

const _rsEnqueue = (s: ReadableState, chunk: unknown): void => {
  if (s.state !== "readable") throw new TypeError("Cannot enqueue into a closed or errored stream");
  if (s.closeReq) throw new TypeError("Cannot enqueue after close");
  const size = _rsSize(s, chunk);
  if (s.reads.length > 0) {
    const r: { res: (result: { value: unknown; done: boolean }) => void; rej: (reason: unknown) => void } = s.reads.shift() as {
      res: (result: { value: unknown; done: boolean }) => void; rej: (reason: unknown) => void;
    };
    _rsDrainWaiters(s);
    _rsMaybePull(s);
    r.res({ value: chunk, done: false });
    return;
  }
  s.queue.push({ value: chunk, size });
  s.total += size;
  _rsMaybePull(s);
};

const _rsClose = (s: ReadableState): void => {
  if (s.state !== "readable") throw new TypeError("Cannot close a closed or errored stream");
  if (s.closeReq) throw new TypeError("Close already requested");
  s.closeReq = true;
  if (s.head >= s.queue.length) _rsFinalize(s);
};

const _rsRead = (s: ReadableState): Promise<ReadResult> => {
  s.disturbed = true;
  if (s.state === "errored") return Promise.reject(s.stored);
  if (s.head < s.queue.length) {
    const item = s.queue[s.head] as { value: unknown; size: number };
    s.queue[s.head] = undefined;
    s.head++;
    s.total -= item.size;
    // A long stream must not pin what it already handed out.
    if (s.head >= 64 && s.head * 2 >= s.queue.length) {
      s.queue = s.queue.slice(s.head);
      s.head = 0;
    }
    _rsDrainWaiters(s);
    if (s.closeReq && s.head >= s.queue.length) _rsFinalize(s);
    else _rsMaybePull(s);
    return Promise.resolve({ value: item.value, done: false });
  }
  if (s.state === "closed") return Promise.resolve({ value: undefined, done: true });
  const d = _defer();
  s.reads.push({ res: d.resolve, rej: d.reject, ctx: s.pullCtx });
  _rsMaybePull(s);
  return d.promise as Promise<ReadResult>;
  };

/// `String` throws for an object without a prototype.
const _asError = (reason: unknown): Error => {
  if (reason instanceof Error) return reason;
  try { return new Error(String(reason)); } catch { return new Error("[unconvertible reason]"); }
};

/// Cancels the stream: waiting reads finish done, the source is told, and the stream closes.
/// A failing cancel errors the stream instead.
const _rsCancel = (s: ReadableState, reason?: unknown): Promise<unknown> => {
  s.disturbed = true;
  if (s.state === "closed") return Promise.resolve(undefined);
  if (s.state === "errored") return Promise.reject(s.stored);
  if (s.internal) {
    const err = _asError(reason);
    for (const r of s.reads) r.rej(err);
  } else {
    for (const r of s.reads) r.res({ value: undefined, done: true });
  }
  s.reads = [];
  s.queue = [];
  s.head = 0;
  s.total = 0;
  s.closeReq = false;
  s.state = "closed";
  _rsSettleReader(s, true);
  _rsDrainWaiters(s);
  let out: unknown;
  try {
    out = s.srcCancel !== null ? _streamIn(s.pullCtx, () => (s.srcCancel as (reason: unknown) => unknown)(reason)) : undefined;
  } catch (e) {
    s.state = "errored";
    s.stored = e;
    _rsSettleReader(s, false);
    return Promise.reject(e);
  }
  return Promise.resolve(out).then(() => undefined, (e) => {
    s.state = "errored";
    s.stored = e;
    _rsSettleReader(s, false);
    throw e;
  });
};

/// A readable byte factory: bytes in, bytes out, backpressure between the two.
class ReadableStream {
  declare _rs: ReadableState;
  declare [Symbol.asyncIterator]: () => ReadableIterator;
  declare [Symbol.toStringTag]: string;
  constructor(source?: ReadableSource | null, strategy?: QueuingStrategy | null) {
    if (source === null || source === undefined) source = {};
    if (source.type !== undefined && source.type !== "bytes") {
      throw new TypeError('Invalid type: only "bytes" is accepted');
    }
    for (const k of ["start", "pull", "cancel"]) {
      if ((source as Record<string, unknown>)[k] !== undefined && typeof (source as Record<string, unknown>)[k] !== "function") {
        throw new TypeError("ReadableStream " + k + " must be a function");
      }
    }
    const { hwm, size } = _qs(strategy);
    const s: ReadableState = {
      state: "readable", queue: [], head: 0, total: 0, closeReq: false, stored: undefined,
      reads: [], reader: null, disturbed: false, pulling: false, pullScheduled: false,
      started: false, hwm, sizeFn: size, pullCtx: __ps_async_ctx_get(),
      srcPull: typeof source.pull === "function" ? source.pull : null,
      srcCancel: typeof source.cancel === "function" ? source.cancel : null,
      ctrl: null as unknown as ReadableController, drain: [], waitPull: null, internal: false,
    };
    // The controller reaches the state through a closure, so the state can hold the
    // controller (and the reader below) without making a property cycle.
    s.ctrl = {
      get desiredSize() { return s.state === "errored" ? null : s.state === "closed" ? 0 : s.hwm - s.total; },
      enqueue(chunk) { _rsEnqueue(s, chunk); },
      close() { _rsClose(s); },
      error(e) { _rsError(s, e); },
    };
    this._rs = s;
    if (typeof source.start === "function") {
      let out: unknown;
      try {
        out = source.start(s.ctrl);
      } catch (e) {
        _rsError(s, e);
        return;
      }
      Promise.resolve(out).then(() => {
        s.started = true;
        _rsMaybePull(s);
      }, (e) => _rsError(s, e));
    } else {
      s.started = true;
      _rsMaybePull(s);
    }
  }
  get locked(): boolean { return this._rs.reader !== null; }
  cancel(reason?: unknown): Promise<unknown> {
    if (this._rs.reader !== null) {
      return Promise.reject(new TypeError("This ReadableStream is currently locked to a reader."));
    }
    return _rsCancel(this._rs, reason);
  }
  getReader(options?: { mode?: unknown }): ReadableStreamDefaultReader {
    let mode: unknown;
    if (options !== undefined && options !== null) {
      if ((typeof options !== "object" && typeof options !== "function") || Array.isArray(options)) {
        throw new TypeError("Invalid reader options");
      }
      mode = options.mode;
    }
    if (mode !== undefined && mode !== "byob") throw new TypeError("Invalid reader mode");
    if (mode === "byob") throw new TypeError("BYOB readers are not supported: use getReader() with no arguments");
    return new ReadableStreamDefaultReader(this);
  }
  /// Two branches sharing one source: the first gets each chunk, the second a copy.
  /// The source is cancelled only once both branches are.
  tee(): ReadableStream[] {
    const s = this._rs;
    if (s.reader !== null) throw new TypeError("Cannot tee a locked stream");
    const src = this.getReader();
    let c1 = false;
    let c2 = false;
    let reading = false;
    let b1: ReadableStream;
    let b2: ReadableStream;
    // Resolves a branch's pull once it has something new; the pull stays open meanwhile.
    const wake = (b: ReadableStream): void => {
      const w = b._rs.waitPull;
      if (w !== null) {
        b._rs.waitPull = null;
        w();
      }
    };
    const pump = (): void => {
      if (reading || (c1 && c2)) return;
      const want1 = !c1 && b1._rs.state === "readable" && !b1._rs.closeReq && b1._rs.total < b1._rs.hwm;
      const want2 = !c2 && b2._rs.state === "readable" && !b2._rs.closeReq && b2._rs.total < b2._rs.hwm;
      if (!want1 && !want2) return;
      reading = true;
      src.read().then((r) => {
        reading = false;
        if (r.done) {
          if (!c1) {
            try {
              (b1._rs.ctrl as ReadableController).close();
            } catch (e) {
              // Already closing on its own; the drain below still ends its pull.
            }
            wake(b1);
          }
          if (!c2) {
            try {
              (b2._rs.ctrl as ReadableController).close();
            } catch (e) {
              // Already closing on its own; the drain below still ends its pull.
            }
            wake(b2);
          }
          return;
        }
        if (!c1) {
          (b1._rs.ctrl as ReadableController).enqueue(r.value);
          wake(b1);
        }
        if (!c2) {
          let copy: unknown;
          try {
            copy = structuredClone(r.value);
          } catch (e) {
            _rsError(b1._rs, e);
            _rsError(b2._rs, e);
            wake(b1);
            wake(b2);
            return;
          }
          (b2._rs.ctrl as ReadableController).enqueue(copy);
          wake(b2);
        }
        pump();
      }, (e) => {
        reading = false;
        if (!c1) _rsError(b1._rs, e);
        if (!c2) _rsError(b2._rs, e);
        wake(b1);
        wake(b2);
      });
    };
    const pull1 = (): Promise<unknown> => {
      pump();
      return new Promise((resolve) => {
        b1._rs.waitPull = resolve;
      });
    };
    const pull2 = (): Promise<unknown> => {
      pump();
      return new Promise((resolve) => {
        b2._rs.waitPull = resolve;
      });
    };
    const cancel1 = (reason: unknown): unknown => {
      c1 = true;
      wake(b1);
      if (c2) return src.cancel(reason);
      pump();
      return undefined;
    };
    const cancel2 = (reason: unknown): unknown => {
      c2 = true;
      wake(b2);
      if (c1) return src.cancel(reason);
      pump();
      return undefined;
    };
    b1 = new ReadableStream({ pull: pull1, cancel: cancel1 });
    b2 = new ReadableStream({ pull: pull2, cancel: cancel2 });
    b1._rs.waitPull = null;
    b2._rs.waitPull = null;
    return [b1, b2];
  }
  /// Moves every chunk into `dest`, carrying errors across unless told not to.
  /// An abort signal cancels the source and aborts the destination, then rejects.
  pipeTo(dest: WritableStream, options?: PipeOptions): Promise<void> {
    const s = this._rs;
    if (!dest || dest._ws === undefined || dest._ws === null) throw new TypeError("pipeTo requires a WritableStream");
    const d = dest._ws;
    const o: PipeOptions = options ?? {};
    let preventClose = false;
    let preventAbort = false;
    let preventCancel = false;
    let signal: AbortSignal | null = null;
    if (o !== null && (typeof o === "object" || typeof o === "function")) {
      preventClose = Boolean(o.preventClose);
      preventAbort = Boolean(o.preventAbort);
      preventCancel = Boolean(o.preventCancel);
      if (o.signal !== undefined && o.signal !== null) {
        if (!(o.signal instanceof AbortSignal)) throw new TypeError("signal must be an AbortSignal");
        signal = o.signal as AbortSignal;
      }
    }
    if (signal !== null && signal.aborted) return Promise.reject(signal.reason);
    if (s.reader !== null) return Promise.reject(new TypeError("This ReadableStream is currently locked to a reader."));
    if (d.writer !== null) return Promise.reject(new TypeError("This WritableStream is currently locked to a writer"));
    const reader = this.getReader();
    const writer = dest.getWriter();
    let over = false;
    const release = () => {
      try {
        reader.releaseLock();
      } catch (e) {
        // A finished pump holds no pending reads, so this never throws.
      }
      try {
        writer.releaseLock();
      } catch (e) {
        // Releasing a writer never throws.
      }
    };
    const backward = _compatDate >= "2026-11-17";
    if (d.state === "closed") {
      const reason = new TypeError("This destination writable stream is closed.");
      return new Promise<void>((resolve, reject) => {
        if (preventCancel) {
          release();
          reject(reason);
        } else {
          reader.cancel(reason).then(() => { release(); reject(reason); }, (e) => { release(); reject(e); });
        }
      });
    }
    if (d.closeReq && s.head >= s.queue.length) {
      const reason = new TypeError("This destination writable stream is closed.");
      return new Promise<void>((resolve, reject) => {
        const finish = (ok: boolean, err?: unknown) => {
          if (over) return;
          over = true;
          release();
          if (ok) resolve(undefined);
          else reject(err);
        };
        if (preventCancel) {
          finish(!backward, reason);
        } else {
          reader.cancel(reason).then(() => finish(!backward, reason), (e) => finish(false, e));
        }
      });
    }
    return new Promise<void>((resolve, reject) => {
      const fail = (e: unknown): void => {
        if (over) return;
        over = true;
        if (signal !== null) signal.removeEventListener("abort", onSignal);
        if (s.reads.length > 0) {
          for (const r of s.reads) r.res({ value: undefined, done: true });
          s.reads = [];
        }
        release();
        reject(e);
      };
      const pass = () => {
        if (over) return;
        over = true;
        if (signal !== null) signal.removeEventListener("abort", onSignal);
        if (s.reads.length > 0) {
          for (const r of s.reads) r.res({ value: undefined, done: true });
          s.reads = [];
        }
        release();
        resolve(undefined);
      };
      const onSignal = () => {
        if (over) return;
        const reason = (signal as AbortSignal).reason;
        const ps = [];
        if (!preventCancel) ps.push(reader.cancel(reason));
        if (!preventAbort) ps.push(writer.abort(reason));
        Promise.all(ps).then(() => fail(reason), () => fail(reason));
      };
      const step = () => {
        if (over || shuttingDown) return;
        reader.read().then((r) => {
          if (over || shuttingDown) return;
          if (r.done) {
            if (preventClose) {
              pass();
              return;
            }
            writer.close().then(pass, fail);
            return;
          }
          writer.write(r.value).then(step, (e) => {
            if (over || shuttingDown) return;
            shuttingDown = true;
            if (!preventCancel) reader.cancel(e).then(() => fail(e), (ce) => fail(ce));
            else fail(e);
          });
        }, (e) => {
          if (over || shuttingDown) return;
          shuttingDown = true;
          if (!preventAbort) writer.abort(e).then(undefined, () => {});
          fail(e);
        });
      };
      let shuttingDown = false;
      writer.closed.then(undefined, (e) => {
        if (over || shuttingDown) return;
        shuttingDown = true;
        const done = () => (backward ? fail(e) : pass());
        if (!preventCancel) reader.cancel(e).then(done, (ce) => fail(ce));
        else done();
      });
      if (signal !== null) signal.addEventListener("abort", onSignal, { once: true });
      step();
    });
  }
  /// Pipes through `transform` and answers with its readable side.
  pipeThrough(transform: { readable?: unknown; writable?: unknown }, options?: PipeOptions): ReadableStream {
    if (transform === null || transform === undefined || (typeof transform !== "object" && typeof transform !== "function")) {
      throw new TypeError("pipeThrough requires a readable/writable pair");
    }
    const { readable, writable } = transform;
    if (!(readable instanceof ReadableStream) || !(writable instanceof WritableStream)) {
      throw new TypeError("pipeThrough requires a readable/writable pair");
    }
    if (this.locked) throw new TypeError("This ReadableStream is currently locked to a reader.");
    if (writable.locked) throw new TypeError("This WritableStream is currently locked to a writer.");
    this.pipeTo(writable, options).then(undefined, () => {});
    return readable;
  }
  /// An async iterator over the stream; stopping early cancels it unless told not to.
  values(options?: { preventCancel?: unknown }): ReadableIterator {
    let preventCancel = false;
    if (options !== undefined && options !== null) {
      if (typeof options !== "object" && typeof options !== "function") throw new TypeError("Invalid iterator options");
      preventCancel = Boolean(options.preventCancel);
    }
    const reader = this.getReader();
    let over = false;
    const it: {
      next: () => Promise<ReadResult>;
      return: (value?: unknown) => Promise<ReadResult>;
      [Symbol.asyncIterator]?: () => unknown;
    } = {
      next() {
        if (over) return Promise.resolve({ value: undefined, done: true });
        return reader.read().then((r) => {
          if (r.done) {
            over = true;
            reader.releaseLock();
          }
          return r;
        });
      },
      return(v?: unknown) {
        if (over) return Promise.resolve({ value: v, done: true });
        over = true;
        const p = preventCancel ? Promise.resolve(undefined) : reader.cancel();
        return p.then(() => {
          reader.releaseLock();
          return { value: v, done: true };
        }, (e) => {
          try {
            reader.releaseLock();
          } catch (x) {
            // The stream errored; releasing still detaches.
          }
          throw e;
        });
      },
    };
    it[Symbol.asyncIterator] = () => it;
    return it as unknown as ReadableIterator;
  }
  /// A stream pulling from an (a)sync iterable; cancelling returns its iterator.
  static from(iter: unknown): ReadableStream {
    if (iter === null || iter === undefined) throw new TypeError("ReadableStream.from requires an iterable");
    let getIt: (() => unknown) | null = null;
    if (typeof (iter as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === "function") getIt = (iter as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] as () => unknown;
    else if (typeof (iter as { [Symbol.iterator]?: unknown })[Symbol.iterator] === "function") getIt = (iter as { [Symbol.iterator]?: unknown })[Symbol.iterator] as () => unknown;
    if (getIt === null) throw new TypeError("ReadableStream.from requires an iterable");
    const it = getIt.call(iter);
    if (it === null || (typeof it !== "object" && typeof it !== "function")) {
      throw new TypeError("ReadableStream.from requires an iterable");
    }
    if (typeof (it as { next?: unknown }).next !== "function") throw new TypeError("ReadableStream.from requires an iterable");
    return new ReadableStream({
      pull(c) {
        let out: unknown;
        try {
          out = (it as { next: () => unknown }).next();
        } catch (e) {
          c.error(e);
          return;
        }
        return Promise.resolve(out).then((r) => {
          if (r === null || (typeof r !== "object" && typeof r !== "function")) {
            c.error(new TypeError("Invalid iterator result"));
            return;
          }
          if ((r as { done?: unknown }).done) c.close();
          else c.enqueue((r as { value?: unknown }).value);
        }, (e) => c.error(e));
      },
      cancel(reason) {
          if (typeof (it as { return?: unknown }).return === "function") return (it as { return: (reason: unknown) => unknown }).return.call(it, reason);
          return undefined;
      },
    });
  }
}
ReadableStream.prototype[Symbol.asyncIterator] = function () { return (this as ReadableStream).values(); };
_setTag(ReadableStream.prototype, "ReadableStream");

/// The states readers belong to. A WeakMap holds the back edge because the VM refuses the
/// same link as a property cycle; the stream settles a reader through this table.
const _readerStates = new WeakMap<object, ReaderState>();

interface ReaderState {
  s: ReadableState | null;
  closed: Promise<unknown>;
  closedRes: (value?: unknown) => void;
  closedRej: (reason?: unknown) => void;
}
/// Settles a stream's reader, if it still has one attached.
const _rsSettleReader = (s: ReadableState, ok: boolean): void => {
  if (s.reader === null) return;
  const r = _readerStates.get(s.reader);
  if (r === undefined) return;
  if (ok) r.closedRes();
  else r.closedRej(s.stored);
};

/// Reads a stream: the stream holds the reader, the reader reaches back through the table.
class ReadableStreamDefaultReader {
  declare [Symbol.toStringTag]: string;
  constructor(stream: { _rs?: ReadableState | null } | null | undefined) {
    if (!stream || stream._rs === undefined || stream._rs === null) {
      throw new TypeError("ReadableStreamDefaultReader requires a ReadableStream");
    }
    const s = stream._rs;
    if (s.reader !== null) throw new TypeError("This ReadableStream is currently locked to a reader.");
    const d = _defer();
    _readerStates.set(this, { s, closed: d.promise, closedRes: d.resolve, closedRej: d.reject });
    s.reader = this;
    if (s.state === "closed") d.resolve();
    else if (s.state === "errored") d.reject(s.stored);
  }
  get closed(): Promise<unknown> {
    const r = _readerStates.get(this);
    if (r === undefined || r.s === null) return Promise.reject(new TypeError("This ReadableStream reader has been released."));
    return r.closed;
  }
  read(): Promise<ReadResult> {
    const r = _readerStates.get(this);
    if (r === undefined || r.s === null) return Promise.reject(new TypeError("This ReadableStream reader has been released."));
    r.s.pullCtx = __ps_async_ctx_get();
    return _rsRead(r.s);
  }
  cancel(reason?: unknown): Promise<unknown> {
    const r = _readerStates.get(this);
    if (r === undefined || r.s === null) return Promise.reject(new TypeError("This ReadableStream reader has been released."));
    r.s.pullCtx = __ps_async_ctx_get();
    return _rsCancel(r.s, reason);
  }
  releaseLock(): void {
    const r = _readerStates.get(this);
    if (r === undefined || r.s === null) return;
    if (r.s.reads.length > 0) throw new TypeError("Cannot release a reader with pending reads");
    r.s.reader = null;
    r.s = null;
  }
}
_setTag(ReadableStreamDefaultReader.prototype, "ReadableStreamDefaultReader");
/// The controller a writable stream hands its sink: erroring the stream.
interface WritableController {
  error: (reason: unknown) => void;
}
/// What `new WritableStream` takes: how it starts, writes, closes, and aborts.
interface WritableSink {
  type?: unknown;
  start?: (controller: WritableController) => unknown;
  write?: (chunk: unknown, controller: WritableController) => unknown;
  close?: (controller: WritableController) => unknown;
  abort?: (reason: unknown) => unknown;
}
/// The state of a writable stream: its queue, its writer, and its close.
interface WritableState {
  state: string;
  queue: { chunk: unknown; size: number; res: (value?: unknown) => void; rej: (reason?: unknown) => void; ctx: unknown }[];
  total: number;
  writer: WritableStreamDefaultWriter | null;
  writing: boolean;
  started: boolean;
  stored: unknown;
  // The context `close()` ran in: what the sink's close runs with.
  closeCtx: unknown;
  closeReq: boolean;
  closeWait: { res: (value?: unknown) => void; rej: (reason?: unknown) => void } | null;
  aborting: boolean;
  hasAbortErr: boolean;
  abortErr: unknown;
  hwm: number;
  sizeFn: (chunk: unknown) => number;
  sinkWrite: ((chunk: unknown, controller: WritableController) => unknown) | null;
  sinkClose: ((controller: WritableController) => unknown) | null;
  sinkAbort: ((reason: unknown) => unknown) | null;
  ctrl: WritableController;
  closedD: Deferred;
  readyD: Deferred;
  readyPending: boolean;
  inflight: { chunk: unknown; size: number; res: (value?: unknown) => void; rej: (reason?: unknown) => void; ctx: unknown } | null;
  internal: boolean;
  validate: ((chunk: unknown) => unknown) | null;
  customAbort: ((reason: unknown) => Promise<unknown>) | null;
}
/// A chunk size that errors the stream when the strategy throws or answers badly.
const _wsSize = (s: WritableState, chunk: unknown): number => {
  let size: number;
  try {
    size = s.sizeFn(chunk);
  } catch (e) {
    _wsError(s, e);
    throw e;
  }
  if (typeof size !== "number" || !(size >= 0)) {
    const e = new RangeError("Invalid chunk size");
    _wsError(s, e);
    throw e;
  }
  return size;
};

const _finishErroring = (s: WritableState): void => {
  const e = s.stored;
  s.state = "errored";
  for (const q of s.queue) q.rej(e);
  s.queue = [];
  s.total = 0;
  if (s.closeWait !== null) {
    s.closeWait.rej(e);
    s.closeWait = null;
  }
  s.closedD.reject(e);
};

const _wsFinishOrError = (s: WritableState, e: unknown): void => {
  if (s.state === "erroring") _finishErroring(s);
  else _wsError(s, e);
};

const _wsError = (s: WritableState, e: unknown): void => {
  if (s.state === "errored" || s.state === "closed" || s.state === "erroring") return;
  s.stored = e;
  if (s.writing) {
    s.state = "erroring";
    s.readyD.reject(e);
    return;
  }
  s.state = "errored";
  for (const q of s.queue) q.rej(e);
  s.queue = [];
  s.total = 0;
  if (s.inflight !== null) {
    s.inflight.rej(e);
    s.inflight = null;
  }
  if (s.closeWait !== null) {
    s.closeWait.rej(e);
    s.closeWait = null;
  }
  s.closedD.reject(e);
  s.readyD.reject(e);
};

/// Resolves the current ready promise once the queue drains below the mark.
const _wsReadyUpdate = (s: WritableState): void => {
  if (s.state !== "writable") return;
  if (s.hwm - s.total <= 0) {
    if (!s.readyPending) {
      s.readyD = _defer();
      s.readyPending = true;
    }
  } else if (s.readyPending && !s.closeReq) {
    s.readyD.resolve();
    s.readyPending = false;
  }
};

/// Runs queued writes one at a time, then the queued close.
const _wsPump = (s: WritableState): void => {
  if (s.writing || !s.started || s.state !== "writable") return;
  const item = s.queue.shift();
  if (item === undefined) {
    if (s.closeReq) {
    s.writing = true;
    let out: unknown;
    try {
      out = s.sinkClose !== null ? _streamIn(s.closeCtx, () => (s.sinkClose as (controller: WritableController) => unknown)(s.ctrl)) : undefined;
      } catch (e) {
        s.writing = false;
        _wsFinishOrError(s, e);
        return;
      }
      Promise.resolve(out).then(() => {
        s.writing = false;
        if (s.state === "erroring") {
          _finishErroring(s);
          return;
        }
        if (s.state !== "writable") return;
        s.state = "closed";
        s.closedD.resolve();
        if (s.readyPending) {
          s.readyD.resolve();
          s.readyPending = false;
        }
        if (s.closeWait !== null) {
          s.closeWait.res();
          s.closeWait = null;
        }
      }, (e) => {
        s.writing = false;
        if (s.state === "erroring") _finishErroring(s);
        else _wsError(s, e);
      });
    }
    return;
  }
  s.writing = true;
  s.inflight = item;
  let out: unknown;
  try {
    out = s.sinkWrite !== null ? _streamIn(item.ctx, () => (s.sinkWrite as (chunk: unknown, controller: WritableController) => unknown)(item.chunk, s.ctrl)) : undefined;
  } catch (e) {
    s.writing = false;
    s.inflight = null;
    s.total -= item.size;
    item.rej(e);
    _wsFinishOrError(s, e);
    return;
  }
  Promise.resolve(out).then(() => {
    s.writing = false;
    s.inflight = null;
    if (s.state !== "writable") {
      if (s.aborting) {
        s.total -= item.size;
        item.rej(s.stored);
        _finishErroring(s);
      } else if (s.state === "erroring") {
        s.total -= item.size;
        item.res();
        _finishErroring(s);
      } else if (s.internal && s.stored === null) {
        item.res();
      } else {
        // Aborted while the write was in flight; its promise follows the stream.
        item.rej(s.stored);
      }
      return;
    }
    s.total -= item.size;
    item.res();
    _wsReadyUpdate(s);
    _wsPump(s);
  }, (e) => {
    s.writing = false;
    s.inflight = null;
    s.total -= item.size;
    item.rej(e);
    if (s.state === "erroring") _finishErroring(s);
    else _wsError(s, e);
  });
};

const _wsWrite = (s: WritableState, chunk: unknown, ctx: unknown): Promise<unknown> => {
  if (s.state !== "writable") {
    if (s.state === "closed") {
      if (s.internal && s.stored === null && !s.closeReq && s.validate !== null) {
        try { s.validate(chunk); } catch (e) { return Promise.reject(e); }
      }
      return Promise.reject(new TypeError("This WritableStream has been closed."));
    }
    return Promise.reject(s.stored);
  }
  if (s.closeReq) {
    return Promise.reject(new TypeError(s.internal ? "This WritableStream has been closed." : "This ReadableStream is closed."));
  }
  if (s.validate !== null) {
    try {
      chunk = s.validate(chunk);
    } catch (e) {
      return Promise.reject(e);
    }
  }
  let size;
  try {
    size = _wsSize(s, chunk);
  } catch (e) {
    return Promise.reject(e);
  }
  const d = _defer();
  s.queue.push({ chunk, size, res: d.resolve, rej: d.reject, ctx });
  s.total += size;
  _wsReadyUpdate(s);
  _wsPump(s);
  return d.promise;
};

const _wsClose = (s: WritableState, ctx: unknown): Promise<unknown> => {
  if (s.state === "errored" || s.state === "erroring") return Promise.reject(s.stored);
  if (s.state === "closed") return Promise.reject(new TypeError("This WritableStream has been closed."));
  if (s.closeReq) {
    return Promise.reject(new TypeError(s.internal ? "This WritableStream has been closed." : "Cannot close a writer that is already being closed"));
  }
  s.closeReq = true;
  s.closeCtx = ctx;
  const d = _defer();
  s.closeWait = { res: d.resolve, rej: d.reject };
  _wsPump(s);
  return d.promise;
};

const _wsAbort = (s: WritableState, reason: unknown, ctx: unknown): Promise<unknown> => {
  if (s.customAbort !== null) return s.customAbort(reason);
  if (s.hasAbortErr) return Promise.reject(s.abortErr);
  if (s.state === "closed" || s.state === "errored") return Promise.resolve(undefined);
  if (s.state === "erroring") return Promise.reject(s.stored);
  s.aborting = true;
  for (const q of s.queue) q.rej(reason);
  s.queue = [];
  s.total = 0;
  if (s.inflight !== null) {
    s.inflight.rej(reason);
    s.inflight = null;
  }
  s.closeReq = false;
  if (s.closeWait !== null) {
    s.closeWait.rej(reason);
    s.closeWait = null;
  }
  let out: unknown;
  try {
    out = s.sinkAbort !== null ? _streamIn(ctx, () => (s.sinkAbort as (reason: unknown) => unknown)(reason)) : undefined;
  } catch (e) {
    s.hasAbortErr = true;
    s.abortErr = e;
    s.state = "errored";
    s.stored = reason;
    const closedD = s.closedD;
    const readyD = s.readyD;
    _later(() => { closedD.reject(reason); readyD.reject(reason); });
    return Promise.reject(e);
  }
  return Promise.resolve(out).then(() => {
    _wsError(s, reason);
    if (s.state === "erroring") _later(() => { if (s.state === "erroring") _finishErroring(s); });
    return undefined;
  }, (e) => {
    s.hasAbortErr = true;
    s.abortErr = e;
    _wsError(s, reason);
    if (s.state === "erroring") _later(() => { if (s.state === "erroring") _finishErroring(s); });
    throw e;
  });
};

/// The writers a stream hands out. The stream holds the writer; the writer reaches back
/// through the table, the same one-way link the readers use.
interface WriterState {
  s: WritableState | null;
  releasedClosed: Promise<unknown> | null;
  pendingClosed: Deferred[];
}
const _writerStates = new WeakMap<object, WriterState>();

/// A sink for chunks: writes queue in order, close resolves once they are all through.
class WritableStream {
  declare _ws: WritableState;
  declare [Symbol.toStringTag]: string;
  constructor(sink?: WritableSink | null, strategy?: QueuingStrategy | null) {
    if (sink === null || sink === undefined) sink = {};
    for (const k of ["start", "write", "close", "abort"]) {
      if ((sink as Record<string, unknown>)[k] !== undefined && typeof (sink as Record<string, unknown>)[k] !== "function") {
        throw new TypeError("WritableStream " + k + " must be a function");
      }
    }
    if (sink.type !== undefined) throw new TypeError("Invalid sink type");
    const { hwm, size } = _qs(strategy);
    const s: WritableState = {
      state: "writable", queue: [], total: 0, writer: null, writing: false, started: false,
      stored: undefined, closeCtx: undefined, closeReq: false, closeWait: null, aborting: false, hasAbortErr: false, abortErr: undefined, hwm, sizeFn: size,
      sinkWrite: typeof sink.write === "function" ? sink.write : null,
      sinkClose: typeof sink.close === "function" ? sink.close : null,
      sinkAbort: typeof sink.abort === "function" ? sink.abort : null,
      ctrl: null as unknown as WritableController, closedD: null as unknown as Deferred, readyD: null as unknown as Deferred, readyPending: false, inflight: null,
      internal: false, validate: null, customAbort: null,
    };
    // Only functions cross into the state, so holding them never makes a property cycle.
    s.ctrl = { error: (e) => _wsError(s, e) };
    s.closedD = _defer();
    s.readyD = _defer();
    s.readyD.resolve();
    this._ws = s;
    _wsReadyUpdate(s);
    if (typeof sink.start === "function") {
      let out;
      try {
        out = sink.start(s.ctrl);
      } catch (e) {
        s.started = true;
        _wsError(s, e);
        return;
      }
      Promise.resolve(out).then(() => {
        s.started = true;
        _wsPump(s);
      }, (e) => _wsError(s, e));
    } else {
      s.started = true;
    }
  }
  get locked(): boolean { return this._ws.writer !== null; }
  abort(reason?: unknown): Promise<unknown> {
    const s = this._ws;
    if (s.writer !== null) return s.writer.abort(reason);
    return _wsAbort(s, reason, __ps_async_ctx_get());
  }
  close(): Promise<unknown> {
    const s = this._ws;
    if (s.writer !== null) return s.writer.close();
    return _wsClose(s, __ps_async_ctx_get());
  }
  getWriter(): WritableStreamDefaultWriter {
    const s = this._ws;
    if (s.writer !== null) {
      throw new TypeError("This WritableStream is currently locked to a writer.");
    }
    return new WritableStreamDefaultWriter(this);
  }
}
_setTag(WritableStream.prototype, "WritableStream");

class WritableStreamDefaultWriter {
  declare [Symbol.toStringTag]: string;
  constructor(stream: { _ws?: WritableState | null } | null | undefined) {
    if (!stream || stream._ws === undefined || stream._ws === null) {
      throw new TypeError("WritableStreamDefaultWriter requires a WritableStream");
    }
    const s = stream._ws;
    if (s.writer !== null) {
      throw new TypeError("This WritableStream is currently locked to a writer.");
    }
    _writerStates.set(this, { s, releasedClosed: null, pendingClosed: [] });
    s.writer = this;
  }
  get desiredSize(): number | null {
    const w = _writerStates.get(this);
    if (w === undefined || w.s === null) throw new TypeError("This WritableStream writer has been released.");
    const s = w.s;
    if (s.state === "errored") return null;
    if (s.state === "closed") return 0;
    return s.hwm - s.total;
  }
  get ready(): Promise<unknown> {
    const w = _writerStates.get(this);
    if (w === undefined || w.s === null) return Promise.reject(new TypeError("This WritableStream writer has been released."));
    return w.s.readyD.promise;
  }
  get closed(): Promise<unknown> {
    const w = _writerStates.get(this);
    if (w === undefined) return Promise.reject(new TypeError("This WritableStream writer has been released."));
    if (w.s === null) return w.releasedClosed ?? Promise.reject(new TypeError("This WritableStream writer has been released."));
    if (w.s.state === "closed" || w.s.state === "errored") return w.s.closedD.promise;
    const d = _defer();
    w.pendingClosed.push(d);
    const s = w.s;
    s.closedD.promise.then((v) => {
      if (w.s === s) d.resolve(v);
    }, (e) => {
      if (w.s === s) d.reject(e);
    });
    return d.promise;
  }
  write(chunk: unknown): Promise<unknown> {
    const w = _writerStates.get(this);
    if (w === undefined || w.s === null) return Promise.reject(new TypeError("This WritableStream writer has been released."));
    return _wsWrite(w.s, chunk, __ps_async_ctx_get());
  }
  close(): Promise<unknown> {
    const w = _writerStates.get(this);
    if (w === undefined || w.s === null) return Promise.reject(new TypeError("This WritableStream writer has been released."));
    return _wsClose(w.s, __ps_async_ctx_get());
  }
  abort(reason?: unknown): Promise<unknown> {
    const w = _writerStates.get(this);
    if (w === undefined || w.s === null) return Promise.reject(new TypeError("This WritableStream writer has been released."));
    return _wsAbort(w.s, reason, __ps_async_ctx_get());
  }
  releaseLock(): void {
    const w = _writerStates.get(this);
    if (w === undefined || w.s === null) return;
    if (w.s.internal && w.s.state === "closed") return;
    const s = w.s;
    if (s.state === "closed" || s.state === "errored") {
      w.releasedClosed = s.closedD.promise;
    } else {
      const err = new TypeError("This WritableStream writer has been released.");
      if (s.readyPending) {
        s.readyD.reject(err);
        s.readyD = _defer();
      }
      for (const d of w.pendingClosed) d.reject(err);
      w.pendingClosed = [];
      w.releasedClosed = Promise.reject(err);
      w.releasedClosed.then(undefined, () => {});
    }
    s.writer = null;
    w.s = null;
  }
}
_setTag(WritableStreamDefaultWriter.prototype, "WritableStreamDefaultWriter");

// For the constructors of subclasses that make their two streams themselves.
const _BARE = {};

/// What `new TransformStream` takes: how it starts, transforms, and flushes.
interface Transformer {
  start?: (controller: TransformController) => unknown;
  transform?: (chunk: unknown, controller: TransformController) => unknown;
  flush?: (controller: TransformController) => unknown;
}
/// The controller a transformer gets: the readable side's, plus ending it.
interface TransformController {
  readonly desiredSize: number | null;
  enqueue: (chunk: unknown) => void;
  error: (reason: unknown) => void;
  terminate: () => void;
}
/// A readable/writable pair joined by a transformer. Writes wait while the readable side
/// is full, so backpressure crosses the pair; every error reaches both sides.
class TransformStream {
  declare readable: ReadableStream;
  declare writable: WritableStream;
  declare [Symbol.toStringTag]: string;
  constructor(transformer?: Transformer | null, writableStrategy?: QueuingStrategy | null, readableStrategy?: QueuingStrategy | null) {
    if (transformer === _BARE) return;
    if (transformer === null || transformer === undefined) transformer = {};
    for (const k of ["start", "transform", "flush"]) {
      if ((transformer as Record<string, unknown>)[k] !== undefined && typeof (transformer as Record<string, unknown>)[k] !== "function") {
        throw new TypeError("TransformStream " + k + " must be a function");
      }
    }
    const wq = _qs(writableStrategy);
    const rq = _qs(readableStrategy);
    let rCtrl: ReadableController | null = null;
    let wCtrl: WritableController | null = null;
    let rs: ReadableState | null = null;
    const terr = (e: unknown): void => {
      if (wCtrl !== null) wCtrl.error(e);
      if (rCtrl !== null) rCtrl.error(e);
    };
    const tCtrl: TransformController = {
      get desiredSize() { return (rCtrl as ReadableController).desiredSize; },
      enqueue(chunk) { (rCtrl as ReadableController).enqueue(chunk); },
      error(e) { terr(e); },
      terminate() {
        if ((rs as ReadableState).state === "readable" && !(rs as ReadableState).closeReq) (rCtrl as ReadableController).close();
      },
    };
    // Writers wait here while the readable side is full; reads, errors and closes wake them.
    const drainReadable = (): Promise<unknown> | undefined => {
      if ((rs as ReadableState).state !== "readable" || ((rs as ReadableState).ctrl as ReadableController).desiredSize as number > 0) return undefined;
      return new Promise<void>((resolve) => {
        const check = (): void => {
          if ((rs as ReadableState).state !== "readable" || ((rs as ReadableState).ctrl as ReadableController).desiredSize as number > 0) resolve();
          else (rs as ReadableState).drain.push(check);
        };
        check();
      });
    };
    this.readable = new ReadableStream({
      start(c: ReadableController) { rCtrl = c; },
      cancel(reason: unknown) { terr(reason); },
    }, rq);
    rs = this.readable._rs;
    this.writable = new WritableStream({
      start(c: WritableController) {
        wCtrl = c;
        if (transformer.start !== undefined) {
          try {
            return transformer.start(tCtrl);
          } catch (e) {
            terr(e);
            throw e;
          }
        }
        return undefined;
      },
      write(chunk: unknown) {
        let out: unknown;
        if (transformer.transform !== undefined) {
          try {
            out = transformer.transform(chunk, tCtrl);
          } catch (e) {
            terr(e);
            throw e;
          }
        } else {
          try {
            tCtrl.enqueue(chunk);
          } catch (e) {
            terr(e);
            throw e;
          }
        }
        return Promise.resolve(out).then(drainReadable, (e) => {
          terr(e);
          throw e;
        });
      },
      close() {
        let out: unknown;
        if (transformer.flush !== undefined) {
          try {
            out = transformer.flush(tCtrl);
          } catch (e) {
            terr(e);
            throw e;
          }
        }
        return Promise.resolve(out).then(() => {
          if ((rs as ReadableState).state === "readable" && !(rs as ReadableState).closeReq) (rCtrl as ReadableController).close();
        }, (e) => {
          terr(e);
          throw e;
        });
      },
      abort(reason: unknown) { terr(reason); },
    }, wq);
  }
}
_setTag(TransformStream.prototype, "TransformStream");

/// What a queuing strategy's constructor takes: its high-water mark.
interface QueuingStrategyInit {
  highWaterMark: number;
}
/// Counts chunks instead of weighing them.
class CountQueuingStrategy {
  declare highWaterMark: number;
  constructor(init?: QueuingStrategyInit | null) {
    if (init === undefined || init === null) throw new TypeError("highWaterMark is required");
    if (init.highWaterMark === undefined) throw new TypeError("highWaterMark is required");
    const hwm = Number(init.highWaterMark);
    if (!(hwm >= 0)) throw new RangeError("highWaterMark must be a non-negative number");
    this.highWaterMark = hwm;
  }
  size(): number { return 1; }
}

/// Weighs chunks by their byte length.
class ByteLengthQueuingStrategy {
  declare highWaterMark: number;
  constructor(init?: QueuingStrategyInit | null) {
    if (init === undefined || init === null) throw new TypeError("highWaterMark is required");
    if (init.highWaterMark === undefined) throw new TypeError("highWaterMark is required");
    const hwm = Number(init.highWaterMark);
    if (!(hwm >= 0)) throw new RangeError("highWaterMark must be a non-negative number");
    this.highWaterMark = hwm;
  }
  size(chunk: { byteLength: number }): number { return chunk.byteLength; }
}

/// Encodes strings to bytes, holding a trailing lead surrogate for the next chunk.
class TextEncoderStream {
  declare readable: ReadableStream;
  declare writable: WritableStream;
  constructor() {
    const enc = new TextEncoder();
    let lead: string | null = null;
    const t = new TransformStream({
      transform(chunk, c) {
        let s = typeof chunk === "string" ? chunk : String(chunk);
        if (lead !== null) {
          s = lead + s;
          lead = null;
        }
        if (s.length > 0) {
          const last = s.charCodeAt(s.length - 1);
          if (last >= 0xd800 && last <= 0xdbff) {
            lead = s[s.length - 1];
            s = s.slice(0, -1);
          }
        }
        if (s !== "") c.enqueue(enc.encode(s));
      },
      flush(c) {
        if (lead !== null) {
          c.enqueue(enc.encode(lead));
          lead = null;
        }
      },
    });
    this.readable = t.readable;
    this.writable = t.writable;
  }
}

/// Decodes bytes to strings, keeping a partial sequence for the next chunk.
class TextDecoderStream {
  declare readable: ReadableStream;
  declare writable: WritableStream;
  constructor(label?: string, options?: TextDecoderOptions) {
    const dec = new TextDecoder(label, options);
    const t = new TransformStream({
      transform(chunk, c) {
        if (!(chunk instanceof ArrayBuffer) && !ArrayBuffer.isView(chunk)) {
          throw new TypeError("TextDecoderStream takes bytes");
        }
        const s = dec.decode(chunk, { stream: true });
        if (s !== "") c.enqueue(s);
      },
      flush(c) {
        const s = dec.decode();
        if (s !== "") c.enqueue(s);
      },
    });
    this.readable = t.readable;
    this.writable = t.writable;
  }
}

const _makeInternalBytePair = (expectedLength: number | null, writableStrategy?: QueuingStrategy | null, readableStrategy?: QueuingStrategy | null): { readable: ReadableStream; writable: WritableStream } => {
  let left = expectedLength;
  let overflowed = false;
  let overflowErr: unknown = null;
  let cancelled = false;
  let aborting = false;
  let abortReason: unknown = undefined;
  let abortDone: Deferred | null = null;
  let rCtrl: ReadableController | null = null;
  let rs: ReadableState | null = null;
  let ws: WritableState | null = null;

  const closeWritableWithReason = (reason: unknown): void => {
    if (ws === null || ws.state !== "writable") return;
    ws.state = "closed";
    ws.closeReq = false;
    ws.total = 0;
    ws.closedD.reject(reason);
    if (ws.readyPending) {
      ws.readyD.resolve();
      ws.readyPending = false;
    }
  };

  const finishAbort = (): void => {
    if (!cancelled && rCtrl !== null && rs !== null && rs.state === "readable") {
      rCtrl.error(_asError(abortReason));
    }
    if (ws !== null && ws.state === "writable") {
      if (ws.closeWait !== null) {
        ws.closeWait.rej(abortReason);
        ws.closeWait = null;
      }
      closeWritableWithReason(abortReason);
    }
    if (abortDone !== null) abortDone.resolve(undefined);
  };

  // A write ends once its bytes have been read, so a fast writer waits for a slow reader.
  const consumed = (): Promise<void> | undefined => {
    const s = rs as ReadableState;
    const isTaken = (): boolean => cancelled || aborting || s.state !== "readable" || s.head >= s.queue.length;
    if (isTaken()) return undefined;
    return new Promise<void>((resolve) => {
      const check = (): void => { if (isTaken()) resolve(); else s.drain.push(check); };
      check();
    });
  };

  const readable = new ReadableStream({
    start(c: ReadableController) { rCtrl = c; },
    cancel() {
      cancelled = true;
      if (rs !== null) _rsDrainWaiters(rs);
    },
  }, readableStrategy);
  rs = readable._rs;
  rs.internal = true;

  const writable = new WritableStream({
    start() {},
    write(chunk: unknown) {
      const bytes = chunk as Uint8Array;
      if (overflowed) return Promise.reject(overflowErr);
      if (aborting) {
        finishAbort();
        return Promise.reject(new TypeError("This WritableStream has been closed."));
      }
      if (left !== null) {
        if (bytes.byteLength > left) {
          overflowed = true;
          overflowErr = new TypeError("Attempt to write too many bytes through a FixedLengthStream.");
          if (!cancelled && rCtrl !== null && rs !== null && rs.state === "readable") {
            rCtrl.error(overflowErr);
          }
          if (ws !== null) ws.stored = null;
          _later(() => {
            if (ws !== null && ws.closeWait !== null) {
              ws.closeWait.rej(overflowErr);
              ws.closeWait = null;
            }
            closeWritableWithReason(overflowErr);
          });
          return undefined;
        }
        left -= bytes.byteLength;
      }
      if (!cancelled && bytes.byteLength > 0 && rCtrl !== null && rs !== null && rs.state === "readable" && !rs.closeReq) {
        rCtrl.enqueue(bytes);
      }
      if (left === 0 && !cancelled && rCtrl !== null && rs !== null && rs.state === "readable" && !rs.closeReq) {
        rCtrl.close();
      }
      return consumed();
    },
    close() {
      if (aborting) {
        finishAbort();
        return;
      }
      if (left !== null && left > 0) {
        const err = new TypeError("Not enough bytes for this FixedLengthStream");
        if (!cancelled && rCtrl !== null && rs !== null && rs.state === "readable") rCtrl.error(err);
        if (ws !== null && ws.closeWait !== null) {
          ws.closeWait.rej(err);
          ws.closeWait = null;
        }
        closeWritableWithReason(err);
        return;
      }
      if (!cancelled && rCtrl !== null && rs !== null && rs.state === "readable" && !rs.closeReq) {
        rCtrl.close();
      }
    },
  }, writableStrategy);
  ws = writable._ws;
  ws.internal = true;
  ws.validate = (chunk: unknown): Uint8Array => {
    if (overflowed && !ws!.closeReq) throw overflowErr;
    return _compressChunk(chunk);
  };
  ws.customAbort = (reason: unknown): Promise<unknown> => {
    if (ws === null || ws.state === "closed") return Promise.resolve(undefined);
    if (aborting) return (abortDone as Deferred).promise.then(() => undefined);
    aborting = true;
    abortReason = reason;
    abortDone = _defer();
    const hadCloseReq = ws.closeReq;
    ws.closeReq = true;
    if (rs !== null) _rsDrainWaiters(rs);
    if (!ws.writing && ws.queue.length === 0 && (!hadCloseReq || !ws.started)) {
      finishAbort();
    }
    return abortDone.promise.then(() => undefined);
  };
  return { readable, writable };
};

/// A TransformStream with no transformer: bytes in, the same bytes out.
class IdentityTransformStream extends TransformStream {
  constructor(writableStrategy?: QueuingStrategy | null, readableStrategy?: QueuingStrategy | null) {
    super(_BARE);
    if (writableStrategy === _BARE) return;
    const pair = _makeInternalBytePair(null, writableStrategy, readableStrategy);
    this.readable = pair.readable;
    this.writable = pair.writable;
  }
}
_setTag(IdentityTransformStream.prototype, "IdentityTransformStream");

/// A pair whose writable side takes exactly `expectedLength` bytes: more is an error,
/// and closing early errors the readable side.
class FixedLengthStream extends IdentityTransformStream {
  constructor(expectedLength: unknown, queuingStrategy?: QueuingStrategy | null) {
    const n = Number(expectedLength);
    if (!(n >= 0) || Math.floor(n) !== n) throw new RangeError("expectedLength must be a non-negative integer");
    super(_BARE);
    const pair = _makeInternalBytePair(n, queuingStrategy, queuingStrategy);
    this.readable = pair.readable;
    this.writable = pair.writable;
  }
}
_setTag(FixedLengthStream.prototype, "FixedLengthStream");

const _EMPTY_COMPRESS = new Uint8Array(0);
const _COMPRESS_ENCODER = new TextEncoder();

const _unwrapCompress = <T>(answer: T | { e: string; m: string }): T => {
  if (answer !== null && typeof answer === "object" && "e" in answer) {
    throw answer.e === "RangeError" ? new RangeError(answer.m) : new TypeError(answer.m);
  }
  return answer as T;
};

const _BYTE_STREAM_TYPE_ERROR =
  "This TransformStream is being used as a byte stream, but received an object of non-ArrayBuffer/ArrayBufferView type on its writable side.";

const _compressChunk = (chunk: unknown): Uint8Array => {
  if (chunk === undefined) return _EMPTY_COMPRESS;
  if (typeof chunk === "string") return _COMPRESS_ENCODER.encode(chunk);
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk.slice(0));
  if (ArrayBuffer.isView(chunk)) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice();
  }
  throw new TypeError(_BYTE_STREAM_TYPE_ERROR);
};

/// One `push`/`finish` answer from `pkg/compress`: base64 output plus whether more output
/// waits behind the stream's buffered input.
interface CompressAnswer { d: string; m: boolean }

const _callCompress = (data: Uint8Array, op: "push" | "finish", id: string): CompressAnswer =>
  _unwrapCompress(JSON.parse(_unwrapCompress(__blade_compress(data, op, id)) as string) as CompressAnswer);

/// Input bytes one `push` host call takes: the encoder turns a slice into at most one block,
/// the decoder buffers its slice and emits bounded output pieces until the reader catches up.
/// Mirrors `ENCODE_SLICE`/`DECODE_SLICE` in `pkg/compress`.
const _COMPRESS_PUSH_IN = { compress: 32768, decompress: 65536 };

const _makeCompressionPair = (mode: "compress" | "decompress", className: string, args: IArguments): { readable: ReadableStream; writable: WritableStream } => {
  if (args.length === 0) {
    throw new TypeError(`Failed to construct '${className}': 1 argument required, but only 0 present.`);
  }
  const format = String(args[0]);
  const open = (): number => _unwrapCompress(__blade_compress(_EMPTY_COMPRESS, "open", mode, format)) as number;
  // The top level of a program runs once for all its VMs and gets 0: each opens its own codec at first use.
  let handle: number | null = open();
  let deferred = handle === 0;
  if (deferred) handle = null;
  let complete = mode === "compress";
  // While work is in flight the object must stay awake; an idle open pair holds nothing, so
  // the object may hibernate, which drops its native codec state. Later use of its handles
  // then fails as a closed stream.
  let held = false;
  const takeHold = (): void => {
    if (held) return;
    try {
      __blade_hold(true);
      held = true;
    } catch {
      // Allowed at global scope too, where there is nothing to hibernate yet.
    }
  };
  // An idle open pair pins nothing: the object may hibernate, which drops its native codec
  // state. Work takes the hold again.
  const dropHold = (): void => {
    if (!held) return;
    held = false;
    try { __blade_hold(false); } catch {}
  };
  const slice = _COMPRESS_PUSH_IN[mode];
  const release = (): void => {
    deferred = false;
    if (handle !== null) {
      const id = String(handle);
      handle = null;
      const done = __blade_compress(_EMPTY_COMPRESS, "close", id);
      if (typeof done === "boolean") complete = done;
    }
    dropHold();
  };
  let cancelled = false;
  let pushing = false;
  let aborting = false;
  let abortReason: unknown = undefined;
  let abortDone: Deferred | null = null;
  let pushFailed = false;
  let rCtrl: ReadableController | null = null;
  let rs: ReadableState | null = null;
  let ws: WritableState | null = null;

  // Internal compression writables close (keeping locked writer and desiredSize 0) when a push fails
  // or an uncontested abort lands, while rejecting `closed` with the failure/abort reason.
  const closeWritableWithReason = (reason: unknown): void => {
    if (ws === null || ws.state !== "writable") return;
    ws.state = "closed";
    ws.closeReq = false;
    ws.total = 0;
    ws.closedD.reject(reason);
    if (ws.readyPending) {
      ws.readyD.resolve();
      ws.readyPending = false;
    }
  };

  const finishAbort = (): void => {
    release();
    if (!cancelled && rCtrl !== null && rs !== null && rs.state === "readable") {
      rCtrl.error(_asError(abortReason));
    }
    if (ws !== null && ws.state === "writable") {
      if (ws.closeWait !== null) {
        ws.closeWait.rej(abortReason);
        ws.closeWait = null;
      }
      if (!pushFailed) closeWritableWithReason(abortReason);
    }
    if (abortDone !== null) abortDone.resolve(undefined);
  };

  const drainReadable = (): Promise<unknown> | undefined => {
    if (cancelled || aborting || rs === null || rs.state !== "readable" || (rs.ctrl.desiredSize as number) > 0) return undefined;
    return new Promise<void>((resolve) => {
      const check = (): void => {
        if (cancelled || aborting || rs === null || rs.state !== "readable" || (rs.ctrl.desiredSize as number) > 0) resolve();
        else rs.drain.push(check);
      };
      check();
    });
  };

  const readable = new ReadableStream({
    start(c: ReadableController) { rCtrl = c; },
    cancel() {
      cancelled = true;
      if (!pushing && ws !== null && ws.queue.length === 0 && !ws.closeReq) release();
      if (rs !== null) _rsDrainWaiters(rs);
    },
  });
  rs = readable._rs;
  rs.internal = true;

  const writable = new WritableStream({
    start() {},
    async write(chunk: unknown) {
      const bytes = chunk as Uint8Array;
      if (handle === null && !deferred) return;
      takeHold();
      pushing = true;
      try {
        // One host call moves at most one input slice and decodes at most one output piece;
        // between pieces the writer waits for the reader, so a bomb behind the input never
        // piles decoded output ahead of it.
        const pieces: Uint8Array[] = [];
        for (let off = 0; off < bytes.length; off += slice) pieces.push(bytes.subarray(off, off + slice));
        if (pieces.length === 0) pieces.push(_EMPTY_COMPRESS);
        for (const piece of pieces) {
          let input = piece;
          let more = true;
          while (more) {
            if (handle === null && !deferred) return;
            let answer: CompressAnswer;
            try {
              if (deferred) {
                deferred = false;
                handle = open();
              }
              answer = _callCompress(input, "push", String(handle));
            } catch (e) {
              pushFailed = true;
              release();
              if (!cancelled && rCtrl !== null) rCtrl.error(e);
              if (ws !== null) {
                const closedErr = new TypeError("This WritableStream has been closed.");
                for (const q of ws.queue) q.rej(closedErr);
                ws.queue = [];
                if (ws.closeWait !== null) {
                  ws.closeWait.rej(aborting ? abortReason : closedErr);
                  ws.closeWait = null;
                }
              }
              closeWritableWithReason(e);
              if (abortDone !== null) abortDone.resolve(undefined);
              throw e;
            }
            input = _EMPTY_COMPRESS;
            more = answer.m;
            await null;
            if (cancelled || aborting) return;
            if (answer.d !== "" && rCtrl !== null && rs !== null && rs.state === "readable" && !rs.closeReq) {
              rCtrl.enqueue(Uint8Array.fromBase64(answer.d));
            }
            await drainReadable();
          }
        }
      } finally {
        pushing = false;
        // Idle, even with the pair still open: work takes the hold again. A cancelled idle
        // pair is done entirely.
        if (ws !== null && ws.queue.length === 0 && !ws.closeReq && !aborting) {
          if (cancelled) release();
          else dropHold();
        }
      }
    },
    async close() {
      if (aborting && handle === null) {
        finishAbort();
        return;
      }
      await null;
      if (handle === null && !deferred) {
        if (!complete) {
          const err = new TypeError("Called close() on a decompression stream with incomplete data");
          if (!cancelled && rCtrl !== null) rCtrl.error(err);
          await null;
          if (aborting) {
            finishAbort();
            return;
          }
          if (ws !== null && ws.closeWait !== null) {
            ws.closeWait.rej(err);
            ws.closeWait = null;
          }
          closeWritableWithReason(err);
          return;
        }
      } else {
        takeHold();
        let id = handle === null ? null : String(handle);
        handle = null;
        // A bomb's whole output may wait behind the stream: finish in bounded pieces, each
        // enqueued for the reader with backpressure between them, like writes do.
        let more = true;
        let failed: unknown = null;
        while (more && failed === null) {
          let answer: CompressAnswer;
          try {
            if (id === null) id = String(open());
            answer = _callCompress(_EMPTY_COMPRESS, "finish", id);
          } catch (e) {
            failed = e;
            break;
          }
          more = answer.m;
          await null;
          if (aborting || cancelled) break;
          if (answer.d !== "" && rCtrl !== null && rs !== null && rs.state === "readable" && !rs.closeReq) {
            rCtrl.enqueue(Uint8Array.fromBase64(answer.d));
          }
          await drainReadable();
        }
        if (failed !== null || aborting || cancelled || more) {
          // Torn down or left half-finished: the slot stays under its old handle, so drop it
          // outright. Whatever used it next would only read another stream's state.
          if (id !== null) try { __blade_compress(_EMPTY_COMPRESS, "close", id); } catch {}
          if (failed !== null) {
            release();
            if (!cancelled && rCtrl !== null) rCtrl.error(failed);
            await null;
            if (aborting) {
              finishAbort();
              return;
            }
            if (ws !== null && ws.closeWait !== null) {
              ws.closeWait.rej(failed);
              ws.closeWait = null;
            }
            closeWritableWithReason(failed);
            return;
          }
        } else {
          complete = true;
        }
      }
      release();
      if (aborting) {
        finishAbort();
        return;
      }
      if (!cancelled && rCtrl !== null && rs !== null && rs.state === "readable" && !rs.closeReq) {
        rCtrl.close();
      }
    },
  }, { highWaterMark: 1 });
  ws = writable._ws;
  ws.internal = true;
  ws.validate = _compressChunk;
  ws.customAbort = (reason: unknown): Promise<unknown> => {
    if (ws === null || ws.state === "closed") return Promise.resolve(undefined);
    if (aborting) return (abortDone as Deferred).promise.then(() => undefined);
    aborting = true;
    abortReason = reason;
    abortDone = _defer();
    const hadCloseReq = ws.closeReq;
    ws.closeReq = true;
    if (rs !== null) _rsDrainWaiters(rs);
    if (!ws.writing && ws.queue.length === 0 && (!hadCloseReq || !ws.started)) {
      finishAbort();
    }
    return abortDone.promise.then(() => undefined);
  };
  return { readable, writable };
};

class CompressionStream {
  declare readable: ReadableStream;
  declare writable: WritableStream;
  declare [Symbol.toStringTag]: string;
  constructor(_format: string) {
    const pair = _makeCompressionPair("compress", "CompressionStream", arguments);
    this.readable = pair.readable;
    this.writable = pair.writable;
  }
}
_setTag(CompressionStream.prototype, "CompressionStream");

class DecompressionStream {
  declare readable: ReadableStream;
  declare writable: WritableStream;
  declare [Symbol.toStringTag]: string;
  constructor(_format: string) {
    const pair = _makeCompressionPair("decompress", "DecompressionStream", arguments);
    this.readable = pair.readable;
    this.writable = pair.writable;
  }
}
_setTag(DecompressionStream.prototype, "DecompressionStream");
