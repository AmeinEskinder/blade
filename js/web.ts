/// Microtasks, events, abort and clocks: the program-visible half of the web platform.
/// Nothing here reaches the host; timers come from the `setTimeout` another file provides.

interface EventInit {
  bubbles?: unknown;
  cancelable?: unknown;
  composed?: unknown;
}
type EventListenerFn = (event: Event) => void;
interface EventListenerObject {
  handleEvent: (event: Event) => void;
}
type EventListener = EventListenerFn | EventListenerObject;
/// Queues `fn` after the current work, before any timer or I/O.
const queueMicrotask = (fn: TimerFn): void => {
  if (typeof fn !== "function") throw new TypeError("queueMicrotask requires a function");
  Promise.resolve().then(fn);
};

/// What happened: its type names it, its target is where it is going.
class Event {
  declare [Symbol.toStringTag]: string;
  declare static NONE: number;
  declare static CAPTURING_PHASE: number;
  declare static AT_TARGET: number;
  declare static BUBBLING_PHASE: number;
  declare NONE: number;
  declare CAPTURING_PHASE: number;
  declare AT_TARGET: number;
  declare BUBBLING_PHASE: number;
  declare _type: string;
  declare _bubbles: boolean;
  declare _cancelable: boolean;
  declare _composed: boolean;
  declare _target: EventTarget | null;
  declare _currentTarget: EventTarget | null;
  declare _phase: number;
  declare _defaultPrevented: boolean;
  declare _stopProp: boolean;
  declare _stopImm: boolean;
  declare _dispatching: boolean;
  declare timeStamp: number;
  constructor(type: string, options?: EventInit) {
    if (arguments.length === 0) throw new TypeError("Event requires a type");
    const o: EventInit = options ?? {};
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
  get type(): string { return this._type; }
  get bubbles(): boolean { return this._bubbles; }
  get cancelable(): boolean { return this._cancelable; }
  get composed(): boolean { return this._composed; }
  get target(): EventTarget | null { return this._target; }
  get currentTarget(): EventTarget | null { return this._currentTarget; }
  get eventPhase(): number { return this._phase; }
  get defaultPrevented(): boolean { return this._defaultPrevented; }
  /// The path the event is taking; with no tree above the target it holds only the target.
  composedPath(): (EventTarget | null)[] { return this._target === null ? [] : [this._target]; }
  /// Marks the event handled; only a cancelable event can be prevented.
  preventDefault(): void { if (this._cancelable) this._defaultPrevented = true; }
  /// Keeps the event from any listener after the current one runs.
  stopPropagation(): void { this._stopProp = true; }
  /// Also keeps the event from the current target's remaining listeners.
  stopImmediatePropagation(): void { this._stopProp = true; this._stopImm = true; }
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
interface CustomEventInit extends EventInit {
  detail?: unknown;
}
class CustomEvent extends Event {
  declare _detail: unknown;
  constructor(type: string, options?: CustomEventInit) {
    super(type, options);
    const o: CustomEventInit = options ?? {};
    this._detail = o.detail === undefined ? null : o.detail;
  }
  get detail(): unknown { return this._detail; }
}

/// A message between two ends: a socket, a worker, or a test.
interface MessageEventInit extends EventInit {
  data?: unknown;
  origin?: unknown;
  lastEventId?: unknown;
  source?: unknown;
  ports?: unknown;
}
class MessageEvent extends Event {
  declare _data: unknown;
  declare _origin: string;
  declare _lastEventId: string;
  declare _source: unknown;
  declare _ports: unknown;
  constructor(type: string, options?: MessageEventInit) {
    super(type, options);
    const o: MessageEventInit = options ?? {};
    this._data = o.data === undefined ? null : o.data;
    this._origin = o.origin === undefined ? "" : String(o.origin);
    this._lastEventId = o.lastEventId === undefined ? "" : String(o.lastEventId);
    this._source = o.source === undefined ? null : o.source;
    this._ports = o.ports === undefined ? [] : o.ports;
  }
  get data(): unknown { return this._data; }
  get origin(): string { return this._origin; }
  get lastEventId(): string { return this._lastEventId; }
  get source(): unknown { return this._source; }
  get ports(): unknown { return this._ports; }
}

/// How a WebSocket died: its code says whether it was clean.
interface CloseEventInit extends EventInit {
  code?: unknown;
  reason?: unknown;
  wasClean?: unknown;
}
class CloseEvent extends Event {
  declare _code: unknown;
  declare _reason: string;
  declare _wasClean: boolean;
  constructor(type: string, options?: CloseEventInit) {
    super(type, options);
    const o: CloseEventInit = options ?? {};
    this._code = o.code === undefined ? 0 : o.code;
    this._reason = o.reason === undefined ? "" : String(o.reason);
    this._wasClean = Boolean(o.wasClean);
  }
  get code(): unknown { return this._code; }
  get reason(): string { return this._reason; }
  get wasClean(): boolean { return this._wasClean; }
}

/// A script failure carried as an event, for parity with the platform's error events.
interface ErrorEventInit extends EventInit {
  message?: unknown;
  filename?: unknown;
  lineno?: unknown;
  colno?: unknown;
  error?: unknown;
}
class ErrorEvent extends Event {
  declare _message: string;
  declare _filename: string;
  declare _lineno: unknown;
  declare _colno: unknown;
  declare _error: unknown;
  constructor(type: string, options?: ErrorEventInit) {
    super(type, options);
    const o: ErrorEventInit = options ?? {};
    this._message = o.message === undefined ? "" : String(o.message);
    this._filename = o.filename === undefined ? "" : String(o.filename);
    this._lineno = o.lineno === undefined ? 0 : o.lineno;
    this._colno = o.colno === undefined ? 0 : o.colno;
    this._error = o.error === undefined ? null : o.error;
  }
  get message(): string { return this._message; }
  get filename(): string { return this._filename; }
  get lineno(): unknown { return this._lineno; }
  get colno(): unknown { return this._colno; }
  get error(): unknown { return this._error; }
}

interface AddEventListenerOptions {
  capture?: unknown;
  once?: unknown;
  signal?: AbortSignal | null;
}
interface EventListenerEntry {
  fn: EventListener;
  capture: boolean;
  once: boolean;
  signal: AbortSignal | null;
  removed: boolean;
  handler?: boolean;
}
const _eventHandlers = new WeakMap<EventTarget, Map<string, unknown>>();
const _getHandler = (target: EventTarget, type: string): unknown =>
  _eventHandlers.get(target)?.get(type) ?? null;
const _setHandler = (target: EventTarget, type: string, value: unknown): void => {
  let map = _eventHandlers.get(target);
  if (map === undefined) {
    map = new Map();
    _eventHandlers.set(target, map);
  }
  const retained = (typeof value === "object" && value !== null) || typeof value === "function" ? value : null;
  const prev = map.get(type) ?? null;
  map.set(type, retained);
  const listeners = _etMap(target);
  const list = listeners.get(type);
  if (retained === null) {
    if (list !== undefined) {
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].handler) {
          list[i].removed = true;
          list.splice(i, 1);
        }
      }
    }
    return;
  }
  if (prev === null || !list?.some((e) => e.handler && !e.removed)) {
    const next = list ?? [];
    if (list === undefined) listeners.set(type, next);
    next.push({ fn: null as unknown as EventListener, capture: false, once: false, signal: null, removed: false, handler: true });
  }
};
/// Listeners by type; each entry is {fn, capture, once, signal, removed}.
const _etListeners = new WeakMap<EventTarget, Map<string, EventListenerEntry[]>>();
const _etMap = (target: EventTarget): Map<string, EventListenerEntry[]> => {
  let map = _etListeners.get(target);
  if (map === undefined) {
    map = new Map();
    _etListeners.set(target, map);
  }
  return map;
};
class EventTarget {
  declare [Symbol.toStringTag]: string;
  constructor() {
    _etListeners.set(this, new Map());
  }
  addEventListener(type: string, callback: unknown, options?: boolean | AddEventListenerOptions): void {
    type = String(type);
    if (callback === null || callback === undefined) return;
    const callable = typeof callback === "function" ||
      (typeof callback === "object" && typeof (callback as { handleEvent?: unknown }).handleEvent === "function");
    if (!callable) throw new TypeError("The listener must be a function or a handleEvent object");
    let capture = false;
    let once = false;
    let signal: AbortSignal | null = null;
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
    const listeners = _etMap(this);
    let list = listeners.get(type);
    if (list === undefined) {
      list = [];
      listeners.set(type, list);
    }
    for (const e of list) if (e.fn === callback && e.capture === capture) return;
    const entry: EventListenerEntry = { fn: callback as EventListener, capture, once, signal, removed: false };
    list.push(entry);
    if (signal !== null) {
      signal.addEventListener("abort", () => {
        entry.removed = true;
        const at = list.indexOf(entry);
        if (at >= 0) list.splice(at, 1);
      }, { once: true });
    }
  }
  removeEventListener(type: string, callback: unknown, options?: boolean | { capture?: unknown }): void {
    type = String(type);
    if (callback === null || callback === undefined) return;
    let capture = false;
    if (typeof options === "boolean") capture = options;
    else if (options !== null && typeof options === "object") capture = Boolean(options.capture);
    const list = _etMap(this).get(type);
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
  dispatchEvent(event: Event): boolean {
    if (!(event instanceof Event)) throw new TypeError("dispatchEvent requires an Event");
    const listeners = _etMap(this);
    const list = (listeners.get(event.type) ?? []).slice();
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
    const errors: unknown[] = [];
    const ownDesc = Object.getOwnPropertyDescriptor(this, "on" + event.type);
    if (ownDesc !== undefined && "value" in ownDesc && typeof ownDesc.value === "function") {
      try { (ownDesc.value as EventListenerFn).call(globalThis, event); } catch (err) { errors.push(err); }
    }
    for (const e of list) {
      if (e.removed) continue;
      if (event._stopImm) break;
      if (e.handler) {
        const handler = _getHandler(this, event.type);
        if (typeof handler === "function") {
          try { (handler as EventListenerFn).call(globalThis, event); } catch (err) { errors.push(err); }
        }
        continue;
      }
      if (e.once) {
        e.removed = true;
        const live = listeners.get(event.type);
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
const _DOM_CODE_NAMES: [string, number, string][] = [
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
  declare static INDEX_SIZE_ERR: number;
  declare static DOMSTRING_SIZE_ERR: number;
  declare static HIERARCHY_REQUEST_ERR: number;
  declare static WRONG_DOCUMENT_ERR: number;
  declare static INVALID_CHARACTER_ERR: number;
  declare static NO_DATA_ALLOWED_ERR: number;
  declare static NO_MODIFICATION_ALLOWED_ERR: number;
  declare static NOT_FOUND_ERR: number;
  declare static NOT_SUPPORTED_ERR: number;
  declare static INUSE_ATTRIBUTE_ERR: number;
  declare static INVALID_STATE_ERR: number;
  declare static SYNTAX_ERR: number;
  declare static INVALID_MODIFICATION_ERR: number;
  declare static NAMESPACE_ERR: number;
  declare static INVALID_ACCESS_ERR: number;
  declare static VALIDATION_ERR: number;
  declare static TYPE_MISMATCH_ERR: number;
  declare static SECURITY_ERR: number;
  declare static NETWORK_ERR: number;
  declare static ABORT_ERR: number;
  declare static URL_MISMATCH_ERR: number;
  declare static QUOTA_EXCEEDED_ERR: number;
  declare static TIMEOUT_ERR: number;
  declare static INVALID_NODE_TYPE_ERR: number;
  declare static DATA_CLONE_ERR: number;
  declare INDEX_SIZE_ERR: number;
  declare DOMSTRING_SIZE_ERR: number;
  declare HIERARCHY_REQUEST_ERR: number;
  declare WRONG_DOCUMENT_ERR: number;
  declare INVALID_CHARACTER_ERR: number;
  declare NO_DATA_ALLOWED_ERR: number;
  declare NO_MODIFICATION_ALLOWED_ERR: number;
  declare NOT_FOUND_ERR: number;
  declare NOT_SUPPORTED_ERR: number;
  declare INUSE_ATTRIBUTE_ERR: number;
  declare INVALID_STATE_ERR: number;
  declare SYNTAX_ERR: number;
  declare INVALID_MODIFICATION_ERR: number;
  declare NAMESPACE_ERR: number;
  declare INVALID_ACCESS_ERR: number;
  declare VALIDATION_ERR: number;
  declare TYPE_MISMATCH_ERR: number;
  declare SECURITY_ERR: number;
  declare NETWORK_ERR: number;
  declare ABORT_ERR: number;
  declare URL_MISMATCH_ERR: number;
  declare QUOTA_EXCEEDED_ERR: number;
  declare TIMEOUT_ERR: number;
  declare INVALID_NODE_TYPE_ERR: number;
  declare DATA_CLONE_ERR: number;
  declare code: number;
  declare [Symbol.toStringTag]: string;
  constructor(message?: unknown, name?: unknown) {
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
interface AbortState {
  aborted: boolean;
  reason: unknown;
}
const _abortStates = new WeakMap<AbortSignal, AbortState>();
const _abortStateOf = (signal: AbortSignal): AbortState => {
  const s = _abortStates.get(signal);
  if (s === undefined) throw new TypeError("Illegal invocation");
  return s;
};
class AbortSignal extends EventTarget {
  constructor() {
    super();
    _abortStates.set(this, { aborted: false, reason: undefined });
  }
  get aborted(): boolean { return _abortStateOf(this).aborted; }
  get reason(): unknown { return _abortStateOf(this).reason; }
  get onabort(): unknown { return _getHandler(this, "abort"); }
  set onabort(fn: unknown) { _setHandler(this, "abort", fn); }
  /// Throws the reason when aborted, for the `signal.throwIfAborted()` guard pattern.
  throwIfAborted(): void {
    const s = _abortStateOf(this);
    if (s.aborted) throw s.reason;
  }
  /// Aborts once; later calls change nothing. Only the runtime calls this.
  _fire(reason?: unknown): boolean {
    const s = _abortStateOf(this);
    if (s.aborted) return false;
    s.aborted = true;
    s.reason = reason === undefined ? new DOMException("The operation was aborted", "AbortError") : reason;
    this.dispatchEvent(new Event("abort"));
    return true;
  }
  /// An already-aborted signal carrying `reason`, for APIs that take an aborted signal.
  static abort(reason?: unknown): AbortSignal {
    const signal = new AbortSignal();
    signal._fire(reason);
    return signal;
  }
  /// A signal that aborts after `ms` milliseconds with a TimeoutError.
  static timeout(ms: number): AbortSignal {
    const signal = new AbortSignal();
    setTimeout(() => {
      signal._fire(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    }, ms);
    return signal;
  }
  /// A signal that follows the first of `signals` to abort, with its reason.
  static any(signals: Iterable<unknown>): AbortSignal {
    const list = [...signals];
    const out = new AbortSignal();
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!(s instanceof AbortSignal)) {
        throw new TypeError(`Incorrect type for array element ${i}: the provided value is not of type 'AbortSignal'.`);
      }
      if (s.aborted) {
        out._fire(s.reason);
        return out;
      }
    }
    for (const s of list) (s as AbortSignal).addEventListener("abort", () => out._fire((s as AbortSignal).reason), { once: true });
    return out;
  }
}

/// The other end of an AbortSignal: `abort` fires it.
const _ctrlSignals = new WeakMap<AbortController, AbortSignal>();
class AbortController {
  declare [Symbol.toStringTag]: string;
  constructor() {
    _ctrlSignals.set(this, new AbortSignal());
  }
  get signal(): AbortSignal {
    const s = _ctrlSignals.get(this);
    if (s === undefined) throw new TypeError("Illegal invocation");
    return s;
  }
  abort(reason?: unknown): void {
    this.signal._fire(reason === undefined ? new DOMException("The operation was aborted", "AbortError") : reason);
  }
}
const _setTag = (proto: object, tag: string): void => {
  Object.defineProperty(proto, Symbol.toStringTag, { value: tag, enumerable: false, writable: true, configurable: true });
};
_setTag(AbortController.prototype, "AbortController");
_setTag(AbortSignal.prototype, "AbortSignal");
_setTag(Event.prototype, "Event");
_setTag(CustomEvent.prototype, "CustomEvent");
_setTag(MessageEvent.prototype, "MessageEvent");
_setTag(CloseEvent.prototype, "CloseEvent");
_setTag(ErrorEvent.prototype, "ErrorEvent");
_setTag(EventTarget.prototype, "EventTarget");
_setTag(DOMException.prototype, "DOMException");

// As on Cloudflare, where nothing tells how long a program has been in memory.
const performance = {
  timeOrigin: 0,
  now() { return Date.now(); },
};
