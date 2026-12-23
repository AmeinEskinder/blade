// crypto.subtle. The host does the arithmetic (`blade/src/cell/crypto.blood`); this file knows the
// key formats, and what a key may be used for.

const _refuse = (name, message) => { throw new DOMException(message, name); };

// The host's answer: bytes, a boolean, or null when it cannot do that with these.
const _tryCrypto = (operation, data, ...params) => {
  const answer = __blade_crypto(data, operation, ...params.map((p) => p instanceof Uint8Array ? p.toBase64() : p));
  return typeof answer === "string" ? Uint8Array.fromBase64(answer) : answer;
};
const _crypto = (...call) => _tryCrypto(...call) ?? _refuse("OperationError", "The operation failed");
const _NOTHING = new Uint8Array(0);

// What each algorithm's keys may be used for, by their type.
const _ALGORITHMS = {
  "HMAC": { secret: ["sign", "verify"] },
  "AES-GCM": { secret: ["encrypt", "decrypt"] },
  "HKDF": { secret: ["deriveBits", "deriveKey"] },
  "PBKDF2": { secret: ["deriveBits", "deriveKey"] },
  "ECDSA": { private: ["sign"], public: ["verify"] },
  "Ed25519": { private: ["sign"], public: ["verify"] },
  "RSASSA-PKCS1-v1_5": { public: ["verify"] },
};
const _BLOCK_BYTES = { "SHA-1": 64, "SHA-256": 64, "SHA-384": 128, "SHA-512": 128 };
const _COORDINATE_BYTES = { "P-256": 32, "P-384": 48 };
const _OIDS = { "P-256": "2a8648ce3d030107", "P-384": "2b81040022", "Ed25519": "2b6570", "RSA": "2a864886f70d010101" };

const _known = (among, name) =>
  Object.keys(among).find((one) => one.toLowerCase() === String(name).toLowerCase()) ?? _refuse("NotSupportedError", name + " is not supported");
const _algorithm = (given) => ({ ...given, name: _known(_ALGORITHMS, given?.name ?? given) });
const _hash = ({ hash }) => _known(_BLOCK_BYTES, hash?.name ?? hash);

class CryptoKey {
  constructor(type, algorithm, extractable, usages, material) {
    const allowed = _ALGORITHMS[algorithm.name][type];
    if (!usages.every((usage) => allowed.includes(usage))) _refuse("SyntaxError", "This key cannot be used for that");
    if (usages.length === 0 && type !== "public") _refuse("SyntaxError", "A key needs a use");
    this.type = type;
    this.algorithm = algorithm;
    this.extractable = type === "public" || extractable === true;
    this.usages = [...usages];
    this._material = material;
  }
}

const _use = (key, { name }, usage) => {
  if (!(key instanceof CryptoKey)) throw new TypeError("Expected a CryptoKey");
  if (key.algorithm.name !== name || !key.usages.includes(usage)) _refuse("InvalidAccessError", "The key cannot be used for that");
  return key._material;
};

const _secretKey = (params, secret, extractable, usages) => {
  const algorithm = { name: params.name };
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
  return new CryptoKey("secret", algorithm, extractable, usages, { secret });
};
const _secretBits = (params) => {
  if (params.name === "HMAC") return params.length ?? _BLOCK_BYTES[_hash(params)] * 8;
  return params.name === "AES-GCM" ? params.length : _refuse("NotSupportedError", params.name + " keys cannot be made");
};

const _curve = (algorithm) => algorithm.name === "Ed25519" ? "Ed25519" : _known(_COORDINATE_BYTES, algorithm.namedCurve);
const _curveKey = (type, params, extractable, usages, material) => {
  const algorithm = params.name === "Ed25519" ? { name: "Ed25519" } : { name: "ECDSA", namedCurve: _curve(params) };
  return new CryptoKey(type, algorithm, extractable, usages, material);
};

// The contents of the DER values in `bytes`, one after another.
const _der = (bytes) => {
  const values = [];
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
const _checkOid = (sequence, kind) => {
  if (!_der(sequence).some((oid) => oid.toHex() === _OIDS[kind])) throw new TypeError("Another kind of key");
};
const _base64url = { alphabet: "base64url", omitPadding: true };

// The key material in `data`: `secret`, `open` for a public key, or RSA's `n` and `e`.
const _parseKey = (format, data, algorithm) => {
  const { name } = algorithm;
  const isSecret = "secret" in _ALGORITHMS[name];
  const kind = isSecret ? "oct" : name === "ECDSA" ? "EC" : name === "Ed25519" ? "OKP" : "RSA";
  if (format === "jwk") {
    if (data.kty !== kind) throw new TypeError("Another kind of key");
    const field = (key) => Uint8Array.fromBase64(data[key], _base64url);
    if (isSecret) return { secret: field("k") };
    if (kind === "RSA") return "d" in data ? { secret: field("d") } : { n: field("n"), e: field("e") };
    if (data.crv !== _curve(algorithm)) throw new TypeError("Another curve");
    return "d" in data ? { secret: field("d") } : { open: kind === "EC" ? _join([[4], field("x"), field("y")]) : field("x") };
  }
  const bytes = _view(data).slice();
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

const _importKey = async (format, data, given, extractable, usages) => {
  const algorithm = _algorithm(given);
  let material;
  try { material = _parseKey(format, data, algorithm); }
  catch (e) { throw e instanceof DOMException ? e : new DOMException("The key cannot be read: " + e.message, "DataError"); }
  const { secret, open, n, e } = material;
  if ("secret" in _ALGORITHMS[algorithm.name]) return _secretKey(algorithm, secret, extractable, usages);
  if (algorithm.name === "RSASSA-PKCS1-v1_5") {
    if (secret) _refuse("NotSupportedError", "RSA private keys are not supported");
    const about = { name: algorithm.name, hash: { name: _hash(algorithm) }, modulusLength: n.length * 8, publicExponent: e };
    return new CryptoKey("public", about, true, usages, { n, e });
  }
  const curve = _curve(algorithm);
  if (secret) return _curveKey("private", algorithm, extractable, usages, { secret, open: _tryCrypto("public", _NOTHING, curve, secret) ?? _refuse("DataError", "Not a private key") });
  if (!_tryCrypto("isPublic", open, curve)) _refuse("DataError", "Not a public key");
  return _curveKey("public", algorithm, true, usages, { open });
};

const _exportKey = async (format, key) => {
  if (!(key instanceof CryptoKey)) throw new TypeError("Expected a CryptoKey");
  if (!key.extractable) _refuse("InvalidAccessError", "The key is not extractable");
  const { secret, open, n, e } = key._material;
  if (format === "raw" && key.type === "secret") return secret.slice().buffer;
  if (format === "raw" && key.type === "public" && open) return open.slice().buffer;
  if (format !== "jwk") _refuse("NotSupportedError", "The key cannot be exported in that format");
  const jwk = { ext: key.extractable, key_ops: [...key.usages] };
  const add = (fields) => { for (const name in fields) jwk[name] = fields[name].toBase64(_base64url); };
  if (key.type === "secret") { jwk.kty = "oct"; add({ k: secret }); return jwk; }
  if (n) { jwk.kty = "RSA"; add({ n, e }); return jwk; }
  if (key.type === "private") add({ d: secret });
  jwk.crv = _curve(key.algorithm);
  jwk.kty = jwk.crv === "Ed25519" ? "OKP" : "EC";
  const half = _COORDINATE_BYTES[jwk.crv];
  add(half ? { x: open.subarray(1, 1 + half), y: open.subarray(1 + half) } : { x: open });
  return jwk;
};

const _generateKey = async (given, extractable, usages) => {
  const algorithm = _algorithm(given);
  const types = _ALGORITHMS[algorithm.name];
  if (types.secret) {
    return _secretKey(algorithm, crypto.getRandomValues(new Uint8Array(_secretBits(algorithm) / 8)), extractable, usages);
  }
  if (!types.private) _refuse("NotSupportedError", algorithm.name + " keys cannot be made");
  const curve = _curve(algorithm);
  let secret, open = null;
  // Nearly every number is a private key; the few that are not are refused.
  while (open === null) {
    secret = crypto.getRandomValues(new Uint8Array(_COORDINATE_BYTES[curve] ?? 32));
    open = _tryCrypto("public", _NOTHING, curve, secret);
  }
  if (!usages.every((usage) => usage === "sign" || usage === "verify")) _refuse("SyntaxError", "This key cannot be used for that");
  return {
    privateKey: _curveKey("private", algorithm, extractable, usages.filter((usage) => usage === "sign"), { secret, open }),
    publicKey: _curveKey("public", algorithm, true, usages.filter((usage) => usage === "verify"), { open }),
  };
};

const _derive = (algorithm, secret, bits) => {
  if (!(Number.isInteger(bits) && bits > 0 && bits % 8 === 0)) _refuse("OperationError", "The length must be a number of whole bytes");
  const salt = _view(algorithm.salt);
  if (algorithm.name === "HKDF") return _crypto("hkdf", secret, _hash(algorithm), salt, _view(algorithm.info), bits / 8);
  if (algorithm.iterations > 100000) _refuse("NotSupportedError", "At most 100000 iterations are supported");
  return _crypto("pbkdf2", secret, _hash(algorithm), salt, algorithm.iterations, bits / 8);
};

const _aes = (operation, given, key, data, usage) => {
  const algorithm = _algorithm(given);
  const { secret } = _use(key, algorithm, usage);
  if ((algorithm.tagLength ?? 128) !== 128) _refuse("NotSupportedError", "Only 128-bit tags are supported");
  return _crypto(operation, _view(data), secret, _view(algorithm.iv), _view(algorithm.additionalData ?? _NOTHING)).buffer;
};

crypto.subtle = {
  importKey: _importKey,
  exportKey: _exportKey,
  generateKey: _generateKey,
  async digest(given, data) {
    const name = String(given?.name ?? given);
    return _crypto("digest", _view(data), name.toUpperCase() === "MD5" ? "MD5" : _hash({ hash: name })).buffer;
  },
  async sign(given, key, data) {
    const algorithm = _algorithm(given);
    const { secret } = _use(key, algorithm, "sign");
    if (algorithm.name === "HMAC") return _crypto("hmac", _view(data), key.algorithm.hash.name, secret).buffer;
    const curve = _curve(key.algorithm);
    return _crypto("sign", _view(data), curve, secret, curve === "Ed25519" ? "" : _hash(algorithm)).buffer;
  },
  async verify(given, key, signature, data) {
    const algorithm = _algorithm(given);
    const { secret, open, n, e } = _use(key, algorithm, "verify");
    const signed = _view(signature);
    if (algorithm.name === "HMAC") return _crypto("equal", signed, _crypto("hmac", _view(data), key.algorithm.hash.name, secret));
    if (n) return _crypto("verifyRsa", _view(data), n, e, key.algorithm.hash.name, signed);
    const curve = _curve(key.algorithm);
    return _crypto("verify", _view(data), curve, open, curve === "Ed25519" ? "" : _hash(algorithm), signed);
  },
  async encrypt(algorithm, key, data) { return _aes("seal", algorithm, key, data, "encrypt"); },
  async decrypt(algorithm, key, data) { return _aes("open", algorithm, key, data, "decrypt"); },
  async deriveBits(given, key, length) {
    const algorithm = _algorithm(given);
    return _derive(algorithm, _use(key, algorithm, "deriveBits").secret, length).buffer;
  },
  async deriveKey(given, key, wanted, extractable, usages) {
    const algorithm = _algorithm(given);
    const params = _algorithm(wanted);
    return _secretKey(params, _derive(algorithm, _use(key, algorithm, "deriveKey").secret, _secretBits(params)), extractable, usages);
  },
  // Not a standard one: Workers have it too.
  timingSafeEqual(a, b) {
    if (a.byteLength !== b.byteLength) throw new TypeError("Both must have the same length");
    return _crypto("equal", _view(a), _view(b));
  },
};
