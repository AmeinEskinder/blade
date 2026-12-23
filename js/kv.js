// Workers KV, kept by js/system/kv.js.

const _MAX_KV_VALUE = 26214400;

const _kvAs = async (response, type = "text") => {
  if (type === "stream") return response.body;
  if (type !== "text" && type !== "json" && type !== "arrayBuffer") throw new TypeError("Unknown type " + type);
  return await response[type]();
};

_BINDINGS.kv = ({ id }) => {
  const stub = _systemStub("$KV", id, ["remove", "list"]);
  const read = async (key, options) => {
    const type = typeof options === "string" ? options : options?.type;
    const { result, response } = await _callStore(stub, "read", [_checkStoreKey(key, 512)]);
    if (result === null) return { value: null, metadata: null, cacheStatus: null };
    return { value: await _kvAs(response, type), metadata: result.metadata, cacheStatus: null };
  };
  const readAny = async (key, options, pick) => {
    if (!Array.isArray(key)) return pick(await read(key, options));
    if (key.length > 100) throw new RangeError("get() takes at most 100 keys");
    return new Map(await Promise.all(key.map(async (k) => [k, pick(await read(k, options))])));
  };
  return {
    get: (key, options) => readAny(key, options, ({ value }) => value),
    getWithMetadata: (key, options) => readAny(key, options, (found) => found),
    async put(key, value, { expiration, expirationTtl, metadata = null } = {}) {
      _checkStoreKey(key, 512);
      const now = Math.floor(Date.now() / 1000);
      const expires = expiration ?? (expirationTtl === undefined ? null : now + expirationTtl);
      if (expires !== null && !(Number.isInteger(expires) && expires >= now + 60)) throw new RangeError("A value must expire at least 60 seconds from now");
      if (new TextEncoder().encode(JSON.stringify(metadata)).length > 1024) throw new RangeError("Metadata holds at most 1024 bytes as JSON");
      await _callStore(stub, "write", [key, metadata, expires, _MAX_KV_VALUE], _storable(value, _MAX_KV_VALUE));
    },
    delete: async (key) => { await stub.remove(_checkStoreKey(key, 512)); },
    list: async ({ prefix = "", limit, cursor } = {}) => await stub.list(prefix ?? "", _listLimit(limit), cursor || null),
  };
};
