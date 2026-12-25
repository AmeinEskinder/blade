// crypto.subtle. The host does the arithmetic (`pkg/crypto`), `js/keys.ts` knows the keys.

const _derive = ({ name, hash, salt, info, iterations, public: peer }: KeyAlgorithm, key: CryptoKey, bits: number | null): Uint8Array => {
  const { secret } = _keyMaterialOf(key);
  if (name === "ECDH" || name === "X25519") {
    const other = peer as CryptoKey;
    if (other.type !== "public" || other.algorithm.name !== name || other.algorithm.namedCurve !== key.algorithm.namedCurve) _refuse("InvalidAccessError", "The keys do not fit together");
    const shared = _crypto("shared", _keyMaterialOf(other).open as Uint8Array, _groupOf(key.algorithm), secret);
    if (bits === null) return shared;
    if (bits > shared.length * 8) _refuse("OperationError", "There are not that many bits");
    const out = shared.slice(0, Math.ceil(bits / 8));
    if (bits % 8 !== 0) out[out.length - 1] &= 256 - (1 << (8 - bits % 8));
    return out;
  }
  if (bits === null || bits % 8 !== 0) return _refuse("OperationError", "The length must be a number of whole bytes");
  const digest = (hash as { name: string }).name;
  if (name === "PBKDF2" && iterations === 0) _refuse("OperationError", "At least one iteration is needed");
  if (bits === 0) return new Uint8Array(0);
  if (name === "HKDF") return _crypto("hkdf", secret as Uint8Array, digest, salt, info, bits / 8);
  if ((iterations as number) > 100000) _refuse("NotSupportedError", "At most 100000 iterations are supported");
  return _crypto("pbkdf2", secret as Uint8Array, digest, salt, iterations, bits / 8);
};

const _seal = (algorithm: KeyAlgorithm, key: CryptoKey, data: Uint8Array, open: boolean): Uint8Array => {
  const { secret, numbers, packed } = _keyMaterialOf(key);
  const { name, iv, counter, length, label = _NOTHING, additionalData = _NOTHING, tagLength = 128 } = algorithm;
  switch (name) {
    case "AES-GCM":
      if ((iv as Uint8Array).length === 0) _refuse("OperationError", "AES-GCM IV must not be empty.");
      return _crypto(open ? "open" : "seal", data, secret, iv, additionalData, tagLength);
    case "AES-CBC":
      return _crypto(open ? "openCbc" : "sealCbc", data, secret, iv);
    case "AES-CTR":
      return _crypto("ctr", data, secret, counter, length);
    case "AES-KW":
      return _crypto(open ? "unwrap" : "wrap", data, secret);
    default: {
      const hash = _hashOf(key);
      return open ? _crypto("openRsa", data, packed, hash, label, _random(32)) : _crypto("sealRsa", data, ...numbers as Uint8Array[], hash, label, _random(_DIGEST_BYTES[hash]));
    }
  }
};

class SubtleCrypto {
  declare [Symbol.toStringTag]: string;
  constructor() {
    throw new TypeError("Illegal constructor");
  }
  async digest(given: unknown, data: Bytes): Promise<ArrayBufferLike> {
    const name = String((given as KeyAlgorithm)?.name ?? given);
    // Workers have MD5 too.
    return _crypto("digest", _bytesOf(data), name.toUpperCase() === "MD5" ? "MD5" : _hash(given)).buffer;
  }
  async importKey(format: unknown, data: unknown, given: unknown, extractable: unknown, usages: string[]): Promise<CryptoKey> {
    return _importKey(format, data, _normal(given, "importKey"), extractable, [...usages]);
  }
  async exportKey(format: unknown, key: CryptoKey): Promise<ArrayBufferLike | JsonWebKey> { return _exportKey(format, key); }
  async generateKey(given: unknown, extractable: unknown, usages: string[]): Promise<unknown> {
    return _generateKey(_normal(given, "generateKey"), extractable, [...usages]);
  }

  async sign(given: unknown, key: CryptoKey, data: Bytes): Promise<ArrayBufferLike> {
    const algorithm = _normal(given, "sign"), message = _bytesOf(data);
    const { secret, numbers, packed } = _use(key, algorithm, "sign");
    if (algorithm.name === "HMAC") return _crypto("hmac", message, _hashOf(key), secret).buffer;
    if (packed) {
      const isPss = algorithm.name === "RSA-PSS";
      return _crypto("signRsa", message, packed, (numbers as Uint8Array[])[0], isPss ? "PSS" : "PKCS1", _hashOf(key), isPss ? _random(algorithm.saltLength as number) : _NOTHING, _random(32)).buffer;
    }
    return _crypto("sign", message, _groupOf(key.algorithm), secret, (algorithm.hash as { name: string } | undefined)?.name ?? "").buffer;
  }
  async verify(given: unknown, key: CryptoKey, signature: Bytes, data: Bytes): Promise<unknown> {
    const algorithm = _normal(given, "sign"), signed = _bytesOf(signature), message = _bytesOf(data);
    const { secret, open, numbers } = _use(key, algorithm, "verify");
    if (algorithm.name === "HMAC") return _crypto("equal", signed, _crypto("hmac", message, _hashOf(key), secret));
    if (numbers) return _crypto("verifyRsa", message, ...numbers, algorithm.name === "RSA-PSS" ? "PSS" : "PKCS1", _hashOf(key), algorithm.saltLength, signed);
    return _crypto("verify", message, _groupOf(key.algorithm), open, (algorithm.hash as { name: string } | undefined)?.name ?? "", signed);
  }

  async encrypt(given: unknown, key: CryptoKey, data: Bytes): Promise<ArrayBufferLike> {
    const algorithm = _normal(given, "encrypt"), message = _bytesOf(data);
    _use(key, algorithm, "encrypt");
    return _seal(algorithm, key, message, false).buffer;
  }
  async decrypt(given: unknown, key: CryptoKey, data: Bytes): Promise<ArrayBufferLike> {
    const algorithm = _normal(given, "encrypt"), sealed = _bytesOf(data);
    _use(key, algorithm, "decrypt");
    return _seal(algorithm, key, sealed, true).buffer;
  }
  async wrapKey(format: unknown, key: CryptoKey, wrapping: CryptoKey, given: unknown): Promise<ArrayBufferLike> {
    const algorithm = _normal(given, "wrapKey");
    _use(wrapping, algorithm, "wrapKey");
    const exported = _exportKey(format, key);
    return _seal(algorithm, wrapping, format === "jwk" ? _utf8(JSON.stringify(exported)) : new Uint8Array(exported as ArrayBuffer), false).buffer;
  }
  async unwrapKey(format: unknown, wrapped: Bytes, unwrapping: CryptoKey, given: unknown, wanted: unknown, extractable: unknown, usages: string[]): Promise<CryptoKey> {
    const algorithm = _normal(given, "wrapKey"), sealed = _bytesOf(wrapped), params = _normal(wanted, "importKey");
    _use(unwrapping, algorithm, "unwrapKey");
    const bytes = _seal(algorithm, unwrapping, sealed, true);
    let key: unknown = bytes;
    if (format === "jwk") {
      try { key = JSON.parse(new TextDecoder().decode(bytes)); } catch { _refuse("DataError", "The key is not JSON"); }
    }
    return _importKey(format, key, params, extractable, [...usages]);
  }

  async deriveBits(given: unknown, key: CryptoKey, length: number | null = null): Promise<ArrayBufferLike> {
    const algorithm = _normal(given, "deriveBits");
    _use(key, algorithm, "deriveBits");
    return _derive(algorithm, key, length === null ? null : _number(length, "length")).buffer;
  }
  async deriveKey(given: unknown, key: CryptoKey, wanted: unknown, extractable: unknown, usages: string[]): Promise<CryptoKey> {
    const algorithm = _normal(given, "deriveBits"), params = _normal(wanted, "importKey");
    _use(key, algorithm, "deriveKey");
    const isSecretAlone = params.name === "HKDF" || params.name === "PBKDF2";
    return _importKey("raw", _derive(algorithm, key, isSecretAlone ? null : _secretBits(params)), params, extractable, [...usages]);
  }
  // Not a standard one: Workers have it too.
  timingSafeEqual(a: Bytes, b: Bytes): unknown {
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
    const hash = name === "MD5" ? name : _hash(name);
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
      close() { resolve(_crypto("digest", _join(pieces), hash).buffer); },
      abort(reason) { reject(reason); },
    }, strategy);
    this.#digest = promise;
  }
  get digest(): Promise<ArrayBufferLike> { return this.#digest; }
  get bytesWritten(): bigint { return BigInt(this.#bytesWritten); }
}
_setTag(DigestStream.prototype, "DigestStream");
crypto.DigestStream = DigestStream;
