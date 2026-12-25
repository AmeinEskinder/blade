// CryptoKey: what each algorithm's keys look like, are used for, and are written as.

/// An algorithm's parameters: its name, and whatever else the algorithm reads.
interface KeyAlgorithm {
  name: string;
  [key: string]: unknown;
}
/// Key material: a secret, the public bytes of a curve, or RSA's numbers: n and e, and for a private key d, p, q, dp,
/// dq, qi. The host takes RSA's private keys as `packed`.
interface KeyMaterial {
  secret?: Uint8Array;
  open?: Uint8Array;
  numbers?: Uint8Array[];
  packed?: Uint8Array;
}
type Bytes = ArrayBuffer | ArrayBufferView;

const _refuse = (name: string, message: string): never => { throw new DOMException(message, name); };

// The host's answer: bytes, a boolean, or null when it cannot do that with these.
const _tryCrypto = (operation: string, data: Uint8Array, ...params: unknown[]): Uint8Array | boolean | null => {
  const answer = __blade_crypto(data, operation, ...params.map((p) => p instanceof Uint8Array ? p.toBase64() : p));
  return typeof answer === "string" ? Uint8Array.fromBase64(answer) : answer;
};
const _crypto = (...call: [string, Uint8Array, ...unknown[]]): Uint8Array =>
  (_tryCrypto(...call) ?? _refuse("OperationError", "The operation failed")) as Uint8Array;
const _NOTHING = new Uint8Array(0);
const _random = (length: number): Uint8Array => crypto.getRandomValues(new Uint8Array(length));

const _CIPHER = ["encrypt", "decrypt", "wrapKey", "unwrapKey"], _DERIVE = ["deriveKey", "deriveBits"];
/// What each algorithm's keys may be used for, by their type.
const _USAGES: Record<string, Record<string, string[]>> = {
  "HMAC": { secret: ["sign", "verify"] },
  "AES-GCM": { secret: _CIPHER },
  "AES-CBC": { secret: _CIPHER },
  "AES-CTR": { secret: _CIPHER },
  "AES-KW": { secret: ["wrapKey", "unwrapKey"] },
  "HKDF": { secret: _DERIVE },
  "PBKDF2": { secret: _DERIVE },
  "ECDSA": { private: ["sign"], public: ["verify"] },
  "ECDH": { private: _DERIVE, public: [] },
  "Ed25519": { private: ["sign"], public: ["verify"] },
  "X25519": { private: _DERIVE, public: [] },
  "RSASSA-PKCS1-v1_5": { private: ["sign"], public: ["verify"] },
  "RSA-PSS": { private: ["sign"], public: ["verify"] },
  "RSA-OAEP": { private: ["decrypt", "unwrapKey"], public: ["encrypt", "wrapKey"] },
};
/// Which algorithms each operation knows.
const _OPERATIONS: Record<string, string[]> = {
  importKey: Object.keys(_USAGES),
  generateKey: Object.keys(_USAGES).filter((name) => name !== "HKDF" && name !== "PBKDF2"),
  encrypt: ["AES-GCM", "AES-CBC", "AES-CTR", "RSA-OAEP"],
  wrapKey: ["AES-GCM", "AES-CBC", "AES-CTR", "RSA-OAEP", "AES-KW"],
  sign: ["HMAC", "ECDSA", "Ed25519", "RSASSA-PKCS1-v1_5", "RSA-PSS"],
  deriveBits: ["HKDF", "PBKDF2", "ECDH", "X25519"],
};
const _CIPHER_FIELDS: [name: string, fields: string][] = [
  ["AES-GCM", "iv additionalData? tagLength?"], ["AES-CBC", "iv"], ["AES-CTR", "counter length"], ["RSA-OAEP", "label?"],
];
/// What an operation reads, by the start of the algorithm's name. A question mark is behind what may be missing.
const _FIELDS: Record<string, [name: string, fields: string][]> = {
  importKey: [["HMAC", "hash length?"], ["RSA", "hash"], ["EC", "namedCurve"], ["AES", "length?"]],
  generateKey: [["HMAC", "hash length?"], ["AES", "length"], ["EC", "namedCurve"], ["RSA", "modulusLength publicExponent hash"]],
  encrypt: _CIPHER_FIELDS,
  wrapKey: _CIPHER_FIELDS,
  sign: [["ECDSA", "hash"], ["RSA-PSS", "saltLength"]],
  deriveBits: [["HKDF", "hash salt info"], ["PBKDF2", "hash salt iterations"], ["ECDH", "public"], ["X25519", "public"]],
};
const _NUMBER_FIELDS = ["length", "tagLength", "modulusLength", "saltLength", "iterations"];

const _BLOCK_BYTES: Record<string, number> = { "SHA-1": 64, "SHA-256": 64, "SHA-384": 128, "SHA-512": 128 };
const _DIGEST_BYTES: Record<string, number> = { "SHA-1": 20, "SHA-256": 32, "SHA-384": 48, "SHA-512": 64 };
const _COORDINATE_BYTES: Record<string, number> = { "P-256": 32, "P-384": 48 };
const _OIDS: Record<string, string> = {
  "P-256": "2a8648ce3d030107", "P-384": "2b81040022", "Ed25519": "2b6570", "X25519": "2b656e", "EC": "2a8648ce3d0201", "RSA": "2a864886f70d010101",
};

const _known = (among: string[], name: unknown): string =>
  among.find((one) => one.toUpperCase() === String(name).toUpperCase()) ?? _refuse("NotSupportedError", name + " is not supported");
const _hash = (given: unknown): string => {
  const name = typeof given === "object" && given !== null ? (given as { name?: unknown }).name : given;
  if (name === undefined) throw new TypeError("A hash needs a name");
  return _known(Object.keys(_BLOCK_BYTES), name);
};
const _hashOf = (key: CryptoKey): string => (key.algorithm.hash as { name: string }).name;

const _bytesOf = (data: unknown): Uint8Array => {
  if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) throw new TypeError("Expected an ArrayBuffer or a view of one");
  const { detached } = data instanceof ArrayBuffer ? data : data.buffer as ArrayBuffer;
  return detached ? new Uint8Array(0) : _view(data).slice();
};
const _number = (value: unknown, field: string): number => {
  const number = Math.trunc(Number(value));
  if (!(number >= 0 && number < 2 ** 32)) throw new TypeError(field + " is out of range");
  return number;
};

const _peer = (key: unknown): CryptoKey => {
  if (!(key instanceof CryptoKey)) throw new TypeError("public must be a CryptoKey");
  return key;
};

/// An operation's parameters, read once and copied, so that changing them afterwards changes nothing.
const _normal = (given: unknown, operation: string): KeyAlgorithm => {
  const params = (typeof given === "object" && given !== null ? given : { name: given }) as KeyAlgorithm;
  if (params.name === undefined) throw new TypeError("An algorithm needs a name");
  const algorithm: KeyAlgorithm = { name: _known(_OPERATIONS[operation], params.name) };
  const fields = _FIELDS[operation].find(([start]) => algorithm.name.startsWith(start))?.[1] ?? "";
  for (const one of fields.split(" ").filter(Boolean)) {
    const field = one.replace("?", ""), value = params[field];
    if (value === undefined) {
      if (field === one) throw new TypeError(algorithm.name + " needs " + field);
      continue;
    }
    algorithm[field] = field === "hash" ? { name: _hash(value) } : field === "namedCurve" ? String(value) : field === "public" ? _peer(value)
      : _NUMBER_FIELDS.includes(field) ? _number(value, field) : _bytesOf(value);
  }
  return algorithm;
};

const _keyMaterials = new WeakMap<CryptoKey, KeyMaterial>();
let _keyParts: Pick<CryptoKey, "type" | "algorithm" | "extractable" | "usages"> | null = null;
let _hasKeys = false;
class CryptoKey {
  #parts: Pick<CryptoKey, "type" | "algorithm" | "extractable" | "usages">;
  declare [Symbol.toStringTag]: string;
  constructor() {
    if (_keyParts === null) throw new TypeError("Illegal constructor");
    this.#parts = _keyParts;
    _keyParts = null;
  }
  get type(): string { return this.#parts.type; }
  get algorithm(): KeyAlgorithm { return this.#parts.algorithm; }
  get extractable(): boolean { return this.#parts.extractable; }
  get usages(): string[] { return this.#parts.usages; }
}
_setTag(CryptoKey.prototype, "CryptoKey");

const _checkUsages = (name: string, type: string, usages: string[]): void => {
  if (!usages.every((usage) => _USAGES[name][type].includes(usage))) _refuse("SyntaxError", "A " + type + " key for " + name + " cannot be used for that");
};
const _newKey = (type: string, algorithm: KeyAlgorithm, extractable: unknown, usages: string[], material: KeyMaterial): CryptoKey => {
  if (usages.length === 0 && type !== "public") _refuse("SyntaxError", "A key needs a use");
  _keyParts = { type, algorithm, extractable: Boolean(extractable), usages: [...new Set(usages)] };
  _hasKeys = true;
  const key = new CryptoKey();
  _keyMaterials.set(key, material);
  return key;
};
/// A key does not change, and so its copy can share what is in it.
const _copyKey = (key: CryptoKey): CryptoKey =>
  _newKey(key.type, { ...key.algorithm }, key.extractable, key.usages, _keyMaterialOf(key));

const _keyMaterialOf = (key: unknown): KeyMaterial => {
  const material = _keyMaterials.get(key as CryptoKey);
  if (material === undefined) throw new TypeError("Expected a CryptoKey");
  return material;
};
const _use = (key: unknown, { name }: KeyAlgorithm, usage: string): KeyMaterial => {
  const material = _keyMaterialOf(key);
  const { algorithm, usages } = key as CryptoKey;
  if (algorithm.name !== name || !usages.includes(usage)) _refuse("InvalidAccessError", "The key cannot be used for that");
  return material;
};

// ---------------------------------------------------------------------------
// DER
// ---------------------------------------------------------------------------

// The contents of the DER values in `bytes`, one after another.
const _der = (bytes: Uint8Array): Uint8Array[] => {
  const values: Uint8Array[] = [];
  for (let at = 0; at < bytes.length;) {
    let size = bytes[at + 1];
    at += 2;
    if (size > 128) {
      const end = at + size - 128;
      for (size = 0; at < end; at++) size = size * 256 + bytes[at];
    }
    if (!(at + size <= bytes.length)) throw new RangeError("Cut off");
    values.push(bytes.subarray(at, at + size));
    at += size;
  }
  return values;
};
/// One value: its kind, its length and its contents.
const _asDer = (tag: number, ...contents: Uint8Array[]): Uint8Array => {
  const inside = _join(contents), size = inside.length;
  const length = size < 128 ? [size] : size < 256 ? [129, size] : [130, size >> 8, size & 255];
  return _join([[tag, ...length], inside]);
};
const _SEQUENCE = 48, _INTEGER = 2, _BITS = 3, _OCTETS = 4, _OID = 6;
// A leading zero keeps the number positive.
const _asInteger = (number: Uint8Array): Uint8Array => _asDer(_INTEGER, _join(number[0] >= 128 ? [[0], number] : [number]));
const _positive = (number: Uint8Array): Uint8Array => number.length > 1 && number[0] === 0 ? number.slice(1) : number.slice();
const _asBits = (bytes: Uint8Array): Uint8Array => _asDer(_BITS, _join([[0], bytes]));
const _bitsOf = (bits: Uint8Array): Uint8Array => { if (bits[0] !== 0) throw new TypeError("Not whole bytes"); return bits.slice(1); };

/// The curve of a key, or "RSA".
const _groupOf = ({ name, namedCurve }: KeyAlgorithm): string =>
  name.startsWith("EC") ? _known(Object.keys(_COORDINATE_BYTES), namedCurve) : name.startsWith("RSA") ? "RSA" : name;
/// How DER says what kind of key it is.
const _identifier = (group: string): Uint8Array => {
  const oid = (name: string): Uint8Array => _asDer(_OID, Uint8Array.fromHex(_OIDS[name]));
  return group === "RSA" ? _asDer(_SEQUENCE, oid(group), Uint8Array.of(5, 0)) : group in _COORDINATE_BYTES ? _asDer(_SEQUENCE, oid("EC"), oid(group)) : _asDer(_SEQUENCE, oid(group));
};
const _checkIdentifier = (found: Uint8Array, group: string): void => {
  const oids = _der(found).map((oid) => oid.toHex());
  const last = group in _COORDINATE_BYTES ? 1 : 0;
  if (oids[last] !== _OIDS[group] || (last === 1 && oids[0] !== _OIDS.EC)) throw new TypeError("Another kind of key");
};

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

const _base64url: Uint8ArrayBase64Options = { alphabet: "base64url", omitPadding: true };
const _JWK_NUMBERS = ["n", "e", "d", "p", "q", "dp", "dq", "qi"];

/// What a JWK calls the algorithm, or nothing where it has no name.
const _jwkName = ({ name, hash, length }: KeyAlgorithm): string | undefined => {
  const digits = hash && (hash as { name: string }).name.slice(4);
  if (name.startsWith("AES-")) return "A" + length + name.slice(4);
  if (name === "Ed25519") return name;
  if (name === "RSA-OAEP") return digits === "1" ? name : name + "-" + digits;
  const start = ({ "HMAC": "HS", "RSASSA-PKCS1-v1_5": "RS", "RSA-PSS": "PS" } as Record<string, string>)[name];
  return start && start + digits;
};
const _jwkKind = (name: string): string =>
  "secret" in _USAGES[name] ? "oct" : name.startsWith("EC") ? "EC" : name.startsWith("RSA") ? "RSA" : "OKP";

const _parseJwk = (jwk: Record<string, unknown>, algorithm: KeyAlgorithm, extractable: unknown, usages: string[]): KeyMaterial => {
  const kind = _jwkKind(algorithm.name);
  const field = (name: string): Uint8Array => {
    if (typeof jwk[name] !== "string") throw new TypeError(name + " is missing");
    return Uint8Array.fromBase64(jwk[name], _base64url);
  };
  if (jwk.kty !== kind) throw new TypeError("Another kind of key");
  if (jwk.ext === false && extractable) throw new TypeError("The key says that it is not extractable");
  const operations = jwk.key_ops;
  if (operations !== undefined && !(Array.isArray(operations) && new Set(operations).size === operations.length && usages.every((usage) => operations.includes(usage)))) throw new TypeError("Not among its key_ops");
  const wantedUse = _OPERATIONS.sign.includes(algorithm.name) ? "sig" : "enc";
  if (jwk.use !== undefined && usages.length > 0 && jwk.use !== wantedUse) throw new TypeError("It is for another use");
  if (kind === "oct") {
    const secret = field("k");
    const name = _jwkName({ ...algorithm, length: secret.length * 8 });
    if (jwk.alg !== undefined && name !== undefined && jwk.alg !== name) throw new TypeError("It is for another algorithm");
    return { secret };
  }
  if (kind === "RSA") {
    if (jwk.alg !== undefined && jwk.alg !== _jwkName(algorithm)) throw new TypeError("It is for another algorithm");
    return { numbers: (jwk.d === undefined ? ["n", "e"] : _JWK_NUMBERS).map(field) };
  }
  if (jwk.crv !== _groupOf(algorithm)) throw new TypeError("Another curve");
  if (algorithm.name === "Ed25519" && jwk.alg !== undefined && jwk.alg !== "Ed25519" && jwk.alg !== "EdDSA") throw new TypeError("It is for another algorithm");
  const open = kind === "EC" ? _join([[4], field("x"), field("y")]) : field("x");
  return jwk.d === undefined ? { open } : { secret: field("d"), open };
};

/// The key material in `data`.
const _parseKey = (format: unknown, data: Uint8Array, algorithm: KeyAlgorithm): KeyMaterial => {
  const kind = _jwkKind(algorithm.name), group = _groupOf(algorithm);
  if (format === "raw" && kind === "oct") return { secret: data };
  if (format === "raw" && kind !== "RSA") return { open: data };
  if ((format === "spki" || format === "pkcs8") && data[0] !== _SEQUENCE) throw new TypeError("Not DER");
  if (format === "spki" && kind !== "oct") {
    const [identifier, bits] = _der(_der(data)[0]);
    _checkIdentifier(identifier, group);
    const key = _bitsOf(bits);
    return kind === "RSA" ? { numbers: _der(_der(key)[0]).map(_positive) } : { open: key };
  }
  if (format === "pkcs8" && kind !== "oct") {
    const [, identifier, key] = _der(_der(data)[0]);
    _checkIdentifier(identifier, group);
    if (kind === "OKP") return { secret: _der(key)[0].slice() };
    const [, ...inside] = _der(_der(key)[0]);
    return kind === "RSA" ? { numbers: inside.slice(0, 8).map(_positive) } : { secret: inside[0].slice() };
  }
  return _refuse("NotSupportedError", "Keys for " + algorithm.name + " do not have that format");
};

/// Which type of key such data is, as far as the usages must know before reading it.
const _typeOf = (format: unknown, data: unknown, name: string): string =>
  "secret" in _USAGES[name] ? "secret" : format === "pkcs8" || (format === "jwk" && (data as { d?: unknown }).d !== undefined) ? "private" : "public";

const _importKey = (format: unknown, given: unknown, algorithm: KeyAlgorithm, extractable: unknown, usages: string[]): CryptoKey => {
  const { name } = algorithm;
  if (!["raw", "spki", "pkcs8", "jwk"].includes(format as string)) throw new TypeError("Unknown key format");
  const isJwk = !(given instanceof ArrayBuffer) && !ArrayBuffer.isView(given);
  if (isJwk !== (format === "jwk") || typeof given !== "object" || given === null) throw new TypeError("The key data do not have that format");
  const data = isJwk ? { ...given } as Record<string, unknown> : _bytesOf(given);
  const type = _typeOf(format, data, name);
  _checkUsages(name, type, usages);
  const group = type === "secret" ? "" : _groupOf(algorithm);
  try {
    const material = format === "jwk" ? _parseJwk(data as Record<string, unknown>, algorithm, extractable, usages) : _parseKey(format, data as Uint8Array, algorithm);
    return type === "secret" ? _secretKey(algorithm, material.secret as Uint8Array, extractable, usages)
      : group === "RSA" ? _rsaKey(type, algorithm, extractable, usages, material.numbers as Uint8Array[]) : _curveKey(type, algorithm, group, extractable, usages, material);
  } catch (error) {
    if (error instanceof DOMException) throw error;
    return _refuse("DataError", "The key cannot be read: " + (error as Error).message);
  }
};

const _secretKey = ({ name, hash, length }: KeyAlgorithm, secret: Uint8Array, extractable: unknown, usages: string[]): CryptoKey => {
  const algorithm: KeyAlgorithm = { name };
  const bits = secret.length * 8;
  if (name === "HMAC") {
    if (bits === 0) _refuse("DataError", "The key is empty");
    if (length !== undefined && ((length as number) > bits || (length as number) <= bits - 8)) _refuse("DataError", "The key has another length");
    Object.assign(algorithm, { hash, length: length ?? bits });
  } else if (name.startsWith("AES-")) {
    if (bits !== 128 && bits !== 192 && bits !== 256) _refuse("DataError", "An AES key has 128, 192 or 256 bits");
    algorithm.length = bits;
  } else if (extractable) {
    _refuse("SyntaxError", "Such a key cannot be extractable");
  }
  return _newKey("secret", algorithm, extractable, usages, { secret });
};

const _curveKey = (type: string, { name }: KeyAlgorithm, group: string, extractable: unknown, usages: string[], { secret, open }: KeyMaterial): CryptoKey => {
  const algorithm: KeyAlgorithm = group in _COORDINATE_BYTES ? { name, namedCurve: group } : { name };
  if (type === "public") {
    if (!_tryCrypto("isPublic", open as Uint8Array, group)) _refuse("DataError", "Not a public key");
    return _newKey(type, algorithm, extractable, usages, { open });
  }
  const own = _tryCrypto("public", _NOTHING, group, secret) as Uint8Array ?? _refuse("DataError", "Not a private key");
  if (open !== undefined && own.toHex() !== open.toHex()) _refuse("DataError", "The two halves of the key do not belong together");
  return _newKey(type, algorithm, extractable, usages, { secret, open: own });
};

const _rsaKey = (type: string, { name, hash }: KeyAlgorithm, extractable: unknown, usages: string[], numbers: Uint8Array[]): CryptoKey => {
  const [n, e] = numbers;
  const modulusLength = n.length * 8 - Math.clz32(n[0]) + 24;
  if (modulusLength < 2048 || e.length < 3) _refuse("NotSupportedError", "RSA keys need at least 2048 bits and the exponent 65537");
  const packed = type === "private" ? _tryCrypto("packRsa", _NOTHING, ...numbers) as Uint8Array ?? _refuse("DataError", "The numbers of the key do not belong together") : undefined;
  return _newKey(type, { name, modulusLength, publicExponent: e.slice(), hash }, extractable, usages, { numbers, packed });
};

// ---------------------------------------------------------------------------
// Export and new keys
// ---------------------------------------------------------------------------

const _exportKey = (format: unknown, key: CryptoKey): ArrayBufferLike | JsonWebKey => {
  const { secret, open, numbers } = _keyMaterialOf(key);
  const { type, algorithm, extractable, usages } = key;
  if (!["raw", "spki", "pkcs8", "jwk"].includes(format as string)) throw new TypeError("Unknown key format");
  if (algorithm.name === "HKDF" || algorithm.name === "PBKDF2") _refuse("NotSupportedError", "Such a key cannot be exported");
  if (!extractable) _refuse("InvalidAccessError", "The key is not extractable");
  if (format === "jwk") return _asJwk(type, algorithm, usages, { secret, open, numbers });
  if (format === "raw" && type !== "private" && (secret ?? open)) return (secret ?? open as Uint8Array).slice().buffer;
  const group = type === "secret" ? "" : _groupOf(algorithm);
  if (format === "spki" && type === "public") {
    return _asDer(_SEQUENCE, _identifier(group), _asBits(open ?? _asDer(_SEQUENCE, ...(numbers as Uint8Array[]).map(_asInteger)))).buffer;
  }
  if (format === "pkcs8" && type === "private") {
    const inside = numbers ? _asDer(_SEQUENCE, Uint8Array.of(_INTEGER, 1, 0), ...numbers.map(_asInteger))
      : group in _COORDINATE_BYTES ? _asDer(_SEQUENCE, Uint8Array.of(_INTEGER, 1, 1), _asDer(_OCTETS, secret as Uint8Array), _asDer(161, _asBits(open as Uint8Array)))
      : _asDer(_OCTETS, secret as Uint8Array);
    return _asDer(_SEQUENCE, Uint8Array.of(_INTEGER, 1, 0), _identifier(group), _asDer(_OCTETS, inside)).buffer;
  }
  return _refuse(type === "secret" ? "NotSupportedError" : "InvalidAccessError", "A " + type + " key does not have that format");
};

type JsonWebKey = Record<string, unknown>;
const _asJwk = (type: string, algorithm: KeyAlgorithm, usages: string[], { secret, open, numbers }: KeyMaterial): JsonWebKey => {
  const kty = _jwkKind(algorithm.name), alg = _jwkName(algorithm);
  const jwk: JsonWebKey = { kty, ext: true, key_ops: [...usages], ...alg && { alg } };
  const add = (name: string, value: Uint8Array): void => { jwk[name] = value.toBase64(_base64url); };
  if (type === "secret") add("k", secret as Uint8Array);
  else if (numbers) numbers.forEach((number, i) => add(_JWK_NUMBERS[i], number));
  else {
    const group = jwk.crv = _groupOf(algorithm), half = _COORDINATE_BYTES[group], point = open as Uint8Array;
    add("x", half ? point.subarray(1, 1 + half) : point);
    if (half) add("y", point.subarray(1 + half));
    if (type === "private") add("d", secret as Uint8Array);
  }
  return jwk;
};

/// The bits of a new key, or of one that is made from another.
const _secretBits = ({ name, hash, length }: KeyAlgorithm): number => {
  if (name === "HMAC") {
    if (length === 0) _refuse("OperationError", "The key would be empty");
    return length as number ?? _BLOCK_BYTES[(hash as { name: string }).name] * 8;
  }
  return length === 128 || length === 192 || length === 256 ? length : _refuse("OperationError", "An AES key has 128, 192 or 256 bits");
};

const _generateKey = (algorithm: KeyAlgorithm, extractable: unknown, usages: string[]): CryptoKey | { privateKey: CryptoKey; publicKey: CryptoKey } => {
  const { name } = algorithm;
  const types = _USAGES[name];
  if (types.secret) {
    _checkUsages(name, "secret", usages);
    return _secretKey(algorithm, _random(Math.ceil(_secretBits(algorithm) / 8)), extractable, usages);
  }
  if (!usages.every((usage) => types.private.includes(usage) || types.public.includes(usage))) _refuse("SyntaxError", "Keys for " + name + " cannot be used for that");
  const group = _groupOf(algorithm);
  const own = usages.filter((usage) => types.private.includes(usage)), others = usages.filter((usage) => types.public.includes(usage));
  if (group === "RSA") {
    if ((algorithm.publicExponent as Uint8Array).toHex().replace(/^0+/, "") !== "10001") _refuse("OperationError", "The exponent must be 65537");
    if (own.length === 0) _refuse("SyntaxError", "A key needs a use");
    const made = _crypto("newRsa", _NOTHING, algorithm.modulusLength, _random(32)), numbers: Uint8Array[] = [];
    for (let at = 0; at < made.length;) {
      const end = at + 2 + made[at] * 256 + made[at + 1];
      numbers.push(made.slice(at + 2, end));
      at = end;
    }
    return { privateKey: _rsaKey("private", algorithm, extractable, own, numbers), publicKey: _rsaKey("public", algorithm, true, others, numbers.slice(0, 2)) };
  }
  let secret!: Uint8Array, open: Uint8Array | null = null;
  // Nearly every number is a private key; the few that are not are refused.
  while (open === null) {
    secret = _random(_COORDINATE_BYTES[group] ?? 32);
    open = _tryCrypto("public", _NOTHING, group, secret) as Uint8Array | null;
  }
  return { privateKey: _curveKey("private", algorithm, group, extractable, own, { secret }), publicKey: _curveKey("public", algorithm, group, true, others, { open }) };
};
