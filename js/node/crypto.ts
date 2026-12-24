// `node:crypto`, after workerd's own where the host allows it: hashes and HMACs over the SHA
// family, key derivation, randomness and timing-safe comparison. Ciphers, public-key operations
// and key objects stay errors that name the method, as workerd reports them.
import { Buffer } from "node:buffer";
import { invalidArgType, missingArgs, notImplemented, outOfRange, AnyFn, VoidFn } from "node:internal/errors";

type DigestName = "MD5" | "SHA-1" | "SHA-256" | "SHA-384" | "SHA-512";

const _digestName = (algorithm: unknown): DigestName => {
  if (typeof algorithm !== "string") throw invalidArgType("algorithm", "of type string", algorithm);
  const name = algorithm.toLowerCase().replace(/-/g, "");
  if (name === "md5") return "MD5";
  if (name === "sha1") return "SHA-1";
  if (name === "sha256") return "SHA-256";
  if (name === "sha384") return "SHA-384";
  if (name === "sha512") return "SHA-512";
  throw new Error("Digest method not supported");
};

const _asBytes = (data: unknown, name: string): Uint8Array => {
  if (typeof data === "string") return new TextEncoder().encode(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    const view = data as Uint8Array;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  throw invalidArgType(name, "of type string or an instance of Buffer, TypedArray, or DataView", data);
};

const _asKey = (key: unknown, name: string): Uint8Array => {
  if (key instanceof KeyObject && _secrets.has(key)) return _secrets.get(key) as Uint8Array;
  if (typeof key === "string") return new TextEncoder().encode(key);
  if (key instanceof ArrayBuffer) return new Uint8Array(key);
  if (ArrayBuffer.isView(key)) {
    const view = key as Uint8Array;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  throw invalidArgType(name, "of type string or an instance of Buffer, TypedArray, DataView, or KeyObject", key);
};

const _bytesOf = (answer: string | boolean | null, what: string): Uint8Array => {
  if (typeof answer !== "string") throw new Error(what + " failed");
  return Uint8Array.fromBase64(answer);
};

const _encodeDigest = (bytes: Uint8Array, encoding: string | undefined): Buffer | string => {
  if (encoding === undefined) return Buffer.from(bytes);
  const name = encoding.toLowerCase().replace(/-/g, "");
  if (name === "hex") return bytes.toHex();
  if (name === "base64") return bytes.toBase64();
  if (name === "base64url") return bytes.toBase64({ alphabet: "base64url", omitPadding: true });
  if (name === "latin1" || name === "binary") {
    let out = "";
    for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
  }
  const e = new TypeError("Unknown encoding: " + encoding) as Error & { code?: string };
  e.code = "ERR_UNKNOWN_ENCODING";
  throw e;
};

const _join = (chunks: Uint8Array[]): Uint8Array => {
  const total = chunks.reduce((n, chunk) => n + chunk.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
};

const _finalized = (): never => {
  const e = new Error("Digest already called") as Error & { code?: string };
  e.code = "ERR_CRYPTO_HASH_FINALIZED";
  throw e;
};

export class Hash {
  private _name: DigestName;
  private _chunks: Uint8Array[];
  private _done: boolean;
  constructor(algorithm: unknown) {
    this._name = _digestName(algorithm);
    this._chunks = [];
    this._done = false;
  }
  update(data: unknown): this {
    if (this._done) _finalized();
    this._chunks.push(typeof data === "string" ? new TextEncoder().encode(data) : _asBytes(data, "data"));
    return this;
  }
  digest(encoding?: string): Buffer | string {
    if (this._done) _finalized();
    this._done = true;
    const answer = __blade_crypto(_join(this._chunks), "digest", this._name);
    return _encodeDigest(_bytesOf(answer, "Digest"), encoding);
  }
  copy(): Hash {
    if (this._done) _finalized();
    const out = new Hash(this._name);
    out._chunks = this._chunks.slice();
    return out;
  }
}

export class Hmac {
  private _name: DigestName;
  private _key: Uint8Array;
  private _chunks: Uint8Array[];
  private _done: boolean;
  constructor(algorithm: unknown, key: unknown) {
    this._name = _digestName(algorithm);
    this._key = _asKey(key, "key");
    this._chunks = [];
    this._done = false;
  }
  update(data: unknown): this {
    if (this._done) _finalized();
    this._chunks.push(typeof data === "string" ? new TextEncoder().encode(data) : _asBytes(data, "data"));
    return this;
  }
  digest(encoding?: string): Buffer | string {
    if (this._done) _finalized();
    this._done = true;
    const answer = __blade_crypto(_join(this._chunks), "hmac", this._name, this._key.toBase64());
    return _encodeDigest(_bytesOf(answer, "HMAC"), encoding);
  }
}

export const createHash = (algorithm: unknown): Hash => new Hash(algorithm);

export const createHmac = (algorithm: unknown, key: unknown): Hmac => new Hmac(algorithm, key);

export const hash = (algorithm: unknown, data: unknown, encoding?: string): Buffer | string => {
  const digest = new Hash(algorithm);
  digest.update(data);
  return digest.digest(encoding);
};

const _checkSize = (size: unknown, name: string): number => {
  if (typeof size !== "number" || !Number.isInteger(size) || size < 0) {
    throw outOfRange(name, "a non-negative integer", size);
  }
  return size;
};

const _randomBase64 = (count: number): string => {
  let out = "";
  let left = count;
  while (left > 0) {
    const n = Math.min(left, 65536);
    out += __blade_random(n);
    left -= n;
  }
  return out;
};

const _randomBytes = (count: number): Buffer => Buffer.from(Uint8Array.fromBase64(_randomBase64(count)));

export const randomBytes = (size: unknown, callback?: (error: Error | null, bytes?: Buffer) => void): Buffer | undefined => {
  const count = _checkSize(size, "size");
  if (callback === undefined) return _randomBytes(count);
  if (typeof callback !== "function") throw invalidArgType("callback", "of type function", callback);
  queueMicrotask(() => {
    try {
      callback(null, _randomBytes(count));
    } catch (error) {
      callback(error as Error);
    }
  });
  return undefined;
};

export const pseudoRandomBytes = randomBytes;

export const randomUUID = (): string => crypto.randomUUID();

export const getRandomValues = <T extends ArrayBufferView>(view: T): T => crypto.getRandomValues(view);

const _asInt = (value: unknown, name: string): number => {
  if (typeof value !== "number" || !Number.isInteger(value)) throw invalidArgType(name, "an integer", value);
  return value;
};

export const randomInt = (min: unknown, max?: unknown, callback?: (...args: never[]) => void): number | undefined => {
  if (typeof max === "function") {
    callback = max as unknown as VoidFn;
    max = undefined;
  }
  let low: number;
  let high: number;
  if (max === undefined) {
    low = 0;
    high = _asInt(min, "max");
  } else {
    low = _asInt(min, "min");
    high = _asInt(max, "max");
  }
  if (typeof callback !== "function" && callback !== undefined) throw invalidArgType("callback", "of type function", callback);
  if (high <= low) throw outOfRange("max", "greater than min", max ?? min);
  const range = high - low;
  if (range > 2 ** 48) throw outOfRange("max", "at most 2^48 above min", max ?? min);
  const draw = (): number => {
    const bytes = _randomBytes(6);
    let value = 0;
    for (let i = 0; i < 6; i++) value = value * 256 + bytes[i];
    if (value >= 2 ** 48 - (2 ** 48 % range)) return draw();
    return low + (value % range);
  };
  if (callback === undefined) return draw();
  const done = callback as unknown as AnyFn;
  queueMicrotask(() => {
    try {
      done(null, draw());
    } catch (error) {
      done(error as Error);
    }
  });
  return undefined;
};

const _fillTarget = (buffer: unknown, offset: number, size: number): { view: Uint8Array; back: (bytes: Uint8Array) => void } => {
  if (buffer instanceof ArrayBuffer) {
    const view = new Uint8Array(buffer, offset, size);
    return { view, back: (bytes) => view.set(bytes) };
  }
  if (ArrayBuffer.isView(buffer)) {
    const whole = buffer as Uint8Array;
    const view = new Uint8Array(whole.buffer, whole.byteOffset + offset, size);
    return { view, back: (bytes) => view.set(bytes) };
  }
  throw invalidArgType("buffer", "an instance of TypedArray, DataView, ArrayBuffer, or SharedArrayBuffer", buffer);
};

export const randomFillSync = (buffer: unknown, offset = 0, size?: unknown): Uint8Array => {
  const total = (buffer instanceof ArrayBuffer ? buffer.byteLength : (buffer as Uint8Array).byteLength) - offset;
  const count = size === undefined ? total : _asInt(size, "size");
  if (offset < 0 || count < 0 || offset + count > total) throw outOfRange("offset", "within the buffer", offset);
  const { view, back } = _fillTarget(buffer, offset, count);
  back(_randomBytes(count).subarray());
  return view as Uint8Array;
};

export const randomFill = (
  buffer: unknown, offset: unknown, size?: unknown, callback?: (error: Error | null, buffer?: unknown) => void,
): void => {
  if (typeof offset === "function") {
    callback = offset as unknown as AnyFn;
    offset = 0;
    size = undefined;
  } else if (typeof size === "function") {
    callback = size as unknown as AnyFn;
    size = undefined;
  }
  if (typeof callback !== "function") throw invalidArgType("callback", "of type function", callback);
  const done = callback;
  queueMicrotask(() => {
    try {
      done(null, randomFillSync(buffer, (offset as number) ?? 0, size === undefined ? undefined : (size as number)));
    } catch (error) {
      done(error as Error);
    }
  });
};

export const timingSafeEqual = (a: unknown, b: unknown): boolean => {
  const first = _asBytes(a, "a");
  const second = _asBytes(b, "b");
  if (first.length !== second.length) throw new Error("Input buffers must have the same byte length.");
  const answer = __blade_crypto(first, "equal", second.toBase64());
  return answer === true;
};

const _checkDerive = (password: unknown, salt: unknown, iterations: unknown, keylen: unknown, digest: unknown): { pass: Uint8Array; salt: Uint8Array; rounds: number; length: number; name: DigestName } => {
  if (typeof iterations !== "number" || !Number.isInteger(iterations) || iterations <= 0) {
    throw outOfRange("iterations", "a positive integer", iterations);
  }
  if (typeof keylen !== "number" || !Number.isInteger(keylen) || keylen < 0) {
    throw outOfRange("keylen", "a non-negative integer", keylen);
  }
  return { pass: _asKey(password, "password"), salt: _asKey(salt, "salt"), rounds: iterations, length: keylen, name: _digestName(digest) };
};

export const pbkdf2Sync = (password: unknown, salt: unknown, iterations: unknown, keylen: unknown, digest: unknown): Buffer => {
  const { pass, salt: saltBytes, rounds, length, name } = _checkDerive(password, salt, iterations, keylen, digest);
  const answer = __blade_crypto(pass, "pbkdf2", name, saltBytes.toBase64(), rounds, length);
  return Buffer.from(_bytesOf(answer, "pbkdf2"));
};

export const pbkdf2 = (
  password: unknown, salt: unknown, iterations: unknown, keylen: unknown, digest: unknown,
  callback: (error: Error | null, key?: Buffer) => void,
): void => {
  if (typeof callback !== "function") throw invalidArgType("callback", "of type function", callback);
  queueMicrotask(() => {
    try {
      callback(null, pbkdf2Sync(password, salt, iterations, keylen, digest));
    } catch (error) {
      callback(error as Error);
    }
  });
};

const _hkdfSalt = (name: DigestName, salt: Uint8Array): Uint8Array => {
  if (salt.length > 0) return salt;
  const zeros: Record<string, number> = { "SHA-1": 20, "SHA-256": 32, "SHA-384": 48, "SHA-512": 64, "MD5": 16 };
  return new Uint8Array(zeros[name]);
};

export const hkdfSync = (digest: unknown, ikm: unknown, salt: unknown, info: unknown, keylen: unknown): ArrayBuffer => {
  const name = _digestName(digest);
  const length = _asInt(keylen, "keylen");
  if (length < 0) throw outOfRange("keylen", "a non-negative integer", keylen);
  const answer = __blade_crypto(_asKey(ikm, "ikm"), "hkdf", name, _hkdfSalt(name, _asKey(salt, "salt")).toBase64(), _asKey(info, "info").toBase64(), length);
  const bytes = _bytesOf(answer, "hkdf").slice();
  return bytes.buffer;
};

export const hkdf = (
  digest: unknown, ikm: unknown, salt: unknown, info: unknown, keylen: unknown,
  callback: (error: Error | null, key?: ArrayBuffer) => void,
): void => {
  if (typeof callback !== "function") throw invalidArgType("callback", "of type function", callback);
  queueMicrotask(() => {
    try {
      callback(null, hkdfSync(digest, ikm, salt, info, keylen));
    } catch (error) {
      callback(error as Error);
    }
  });
};

export const webcrypto = crypto;
export const subtle = crypto.subtle;
const _CryptoKey = CryptoKey;
export { _CryptoKey as CryptoKey };

export const getHashes = (): string[] => [
  "md4", "md5", "sha1", "sha224", "sha256", "sha384", "sha512", "md5-sha1",
  "RSA-MD5", "RSA-SHA1", "RSA-SHA224", "RSA-SHA256", "RSA-SHA384", "RSA-SHA512",
  "DSA-SHA", "DSA-SHA1", "ecdsa-with-SHA1",
];

export const getCiphers = (): string[] => [
  "AES-128-CBC", "AES-192-CBC", "AES-256-CBC", "AES-128-CTR", "AES-192-CTR", "AES-256-CTR",
  "AES-128-ECB", "AES-192-ECB", "AES-256-ECB", "AES-128-OFB", "AES-192-OFB", "AES-256-OFB",
  "AES-128-GCM", "AES-192-GCM", "AES-256-GCM", "DES-CBC", "DES-ECB", "DES-EDE",
  "DES-EDE-CBC", "DES-EDE3-CBC", "RC2-CBC", "RC4", "aes-128-cbc", "aes-192-cbc",
  "aes-256-cbc", "aes-128-ctr", "aes-192-ctr", "aes-256-ctr", "aes-128-ecb", "aes-192-ecb",
  "aes-256-ecb", "aes-128-ofb", "aes-192-ofb", "aes-256-ofb", "aes-128-gcm", "aes-192-gcm",
  "aes-256-gcm", "des-cbc", "des-ecb", "des-ede", "des-ede-cbc", "des-ede3-cbc", "rc2-cbc",
  "rc4", "aes-256-eax", "aes-128-ccm-bluetooth", "aes-128-gcm-randnonce", "aes-128-gcm-siv",
  "aes-128-ccm-matter", "xchacha20-poly1305", "aes-256-gcm-randnonce", "aes-256-gcm-siv",
  "aes-256-ctr-hmac-sha256", "aes-128-eax", "aes-128-ccm-bluetooth-8", "chacha20-poly1305",
  "aes-256-gcm", "aes-128-ctr-hmac-sha256", "aes-192-gcm", "aes-128-gcm",
];

export const getCurves = (): string[] => ["secp224r1", "prime256v1", "secp384r1", "secp521r1"];

export const getCipherInfo = (): never => {
  throw notImplemented("getCipherInfo");
};

export const fips = true;
export const getFips = (): boolean => fips;
export const setFips = (): never => {
  throw notImplemented("setFips");
};
export const secureHeapUsed = (): { total: number; used: number; utilization: number; min: number } => ({
  total: 0, used: 0, utilization: 0, min: 0,
});
export const setEngine = (): never => {
  throw notImplemented("setEngine");
};

export const constants = {};
const _oneOf = (name: string, value: unknown, list: string[]): void => {
  if (!list.includes(String(value))) {
    const e = new TypeError("The argument '" + name + "' must be one of: " + list.map((v) => "'" + v + "'").join(", ") + ". Received " + String(value)) as Error & { code?: string };
    e.code = "ERR_INVALID_ARG_VALUE";
    throw e;
  }
};

export const createCipher = (): never => {
  throw notImplemented("createCipher");
};
export const createCipheriv = (algorithm: unknown): never => {
  if (typeof algorithm !== "string") throw invalidArgType("algorithm", "of type string", algorithm);
  throw notImplemented("createCipheriv");
};
export const createDecipher = (): never => {
  throw notImplemented("createDecipher");
};
export const createDecipheriv = (algorithm: unknown): never => {
  if (typeof algorithm !== "string") throw invalidArgType("algorithm", "of type string", algorithm);
  throw notImplemented("createDecipheriv");
};
export const createSign = (algorithm: unknown): never => {
  if (typeof algorithm !== "string") throw invalidArgType("algorithm", "of type string", algorithm);
  throw notImplemented("createSign");
};
export const createVerify = (algorithm: unknown): never => {
  if (typeof algorithm !== "string") throw invalidArgType("algorithm", "of type string", algorithm);
  throw notImplemented("createVerify");
};
export const createECDH = (curve: unknown): never => {
  if (typeof curve !== "string") throw invalidArgType("curveName", "of type string", curve);
  throw notImplemented("createECDH");
};
export const createDiffieHellman = (): never => {
  throw notImplemented("createDiffieHellman");
};
export const createDiffieHellmanGroup = (): never => {
  throw notImplemented("createDiffieHellmanGroup");
};
export const getDiffieHellman = (): never => {
  throw notImplemented("getDiffieHellman");
};
export const createSecretKey = (key: unknown, encoding?: string): SecretKeyObject => {
  if (typeof key !== "string" && !(key instanceof ArrayBuffer) && !ArrayBuffer.isView(key)) {
    throw invalidArgType("key", "of type string or an instance of ArrayBuffer, TypedArray, or DataView", key);
  }
  return new SecretKeyObject(_SECRET, typeof key === "string" ? new Uint8Array(Buffer.from(key, encoding)) : _asKey(key, "key").slice());
};
export const createPublicKey = (key: unknown): never => {
  if (typeof key !== "string" && !(key instanceof ArrayBuffer) && !ArrayBuffer.isView(key)) {
    throw invalidArgType("key", "of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView", key);
  }
  throw notImplemented("createPublicKey");
};
export const createPrivateKey = (key: unknown): never => {
  if (typeof key !== "string" && !(key instanceof ArrayBuffer) && !ArrayBuffer.isView(key)) {
    throw invalidArgType("key", "of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView", key);
  }
  throw notImplemented("createPrivateKey");
};
export const publicEncrypt = (key: unknown): never => {
  if (key === undefined) throw missingArgs("key");
  throw notImplemented("publicEncrypt");
};
export const privateDecrypt = (key: unknown): never => {
  if (key === undefined) throw missingArgs("privateKey");
  throw notImplemented("privateDecrypt");
};
export const privateEncrypt = (key: unknown): never => {
  if (key === undefined) throw missingArgs("privateKey");
  throw notImplemented("privateEncrypt");
};
export const publicDecrypt = (key: unknown): never => {
  if (key === undefined) throw missingArgs("key");
  throw notImplemented("publicDecrypt");
};
export const sign = (data: unknown): never => {
  _asBytes(data, "data");
  throw notImplemented("sign");
};
export const verify = (data: unknown): never => {
  _asBytes(data, "data");
  throw notImplemented("verify");
};
export const diffieHellman = (options: unknown): never => {
  if (options === null || typeof options !== "object") throw invalidArgType("options", "of type object", options);
  throw notImplemented("diffieHellman");
};
export const checkPrime = (candidate: unknown): never => {
  if (typeof candidate !== "bigint" && !(candidate instanceof ArrayBuffer) && !ArrayBuffer.isView(candidate)) {
    throw invalidArgType("candidate", "of type bigint or an instance of ArrayBuffer, TypedArray, or DataView", candidate);
  }
  throw notImplemented("checkPrime");
};
export const checkPrimeSync = checkPrime;
export const generatePrime = (): never => {
  throw notImplemented("generatePrime");
};
export const generatePrimeSync = (): never => {
  throw notImplemented("generatePrimeSync");
};
export const generateKey = (): never => {
  throw notImplemented("generateKey");
};
export const generateKeySync = (type: unknown): never => {
  _oneOf("type", type, ["hmac", "aes"]);
  throw notImplemented("generateKeySync");
};
export const generateKeyPair = (): never => {
  throw notImplemented("generateKeyPair");
};
export const generateKeyPairSync = (type: unknown): never => {
  _oneOf("type", type, ["rsa", "ec", "ed25519", "x25519", "dh"]);
  throw notImplemented("generateKeyPairSync");
};
export const scrypt = (password: unknown, _salt?: unknown, _keylen?: unknown, _options?: unknown, _callback?: unknown): never => {
  _asKey(password, "password");
  throw notImplemented("scrypt");
};

export const scryptSync = (password: unknown, _salt?: unknown, _keylen?: unknown, _options?: unknown): never => {
  _asKey(password, "password");
  throw notImplemented("scryptSync");
};

const _SECRET = Symbol("secret");
// Beside the keys, so that printing or copying one does not show it.
const _secrets = new WeakMap<KeyObject, Uint8Array>();
export class KeyObject {
  constructor(from?: unknown) {
    if (from !== _SECRET) throw notImplemented("KeyObject");
  }
}
export class PublicKeyObject extends KeyObject {}
export class PrivateKeyObject extends KeyObject {}
export class SecretKeyObject extends KeyObject {
  constructor(from: unknown, bytes: Uint8Array) {
    super(from);
    _secrets.set(this, bytes);
  }
  get type(): string { return "secret"; }
  get symmetricKeySize(): number { return _asKey(this, "this").length; }
  export(options?: { format?: string }): unknown {
    const bytes = Buffer.from(_asKey(this, "this"));
    return options?.format === "jwk" ? { kty: "oct", ext: true, k: bytes.toString("base64url") } : bytes;
  }
  equals(other: unknown): boolean {
    if (!(other instanceof KeyObject)) throw invalidArgType("otherKeyObject", "an instance of KeyObject", other);
    if (!(other instanceof SecretKeyObject) || other.symmetricKeySize !== this.symmetricKeySize) return false;
    return timingSafeEqual(_asKey(other, "otherKeyObject"), _asKey(this, "this"));
  }
}
export class X509Certificate {
  constructor() {
    throw notImplemented("X509Certificate");
  }
}
export class Certificate {
  constructor() {
    throw notImplemented("Certificate");
  }
}
export const Cipher = function (): never {
  throw notImplemented("Cipher");
};
export const Cipheriv = function (): never {
  throw notImplemented("Cipheriv");
};
export const Decipher = function (): never {
  throw notImplemented("Decipher");
};
export const Decipheriv = function (): never {
  throw notImplemented("Decipheriv");
};
export class DiffieHellman {
  constructor(sizeOrKey: unknown) {
    if (typeof sizeOrKey !== "number" && typeof sizeOrKey !== "string" && !(sizeOrKey instanceof ArrayBuffer) && !ArrayBuffer.isView(sizeOrKey)) {
      throw invalidArgType("sizeOrKey", "one of type number or string or an instance of ArrayBuffer, TypedArray, or DataView", sizeOrKey);
    }
    throw notImplemented("DiffieHellman");
  }
}
export class DiffieHellmanGroup extends DiffieHellman {}
export class ECDH {
  constructor(curve: unknown) {
    if (typeof curve !== "string") throw invalidArgType("curveName", "of type string", curve);
    throw notImplemented("ECDH");
  }
}
export class Sign {
  constructor(algorithm: unknown) {
    if (typeof algorithm !== "string") throw invalidArgType("algorithm", "of type string", algorithm);
    throw notImplemented("Sign");
  }
}
export class Verify {
  constructor(algorithm: unknown) {
    if (typeof algorithm !== "string") throw invalidArgType("algorithm", "of type string", algorithm);
    throw notImplemented("Verify");
  }
}

const _namespace = {
  createHash, createHmac, hash, randomBytes, pseudoRandomBytes, randomUUID, getRandomValues,
  randomInt, randomFill, randomFillSync, timingSafeEqual, pbkdf2, pbkdf2Sync, hkdf, hkdfSync,
  webcrypto, subtle, CryptoKey, Hash, Hmac, KeyObject, PublicKeyObject, PrivateKeyObject,
  SecretKeyObject, X509Certificate, Certificate, Cipher, Cipheriv, Decipher, Decipheriv,
  DiffieHellman, DiffieHellmanGroup, ECDH, Sign, Verify, getHashes, getCiphers, getCurves,
  getCipherInfo, fips, getFips, setFips, secureHeapUsed, setEngine, constants,
  createCipher, createCipheriv, createDecipher, createDecipheriv, createSign, createVerify,
  createECDH, createDiffieHellman, createDiffieHellmanGroup, getDiffieHellman, createSecretKey,
  createPublicKey, createPrivateKey, publicEncrypt, privateDecrypt, privateEncrypt, publicDecrypt,
  sign, verify, diffieHellman, checkPrime, checkPrimeSync, generatePrime, generatePrimeSync,
  generateKey, generateKeySync, generateKeyPair, generateKeyPairSync, scrypt, scryptSync,
};

export default _namespace;
