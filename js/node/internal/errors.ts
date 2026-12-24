// Shared error helpers for the `node:` modules. Every error carries the code that Node and
// workerd report for it, so packages can branch on it; messages match where they are stable.
export interface CodedError extends Error {
  code?: string;
}

/// The symbol `util.inspect` looks for; a unique symbol keeps it out of numeric indexing.
export const inspectCustom: unique symbol = Symbol("nodejs.util.inspect.custom");

/// Callables the modules pass around, as named interfaces: inline function types do not survive
/// type stripping in `as` casts or inside parentheses.
export interface AnyFn {
  (...args: unknown[]): unknown;
}
export interface VoidFn {
  (...args: unknown[]): void;
}
export interface Thunk {
  (): unknown;
}

const _coded = (code: string | null, message: string, Base: new (message?: string) => Error = Error): CodedError => {
  const e = new Base(message) as CodedError;
  if (code !== null) e.code = code;
  return e;
};

export const notImplemented = (name: string): CodedError =>
  _coded("ERR_METHOD_NOT_IMPLEMENTED", "The " + name + " method is not implemented");

/// `value` as the message's Received part: Node quotes strings and names instances.
const _received = (value: unknown): string => {
  if (typeof value === "string") return "'" + value + "'";
  if (value === null) return "null";
  if (typeof value === "object") {
    const name = (value as object).constructor?.name;
    return name && name !== "Object" ? "an instance of " + name : "an instance of Object";
  }
  if (typeof value === "function") return "function " + ((value as Function).name || "(anonymous)");
  return String(value);
};

/// What an aborted wait rejects with: the reason when it is already an abort, else a fresh one.
/// Node and workerd ignore a custom reason here and report the generic abort.
export const abortError = (reason: unknown): unknown =>
  reason instanceof DOMException && (reason as DOMException).name === "AbortError"
    ? reason
    : new DOMException("The operation was aborted.", "AbortError");

export const invalidArgType = (name: string, expected: string, actual: unknown): TypeError =>
  _coded("ERR_INVALID_ARG_TYPE", "The \"" + name + "\" argument must be " + expected + ". Received " + _received(actual), TypeError) as TypeError;

export const missingArgs = (...names: string[]): TypeError =>
  _coded("ERR_MISSING_ARGS", names.map((n) => "The \"" + n + "\" argument must be specified").join(", "), TypeError) as TypeError;

export const invalidArgValue = (name: string, value: unknown, reason = "is invalid"): TypeError =>
  _coded("ERR_INVALID_ARG_VALUE", "The argument '" + name + "' " + reason + ". Received " + _received(value), TypeError) as TypeError;

export const outOfRange = (name: string, range: string, value: unknown): RangeError =>
  _coded("ERR_OUT_OF_RANGE", "The value of \"" + name + "\" is out of range. It must be " + range + ". Received " + _received(value), RangeError) as RangeError;

export const unknownEncoding = (encoding: unknown): TypeError =>
  _coded("ERR_UNKNOWN_ENCODING", "Unknown encoding: " + String(encoding), TypeError) as TypeError;

export const validateString = (value: unknown, name: string): void => {
  if (typeof value !== "string") throw invalidArgType(name, "of type string", value);
};

export const validateNumber = (value: unknown, name: string): void => {
  if (typeof value !== "number") throw invalidArgType(name, "of type number", value);
};

export const validateInteger = (value: unknown, name: string): void => {
  if (typeof value !== "number" || !Number.isInteger(value)) throw invalidArgType(name, "an integer", value);
};

export const validateObject = (value: unknown, name: string): void => {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) {
    throw invalidArgType(name, "of type object", value);
  }
};

export const validateFunction = (value: unknown, name: string): void => {
  if (typeof value !== "function") throw invalidArgType(name, "of type function", value);
};

export const validateOneOf = (value: unknown, name: string, oneOf: string[]): void => {
  if (!oneOf.includes(String(value))) throw invalidArgValue(name, value, "must be one of: " + oneOf.map((v) => "'" + v + "'").join(", "));
};

export default {
  notImplemented, invalidArgType, missingArgs, invalidArgValue, outOfRange, unknownEncoding,
  validateString, validateNumber, validateInteger, validateObject, validateFunction, validateOneOf,
  inspectCustom,
};
