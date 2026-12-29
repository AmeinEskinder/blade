const _versionMetadata = (id: string, tag: string, timestamp: number) =>
  Object.freeze({ id, tag, timestamp: new Date(timestamp).toISOString() });

interface RateConfig {
  namespace_id: string;
  simple: { limit: number; period: 10 | 60 };
}
const _rateLimit = ({ namespace_id, simple }: RateConfig) => {
  const stub = _systemStub("$RateLimit", namespace_id, ["admit"]);
  return {
    async limit({ key, delta = 1 }: { key: string; delta?: number }) {
      if (!Number.isSafeInteger(delta) || delta < 1) throw new RangeError("delta must be a positive integer");
      const success = await stub.admit(_checkStoreKey(key, 1024), simple.limit, simple.period, delta);
      return { success: success === true };
    },
  };
};
_BINDINGS.ratelimit = _rateLimit;

const _metricBytes = (value: unknown): Uint8Array => {
  if (typeof value === "string") return _utf8(value);
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return _view(value);
  throw new TypeError("Expected a string, ArrayBuffer or view");
};

const _analyticsDataset = ({ dataset }: { dataset: string }) => {
  const stub = _systemStub("$Analytics", dataset, ["record"]);
  return {
    writeDataPoint(event: unknown = {}): void {
      const { indexes = [], doubles = [], blobs = [] } = _checkDict(event, "writeDataPoint", "AnalyticsEngineDataset", 1, "AnalyticsEngineDataPoint");
      if (!Array.isArray(indexes) || !Array.isArray(doubles) || !Array.isArray(blobs)) throw new TypeError("Expected arrays");
      if (indexes.length > 1 || doubles.length > 20 || blobs.length > 20) throw new RangeError("Too many data point fields");
      const index = indexes.length ? indexes[0] : "";
      if (typeof index !== "string" || _utf8(index).length > 96) throw new TypeError("Expected a string index of at most 96 bytes");
      for (const n of doubles) if (!Number.isFinite(n)) throw new TypeError("Expected finite doubles");
      let size = 0;
      const encoded = [];
      for (const blob of blobs) {
        const bytes = _metricBytes(blob);
        size += bytes.length;
        if (size > 16384) throw new RangeError("Blobs exceed 16 KiB");
        encoded.push(bytes.toBase64());
      }
      _waitUntil(stub.record(JSON.stringify({ at: Date.now(), index, doubles, blobs: encoded })));
    },
  };
};
_BINDINGS.analytics = _analyticsDataset;
