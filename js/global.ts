// The web's names that the VM or `web.ts` has already.
const _clonePlain = structuredClone;
/// The names of what cannot be cloned although it is an object: classes of the platform.
const _isPlatform = (v: object): boolean => {
  const kind = _classOf(v), named = (globalThis as unknown as Record<string, unknown>)[kind];
  return kind !== "Object" && (typeof named !== "function" || v instanceof named);
};
const _refuseClone = (v: unknown): never => {
  const kind = typeof v === "object" ? _classOf(v as object) : "";
  if (kind !== "" && _isPlatform(v as object) && !/^(Weak|Promise|Finalization|WebAssembly|.*(Generator|Iterator|Buffer)$)/.test(kind)) {
    throw new DOMException(`Could not serialize object of type "${kind}". This type does not support serialization.`, "DataCloneError");
  }
  const what = typeof v === "function" || typeof v === "symbol" ? String(v) : `#<${(v as object).constructor?.name ?? "Object"}>`;
  throw new DOMException(`${what} could not be cloned.`, "DataCloneError");
};

/// A clone of any value. `known` has the objects that were cloned already or are handed over.
const _cloneAny = (root: unknown, known: Map<object, object>): unknown => {
  const clone = (v: unknown): unknown => {
    if (typeof v === "symbol" || typeof v === "function") return _refuseClone(v);
    if (v === null || typeof v !== "object") return v;
    const found = known.get(v);
    if (found !== undefined) return found;
    const keep = <T extends object>(made: T): T => { known.set(v, made); return made; };
    const fill = (made: object): object => {
      for (const k of Object.keys(v)) (made as Record<string, unknown>)[k] = clone((v as Record<string, unknown>)[k]);
      return made;
    };
    if (Array.isArray(v)) return fill(keep(new Array(v.length)));
    if (v instanceof Map) {
      const made = keep(new Map<unknown, unknown>());
      for (const [k, x] of [...v]) made.set(clone(k), clone(x));
      return made;
    }
    if (v instanceof Set) {
      const made = keep(new Set<unknown>());
      for (const x of [...v]) made.add(clone(x));
      return made;
    }
    if (v instanceof Date) return keep(new Date(v.getTime()));
    if (v instanceof RegExp) return keep(new RegExp(v.source, v.flags));
    if (v instanceof Number || v instanceof String || v instanceof Boolean || v instanceof BigInt) return keep(Object((v as object).valueOf()));
    if (v instanceof ArrayBuffer) return v.detached ? _refuseClone(v) : keep(v.slice(0));
    if (ArrayBuffer.isView(v)) {
      const buffer = clone(v.buffer) as ArrayBuffer, kind = _viewClasses[_classOf(v)];
      return keep(new (kind as new (b: ArrayBuffer, at: number, n: number) => ArrayBufferView)(buffer, v.byteOffset, v instanceof DataView ? v.byteLength : (v as Uint8Array).length));
    }
    if (v instanceof CryptoKey) return keep(_copyKey(v));
    if (v instanceof DOMException) return keep(new DOMException(v.message, v.name));
    if (v instanceof Error) {
      const { name } = v, message = Object.getOwnPropertyDescriptor(v, "message");
      const made = keep(_makeError(Object.hasOwn(_errorClasses, name) ? name : "Error", message && "value" in message ? String(message.value) : undefined));
      Object.defineProperty(made, "stack", { value: v.stack, writable: true, configurable: true });
      if (Object.hasOwn(v, "cause")) Object.defineProperty(made, "cause", { value: clone(v.cause), writable: true, configurable: true });
      return made;
    }
    // Nobody can write to the bytes of either.
    if (v instanceof File) { const made = keep(new File([], v.name, { type: v.type, lastModified: v.lastModified })); made._bytes = v._bytes; return made; }
    if (v instanceof Blob) { const made = keep(new Blob([], { type: v.type })); made._bytes = v._bytes; return made; }
    if (_wasmRaw.kind(v) === 1) throw new Error("Unable to deserialize cloned data.");
    return _isPlatform(v) ? _refuseClone(v) : fill(keep({}));
  };
  return clone(root);
};

/// A clone of `value` with what is handed over: buffers, and ports, which it lists. `sender` cannot hand over itself.
const _cloneFor = (value: unknown, transfer: unknown[], sender?: MessagePort): { value: unknown; ports: MessagePort[] } => {
  const known = new Map<object, object>();
  const buffers: ArrayBuffer[] = [], ports: MessagePort[] = [];
  for (const one of transfer) {
    if (known.has(one as object) || one === sender) return _refuseClone(one);
    if (one instanceof ArrayBuffer && !one.detached) buffers.push(one);
    else if (one instanceof MessagePort && _portState(one).port === one) ports.push(one);
    else return _refuseClone(one);
    known.set(one, one);
  }
  if (known.size === 0) {
    try {
      return { value: _clonePlain(value), ports };
    } catch {
      // Not plain data: the clone below takes it, or says why not.
    }
  }
  if (known.size === 1 && value === buffers[0]) return { value: buffers[0].transfer(), ports };
  // What is handed over leaves its owner only once nothing can fail any more.
  for (const one of buffers) known.set(one, one.slice(0));
  const moved = ports.map((port) => { const to = _newPort(_noState()); known.set(port, to); return to; });
  const made = _cloneAny(value, known);
  for (const one of buffers) one.transfer();
  ports.forEach((port, i) => { _movePort(port, moved[i]); });
  return { value: made, ports: moved };
};
const _structuredClone = function structuredClone(value: unknown, options?: { transfer?: Iterable<unknown> } | null): unknown {
  if (arguments.length === 0) throw new TypeError("structuredClone requires 1 argument");
  return _cloneFor(value, [...options?.transfer ?? []]).value;
};
const _plainAtob = atob, _plainBtoa = btoa;
const _atob = function atob(data: unknown): string {
  if (arguments.length === 0) throw new TypeError("atob requires 1 argument");
  const text = `${data}`;
  try { return _plainAtob(text); } catch {
    throw new DOMException("atob() called with invalid base64-encoded data. (Only whitespace, '+', '/', alphanumeric ASCII, and up to two terminal '=' signs when the input data length is divisible by 4 are allowed.)", "InvalidCharacterError");
  }
};
const _btoa = function btoa(data: unknown): string {
  if (arguments.length === 0) throw new TypeError("btoa requires 1 argument");
  const text = `${data}`;
  try { return _plainBtoa(text); } catch {
    throw new DOMException("btoa() can only operate on characters in the Latin1 (ISO/IEC 8859-1) range.", "InvalidCharacterError");
  }
};
const _navigator = { userAgent: "Cloudflare-Workers", language: "en", languages: ["en"], hardwareConcurrency: 1, platform: "" };

_defineGlobals({
  TextEncoder, TextDecoder: _TextDecoder, URL, URLSearchParams, Headers, Body, SubtleCrypto, WebAssembly, reportError, structuredClone: _structuredClone, atob: _atob, btoa: _btoa,
});
