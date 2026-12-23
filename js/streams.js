/// WHATWG-style streams. The queue links run one way only (the stream holds its reader and
/// its controllers; they reach back through closures), because the VM refuses cycles made by
/// property assignment. A stream starts pushing only when read: pull runs while the queue has
/// room or a read is waiting, so a body costs one enqueue and one read per piece.

/// Runs `fn` after the current work. The global comes from web.js; the fallback keeps this
/// file usable wherever only promises exist.
const _later = (fn) => {
  if (typeof queueMicrotask === "function") queueMicrotask(fn);
  else Promise.resolve().then(fn);
};

/// A deferred whose rejection never warns: every internal waiter is observed by its maker,
/// and the user still sees the same rejection through the same promise.
const _defer = () => {
  const d = Promise.withResolvers();
  d.promise.then(undefined, () => {});
  return d;
};

/// Reads a queuing strategy: a high-water mark defaulting to one and a size defaulting to one.
const _qs = (strategy) => {
  const o = strategy ?? {};
  const hwm = o.highWaterMark === undefined ? 1 : Number(o.highWaterMark);
  if (!(hwm >= 0)) throw new RangeError("highWaterMark must be a non-negative number");
  const size = o.size === undefined ? (() => 1) : o.size;
  if (typeof size !== "function") throw new TypeError("size must be a function");
  return { hwm, size };
};

/// A chunk size that errors the stream when the strategy throws or answers badly.
const _rsSize = (s, chunk) => {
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
const _rsMaybePull = (s) => {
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
    let out;
    try {
      out = s.srcPull(s.ctrl);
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
const _rsDrainWaiters = (s) => {
  if (s.drain.length === 0) return;
  const waiters = s.drain;
  s.drain = [];
  for (const w of waiters) w();
};

const _rsFinalize = (s) => {
  if (s.state !== "readable" || !s.closeReq) return;
  s.state = "closed";
  s.closeReq = false;
  for (const r of s.reads) r.res({ value: undefined, done: true });
  s.reads = [];
  _rsSettleReader(s, true);
  _rsDrainWaiters(s);
};

const _rsError = (s, e) => {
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

const _rsEnqueue = (s, chunk) => {
  if (s.state !== "readable") throw new TypeError("Cannot enqueue into a closed or errored stream");
  if (s.closeReq) throw new TypeError("Cannot enqueue after close");
  const size = _rsSize(s, chunk);
  if (s.reads.length > 0) {
    const r = s.reads.shift();
    _rsDrainWaiters(s);
    _rsMaybePull(s);
    r.res({ value: chunk, done: false });
    return;
  }
  s.queue.push({ value: chunk, size });
  s.total += size;
  _rsMaybePull(s);
};

const _rsClose = (s) => {
  if (s.state !== "readable") throw new TypeError("Cannot close a closed or errored stream");
  if (s.closeReq) throw new TypeError("Close already requested");
  s.closeReq = true;
  if (s.head >= s.queue.length) _rsFinalize(s);
};

const _rsRead = (s) => {
  s.disturbed = true;
  if (s.state === "errored") return Promise.reject(s.stored);
  if (s.head < s.queue.length) {
    const item = s.queue[s.head];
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
  s.reads.push({ res: d.resolve, rej: d.reject });
  _rsMaybePull(s);
  return d.promise;
};

/// Cancels the stream: waiting reads finish done, the source is told, and the stream closes.
/// A failing cancel errors the stream instead.
const _rsCancel = (s, reason) => {
  s.disturbed = true;
  if (s.state === "closed") return Promise.resolve(undefined);
  if (s.state === "errored") return Promise.reject(s.stored);
  for (const r of s.reads) r.res({ value: undefined, done: true });
  s.reads = [];
  s.queue = [];
  s.head = 0;
  s.total = 0;
  s.closeReq = false;
  s.state = "closed";
  _rsSettleReader(s, true);
  _rsDrainWaiters(s);
  let out;
  try {
    out = s.srcCancel !== null ? s.srcCancel(reason) : undefined;
  } catch (e) {
    s.state = "errored";
    s.stored = e;
    _rsSettleReader(s, false);
    return Promise.reject(e);
  }
  return Promise.resolve(out).then(undefined, (e) => {
    s.state = "errored";
    s.stored = e;
    _rsSettleReader(s, false);
    throw e;
  });
};

/// A readable byte factory: bytes in, bytes out, backpressure between the two.
class ReadableStream {
  constructor(source, strategy) {
    if (source === null || source === undefined) source = {};
    if (source.type !== undefined && source.type !== "bytes") {
      throw new TypeError('Invalid type: only "bytes" is accepted');
    }
    for (const k of ["start", "pull", "cancel"]) {
      if (source[k] !== undefined && typeof source[k] !== "function") {
        throw new TypeError("ReadableStream " + k + " must be a function");
      }
    }
    const { hwm, size } = _qs(strategy);
    const s = {
      state: "readable", queue: [], head: 0, total: 0, closeReq: false, stored: undefined,
      reads: [], reader: null, disturbed: false, pulling: false, pullScheduled: false,
      started: false, hwm, sizeFn: size,
      srcPull: typeof source.pull === "function" ? source.pull : null,
      srcCancel: typeof source.cancel === "function" ? source.cancel : null,
      ctrl: null, drain: [], waitPull: null,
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
      let out;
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
  get locked() { return this._rs.reader !== null; }
  cancel(reason) { return _rsCancel(this._rs, reason); }
  getReader(options) {
    let mode;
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
  tee() {
    const s = this._rs;
    if (s.reader !== null) throw new TypeError("Cannot tee a locked stream");
    const src = this.getReader();
    let c1 = false;
    let c2 = false;
    let r1;
    let r2;
    let reading = false;
    let b1;
    let b2;
    // Resolves a branch's pull once it has something new; the pull stays open meanwhile.
    const wake = (b) => {
      const w = b._rs.waitPull;
      if (w !== null) {
        b._rs.waitPull = null;
        w();
      }
    };
    const pump = () => {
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
              b1._rs.ctrl.close();
            } catch (e) {
              // Already closing on its own; the drain below still ends its pull.
            }
            wake(b1);
          }
          if (!c2) {
            try {
              b2._rs.ctrl.close();
            } catch (e) {
              // Already closing on its own; the drain below still ends its pull.
            }
            wake(b2);
          }
          return;
        }
        if (!c1) {
          b1._rs.ctrl.enqueue(r.value);
          wake(b1);
        }
        if (!c2) {
          let copy;
          try {
            copy = structuredClone(r.value);
          } catch (e) {
            _rsError(b1._rs, e);
            _rsError(b2._rs, e);
            wake(b1);
            wake(b2);
            return;
          }
          b2._rs.ctrl.enqueue(copy);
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
    const pull1 = () => {
      pump();
      return new Promise((resolve) => {
        b1._rs.waitPull = resolve;
      });
    };
    const pull2 = () => {
      pump();
      return new Promise((resolve) => {
        b2._rs.waitPull = resolve;
      });
    };
    const cancel1 = (reason) => {
      c1 = true;
      r1 = reason;
      wake(b1);
      if (c2) return src.cancel([r1, r2]);
      pump();
      return undefined;
    };
    const cancel2 = (reason) => {
      c2 = true;
      r2 = reason;
      wake(b2);
      if (c1) return src.cancel([r1, r2]);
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
  pipeTo(dest, options) {
    const s = this._rs;
    if (!dest || dest._ws === undefined || dest._ws === null) throw new TypeError("pipeTo requires a WritableStream");
    const d = dest._ws;
    const o = options ?? {};
    let preventClose = false;
    let preventAbort = false;
    let preventCancel = false;
    let signal = null;
    if (o !== null && (typeof o === "object" || typeof o === "function")) {
      preventClose = Boolean(o.preventClose);
      preventAbort = Boolean(o.preventAbort);
      preventCancel = Boolean(o.preventCancel);
      if (o.signal !== undefined && o.signal !== null) {
        if (!(o.signal instanceof AbortSignal)) throw new TypeError("signal must be an AbortSignal");
        signal = o.signal;
      }
    }
    if (signal !== null && signal.aborted) return Promise.reject(signal.reason);
    if (s.reader !== null) throw new TypeError("Source stream is locked");
    if (d.writer !== null) throw new TypeError("Destination stream is locked");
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
    return new Promise((resolve, reject) => {
      const fail = (e) => {
        if (over) return;
        over = true;
        if (signal !== null) signal.removeEventListener("abort", onSignal);
        release();
        reject(e);
      };
      const pass = () => {
        if (over) return;
        over = true;
        if (signal !== null) signal.removeEventListener("abort", onSignal);
        release();
        resolve(undefined);
      };
      const onSignal = () => {
        if (over) return;
        const reason = signal.reason;
        const ps = [];
        if (!preventCancel) ps.push(reader.cancel(reason));
        if (!preventAbort) ps.push(writer.abort(reason));
        Promise.all(ps).then(() => fail(reason), () => fail(reason));
      };
      const step = () => {
        reader.read().then((r) => {
          if (r.done) {
            if (preventClose) {
              pass();
              return;
            }
            writer.close().then(pass, fail);
            return;
          }
          writer.write(r.value).then(step, (e) => {
            if (!preventCancel) reader.cancel(e).then(undefined, () => {});
            fail(e);
          });
        }, (e) => {
          if (!preventAbort) writer.abort(e).then(undefined, () => {});
          fail(e);
        });
      };
      if (signal !== null) signal.addEventListener("abort", onSignal, { once: true });
      step();
    });
  }
  /// Pipes through `transform` and answers with its readable side.
  pipeThrough(transform, options) {
    if (!(transform instanceof TransformStream)) throw new TypeError("pipeThrough requires a TransformStream");
    this.pipeTo(transform.writable, options).then(undefined, () => {});
    return transform.readable;
  }
  /// An async iterator over the stream; stopping early cancels it unless told not to.
  values(options) {
    let preventCancel = false;
    if (options !== undefined && options !== null) {
      if (typeof options !== "object" && typeof options !== "function") throw new TypeError("Invalid iterator options");
      preventCancel = Boolean(options.preventCancel);
    }
    const reader = this.getReader();
    let over = false;
    const it = {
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
      return(v) {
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
    return it;
  }
  /// A stream pulling from an (a)sync iterable; cancelling returns its iterator.
  static from(iter) {
    if (iter === null || iter === undefined) throw new TypeError("ReadableStream.from requires an iterable");
    let getIt = null;
    if (typeof iter[Symbol.asyncIterator] === "function") getIt = iter[Symbol.asyncIterator];
    else if (typeof iter[Symbol.iterator] === "function") getIt = iter[Symbol.iterator];
    if (getIt === null) throw new TypeError("ReadableStream.from requires an iterable");
    const it = getIt.call(iter);
    if (it === null || (typeof it !== "object" && typeof it !== "function")) {
      throw new TypeError("ReadableStream.from requires an iterable");
    }
    if (typeof it.next !== "function") throw new TypeError("ReadableStream.from requires an iterable");
    return new ReadableStream({
      pull(c) {
        let out;
        try {
          out = it.next();
        } catch (e) {
          c.error(e);
          return;
        }
        return Promise.resolve(out).then((r) => {
          if (r === null || (typeof r !== "object" && typeof r !== "function")) {
            c.error(new TypeError("Invalid iterator result"));
            return;
          }
          if (r.done) c.close();
          else c.enqueue(r.value);
        }, (e) => c.error(e));
      },
      cancel(reason) {
        if (typeof it.return === "function") return it.return.call(it, reason);
        return undefined;
      },
    });
  }
}
ReadableStream.prototype[Symbol.asyncIterator] = function () { return this.values(); };
ReadableStream.prototype[Symbol.toStringTag] = "ReadableStream";

/// The states readers belong to. A WeakMap holds the back edge because the VM refuses the
/// same link as a property cycle; the stream settles a reader through this table.
const _readerStates = new WeakMap();

/// Settles a stream's reader, if it still has one attached.
const _rsSettleReader = (s, ok) => {
  if (s.reader === null) return;
  const r = _readerStates.get(s.reader);
  if (r === undefined) return;
  if (ok) r.closedRes();
  else r.closedRej(s.stored);
};

/// Reads a stream: the stream holds the reader, the reader reaches back through the table.
class ReadableStreamDefaultReader {
  constructor(stream) {
    if (!stream || stream._rs === undefined || stream._rs === null) {
      throw new TypeError("ReadableStreamDefaultReader requires a ReadableStream");
    }
    const s = stream._rs;
    if (s.reader !== null) throw new TypeError("Stream is already locked");
    const d = _defer();
    _readerStates.set(this, { s, closed: d.promise, closedRes: d.resolve, closedRej: d.reject });
    s.reader = this;
    if (s.state === "closed") d.resolve();
    else if (s.state === "errored") d.reject(s.stored);
  }
  get closed() {
    const r = _readerStates.get(this);
    if (r === undefined || r.s === null) return Promise.reject(new TypeError("Reader has been released"));
    return r.closed;
  }
  read() {
    const r = _readerStates.get(this);
    if (r === undefined || r.s === null) return Promise.reject(new TypeError("Reader has been released"));
    return _rsRead(r.s);
  }
  cancel(reason) {
    const r = _readerStates.get(this);
    if (r === undefined || r.s === null) return Promise.reject(new TypeError("Reader has been released"));
    return _rsCancel(r.s, reason);
  }
  releaseLock() {
    const r = _readerStates.get(this);
    if (r === undefined || r.s === null) return;
    if (r.s.reads.length > 0) throw new TypeError("Cannot release a reader with pending reads");
    r.s.reader = null;
    r.s = null;
  }
}
ReadableStreamDefaultReader.prototype[Symbol.toStringTag] = "ReadableStreamDefaultReader";
/// A chunk size that errors the stream when the strategy throws or answers badly.
const _wsSize = (s, chunk) => {
  let size;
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

const _wsError = (s, e) => {
  if (s.state === "errored" || s.state === "closed") return;
  s.state = "errored";
  s.stored = e;
  for (const q of s.queue) q.rej(e);
  s.queue = [];
  s.total = 0;
  // A write in flight settles with the error too, even if its sink never settles.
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
const _wsReadyUpdate = (s) => {
  if (s.state !== "writable") return;
  if (s.hwm - s.total <= 0) {
    if (!s.readyPending) {
      s.readyD = _defer();
      s.readyPending = true;
    }
  } else if (s.readyPending) {
    s.readyD.resolve();
    s.readyPending = false;
  }
};

/// Runs queued writes one at a time, then the queued close.
const _wsPump = (s) => {
  if (s.writing || !s.started || s.state !== "writable") return;
  const item = s.queue.shift();
  if (item === undefined) {
    if (s.closeReq) {
      s.writing = true;
      let out;
      try {
        out = s.sinkClose !== null ? s.sinkClose(s.ctrl) : undefined;
      } catch (e) {
        s.writing = false;
        _wsError(s, e);
        return;
      }
      Promise.resolve(out).then(() => {
        s.writing = false;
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
        _wsError(s, e);
      });
    }
    return;
  }
  s.writing = true;
  s.inflight = item;
  let out;
  try {
    out = s.sinkWrite !== null ? s.sinkWrite(item.chunk, s.ctrl) : undefined;
  } catch (e) {
    s.writing = false;
    s.inflight = null;
    s.total -= item.size;
    item.rej(e);
    _wsError(s, e);
    return;
  }
  Promise.resolve(out).then(() => {
    s.writing = false;
    s.inflight = null;
    if (s.state !== "writable") {
      // Aborted while the write was in flight; its promise follows the stream.
      item.rej(s.stored);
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
    _wsError(s, e);
  });
};

const _wsWrite = (s, chunk) => {
  if (s.state === "errored") return Promise.reject(s.stored);
  if (s.state === "closed" || s.closeReq) return Promise.reject(new TypeError("Cannot write after close"));
  let size;
  try {
    size = _wsSize(s, chunk);
  } catch (e) {
    return Promise.reject(e);
  }
  const d = _defer();
  s.queue.push({ chunk, size, res: d.resolve, rej: d.reject });
  s.total += size;
  _wsReadyUpdate(s);
  _wsPump(s);
  return d.promise;
};

const _wsClose = (s) => {
  if (s.state === "errored") return Promise.reject(s.stored);
  if (s.state === "closed") return Promise.reject(new TypeError("Stream is already closed"));
  if (s.closeReq) return Promise.reject(new TypeError("Close already requested"));
  s.closeReq = true;
  const d = _defer();
  s.closeWait = { res: d.resolve, rej: d.reject };
  _wsPump(s);
  return d.promise;
};

const _wsAbort = (s, reason) => {
  if (s.state === "closed") return Promise.resolve(undefined);
  if (s.state === "errored") return Promise.reject(s.stored);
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
  let out;
  try {
    out = s.sinkAbort !== null ? s.sinkAbort(reason) : undefined;
  } catch (e) {
    _wsError(s, e);
    return Promise.reject(e);
  }
  return Promise.resolve(out).then(() => {
    _wsError(s, reason);
  }, (e) => {
    _wsError(s, e);
    throw e;
  });
};

/// The writers a stream hands out. The stream holds the writer; the writer reaches back
/// through the table, the same one-way link the readers use.
const _writerStates = new WeakMap();

/// A sink for chunks: writes queue in order, close resolves once they are all through.
class WritableStream {
  constructor(sink, strategy) {
    if (sink === null || sink === undefined) sink = {};
    for (const k of ["start", "write", "close", "abort"]) {
      if (sink[k] !== undefined && typeof sink[k] !== "function") {
        throw new TypeError("WritableStream " + k + " must be a function");
      }
    }
    if (sink.type !== undefined) throw new TypeError("Invalid sink type");
    const { hwm, size } = _qs(strategy);
    const s = {
      state: "writable", queue: [], total: 0, writer: null, writing: false, started: false,
      stored: undefined, closeReq: false, closeWait: null, hwm, sizeFn: size,
      sinkWrite: typeof sink.write === "function" ? sink.write : null,
      sinkClose: typeof sink.close === "function" ? sink.close : null,
      sinkAbort: typeof sink.abort === "function" ? sink.abort : null,
      ctrl: null, closedD: null, readyD: null, readyPending: false, inflight: null,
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
  get locked() { return this._ws.writer !== null; }
  abort(reason) {
    const s = this._ws;
    if (s.writer !== null) return s.writer.abort(reason);
    return _wsAbort(s, reason);
  }
  close() {
    const s = this._ws;
    if (s.writer !== null) return s.writer.close();
    return _wsClose(s);
  }
  getWriter() {
    const s = this._ws;
    if (s.writer !== null) throw new TypeError("Stream is already locked");
    return new WritableStreamDefaultWriter(this);
  }
}
WritableStream.prototype[Symbol.toStringTag] = "WritableStream";

class WritableStreamDefaultWriter {
  constructor(stream) {
    if (!stream || stream._ws === undefined || stream._ws === null) {
      throw new TypeError("WritableStreamDefaultWriter requires a WritableStream");
    }
    const s = stream._ws;
    if (s.writer !== null) throw new TypeError("Stream is already locked");
    _writerStates.set(this, { s });
    s.writer = this;
  }
  get desiredSize() {
    const w = _writerStates.get(this);
    if (w === undefined || w.s === null) throw new TypeError("Writer has been released");
    const s = w.s;
    if (s.state === "errored") return null;
    if (s.state === "closed") return 0;
    return s.hwm - s.total;
  }
  get ready() {
    const w = _writerStates.get(this);
    if (w === undefined || w.s === null) return Promise.reject(new TypeError("Writer has been released"));
    return w.s.readyD.promise;
  }
  get closed() {
    const w = _writerStates.get(this);
    if (w === undefined || w.s === null) return Promise.reject(new TypeError("Writer has been released"));
    return w.s.closedD.promise;
  }
  write(chunk) {
    const w = _writerStates.get(this);
    if (w === undefined || w.s === null) return Promise.reject(new TypeError("Writer has been released"));
    return _wsWrite(w.s, chunk);
  }
  close() {
    const w = _writerStates.get(this);
    if (w === undefined || w.s === null) return Promise.reject(new TypeError("Writer has been released"));
    return _wsClose(w.s);
  }
  abort(reason) {
    const w = _writerStates.get(this);
    if (w === undefined || w.s === null) return Promise.reject(new TypeError("Writer has been released"));
    return _wsAbort(w.s, reason);
  }
  releaseLock() {
    const w = _writerStates.get(this);
    if (w === undefined || w.s === null) return;
    w.s.writer = null;
    w.s = null;
  }
}
WritableStreamDefaultWriter.prototype[Symbol.toStringTag] = "WritableStreamDefaultWriter";

/// A readable/writable pair joined by a transformer. Writes wait while the readable side
/// is full, so backpressure crosses the pair; every error reaches both sides.
class TransformStream {
  constructor(transformer, writableStrategy, readableStrategy) {
    if (transformer === null || transformer === undefined) transformer = {};
    for (const k of ["start", "transform", "flush"]) {
      if (transformer[k] !== undefined && typeof transformer[k] !== "function") {
        throw new TypeError("TransformStream " + k + " must be a function");
      }
    }
    const wq = _qs(writableStrategy);
    const rq = _qs(readableStrategy);
    let rCtrl = null;
    let wCtrl = null;
    let rs = null;
    const terr = (e) => {
      if (wCtrl !== null) wCtrl.error(e);
      if (rCtrl !== null) rCtrl.error(e);
    };
    const tCtrl = {
      get desiredSize() { return rCtrl.desiredSize; },
      enqueue(chunk) { rCtrl.enqueue(chunk); },
      error(e) { terr(e); },
      terminate() {
        if (rs.state === "readable" && !rs.closeReq) rCtrl.close();
      },
    };
    // Writers wait here while the readable side is full; reads, errors and closes wake them.
    const drainReadable = () => {
      if (rs.state !== "readable" || rs.ctrl.desiredSize > 0) return undefined;
      return new Promise((resolve) => {
        const check = () => {
          if (rs.state !== "readable" || rs.ctrl.desiredSize > 0) resolve();
          else rs.drain.push(check);
        };
        check();
      });
    };
    this.readable = new ReadableStream({
      start(c) { rCtrl = c; },
      cancel(reason) { terr(reason); },
    }, rq);
    rs = this.readable._rs;
    this.writable = new WritableStream({
      start(c) {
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
      write(chunk) {
        let out;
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
        let out;
        if (transformer.flush !== undefined) {
          try {
            out = transformer.flush(tCtrl);
          } catch (e) {
            terr(e);
            throw e;
          }
        }
        return Promise.resolve(out).then(() => {
          if (rs.state === "readable" && !rs.closeReq) rCtrl.close();
        }, (e) => {
          terr(e);
          throw e;
        });
      },
      abort(reason) { terr(reason); },
    }, wq);
  }
}
TransformStream.prototype[Symbol.toStringTag] = "TransformStream";

/// Counts chunks instead of weighing them.
class CountQueuingStrategy {
  constructor(init) {
    if (init === undefined || init === null) throw new TypeError("highWaterMark is required");
    if (init.highWaterMark === undefined) throw new TypeError("highWaterMark is required");
    const hwm = Number(init.highWaterMark);
    if (!(hwm >= 0)) throw new RangeError("highWaterMark must be a non-negative number");
    this.highWaterMark = hwm;
  }
  size() { return 1; }
}

/// Weighs chunks by their byte length.
class ByteLengthQueuingStrategy {
  constructor(init) {
    if (init === undefined || init === null) throw new TypeError("highWaterMark is required");
    if (init.highWaterMark === undefined) throw new TypeError("highWaterMark is required");
    const hwm = Number(init.highWaterMark);
    if (!(hwm >= 0)) throw new RangeError("highWaterMark must be a non-negative number");
    this.highWaterMark = hwm;
  }
  size(chunk) { return chunk.byteLength; }
}

/// Encodes strings to bytes, holding a trailing lead surrogate for the next chunk.
class TextEncoderStream {
  constructor() {
    const enc = new TextEncoder();
    let lead = null;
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
  constructor(label, options) {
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

/// A pair whose writable side takes exactly `expectedLength` bytes: more is an error,
/// and closing early errors the readable side.
class FixedLengthStream {
  constructor(expectedLength, queuingStrategy) {
    const n = Number(expectedLength);
    if (!(n >= 0) || Math.floor(n) !== n) throw new RangeError("expectedLength must be a non-negative integer");
    let left = n;
    const t = new TransformStream({
      transform(chunk, c) {
        const len = chunk instanceof ArrayBuffer ? chunk.byteLength
          : ArrayBuffer.isView(chunk) ? chunk.byteLength
          : null;
        if (len === null) throw new TypeError("FixedLengthStream takes bytes");
        if (len > left) throw new RangeError("Too many bytes for this FixedLengthStream");
        left -= len;
        c.enqueue(chunk);
        if (left === 0) c.terminate();
      },
      flush(c) {
        if (left > 0) throw new RangeError("Not enough bytes for this FixedLengthStream");
      },
    }, queuingStrategy, queuingStrategy);
    this.readable = t.readable;
    this.writable = t.writable;
  }
}

/// A TransformStream with no transformer: bytes in, the same bytes out.
class IdentityTransformStream extends TransformStream {
  constructor(writableStrategy, readableStrategy) {
    super(undefined, writableStrategy, readableStrategy);
  }
}
