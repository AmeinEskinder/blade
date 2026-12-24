// `node:util`, after Node's own: formatting, inspection, callbacks and parsing. What workerd
// has but needs the platform for stays a named error; everything listed here runs anywhere.
import { deepEqual as _deepEqual } from "node:internal/equal";
import { inspectCustom } from "node:internal/errors";
import { constants as _osConstants } from "node:os";
import { Buffer as _Buffer } from "node:buffer";
import {
  invalidArgType, invalidArgValue, notImplemented, outOfRange, validateFunction, validateObject, validateString,
  AnyFn,
} from "node:internal/errors";

export interface InspectOptions {
  showHidden?: boolean;
  depth?: number | null;
  colors?: boolean;
  getters?: boolean | "get" | "set";
  maxArrayLength?: number | null;
  maxStringLength?: number | null;
  breakLength?: number;
  compact?: boolean | number;
  sorted?: boolean | ((a: string | symbol, b: string | symbol) => number);
  numericSeparator?: boolean;
  showProxy?: boolean;
}

const _defaults = (): Required<InspectOptions> => ({
  showHidden: false, depth: 2, colors: false, getters: false, maxArrayLength: 100, maxStringLength: 10000,
  breakLength: 128, compact: 3, sorted: false, numericSeparator: false, showProxy: false,
});

const _optionsOf = (options?: InspectOptions | number | null): Required<InspectOptions> => {
  const out = _defaults();
  if (typeof options === "number" || options === null) {
    if (typeof options === "number") out.depth = options;
    return out;
  }
  if (options === undefined) return out;
  validateObject(options, "options");
  for (const key of Object.keys(options) as Array<keyof InspectOptions>) {
    if ((options as Record<string, unknown>)[key] !== undefined) {
      (out as Record<string, unknown>)[key] = (options as Record<string, unknown>)[key];
    }
  }
  if (out.depth === null) out.depth = null;
  return out;
};

// ---------------------------------------------------------------------------
// Strings
// ---------------------------------------------------------------------------

const _quote = (text: string, maxLength: number | null): string => {
  let out = "'";
  const limit = maxLength ?? 10000;
  let shown = text;
  let cut = 0;
  if (shown.length > limit) {
    shown = shown.slice(0, limit);
    cut = text.length - limit;
  }
  for (let i = 0; i < shown.length; i++) {
    const code = shown.charCodeAt(i);
    if (code === 39) out += "\\'";
    else if (code === 92) out += "\\\\";
    else if (code === 8) out += "\\b";
    else if (code === 9) out += "\\t";
    else if (code === 10) out += "\\n";
    else if (code === 12) out += "\\f";
    else if (code === 13) out += "\\r";
    else if (code === 11) out += "\\v";
    else if (code === 0 && (i + 1 >= shown.length || shown[i + 1] < "0" || shown[i + 1] > "9")) out += "\\0";
    else if (code < 32 || (code >= 127 && code <= 159)) {
      out += code < 256 ? "\\x" + code.toString(16).padStart(2, "0") : "\\u" + code.toString(16).padStart(4, "0");
    }
    else out += shown[i];
  }
  out += "'";
  if (cut > 0) out += " ... " + cut + " more characters";
  return out;
};

const _number = (n: number, numericSeparator: boolean): string => {
  if (Object.is(n, -0)) return "-0";
  let text = String(n);
  if (numericSeparator && Number.isFinite(n) && text.indexOf("e") < 0) {
    const [int, frac] = text.split(".");
    text = int.replace(/\B(?=(\d{3})+(?!\d))/g, "_") + (frac === undefined ? "" : "." + frac);
  }
  return text;
};

const _functionName = (fn: AnyFn): string => {
  const text = Function.prototype.toString.call(fn);
  const isAsync = text.startsWith("async ");
  const isGenerator = (isAsync ? text.slice(6) : text).startsWith("function*");
  const isClass = /^\s*class[\s{]/.test(text);
  const name = (fn as { name?: string }).name ?? "";
  const shown = name === "" ? "(anonymous)" : ": " + name;
  if (isClass) return "[class " + (name === "" ? "(anonymous)" : name) + "]";
  if (isAsync && isGenerator) return "[AsyncGeneratorFunction" + shown + "]";
  if (isAsync) return "[AsyncFunction" + shown + "]";
  if (isGenerator) return "[GeneratorFunction" + shown + "]";
  return "[Function" + shown + "]";
};

interface InspectState {
  options: Required<InspectOptions>;
  stack: unknown[];
  refs: Map<unknown, number>;
  level: number;
}

const _child = (state: InspectState): InspectState => ({ options: state.options, stack: state.stack, refs: state.refs, level: state.level + 1 });

const _stylize = (text: string, style: "special" | "number" | "boolean" | "undefined" | "null" | "string" | "symbol" | "date" | "regexp" | "bigint", options: Required<InspectOptions>): string => {
  if (!options.colors) return text;
  const codes: Record<string, [string, string]> = {
    special: ["36", "39"], number: ["33", "39"], bigint: ["33", "39"], boolean: ["33", "39"],
    undefined: ["90", "39"], null: ["1", "22"], string: ["32", "39"], symbol: ["32", "39"],
    date: ["35", "39"], regexp: ["31", "39"],
  };
  const [open, close] = codes[style];
  return "[" + open + "m" + text + "[" + close + "m";
};

const _inspectValue = (value: unknown, depth: number | null, state: InspectState): string => {
  const options = state.options;
  if (value === undefined) return _stylize("undefined", "undefined", options);
  if (value === null) return _stylize("null", "null", options);
  if (typeof value === "string") return _stylize(_quote(value, options.maxStringLength), "string", options);
  if (typeof value === "number") return _stylize(_number(value, options.numericSeparator), "number", options);
  if (typeof value === "bigint") return _stylize(String(value) + "n", "bigint", options);
  if (typeof value === "boolean") return _stylize(String(value), "boolean", options);
  if (typeof value === "symbol") return _stylize(String(value), "symbol", options);
  if (typeof value === "function") return _functionName(value as unknown as AnyFn);
  const custom = (value as Record<symbol, unknown>)[inspectCustom];
  if (typeof custom === "function") {
    try {
      const text = (custom as unknown as AnyFn).call(value, depth, options);
      if (typeof text === "string") return text;
      return _inspectValue(text, depth, state);
    } catch { /* a throwing custom inspect falls back to the default */ }
  }
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isNaN(time)
      ? _stylize("Invalid Date", "date", options)
      : _stylize(value.toISOString(), "date", options);
  }
  if (value instanceof RegExp) return _stylize(String(value), "regexp", options);
  if (value instanceof Error) {
    const stack = (value as Error).stack;
    return typeof stack === "string" && stack !== "" ? stack : value.name + ": " + value.message;
  }
  if (typeof Promise !== "undefined" && value instanceof Promise) return "Promise { <pending> }";
  if (value instanceof Number || value instanceof String || value instanceof Boolean || value instanceof BigInt) {
    return "[" + (value as object).constructor.name + ": " + _inspectValue((value as { valueOf(): unknown }).valueOf(), depth, state) + "]";
  }
  if (typeof value !== "object") return String(value);
  const at = state.stack.indexOf(value);
  if (at >= 0) {
    let id = state.refs.get(value);
    if (id === undefined) { id = state.refs.size + 1; state.refs.set(value, id); }
    return _stylize("[Circular *" + id + "]", "special", options);
  }
  if (depth !== null && depth < 0) {
    return _stylize(Array.isArray(value) ? "[Array]" : "[Object]", "special", options);
  }
  const childDepth = depth === null ? null : depth - 1;
  const child = _child(state);
  state.stack.push(value);
  try {
    if (ArrayBuffer.isView(value)) return _inspectArray(value as unknown as ArrayLike<unknown> & { length: number }, childDepth, child, (value as object).constructor.name);
    if (value instanceof ArrayBuffer) {
      return "ArrayBuffer { byteLength: " + value.byteLength + " }";
    }
    if (value instanceof Map) return _inspectMap(value, childDepth, child);
    if (value instanceof Set) return _inspectSet(value, childDepth, child);
    if (value instanceof WeakMap) return _stylize("WeakMap { <items unknown> }", "special", options);
    if (value instanceof WeakSet) return _stylize("WeakSet { <items unknown> }", "special", options);
    if (Array.isArray(value)) return _inspectArray(value, childDepth, child, null);
    return _inspectObject(value as Record<string | symbol, unknown>, childDepth, child);
  } finally {
    state.stack.pop();
  }
};

const _keyText = (key: string | symbol, state: InspectState): string => {
  if (typeof key === "symbol") return String(key);
  if (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key)) return key;
  return _quote(key, state.options.maxStringLength);
};

const _entriesOf = (value: object, state: InspectState): Array<[string | symbol, unknown, boolean]> => {
  const options = state.options;
  const out: Array<[string | symbol, unknown, boolean]> = [];
  const names = options.showHidden ? Object.getOwnPropertyNames(value) : Object.keys(value);
  for (const name of names) {
    let loaded: unknown;
    let failed = false;
    if (options.getters === true || options.getters === undefined) {
      try { loaded = (value as Record<string, unknown>)[name]; } catch { failed = true; loaded = undefined; }
    } else {
      const descriptor = Object.getOwnPropertyDescriptor(value, name);
      if (descriptor !== undefined && (typeof descriptor.get === "function" || typeof descriptor.set === "function")) {
        if (options.getters === "get" && typeof descriptor.get === "function") out.push([name, "[Getter]", false]);
        else if (options.getters === "set" && typeof descriptor.set === "function") out.push([name, "[Setter]", false]);
        else if (typeof descriptor.get === "function" && typeof descriptor.set === "function") out.push([name, "[Getter/Setter]", false]);
        else if (typeof descriptor.get === "function") out.push([name, "[Getter]", false]);
        else out.push([name, "[Setter]", false]);
        continue;
      }
      try { loaded = (value as Record<string, unknown>)[name]; } catch { failed = true; loaded = undefined; }
    }
    out.push([name, failed ? "[Getter]" : loaded, failed]);
  }
  const symbols = options.showHidden
    ? Object.getOwnPropertySymbols(value)
    : Object.getOwnPropertySymbols(value).filter((s) => Object.getOwnPropertyDescriptor(value, s)?.enumerable);
  for (const symbol of symbols) {
    try { out.push([symbol, (value as Record<symbol, unknown>)[symbol], false]); }
    catch { out.push([symbol, "[Getter]", true]); }
  }
  if (options.sorted === true) {
    out.sort(([a], [b]) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0));
  } else if (typeof options.sorted === "function") {
    out.sort(([a], [b]) => ((options.sorted as unknown as AnyFn)(a, b) as number));
  }
  return out;
};

const _block = (head: string, items: string[], state: InspectState): string => {
  const closer = head.endsWith("{") ? "}" : head.endsWith("[") ? "]" : "";
  if (items.length === 0) return head + closer;
  const single = head + " " + items.join(", ") + (closer === "" ? "" : " " + closer);
  if (state.options.compact !== false && single.length <= state.options.breakLength) return single;
  const pad = "  ".repeat(state.level + 1);
  const closePad = "  ".repeat(state.level);
  return head + "\n" + pad + items.join(",\n" + pad) + "\n" + closePad + closer;
};

const _inspectObject = (value: Record<string | symbol, unknown>, depth: number | null, state: InspectState): string => {
  const ctor = (value as object).constructor;
  const prefix = Object.getPrototypeOf(value) === null ? "[Object: null prototype] " : "";
  const head = ctor === undefined || ctor === Object || (ctor as { name?: string }).name === undefined
    ? "{"
    : (ctor as { name: string }).name + " {";
  const items = _entriesOf(value, state).map(([key, entry, failed]) =>
    _keyText(key, state) + ": " + (failed ? _stylize("[Getter]", "special", state.options) : _inspectValue(entry, depth, state)));
  if (state.refs.has(value)) {
    return _stylize("<ref *" + state.refs.get(value) + ">", "special", state.options) + " " + prefix + _block(head, items, state);
  }
  return prefix + _block(head, items, state);
};

const _inspectArray = (value: ArrayLike<unknown> & { length: number }, depth: number | null, state: InspectState, name: string | null): string => {
  const max = state.options.maxArrayLength ?? 100;
  const shown = Math.min(value.length, max);
  const items: string[] = [];
  let holes = 0;
  const flushHoles = (): void => {
    if (holes > 0) {
      items.push(_stylize("<" + holes + " empty item" + (holes === 1 ? "" : "s") + ">", "special", state.options));
      holes = 0;
    }
  };
  for (let i = 0; i < shown; i++) {
    if (!(i in Object(value)) && Array.isArray(value)) holes++;
    else { flushHoles(); items.push(_inspectValue(value[i], depth, state)); }
  }
  flushHoles();
  if (value.length > max) items.push("... " + (value.length - max) + " more item" + (value.length - max === 1 ? "" : "s"));
  const extra = _entriesOf(value, state).filter(([key]) => typeof key === "symbol" || (typeof key === "string" && !/^\d+$/.test(key)));
  for (const [key, entry, failed] of extra) {
    items.push(_keyText(key, state) + ": " + (failed ? _stylize("[Getter]", "special", state.options) : _inspectValue(entry, depth, state)));
  }
  const head = name === null ? "[" : name + "(" + value.length + ") [";
  return _block(head, items, state);
};

const _inspectMap = (value: Map<unknown, unknown>, depth: number | null, state: InspectState): string => {
  const max = state.options.maxArrayLength ?? 100;
  const entries = [...value];
  const items = entries.slice(0, max).map(([key, entry]) =>
    _inspectValue(key, depth, state) + " => " + _inspectValue(entry, depth, state));
  if (entries.length > max) items.push("... " + (entries.length - max) + " more item" + (entries.length - max === 1 ? "" : "s"));
  return _block("Map(" + value.size + ") {", items, state);
};

const _inspectSet = (value: Set<unknown>, depth: number | null, state: InspectState): string => {
  const max = state.options.maxArrayLength ?? 100;
  const entries = [...value];
  const items = entries.slice(0, max).map((entry) => _inspectValue(entry, depth, state));
  if (entries.length > max) items.push("... " + (entries.length - max) + " more item" + (entries.length - max === 1 ? "" : "s"));
  return _block("Set(" + value.size + ") {", items, state);
};

export const inspect = (value: unknown, options?: InspectOptions | number | null): string => {
  const state: InspectState = { options: _optionsOf(options), stack: [], refs: new Map(), level: 0 };
  return _inspectValue(value, state.options.depth, state);
};
(inspect as unknown as Record<string, unknown>).custom = inspectCustom;

const _formatState = (options: InspectOptions | undefined): InspectState => ({
  options: _optionsOf(options ?? {}), stack: [], refs: new Map(), level: 0,
});

const _formatArgs = (options: InspectOptions | undefined, args: unknown[]): string => {
  if (args.length === 0) return "";
  const state = _formatState(options);
  const first = args[0];
  if (typeof first !== "string") return args.map((v) => typeof v === "string" ? v : _inspectValue(v, state.options.depth, state)).join(" ");
  let out = "";
  let i = 1;
  for (let at = 0; at < first.length; at++) {
    if (first[at] === "%" && at + 1 < first.length) {
      const spec = first[at + 1];
      if (spec === "%") { out += i < args.length ? "%" : "%%"; at++; continue; }
      if (spec !== "s" && spec !== "d" && spec !== "i" && spec !== "f" && spec !== "j" && spec !== "o" && spec !== "O" && spec !== "c") {
        out += "%" + spec;
        at++;
        continue;
      }
      const value = args[i++];
      if (value === undefined && i > args.length) { out += "%" + spec; continue; }
      if (spec === "s") out += String(value);
      else if (spec === "d") out += String(Number(value));
      else if (spec === "i") out += String(parseInt(String(value), 10));
      else if (spec === "f") out += String(parseFloat(String(value)));
      else if (spec === "j") {
        try { out += JSON.stringify(value); } catch { out += "[Circular]"; }
      }
      else if (spec === "o") out += _inspectValue(value, 4, { options: { ...state.options, showHidden: true }, stack: [], refs: new Map(), level: 0 });
      else if (spec === "O") out += _inspectValue(value, state.options.depth, _child(state));
      else if (spec === "c") { /* styling is ignored, the argument is consumed */ }
      else out += "%" + spec;
      at++;
      continue;
    }
    out += first[at];
  }
  for (; i < args.length; i++) {
    const value = args[i];
    out += " " + (typeof value === "string" ? value : _inspectValue(value, state.options.depth, _child(state)));
  }
  return out;
};

export const format = (...args: unknown[]): string => _formatArgs(undefined, args);
export const formatWithOptions = (options: InspectOptions | undefined, ...args: unknown[]): string => _formatArgs(options, args);

// ---------------------------------------------------------------------------
// Callbacks
// ---------------------------------------------------------------------------

const promisifyCustom = Symbol("nodejs.util.promisify.custom");

export interface Promisified {
  (...args: never[]): Promise<unknown>;
}
export const promisify = (fn: (...args: never[]) => unknown): (...args: never[]) => Promise<unknown> => {
  validateFunction(fn, "fn");
  const custom = (fn as unknown as Record<symbol, unknown>)[promisifyCustom];
  if (typeof custom === "function") return custom as unknown as Promisified;
  return function (this: unknown, ...args: never[]): Promise<unknown> {
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    (fn as unknown as AnyFn).call(this, ...args, (error: unknown, ...values: unknown[]) => {
      if (error !== null && error !== undefined) reject(error);
      else resolve(values[0]);
    });
    return promise;
  };
};
(promisify as unknown as Record<string, unknown>).custom = promisifyCustom;

export const callbackify = (fn: (...args: never[]) => unknown): (...args: never[]) => void => {
  validateFunction(fn, "fn");
  return function (this: unknown, ...args: unknown[]): void {
    const callback = args.pop() as unknown as AnyFn;
    if (typeof callback !== "function") throw invalidArgType("callback", "of type function", callback);
    Promise.resolve()
      .then(() => (fn as unknown as AnyFn).call(this, ...args))
      .then(
        (result) => callback(null, result),
        (error) => callback(error ?? new Error("Promise was rejected with falsy value")),
      );
  };
};

export const inherits = (ctor: new (...args: never[]) => unknown, superCtor: new (...args: never[]) => unknown): void => {
  validateFunction(ctor, "ctor");
  validateFunction(superCtor, "superCtor");
  Object.setPrototypeOf(ctor, superCtor);
  (ctor as unknown as Record<string, unknown>).super_ = superCtor;
  Object.setPrototypeOf(ctor.prototype, superCtor.prototype);
};

interface DeprecatedFn {
  (...args: never[]): unknown;
}
export const deprecate = <T extends DeprecatedFn>(fn: T, message: string, code?: string): T => {
  validateFunction(fn, "fn");
  validateString(message, "message");
  let warned = false;
  const warnedCode = code;
  const wrapped = function (this: unknown, ...args: never[]): unknown {
    if (!warned) {
      warned = true;
      console.error("DeprecationWarning" + (warnedCode === undefined ? "" : " [" + warnedCode + "]") + ": " + message);
    }
    return (fn as unknown as AnyFn).call(this, ...args);
  };
  return wrapped as T;
};

export const debuglog = (section: string, callback?: (fn: (message: string, ...args: unknown[]) => void) => void): (message: string, ...args: unknown[]) => void => {
  validateString(section, "section");
  const enabled = (): boolean => {
    const proc = (globalThis as Record<string, unknown>).process;
    const flag = typeof proc === "object" && proc !== null && "env" in proc ? proc.env : undefined;
    const vars = typeof flag === "object" && flag !== null && "NODE_DEBUG" in flag ? flag.NODE_DEBUG : undefined;
    if (typeof vars !== "string") return false;
    const want = section.toUpperCase();
    return vars.toUpperCase().split(/[\s,]+/).some((part) => part === "*" || part === want || (part.endsWith("*") && want.startsWith(part.slice(0, -1))));
  };
  const debug = (message: string, ...args: unknown[]): void => {
    if (enabled()) console.error(section + " 1: " + format(message, ...args));
  };
  if (callback !== undefined) {
    validateFunction(callback, "callback");
    callback(debug);
  }
  return debug;
};

export const debug = debuglog;
export const log = (...args: unknown[]): void => {
  console.log(new Date().toUTCString() + " - " + format(...args));
};

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

export const isDeepStrictEqual = (a: unknown, b: unknown): boolean => _deepEqual(a, b, false);

export const isArray = Array.isArray;
export const isBoolean = (v: unknown): boolean => typeof v === "boolean";
export const isNull = (v: unknown): boolean => v === null;
export const isNullOrUndefined = (v: unknown): boolean => v === null || v === undefined;
export const isNumber = (v: unknown): boolean => typeof v === "number";
export const isObject = (v: unknown): boolean => v !== null && typeof v === "object";
export const isPrimitive = (v: unknown): boolean => v === null || (typeof v !== "object" && typeof v !== "function");
export const isString = (v: unknown): boolean => typeof v === "string";
export const isSymbol = (v: unknown): boolean => typeof v === "symbol";
export const isUndefined = (v: unknown): boolean => v === undefined;
export const isFunction = (v: unknown): boolean => typeof v === "function";
export const isDate = (v: unknown): boolean => v instanceof Date;
export const isError = (v: unknown): boolean => v instanceof Error;
export const isRegExp = (v: unknown): boolean => v instanceof RegExp;

export const types = {
  isDate, isMap: (v: unknown): boolean => v instanceof Map, isSet: (v: unknown): boolean => v instanceof Set,
  isRegExp, isPromise: (v: unknown): boolean => v instanceof Promise,
  isArrayBuffer: (v: unknown): boolean => v instanceof ArrayBuffer,
  isSharedArrayBuffer: (v: unknown): boolean => typeof SharedArrayBuffer !== "undefined" && v instanceof SharedArrayBuffer,
  isArrayBufferView: (v: unknown): boolean => ArrayBuffer.isView(v),
  isTypedArray: (v: unknown): boolean => ArrayBuffer.isView(v) && !(v instanceof DataView),
  isDataView: (v: unknown): boolean => v instanceof DataView,
  isUint8Array: (v: unknown): boolean => v instanceof Uint8Array,
  isInt8Array: (v: unknown): boolean => v instanceof Int8Array,
  isUint8ClampedArray: (v: unknown): boolean => v instanceof Uint8ClampedArray,
  isInt16Array: (v: unknown): boolean => v instanceof Int16Array,
  isUint16Array: (v: unknown): boolean => v instanceof Uint16Array,
  isInt32Array: (v: unknown): boolean => v instanceof Int32Array,
  isUint32Array: (v: unknown): boolean => v instanceof Uint32Array,
  isFloat32Array: (v: unknown): boolean => v instanceof Float32Array,
  isFloat64Array: (v: unknown): boolean => v instanceof Float64Array,
  isBigInt64Array: (v: unknown): boolean => v instanceof BigInt64Array,
  isBigUint64Array: (v: unknown): boolean => v instanceof BigUint64Array,
  isBoxedPrimitive: (v: unknown): boolean => v instanceof Number || v instanceof String || v instanceof Boolean || v instanceof BigInt || v instanceof Symbol,
  isAnyArrayBuffer: (v: unknown): boolean => v instanceof ArrayBuffer || (typeof SharedArrayBuffer !== "undefined" && v instanceof SharedArrayBuffer),
  isArgumentsObject: (v: unknown): boolean => Object.prototype.toString.call(v) === "[object Arguments]",
  isAsyncFunction: (v: unknown): boolean => typeof v === "function" && Function.prototype.toString.call(v).startsWith("async ") && !/^\s*class[\s{]/.test(Function.prototype.toString.call(v)),
  isGeneratorFunction: (v: unknown): boolean => typeof v === "function" && Function.prototype.toString.call(v).startsWith("function*"),
  isGeneratorObject: (v: unknown): boolean => v !== null && typeof v === "object" && typeof (v as Generator).next === "function" && typeof (v as Generator).throw === "function",
  isNativeError: (v: unknown): boolean => v instanceof Error,
  isMapIterator: (v: unknown): boolean => Object.prototype.toString.call(v) === "[object Map Iterator]",
  isSetIterator: (v: unknown): boolean => Object.prototype.toString.call(v) === "[object Set Iterator]",
  isWeakMap: (v: unknown): boolean => v instanceof WeakMap,
  isWeakSet: (v: unknown): boolean => v instanceof WeakSet,
  isSymbolObject: (v: unknown): boolean => v instanceof Symbol,
  isStringObject: (v: unknown): boolean => v instanceof String,
  isNumberObject: (v: unknown): boolean => v instanceof Number,
  isBooleanObject: (v: unknown): boolean => v instanceof Boolean,
  isBigIntObject: (v: unknown): boolean => v instanceof BigInt,
  isProxy: (v: unknown): boolean => {
    void v;
    return false;
  },
  isExternal: (_v: unknown): boolean => false,
  isKeyObject: (_v: unknown): boolean => false,
  isCryptoKey: (v: unknown): boolean => v instanceof CryptoKey,
  isBuffer: (v: unknown): boolean => v instanceof _Buffer,
};

export const isBuffer = (v: unknown): boolean => v instanceof _Buffer;

const _errorWithCode = (code: number, syscall: string, extra?: Record<string, unknown>): Error & { code?: string; errno?: number; syscall?: string } => {
  let name = "Error";
  try { name = getSystemErrorName(code); } catch { /* unknown codes stay generic */ }
  const error = new Error(name + ": " + syscall + " failed") as Error & { code?: string; errno?: number; syscall?: string };
  error.code = name === "Error" ? "UNKNOWN" : name;
  error.errno = code;
  error.syscall = syscall;
  Object.assign(error, extra);
  return error;
};

export const _errnoException = (code: number, syscall: string, path?: string): Error => {
  const extra: Record<string, unknown> = {};
  if (path !== undefined) extra.path = path;
  return _errorWithCode(code, syscall, extra);
};

export const _exceptionWithHostPort = (code: number, syscall: string, address?: string, port?: number): Error => {
  return _errorWithCode(code, syscall, { address, port });
};

export const getCallSite = (): never => {
  throw notImplemented("getCallSite");
};

const _TextEncoder = TextEncoder;
const _TextDecoder = TextDecoder;
export { _TextEncoder as TextEncoder, _TextDecoder as TextDecoder };
export const toUSVString = (value: unknown): string => String(value).replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "�");

export const stripVTControlCharacters = (text: unknown): string => {
  validateString(text, "text");
  return (text as string).replace(/[\u001B\u009B][[()\]#;?]*(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PRZcf-ntqry=><]/g, "");
};

const _styles: Record<string, [number, number]> = {
  reset: [0, 0], bold: [1, 22], dim: [2, 22], italic: [3, 23], underline: [4, 24],
  overline: [53, 55], inverse: [7, 27], hidden: [8, 28], strikethrough: [9, 29],
  black: [30, 39], red: [31, 39], green: [32, 39], yellow: [33, 39], blue: [34, 39],
  magenta: [35, 39], cyan: [36, 39], white: [37, 39], gray: [90, 39],
  bgBlack: [40, 49], bgRed: [41, 49], bgGreen: [42, 49], bgYellow: [43, 49],
  bgBlue: [44, 49], bgMagenta: [45, 49], bgCyan: [46, 49], bgWhite: [47, 49], bgGray: [100, 49],
};

export const styleText = (format: string | string[], text: string): string => {
  const formats = Array.isArray(format) ? format : [format];
  let open = "";
  let close = "";
  for (const name of formats) {
    const codes = _styles[name];
    if (codes === undefined) throw invalidArgValue("format", name, "is not a valid style");
    open += "\u001B[" + codes[0] + "m";
    close = "\u001B[" + codes[1] + "m" + close;
  }
  return open + text + close;
};

export const aborted = (signal: unknown, resource: unknown): Promise<unknown> => {
  if (signal === null || typeof signal !== "object" || typeof (signal as AbortSignal).aborted !== "boolean") {
    throw invalidArgType("signal", "an instance of AbortSignal", signal);
  }
  if (typeof resource !== "object" || resource === null) throw invalidArgType("resource", "of type object", resource);
  const target = signal as AbortSignal;
  if (target.aborted) return Promise.resolve(undefined);
  return new Promise<unknown>((resolve) => {
    target.addEventListener("abort", () => resolve({}), { once: true });
  });
};

export const _extend = (target: Record<string, unknown>, ...sources: Array<Record<string, unknown>>): Record<string, unknown> => {
  for (const source of sources) {
    if (source === null || source === undefined) continue;
    for (const key of Object.keys(source)) target[key] = source[key];
  }
  return target;
};

export const getSystemErrorName = (code: unknown): string => {
  if (typeof code !== "number") throw invalidArgType("code", "of type number", code);
  for (const [name, value] of Object.entries(_osConstants.errno)) {
    if (value === code || value === -code) return name;
  }
  throw outOfRange("code", "a known error code", code);
};

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

export interface ParseArgsOption {
  type?: "string" | "boolean";
  short?: string;
  multiple?: boolean;
  default?: string | boolean | Array<string | boolean>;
}

export interface ParseArgsConfig {
  args?: string[];
  strict?: boolean;
  allowPositionals?: boolean;
  tokens?: boolean;
  options?: Record<string, ParseArgsOption>;
}

interface Token {
  kind: "option" | "positional" | "option-terminator";
  index: number;
  name?: string;
  rawName?: string;
  value?: string | boolean;
  inlineValue?: boolean;
}

export const parseArgs = (config?: ParseArgsConfig): { values: Record<string, string | boolean | Array<string | boolean> | undefined>; positionals: string[]; tokens?: Token[] } => {
  const args = config?.args ?? [];
  const strict = config?.strict ?? true;
  const allowPositionals = config?.allowPositionals ?? (config?.strict === false ? true : false);
  const options = config?.options ?? {};
  const values: Record<string, string | boolean | Array<string | boolean> | undefined> = {};
  const positionals: string[] = [];
  const tokens: Token[] = [];
  const shorts: Record<string, string> = {};
  for (const [name, option] of Object.entries(options)) {
    if (option.short !== undefined) {
      if (option.short.length !== 1) throw invalidArgValue("short", option.short, "must be a single character");
      shorts[option.short] = name;
    }
    if (option.default !== undefined) values[name] = option.default;
    else if (option.multiple === true) values[name] = [];
  }
  const setValue = (name: string, value: string | boolean): void => {
    const option = options[name];
    if (option?.multiple === true) {
      if (!Array.isArray(values[name])) values[name] = [];
      (values[name] as Array<string | boolean>).push(value);
    } else {
      values[name] = value;
    }
  };
  const readOption = (name: string, raw: string, index: number, inline: string | undefined, rest: string[]): number => {
    const option = options[name];
    if (option === undefined) {
      if (strict) {
        const e = new Error("Unknown option '" + raw + "'") as Error & { code?: string };
        e.code = "ERR_PARSE_ARGS_UNKNOWN_OPTION";
        throw e;
      }
      tokens.push({ kind: "option", index, name, rawName: raw, value: undefined, inlineValue: inline !== undefined });
      return 0;
    }
    if (option.type === "boolean" || option.type === undefined) {
      if (inline !== undefined && option.type === "boolean") {
        throw invalidArgValue(raw, inline, "does not take a value");
      }
      setValue(name, true);
      tokens.push({ kind: "option", index, name, rawName: raw, value: true, inlineValue: inline !== undefined });
      return 0;
    }
    if (inline !== undefined) {
      setValue(name, inline);
      tokens.push({ kind: "option", index, name, rawName: raw, value: inline, inlineValue: true });
      return 0;
    }
    const next = rest[0];
    if (next === undefined) {
      const e = new Error("Option '" + raw + "' argument missing") as Error & { code?: string };
      e.code = "ERR_PARSE_ARGS_MISSING_OPTION_VALUE";
      throw e;
    }
    setValue(name, next);
    tokens.push({ kind: "option", index, name, rawName: raw, value: next, inlineValue: false });
    return 1;
  };
  let i = 0;
  let endOfOptions = false;
  while (i < args.length) {
    const arg = args[i];
    if (!endOfOptions && arg === "--") {
      endOfOptions = true;
      tokens.push({ kind: "option-terminator", index: i });
      i++;
      continue;
    }
    if (!endOfOptions && arg.startsWith("--")) {
      const body = arg.slice(2);
      const eq = body.indexOf("=");
      if (body.startsWith("no-") && eq < 0) {
        const name = body.slice(3);
        if (options[name]?.type === "boolean" || (strict && options[name] === undefined)) {
          if (options[name] === undefined) {
            const e = new Error("Unknown option '" + arg + "'") as Error & { code?: string };
            e.code = "ERR_PARSE_ARGS_UNKNOWN_OPTION";
            throw e;
          }
          setValue(name, false);
          tokens.push({ kind: "option", index: i, name, rawName: arg, value: false, inlineValue: false });
          i++;
          continue;
        }
      }
      const name = eq < 0 ? body : body.slice(0, eq);
      i += 1 + readOption(name, arg, i, eq < 0 ? undefined : body.slice(eq + 1), args.slice(i + 1));
      continue;
    }
    if (!endOfOptions && arg.startsWith("-") && arg.length > 1) {
      const letters = arg.slice(1);
      const eq = letters.indexOf("=");
      if (eq >= 0) {
        const short = letters.slice(0, eq);
        const name = shorts[short];
        if (name === undefined) {
          if (strict) {
            const e = new Error("Unknown option '-" + short + "'") as Error & { code?: string };
            e.code = "ERR_PARSE_ARGS_UNKNOWN_OPTION";
            throw e;
          }
          tokens.push({ kind: "option", index: i });
          i++;
          continue;
        }
        i += 1 + readOption(name, arg, i, letters.slice(eq + 1), args.slice(i + 1));
        continue;
      }
      if (letters.length === 1 && shorts[letters] !== undefined) {
        const name = shorts[letters];
        if ((options[name]?.type ?? "boolean") === "string") {
          i += 1 + readOption(name, arg, i, undefined, args.slice(i + 1));
        } else {
          i += 1 + readOption(name, arg, i, undefined, []);
        }
        continue;
      }
      let consumed = 0;
      let failed = false;
      for (let j = 0; j < letters.length; j++) {
        const name = shorts[letters[j]];
        if (name === undefined || (options[name]?.type ?? "boolean") !== "boolean") { failed = true; break; }
        readOption(name, arg, i, undefined, []);
        consumed++;
      }
      if (!failed) { i++; continue; }
      const first = shorts[letters[0]];
      if (first !== undefined && (options[first]?.type ?? "boolean") === "string") {
        const inline = letters.length > 1 ? letters.slice(1) : undefined;
        i += 1 + readOption(first, arg, i, inline, args.slice(i + 1));
        continue;
      }
      if (strict) {
        const e = new Error("Unknown option '" + arg + "'") as Error & { code?: string };
        e.code = "ERR_PARSE_ARGS_UNKNOWN_OPTION";
        throw e;
      }
      tokens.push({ kind: "option", index: i });
      i++;
      continue;
    }
    if (!allowPositionals && strict) {
      const e = new Error("Unexpected argument '" + arg + "'") as Error & { code?: string };
      e.code = "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL";
      throw e;
    }
    positionals.push(arg);
    tokens.push({ kind: "positional", index: i, value: arg });
    i++;
  }
  const out: { values: Record<string, string | boolean | Array<string | boolean> | undefined>; positionals: string[]; tokens?: Token[] } = { values, positionals };
  if (config?.tokens === true) out.tokens = tokens;
  return out;
};

// ---------------------------------------------------------------------------
// What the platform would do
// ---------------------------------------------------------------------------

export const getCallSites = (): never => {
  throw notImplemented("getCallSites");
};
export const getSystemErrorMap = (): never => {
  throw notImplemented("getSystemErrorMap");
};
export const getSystemErrorMessage = (): never => {
  throw notImplemented("getSystemErrorMessage");
};
export const transferableAbortSignal = (): never => {
  throw notImplemented("transferableAbortSignal");
};
export const transferableAbortController = (): never => {
  throw notImplemented("transferableAbortController");
};
export const setTraceSigInt = (): never => {
  throw notImplemented("setTraceSigInt");
};
export const diff = (): never => {
  throw notImplemented("diff");
};
export class MIMEType {
  constructor() {
    throw notImplemented("MIMEType");
  }
}
export class MIMEParams {
  constructor() {
    throw notImplemented("MIMEParams");
  }
}
export const parseEnv = (): never => {
  throw notImplemented("parseEnv");
};
export const convertProcessSignalToExitCode = (): never => {
  throw notImplemented("convertProcessSignalToExitCode");
};

const _namespace = {
  format, formatWithOptions, inspect, deprecate, debuglog, debug, log, promisify, callbackify, inherits,
  isDeepStrictEqual, isBuffer, types, TextEncoder, TextDecoder, parseArgs, toUSVString,
  stripVTControlCharacters, styleText, aborted, _extend, _errnoException, _exceptionWithHostPort,
  getSystemErrorName, getCallSite, parseEnv,
  getCallSites, getSystemErrorMap, getSystemErrorMessage, transferableAbortSignal, transferableAbortController,
  setTraceSigInt, diff, MIMEType, MIMEParams, convertProcessSignalToExitCode,
  isArray, isBoolean, isNull, isNullOrUndefined, isNumber, isObject, isPrimitive,
  isString, isSymbol, isUndefined, isFunction, isDate, isError, isRegExp,
};

export default _namespace;
