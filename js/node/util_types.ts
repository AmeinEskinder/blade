// `node:util/types`: `types` of `node:util` as a module.
import { types } from "node:util";

export const {
  isDate, isMap, isSet, isRegExp, isPromise, isArrayBuffer, isSharedArrayBuffer, isArrayBufferView, isTypedArray,
  isDataView, isUint8Array, isInt8Array, isUint8ClampedArray, isInt16Array, isUint16Array, isInt32Array,
  isUint32Array, isFloat32Array, isFloat64Array, isBigInt64Array, isBigUint64Array, isBoxedPrimitive,
  isAnyArrayBuffer, isArgumentsObject, isAsyncFunction, isGeneratorFunction, isGeneratorObject, isNativeError,
  isMapIterator, isSetIterator, isWeakMap, isWeakSet, isSymbolObject, isStringObject, isNumberObject,
  isBooleanObject, isBigIntObject, isProxy, isExternal, isKeyObject, isCryptoKey, isBuffer,
} = types;

export default types;
