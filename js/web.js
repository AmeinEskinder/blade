/// Microtasks, events, abort and clocks: the program-visible half of the web platform.
/// Nothing here reaches the host; timers come from the `setTimeout` another file provides.

/// Queues `fn` after the current work, before any timer or I/O.
const queueMicrotask = (fn) => {
  if (typeof fn !== "function") throw new TypeError("queueMicrotask requires a function");
  Promise.resolve().then(fn);
};

/// What happened: its type names it, its target is where it is going.
class Event {
  constructor(type, options) {
    if (arguments.length === 0) throw new TypeError("Event requires a type");
    const o = options ?? {};
    this._type = String(type);
    this._bubbles = Boolean(o.bubbles);
    this._cancelable = Boolean(o.cancelable);
    this._composed = Boolean(o.composed);
    this._target = null;
    this._currentTarget = null;
    this._phase = 0;
    this._defaultPrevented = false;
    this._stopProp = false;
    this._stopImm = false;
    this._dispatching = false;
    this.timeStamp = Date.now();
  }
  get type() { return this._type; }
  get bubbles() { return this._bubbles; }
  get cancelable() { return this._cancelable; }
  get composed() { return this._composed; }
  get target() { return this._target; }
  get currentTarget() { return this._currentTarget; }
  get eventPhase() { return this._phase; }
  get defaultPrevented() { return this._defaultPrevented; }
  /// The path the event is taking; with no tree above the target it holds only the target.
  composedPath() { return this._target === null ? [] : [this._target]; }
  /// Marks the event handled; only a cancelable event can be prevented.
  preventDefault() { if (this._cancelable) this._defaultPrevented = true; }
  /// Keeps the event from any listener after the current one runs.
  stopPropagation() { this._stopProp = true; }
  /// Also keeps the event from the current target's remaining listeners.
  stopImmediatePropagation() { this._stopProp = true; this._stopImm = true; }
}
Event.NONE = 0;
Event.CAPTURING_PHASE = 1;
Event.AT_TARGET = 2;
Event.BUBBLING_PHASE = 3;
Event.prototype.NONE = 0;
Event.prototype.CAPTURING_PHASE = 1;
Event.prototype.AT_TARGET = 2;
Event.prototype.BUBBLING_PHASE = 3;

/// A value a listener can carry: CustomEvent's detail.
class CustomEvent extends Event {
  constructor(type, options) {
    super(type, options);
    const o = options ?? {};
    this._detail = o.detail === undefined ? null : o.detail;
  }
  get detail() { return this._detail; }
}

/// A message between two ends: a socket, a worker, or a test.
class MessageEvent extends Event {
  constructor(type, options) {
    super(type, options);
    const o = options ?? {};
    this._data = o.data === undefined ? null : o.data;
    this._origin = o.origin === undefined ? "" : String(o.origin);
    this._lastEventId = o.lastEventId === undefined ? "" : String(o.lastEventId);
    this._source = o.source === undefined ? null : o.source;
    this._ports = o.ports === undefined ? [] : o.ports;
  }
  get data() { return this._data; }
  get origin() { return this._origin; }
  get lastEventId() { return this._lastEventId; }
  get source() { return this._source; }
  get ports() { return this._ports; }
}

/// How a WebSocket died: its code says whether it was clean.
class CloseEvent extends Event {
  constructor(type, options) {
    super(type, options);
    const o = options ?? {};
    this._code = o.code === undefined ? 0 : o.code;
    this._reason = o.reason === undefined ? "" : String(o.reason);
    this._wasClean = Boolean(o.wasClean);
  }
  get code() { return this._code; }
  get reason() { return this._reason; }
  get wasClean() { return this._wasClean; }
}

/// A script failure carried as an event, for parity with the platform's error events.
class ErrorEvent extends Event {
  constructor(type, options) {
    super(type, options);
    const o = options ?? {};
    this._message = o.message === undefined ? "" : String(o.message);
    this._filename = o.filename === undefined ? "" : String(o.filename);
    this._lineno = o.lineno === undefined ? 0 : o.lineno;
    this._colno = o.colno === undefined ? 0 : o.colno;
    this._error = o.error === undefined ? null : o.error;
  }
  get message() { return this._message; }
  get filename() { return this._filename; }
  get lineno() { return this._lineno; }
  get colno() { return this._colno; }
  get error() { return this._error; }
}

/// Listeners by type; each entry is {fn, capture, once, signal, removed}.
class EventTarget {
  constructor() {
    this._listeners = new Map();
  }
  addEventListener(type, callback, options) {
    type = String(type);
    if (callback === null || callback === undefined) return;
    const callable = typeof callback === "function" ||
      (typeof callback === "object" && typeof callback.handleEvent === "function");
    if (!callable) throw new TypeError("The listener must be a function or a handleEvent object");
    let capture = false;
    let once = false;
    let signal = null;
    if (typeof options === "boolean") capture = options;
    else if (options !== null && typeof options === "object") {
      capture = Boolean(options.capture);
      once = Boolean(options.once);
      if (options.signal !== undefined && options.signal !== null) signal = options.signal;
    }
    if (signal !== null) {
      if (!(signal instanceof AbortSignal)) throw new TypeError("The signal must be an AbortSignal");
      if (signal.aborted) return;
    }
    let list = this._listeners.get(type);
    if (list === undefined) {
      list = [];
      this._listeners.set(type, list);
    }
    for (const e of list) if (e.fn === callback && e.capture === capture) return;
    const entry = { fn: callback, capture, once, signal, removed: false };
    list.push(entry);
    if (signal !== null) {
      signal.addEventListener("abort", () => {
        entry.removed = true;
        const at = list.indexOf(entry);
        if (at >= 0) list.splice(at, 1);
      }, { once: true });
    }
  }
  removeEventListener(type, callback, options) {
    type = String(type);
    if (callback === null || callback === undefined) return;
    let capture = false;
    if (typeof options === "boolean") capture = options;
    else if (options !== null && typeof options === "object") capture = Boolean(options.capture);
    const list = this._listeners.get(type);
    if (list === undefined) return;
    for (let i = 0; i < list.length; i++) {
      if (list[i].fn === callback && list[i].capture === capture) {
        list[i].removed = true;
        list.splice(i, 1);
        return;
      }
    }
  }
  /// Runs the type's listeners in the order they were added. A throwing listener is
  /// reported but never stops the rest; the return says whether the event was prevented.
  dispatchEvent(event) {
    if (!(event instanceof Event)) throw new TypeError("dispatchEvent requires an Event");
    const list = (this._listeners.get(event.type) ?? []).slice();
    // A dispatch while dispatching saves what it found; the outer one resumes after.
    const outer = event._dispatching;
    const prevTarget = event._target;
    const prevCurrent = event._currentTarget;
    const prevPhase = event._phase;
    event._dispatching = true;
    event._target = this;
    event._currentTarget = this;
    event._phase = 2;
    event._stopProp = false;
    event._stopImm = false;
    const errors = [];
    for (const e of list) {
      if (e.removed) continue;
      if (event._stopImm) break;
      if (e.once) {
        e.removed = true;
        const live = this._listeners.get(event.type);
        if (live !== undefined) {
          const at = live.indexOf(e);
          if (at >= 0) live.splice(at, 1);
        }
      }
      try {
        if (typeof e.fn === "function") e.fn.call(this, event);
        else e.fn.handleEvent(event);
      } catch (err) {
        errors.push(err);
      }
      if (event._stopProp) break;
    }
    if (outer) {
      event._target = prevTarget;
      event._currentTarget = prevCurrent;
      event._phase = prevPhase;
    } else {
      event._currentTarget = null;
      event._phase = 0;
      event._dispatching = false;
    }
    for (const err of errors) console.error("Uncaught in an event listener", err);
    return !event._defaultPrevented;
  }
}

/// The legacy numeric codes, on the constructor for `DOMException.X` and on the
/// prototype so instances answer them too.
const _DOM_CODE_NAMES = [
  ["IndexSizeError", 1, "INDEX_SIZE_ERR"], ["HierarchyRequestError", 3, "HIERARCHY_REQUEST_ERR"],
  ["WrongDocumentError", 4, "WRONG_DOCUMENT_ERR"], ["InvalidCharacterError", 5, "INVALID_CHARACTER_ERR"],
  ["NoDataAllowedError", 6, "NO_DATA_ALLOWED_ERR"], ["NoModificationAllowedError", 7, "NO_MODIFICATION_ALLOWED_ERR"],
  ["NotFoundError", 8, "NOT_FOUND_ERR"], ["NotSupportedError", 9, "NOT_SUPPORTED_ERR"],
  ["InUseAttributeError", 10, "INUSE_ATTRIBUTE_ERR"], ["InvalidStateError", 11, "INVALID_STATE_ERR"],
  ["SyntaxError", 12, "SYNTAX_ERR"], ["InvalidModificationError", 13, "INVALID_MODIFICATION_ERR"],
  ["NamespaceError", 14, "NAMESPACE_ERR"], ["InvalidAccessError", 15, "INVALID_ACCESS_ERR"],
  ["ValidationError", 16, "VALIDATION_ERR"], ["TypeMismatchError", 17, "TYPE_MISMATCH_ERR"],
  ["SecurityError", 18, "SECURITY_ERR"], ["NetworkError", 19, "NETWORK_ERR"],
  ["AbortError", 20, "ABORT_ERR"], ["URLMismatchError", 21, "URL_MISMATCH_ERR"],
  ["QuotaExceededError", 22, "QUOTA_EXCEEDED_ERR"], ["TimeoutError", 23, "TIMEOUT_ERR"],
  ["InvalidNodeTypeError", 24, "INVALID_NODE_TYPE_ERR"], ["DataCloneError", 25, "DATA_CLONE_ERR"],
];

/// A platform failure with a name the program can switch on and a legacy code.
class DOMException extends Error {
  constructor(message, name) {
    super(message === undefined ? "" : String(message));
    this.name = name === undefined ? "Error" : String(name);
    this.code = 0;
    for (const [n, code] of _DOM_CODE_NAMES) {
      if (n === this.name) {
        this.code = code;
        break;
      }
    }
  }
}
DOMException.INDEX_SIZE_ERR = 1;
DOMException.DOMSTRING_SIZE_ERR = 2;
DOMException.HIERARCHY_REQUEST_ERR = 3;
DOMException.WRONG_DOCUMENT_ERR = 4;
DOMException.INVALID_CHARACTER_ERR = 5;
DOMException.NO_DATA_ALLOWED_ERR = 6;
DOMException.NO_MODIFICATION_ALLOWED_ERR = 7;
DOMException.NOT_FOUND_ERR = 8;
DOMException.NOT_SUPPORTED_ERR = 9;
DOMException.INUSE_ATTRIBUTE_ERR = 10;
DOMException.INVALID_STATE_ERR = 11;
DOMException.SYNTAX_ERR = 12;
DOMException.INVALID_MODIFICATION_ERR = 13;
DOMException.NAMESPACE_ERR = 14;
DOMException.INVALID_ACCESS_ERR = 15;
DOMException.VALIDATION_ERR = 16;
DOMException.TYPE_MISMATCH_ERR = 17;
DOMException.SECURITY_ERR = 18;
DOMException.NETWORK_ERR = 19;
DOMException.ABORT_ERR = 20;
DOMException.URL_MISMATCH_ERR = 21;
DOMException.QUOTA_EXCEEDED_ERR = 22;
DOMException.TIMEOUT_ERR = 23;
DOMException.INVALID_NODE_TYPE_ERR = 24;
DOMException.DATA_CLONE_ERR = 25;
DOMException.prototype.INDEX_SIZE_ERR = 1;
DOMException.prototype.DOMSTRING_SIZE_ERR = 2;
DOMException.prototype.HIERARCHY_REQUEST_ERR = 3;
DOMException.prototype.WRONG_DOCUMENT_ERR = 4;
DOMException.prototype.INVALID_CHARACTER_ERR = 5;
DOMException.prototype.NO_DATA_ALLOWED_ERR = 6;
DOMException.prototype.NO_MODIFICATION_ALLOWED_ERR = 7;
DOMException.prototype.NOT_FOUND_ERR = 8;
DOMException.prototype.NOT_SUPPORTED_ERR = 9;
DOMException.prototype.INUSE_ATTRIBUTE_ERR = 10;
DOMException.prototype.INVALID_STATE_ERR = 11;
DOMException.prototype.SYNTAX_ERR = 12;
DOMException.prototype.INVALID_MODIFICATION_ERR = 13;
DOMException.prototype.NAMESPACE_ERR = 14;
DOMException.prototype.INVALID_ACCESS_ERR = 15;
DOMException.prototype.VALIDATION_ERR = 16;
DOMException.prototype.TYPE_MISMATCH_ERR = 17;
DOMException.prototype.SECURITY_ERR = 18;
DOMException.prototype.NETWORK_ERR = 19;
DOMException.prototype.ABORT_ERR = 20;
DOMException.prototype.URL_MISMATCH_ERR = 21;
DOMException.prototype.QUOTA_EXCEEDED_ERR = 22;
DOMException.prototype.TIMEOUT_ERR = 23;
DOMException.prototype.INVALID_NODE_TYPE_ERR = 24;
DOMException.prototype.DATA_CLONE_ERR = 25;

/// A cancellation: aborted once, with a reason, telling its listeners through "abort".
class AbortSignal extends EventTarget {
  constructor() {
    super();
    this._aborted = false;
    this._reason = undefined;
    this._onabort = null;
  }
  get aborted() { return this._aborted; }
  get reason() { return this._reason; }
  get onabort() { return this._onabort; }
  set onabort(fn) {
    if (this._onabort !== null) this.removeEventListener("abort", this._onabort);
    this._onabort = typeof fn === "function" ? fn : null;
    if (this._onabort !== null) this.addEventListener("abort", this._onabort);
  }
  /// Throws the reason when aborted, for the `signal.throwIfAborted()` guard pattern.
  throwIfAborted() {
    if (this._aborted) throw this._reason;
  }
  /// Aborts once; later calls change nothing. Only the runtime calls this.
  _fire(reason) {
    if (this._aborted) return false;
    this._aborted = true;
    this._reason = reason === undefined ? new DOMException("signal is aborted without reason", "AbortError") : reason;
    this.dispatchEvent(new Event("abort"));
    return true;
  }
  /// An already-aborted signal carrying `reason`, for APIs that take an aborted signal.
  static abort(reason) {
    const signal = new AbortSignal();
    signal._fire(reason);
    return signal;
  }
  /// A signal that aborts after `ms` milliseconds with a TimeoutError.
  static timeout(ms) {
    const signal = new AbortSignal();
    setTimeout(() => {
      signal._fire(new DOMException("signal timed out", "TimeoutError"));
    }, ms);
    return signal;
  }
  /// A signal that follows the first of `signals` to abort, with its reason.
  static any(signals) {
    const list = [...signals];
    const out = new AbortSignal();
    for (const s of list) {
      if (!(s instanceof AbortSignal)) throw new TypeError("AbortSignal.any takes AbortSignals");
      if (s.aborted) {
        out._fire(s.reason);
        return out;
      }
    }
    for (const s of list) s.addEventListener("abort", () => out._fire(s.reason), { once: true });
    return out;
  }
}

/// The other end of an AbortSignal: `abort` fires it.
class AbortController {
  constructor() {
    this.signal = new AbortSignal();
  }
  abort(reason) {
    this.signal._fire(reason === undefined ? new DOMException("This operation was aborted", "AbortError") : reason);
  }
}
AbortSignal.prototype[Symbol.toStringTag] = "AbortSignal";
Event.prototype[Symbol.toStringTag] = "Event";
EventTarget.prototype[Symbol.toStringTag] = "EventTarget";
DOMException.prototype[Symbol.toStringTag] = "DOMException";

/// The clock: milliseconds since the VM started, anchored at load.
const performance = {
  timeOrigin: Date.now(),
  now() { return Date.now() - performance.timeOrigin; },
};
