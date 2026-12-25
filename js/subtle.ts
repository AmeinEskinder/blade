// crypto.subtle. The host does the arithmetic (`pkg/crypto`); this file knows the
// key formats, and what a key may be used for.

/// An algorithm's parameters: its name, and whatever else the algorithm reads.
interface KeyAlgorithm {
  name: string;
  [key: string]: unknown;
}
/// Key material: the secret, the public bytes, or RSA's numbers.
interface KeyMaterial {
  secret?: Uint8Array;
  open?: Uint8Array;
  n?: Uint8Array;
  e?: Uint8Array;
}

const _refuse = (name: string, message: string): never => { throw new DOMException(message, name); };

// The host's answer: bytes, a boolean, or null when it cannot do that with these.
const _tryCrypto = (operation: string, data: Uint8Array, ...params: unknown[]): Uint8Array | boolean | null => {
  const answer = __blade_crypto(data, operation, ...params.map((p) => p instanceof Uint8Array ? p.toBase64() : p));
  return typeof answer === "string" ? Uint8Array.fromBase64(answer) : answer;
};
const _crypto = (...call: [string, Uint8Array, ...unknown[]]): Uint8Array | boolean => _tryCrypto(...call) ?? _refuse("OperationError", "The operation failed");
const _NOTHING = new Uint8Array(0);

// What each algorithm's keys may be used for, by their type.
const _ALGORITHMS: Record<string, Record<string, string[]>> = {
  "HMAC": { secret: ["sign", "verify"] },
  "AES-GCM": { secret: ["encrypt", "decrypt"] },
  "HKDF": { secret: ["deriveBits", "deriveKey"] },
  "PBKDF2": { secret: ["deriveBits", "deriveKey"] },
  "ECDSA": { private: ["sign"], public: ["verify"] },
  "Ed25519": { private: ["sign"], public: ["verify"] },
  "RSASSA-PKCS1-v1_5": { public: ["verify"] },
};
const _BLOCK_BYTES: Record<string, number> = { "SHA-1": 64, "SHA-256": 64, "SHA-384": 128, "SHA-512": 128 };
const _COORDINATE_BYTES: Record<string, number> = { "P-256": 32, "P-384": 48 };
const _OIDS: Record<string, string> = { "P-256": "2a8648ce3d030107", "P-384": "2b81040022", "Ed25519": "2b6570", "RSA": "2a864886f70d010101" };

const _known = (among: Record<string, unknown>, name: unknown): string =>
  Object.keys(among).find((one) => one.toLowerCase() === String(name).toLowerCase()) ?? _refuse("NotSupportedError", name + " is not supported");
const _algorithm = (given: unknown): KeyAlgorithm =>
  ({ ...(given as KeyAlgorithm), name: _known(_ALGORITHMS, (given as KeyAlgorithm)?.name ?? given) });
const _hash = ({ hash }: { hash?: unknown; name?: unknown }): string => _known(_BLOCK_BYTES, (hash as { name?: unknown })?.name ?? hash);

const _keyMaterials = new WeakMap<CryptoKey, KeyMaterial>();
let _makingKey = false;
let _hasKeys = false;
class CryptoKey {
  declare type: string;
  declare algorithm: KeyAlgorithm;
  declare extractable: boolean;
  declare usages: string[];
  declare [Symbol.toStringTag]: string;
  constructor() {
    if (!_makingKey) throw new TypeError("Illegal constructor");
    _makingKey = false;
  }
}
_setTag(CryptoKey.prototype, "CryptoKey");

const _newKey = (type: string, algorithm: KeyAlgorithm, extractable: unknown, usages: unknown, material: KeyMaterial): CryptoKey => {
  const allowed = _ALGORITHMS[algorithm.name][type];
  if (!(usages as string[]).every((usage) => allowed.includes(usage))) _refuse("SyntaxError", "This key cannot be used for that");
  if ((usages as string[]).length === 0 && type !== "public") _refuse("SyntaxError", "A key needs a use");
  _makingKey = true;
  _hasKeys = true;
  const key = new CryptoKey();
  key.type = type;
  key.algorithm = algorithm;
  key.extractable = type === "public" || extractable === true;
  key.usages = [...(usages as string[])];
  _keyMaterials.set(key, material);
  return key;
};

const _keyMaterialOf = (key: unknown): KeyMaterial => {
  if (!(key instanceof CryptoKey)) throw new TypeError("Expected a CryptoKey");
  const material = _keyMaterials.get(key);
  if (material === undefined) throw new TypeError("Expected a CryptoKey");
  return material;
};

const _use = (key: unknown, { name }: { name: string }, usage: string): KeyMaterial => {
  const material = _keyMaterialOf(key);
  const ck = key as CryptoKey;
  if (ck.algorithm.name !== name || !ck.usages.includes(usage)) _refuse("InvalidAccessError", "The key cannot be used for that");
  return material;
};

const _secretKey = (params: KeyAlgorithm, secret: Uint8Array, extractable: unknown, usages: unknown): CryptoKey => {
  const algorithm: KeyAlgorithm = { name: params.name };
  const length = secret.length * 8;
  if (params.name === "HMAC") {
    if (length === 0) _refuse("DataError", "The key is empty");
    Object.assign(algorithm, { hash: { name: _hash(params) }, length });
  }
  if (params.name === "AES-GCM") {
    if (length === 192) _refuse("NotSupportedError", "192-bit AES keys are not supported");
    if (length !== 128 && length !== 256) _refuse("DataError", "An AES key has 128 or 256 bits");
    algorithm.length = length;
  }
  return _newKey("secret", algorithm, extractable, usages, { secret });
};
const _secretBits = (params: KeyAlgorithm): number => {
  if (params.name === "HMAC") return params.length as number ?? _BLOCK_BYTES[_hash(params)] * 8;
  return params.name === "AES-GCM" ? params.length as number : _refuse("NotSupportedError", params.name + " keys cannot be made");
};

const _curve = (algorithm: { name: string; namedCurve?: unknown }): string =>
  algorithm.name === "Ed25519" ? "Ed25519" : _known(_COORDINATE_BYTES, algorithm.namedCurve);
const _curveKey = (type: string, params: KeyAlgorithm, extractable: unknown, usages: unknown, material: KeyMaterial): CryptoKey => {
  const algorithm = params.name === "Ed25519" ? { name: "Ed25519" } : { name: "ECDSA", namedCurve: _curve(params) };
  return _newKey(type, algorithm, extractable, usages, material);
};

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
const _checkOid = (sequence: Uint8Array, kind: string): void => {
  if (!_der(sequence).some((oid) => oid.toHex() === _OIDS[kind])) throw new TypeError("Another kind of key");
};
const _base64url: Uint8ArrayBase64Options = { alphabet: "base64url", omitPadding: true };

// The key material in `data`: `secret`, `open` for a public key, or RSA's `n` and `e`.
const _parseKey = (format: unknown, data: unknown, algorithm: KeyAlgorithm): KeyMaterial => {
  const { name } = algorithm;
  const isSecret = "secret" in _ALGORITHMS[name];
  const kind = isSecret ? "oct" : name === "ECDSA" ? "EC" : name === "Ed25519" ? "OKP" : "RSA";
  if (format === "jwk") {
    if ((data as { kty?: unknown }).kty !== kind) throw new TypeError("Another kind of key");
    const field = (key: string): Uint8Array => Uint8Array.fromBase64((data as Record<string, string>)[key], _base64url);
    if (isSecret) return { secret: field("k") };
    if (kind === "RSA") return "d" in (data as object) ? { secret: field("d") } : { n: field("n"), e: field("e") };
    if ((data as { crv?: unknown }).crv !== _curve(algorithm)) throw new TypeError("Another curve");
    return "d" in (data as object) ? { secret: field("d") } : { open: kind === "EC" ? _join([[4], field("x"), field("y")]) : field("x") };
  }
  const bytes = _view(data as ArrayBuffer | ArrayBufferView).slice();
  if (format === "raw" && kind !== "RSA") return isSecret ? { secret: bytes } : { open: bytes };
  if (format === "spki" && !isSecret) {
    const [about, bits] = _der(_der(bytes)[0]);
    // The first byte says how many bits at the end are unused: none.
    const key = bits.subarray(1);
    _checkOid(about, kind === "RSA" ? "RSA" : _curve(algorithm));
    if (kind !== "RSA") return { open: key };
    const [n, e] = _der(_der(key)[0]);
    // A leading zero keeps the number positive.
    return { n: n.subarray(n[0] === 0 ? 1 : 0), e };
  }
  if (format === "pkcs8" && !isSecret) {
    const [, about, key] = _der(_der(bytes)[0]);
    _checkOid(about, kind === "RSA" ? "RSA" : _curve(algorithm));
    return { secret: kind === "EC" ? _der(_der(key)[0])[1] : _der(key)[0] };
  }
  return _refuse("NotSupportedError", "That key format is not supported for " + name);
};

const _importKey = async (format: unknown, data: unknown, given: unknown, extractable: unknown, usages: unknown): Promise<CryptoKey> => {
  const algorithm = _algorithm(given);
  let material: KeyMaterial;
  try { material = _parseKey(format, data, algorithm); }
  catch (e) { throw e instanceof DOMException ? e : new DOMException("The key cannot be read: " + (e as Error).message, "DataError"); }
  const { secret, open, n, e } = material;
  if ("secret" in _ALGORITHMS[algorithm.name]) return _secretKey(algorithm, secret as Uint8Array, extractable, usages);
  if (algorithm.name === "RSASSA-PKCS1-v1_5") {
    if (secret) _refuse("NotSupportedError", "RSA private keys are not supported");
    const about = { name: algorithm.name, hash: { name: _hash(algorithm) }, modulusLength: (n as Uint8Array).length * 8, publicExponent: e };
    return _newKey("public", about, true, usages, { n, e });
  }
  const curve = _curve(algorithm);
  if (secret) return _curveKey("private", algorithm, extractable, usages, { secret, open: _tryCrypto("public", _NOTHING, curve, secret) as Uint8Array ?? _refuse("DataError", "Not a private key") });
  if (!_tryCrypto("isPublic", open as Uint8Array, curve)) _refuse("DataError", "Not a public key");
  return _curveKey("public", algorithm, true, usages, { open });
};

const _exportKey = async (format: unknown, key: unknown): Promise<unknown> => {
  const { secret, open, n, e } = _keyMaterialOf(key);
  const ck = key as CryptoKey;
  if (!ck.extractable) _refuse("InvalidAccessError", "The key is not extractable");
  if (format === "raw" && ck.type === "secret") return (secret as Uint8Array).slice().buffer;
  if (format === "raw" && ck.type === "public" && open) return open.slice().buffer;
  if (format !== "jwk") _refuse("NotSupportedError", "The key cannot be exported in that format");
  const jwk: { ext: boolean; key_ops: string[]; [key: string]: unknown } = { ext: ck.extractable, key_ops: [...ck.usages] };
  const add = (fields: Record<string, Uint8Array>): void => { for (const name in fields) jwk[name] = fields[name].toBase64(_base64url); };
  if (ck.type === "secret") { jwk.kty = "oct"; add({ k: secret as Uint8Array }); return jwk; }
  if (n) { jwk.kty = "RSA"; add({ n, e } as Record<string, Uint8Array>); return jwk; }
  if (ck.type === "private") add({ d: secret as Uint8Array });
  jwk.crv = _curve(ck.algorithm);
  jwk.kty = jwk.crv === "Ed25519" ? "OKP" : "EC";
  const half = _COORDINATE_BYTES[jwk.crv as string];
  add(half ? { x: (open as Uint8Array).subarray(1, 1 + half), y: (open as Uint8Array).subarray(1 + half) } : { x: open as Uint8Array });
  return jwk;
};

const _generateKey = async (given: unknown, extractable: unknown, usages: unknown): Promise<unknown> => {
  const algorithm = _algorithm(given);
  const types = _ALGORITHMS[algorithm.name];
  if (types.secret) {
    return _secretKey(algorithm, crypto.getRandomValues(new Uint8Array(_secretBits(algorithm) / 8)), extractable, usages);
  }
  if (!types.private) _refuse("NotSupportedError", algorithm.name + " keys cannot be made");
  const curve = _curve(algorithm);
  let secret!: Uint8Array, open: Uint8Array | null = null;
  // Nearly every number is a private key; the few that are not are refused.
  while (open === null) {
    secret = crypto.getRandomValues(new Uint8Array(_COORDINATE_BYTES[curve] ?? 32));
    open = _tryCrypto("public", _NOTHING, curve, secret) as Uint8Array | null;
  }
  if (!(usages as string[]).every((usage) => usage === "sign" || usage === "verify")) _refuse("SyntaxError", "This key cannot be used for that");
  return {
    privateKey: _curveKey("private", algorithm, extractable, (usages as string[]).filter((usage) => usage === "sign"), { secret, open }),
    publicKey: _curveKey("public", algorithm, true, (usages as string[]).filter((usage) => usage === "verify"), { open }),
  };
};

const _derive = (algorithm: KeyAlgorithm, secret: Uint8Array, bits: unknown): Uint8Array | boolean => {
  if (!(Number.isInteger(bits) && (bits as number) > 0 && (bits as number) % 8 === 0)) _refuse("OperationError", "The length must be a number of whole bytes");
  const salt = _view(algorithm.salt as ArrayBuffer | ArrayBufferView);
  if (algorithm.name === "HKDF") return _crypto("hkdf", secret, _hash(algorithm), salt, _view(algorithm.info as ArrayBuffer | ArrayBufferView), (bits as number) / 8);
  if ((algorithm.iterations as number) > 100000) _refuse("NotSupportedError", "At most 100000 iterations are supported");
  return _crypto("pbkdf2", secret, _hash(algorithm), salt, algorithm.iterations, (bits as number) / 8);
};

const _aes = (operation: string, given: unknown, key: unknown, data: ArrayBuffer | ArrayBufferView, usage: string): ArrayBufferLike | boolean => {
  const algorithm = _algorithm(given);
  const { secret } = _use(key, algorithm, usage);
  if ((algorithm.tagLength ?? 128) !== 128) _refuse("NotSupportedError", "Only 128-bit tags are supported");
  const iv = _view(algorithm.iv as ArrayBuffer | ArrayBufferView);
  if (iv.byteLength === 0) _refuse("OperationError", "AES-GCM IV must not be empty.");
  return (_crypto(operation, _view(data), secret as Uint8Array, iv, _view(algorithm.additionalData as ArrayBuffer | ArrayBufferView ?? _NOTHING)) as Uint8Array).buffer;
};

class SubtleCrypto {
  declare [Symbol.toStringTag]: string;
  constructor() {
    throw new TypeError("Illegal constructor");
  }
  importKey(format: unknown, data: unknown, algorithm: unknown, extractable?: unknown, usages?: unknown): Promise<CryptoKey> {
    return _importKey(format, data, algorithm, extractable, usages);
  }
  exportKey(format: unknown, key: unknown): Promise<unknown> {
    return _exportKey(format, key);
  }
  generateKey(algorithm: unknown, extractable?: unknown, usages?: unknown): Promise<unknown> {
    return _generateKey(algorithm, extractable, usages);
  }
  async digest(given: unknown, data: ArrayBuffer | ArrayBufferView): Promise<ArrayBufferLike> {
    const name = String((given as KeyAlgorithm)?.name ?? given);
    return (_crypto("digest", _view(data), name.toUpperCase() === "MD5" ? "MD5" : _hash({ hash: name })) as Uint8Array).buffer;
  }
  async sign(given: unknown, key: unknown, data: ArrayBuffer | ArrayBufferView): Promise<ArrayBufferLike> {
    const algorithm = _algorithm(given);
    const { secret } = _use(key, algorithm, "sign");
    if (algorithm.name === "HMAC") return (_crypto("hmac", _view(data), ((key as CryptoKey).algorithm.hash as { name: string }).name, secret as Uint8Array) as Uint8Array).buffer;
    const curve = _curve((key as CryptoKey).algorithm);
    return (_crypto("sign", _view(data), curve, secret as Uint8Array, curve === "Ed25519" ? "" : _hash(algorithm)) as Uint8Array).buffer;
  }
  async verify(given: unknown, key: unknown, signature: ArrayBuffer | ArrayBufferView, data: ArrayBuffer | ArrayBufferView): Promise<unknown> {
    const algorithm = _algorithm(given);
    const { secret, open, n, e } = _use(key, algorithm, "verify");
    const signed = _view(signature);
    if (algorithm.name === "HMAC") return _crypto("equal", signed, _crypto("hmac", _view(data), ((key as CryptoKey).algorithm.hash as { name: string }).name, secret as Uint8Array));
    if (n) return _crypto("verifyRsa", _view(data), n, e, ((key as CryptoKey).algorithm.hash as { name: string }).name, signed);
    const curve = _curve((key as CryptoKey).algorithm);
    return _crypto("verify", _view(data), curve, open, curve === "Ed25519" ? "" : _hash(algorithm), signed);
  }
  async encrypt(algorithm: unknown, key: unknown, data: ArrayBuffer | ArrayBufferView): Promise<ArrayBufferLike> { return _aes("seal", algorithm, key, data, "encrypt") as ArrayBufferLike; }
  async decrypt(algorithm: unknown, key: unknown, data: ArrayBuffer | ArrayBufferView): Promise<ArrayBufferLike> { return _aes("open", algorithm, key, data, "decrypt") as ArrayBufferLike; }
  async deriveBits(given: unknown, key: unknown, length: unknown): Promise<ArrayBufferLike> {
    const algorithm = _algorithm(given);
    return (_derive(algorithm, _use(key, algorithm, "deriveBits").secret as Uint8Array, length) as Uint8Array).buffer;
  }
  async deriveKey(given: unknown, key: unknown, wanted: unknown, extractable: unknown, usages: unknown): Promise<CryptoKey> {
    const algorithm = _algorithm(given);
    const params = _algorithm(wanted);
    return _secretKey(params, _derive(algorithm, _use(key, algorithm, "deriveKey").secret as Uint8Array, _secretBits(params)) as Uint8Array, extractable, usages);
  }
  // Not a standard one: Workers have it too.
  timingSafeEqual(a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView): unknown {
    if (a.byteLength !== b.byteLength) throw new TypeError("Both must have the same length");
    return _crypto("equal", _view(a), _view(b));
  }
}
_setTag(SubtleCrypto.prototype, "SubtleCrypto");
crypto.subtle = Object.create(SubtleCrypto.prototype) as SubtleCrypto;

/// Not a standard one either: the digest of everything that is written to it.
class DigestStream extends WritableStream {
  #digest: Promise<ArrayBufferLike>;
  #bytesWritten = 0;
  constructor(algorithm: unknown, strategy?: QueuingStrategy) {
    const { promise, resolve, reject } = Promise.withResolvers<ArrayBufferLike>();
    promise.catch(() => {});
    const name = String((algorithm as KeyAlgorithm)?.name ?? algorithm).toUpperCase(), pieces: Uint8Array[] = [];
    const hash = name === "MD5" ? name : _hash({ hash: name });
    super({
      write: (chunk) => {
        if (typeof chunk !== "string" && !(chunk instanceof ArrayBuffer) && !ArrayBuffer.isView(chunk)) {
          const error = new TypeError("DigestStream is a byte stream but received an object of non-ArrayBuffer/ArrayBufferView/string type on its writable side.");
          reject(error);
          throw error;
        }
        const piece = _chunkBytes(chunk);
        pieces.push(piece);
        this.#bytesWritten += piece.length;
      },
      close() { resolve((_crypto("digest", _join(pieces), hash) as Uint8Array).buffer); },
      abort(reason) { reject(reason); },
    }, strategy);
    this.#digest = promise;
  }
  get digest(): Promise<ArrayBufferLike> { return this.#digest; }
  get bytesWritten(): bigint { return BigInt(this.#bytesWritten); }
}
_setTag(DigestStream.prototype, "DigestStream");
crypto.DigestStream = DigestStream;
