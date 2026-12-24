// WebAssembly global API over the engine's private native hooks (`__ps_wasm_take`).
// Compilation from bytes at runtime is disallowed, matching Cloudflare workerd.

interface WasmModInfo {
  imports: { module: string; name: string; kind: string }[];
  exports: { name: string; kind: string }[];
}
interface WasmNatives {
  setErrors(errors: [runtime: ErrorConstructor, link: ErrorConstructor]): void;
  validate(bytes: unknown): boolean;
  moduleInfo(mod: unknown): WasmModInfo;
  moduleCustomSections(mod: unknown, sectionName: unknown): ArrayBuffer[];
  moduleMake(idx: number, proto: object): object;
  kind(v: unknown): number;
  memoryNew(initial: number, max: number | null, proto: object): object;
  memoryBuffer(mem: unknown): ArrayBuffer;
  memoryGrow(mem: unknown, delta: number): number;
  tableNew(elem: number, initial: number, max: number | null, value: unknown, proto: object): object;
  tableLength(tbl: unknown): number;
  tableGet(tbl: unknown, index: unknown): unknown;
  tableSet(tbl: unknown, index: unknown, value: unknown): void;
  tableGrow(tbl: unknown, delta: unknown, value: unknown): number;
  globalNew(valType: number, mutable: boolean, value: unknown, proto: object): object;
  globalGet(glb: unknown): unknown;
  globalSet(glb: unknown, value: unknown): void;
  globalType(glb: unknown): number;
  instantiate(
    mod: unknown,
    imports: unknown,
    instProto: object,
    memProto: object,
    tblProto: object,
    glbProto: object,
  ): [object, Record<string, unknown>];
}
declare function __ps_wasm_take(): WasmNatives;

const _wasmRaw = __ps_wasm_take();
// Whether there may be an object that `structuredClone` has to refuse.
let _hasWasm = false;
const _wasmExports = new WeakMap<object, Record<string, unknown>>();

const _wasmErrorClass = (name: string): ErrorConstructor => {
  const Ctor = function (this: Error, message?: string): Error {
    const err = new Error(message === undefined ? "" : String(message));
    Object.setPrototypeOf(err, new.target ? new.target.prototype : Ctor.prototype);
    return err;
  } as unknown as ErrorConstructor;
  Object.defineProperty(Ctor, "name", { value: name, writable: false, enumerable: false, configurable: true });
  Object.defineProperty(Ctor, "length", { value: 1, writable: false, enumerable: false, configurable: true });
  Object.setPrototypeOf(Ctor.prototype, Error.prototype);
  Object.defineProperty(Ctor.prototype, "name", { value: name, writable: true, enumerable: false, configurable: true });
  Object.defineProperty(Ctor.prototype, "message", { value: "", writable: true, enumerable: false, configurable: true });
  return Ctor;
};

const _WasmCompileError = _wasmErrorClass("CompileError");
const _WasmLinkError = _wasmErrorClass("LinkError");
const _WasmRuntimeError = _wasmErrorClass("RuntimeError");
_wasmRaw.setErrors([_WasmRuntimeError, _WasmLinkError]);

const _wasmToU32 = (value: unknown, what: string): number => {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 0xffffffff) {
    throw new TypeError(what + ": Value is non-convertible to a non-negative uint32");
  }
  return n >>> 0;
};

const _wasmIsBufferSource = (v: unknown): boolean =>
  v instanceof ArrayBuffer || ArrayBuffer.isView(v);

const _wasmTableElemCode = (elem: unknown): number => {
  if (elem === "anyfunc" || elem === "funcref") return 0;
  if (elem === "externref") return 1;
  throw new TypeError("WebAssembly.Table(): Descriptor property 'element' must be a WebAssembly reference type");
};

const _wasmValTypeCode = (val: unknown): number => {
  if (val === "i32") return 0;
  if (val === "i64") return 1;
  if (val === "f32") return 2;
  if (val === "f64") return 3;
  if (val === "anyfunc" || val === "funcref") return 4;
  if (val === "externref") return 5;
  throw new TypeError("WebAssembly.Global(): A global of type '" + String(val) + "' cannot be created in JavaScript");
};

const _WasmModule = function Module(_bytes: unknown): never {
  if (!new.target) throw new TypeError("WebAssembly.Module(): WebAssembly.Module must be invoked with 'new'");
  throw new _WasmCompileError("WebAssembly.Module(): Wasm code generation disallowed by embedder");
} as unknown as {
  new (bytes: unknown): object;
  prototype: Record<string, unknown>;
  exports(mod: unknown): { name: string; kind: string }[];
  imports(mod: unknown): { module: string; name: string; kind: string }[];
  customSections(mod: unknown, sectionName: string): ArrayBuffer[];
};
Object.defineProperty(_WasmModule.prototype, Symbol.toStringTag, { value: "WebAssembly.Module", writable: true, enumerable: false, configurable: true });
Object.defineProperty(_WasmModule, "exports", {
  value: function exports(mod: unknown): { name: string; kind: string }[] {
    if (_wasmRaw.kind(mod) !== 1) throw new TypeError("WebAssembly.Module.exports(): Argument 0 must be a WebAssembly.Module");
    return _wasmRaw.moduleInfo(mod).exports;
  },
  writable: true, enumerable: true, configurable: true,
});
Object.defineProperty(_WasmModule, "imports", {
  value: function imports(mod: unknown): { module: string; name: string; kind: string }[] {
    if (_wasmRaw.kind(mod) !== 1) throw new TypeError("WebAssembly.Module.imports(): Argument 0 must be a WebAssembly.Module");
    return _wasmRaw.moduleInfo(mod).imports;
  },
  writable: true, enumerable: true, configurable: true,
});
Object.defineProperty(_WasmModule, "customSections", {
  value: function customSections(mod: unknown, sectionName: string): ArrayBuffer[] {
    if (_wasmRaw.kind(mod) !== 1) throw new TypeError("WebAssembly.Module.customSections(): Argument 0 must be a WebAssembly.Module");
    return _wasmRaw.moduleCustomSections(mod, sectionName);
  },
  writable: true, enumerable: true, configurable: true,
});

const _wasmModule = (idx: number): object => {
  _hasWasm = true;
  return _wasmRaw.moduleMake(idx, _WasmModule.prototype);
};

const _WasmMemory = function Memory(descriptor: { initial?: unknown; maximum?: unknown }): object {
  if (!new.target) throw new TypeError("WebAssembly.Memory(): WebAssembly.Memory must be invoked with 'new'");
  if (descriptor === null || typeof descriptor !== "object") {
    throw new TypeError("WebAssembly.Memory(): Argument 0 must be a memory descriptor");
  }
  const initial = _wasmToU32(descriptor.initial, "WebAssembly.Memory()");
  let max: number | null = null;
  if (descriptor.maximum !== undefined) {
    max = _wasmToU32(descriptor.maximum, "WebAssembly.Memory()");
    if (max < initial) throw new RangeError("WebAssembly.Memory(): Property 'maximum': value " + max + " is below the lower bound " + initial);
  }
  const nt = new.target as { prototype: object };
  _hasWasm = true;
  return _wasmRaw.memoryNew(initial, max, nt.prototype);
} as unknown as {
  new (descriptor: { initial: number; maximum?: number }): { buffer: ArrayBuffer; grow(delta: number): number };
  prototype: Record<string, unknown>;
};
Object.defineProperty(_WasmMemory.prototype, Symbol.toStringTag, { value: "WebAssembly.Memory", writable: true, enumerable: false, configurable: true });
Object.defineProperty(_WasmMemory.prototype, "buffer", {
  get(this: unknown): ArrayBuffer { return _wasmRaw.memoryBuffer(this); },
  enumerable: true, configurable: true,
});
Object.defineProperty(_WasmMemory.prototype, "grow", {
  value: function grow(this: unknown, delta: unknown): number { return _wasmRaw.memoryGrow(this, delta as number); },
  writable: true, enumerable: true, configurable: true,
});

const _WasmTable = function Table(descriptor: { element?: unknown; initial?: unknown; maximum?: unknown }, value?: unknown): object {
  if (!new.target) throw new TypeError("WebAssembly.Table(): WebAssembly.Table must be invoked with 'new'");
  if (descriptor === null || typeof descriptor !== "object") {
    throw new TypeError("WebAssembly.Table(): Argument 0 must be a table descriptor");
  }
  const elem = _wasmTableElemCode(descriptor.element);
  const initial = _wasmToU32(descriptor.initial, "WebAssembly.Table()");
  let max: number | null = null;
  if (descriptor.maximum !== undefined) {
    max = _wasmToU32(descriptor.maximum, "WebAssembly.Table()");
    if (max < initial) throw new RangeError("WebAssembly.Table(): Property 'maximum': value " + max + " is below the lower bound " + initial);
  }
  const nt = new.target as { prototype: object };
  _hasWasm = true;
  return _wasmRaw.tableNew(elem, initial, max, value, nt.prototype);
} as unknown as {
  new (descriptor: { element: string; initial: number; maximum?: number }, value?: unknown): object;
  prototype: Record<string, unknown>;
};
Object.defineProperty(_WasmTable.prototype, Symbol.toStringTag, { value: "WebAssembly.Table", writable: true, enumerable: false, configurable: true });
Object.defineProperty(_WasmTable.prototype, "length", {
  get(this: unknown): number { return _wasmRaw.tableLength(this); },
  enumerable: true, configurable: true,
});
Object.defineProperty(_WasmTable.prototype, "get", {
  value: function get(this: unknown, index: unknown): unknown { return _wasmRaw.tableGet(this, index); },
  writable: true, enumerable: true, configurable: true,
});
Object.defineProperty(_WasmTable.prototype, "set", {
  value: function set(this: unknown, index: unknown, value?: unknown): void { _wasmRaw.tableSet(this, index, value); },
  writable: true, enumerable: true, configurable: true,
});
Object.defineProperty(_WasmTable.prototype, "grow", {
  value: function grow(this: unknown, delta: unknown, value?: unknown): number { return _wasmRaw.tableGrow(this, delta, value); },
  writable: true, enumerable: true, configurable: true,
});

const _WasmGlobal = function Global(descriptor: { value?: unknown; mutable?: unknown }, value?: unknown): object {
  if (!new.target) throw new TypeError("WebAssembly.Global(): WebAssembly.Global must be invoked with 'new'");
  if (descriptor === null || typeof descriptor !== "object") {
    throw new TypeError("WebAssembly.Global(): Argument 0 must be a global descriptor");
  }
  const vt = _wasmValTypeCode(descriptor.value);
  const mutable = Boolean(descriptor.mutable);
  const nt = new.target as { prototype: object };
  _hasWasm = true;
  return _wasmRaw.globalNew(vt, mutable, value, nt.prototype);
} as unknown as {
  new (descriptor: { value: string; mutable?: boolean }, value?: unknown): object;
  prototype: Record<string, unknown>;
};
Object.defineProperty(_WasmGlobal.prototype, Symbol.toStringTag, { value: "WebAssembly.Global", writable: true, enumerable: false, configurable: true });
Object.defineProperty(_WasmGlobal.prototype, "value", {
  get(this: unknown): unknown { return _wasmRaw.globalGet(this); },
  set(this: unknown, v: unknown): void { _wasmRaw.globalSet(this, v); },
  enumerable: true, configurable: true,
});
Object.defineProperty(_WasmGlobal.prototype, "valueOf", {
  value: function valueOf(this: unknown): unknown { return _wasmRaw.globalGet(this); },
  writable: true, enumerable: true, configurable: true,
});

const _WasmInstance = function Instance(mod: unknown, importObject?: unknown): object {
  if (!new.target) throw new TypeError("WebAssembly.Instance(): must be invoked with 'new'");
  if (_wasmRaw.kind(mod) !== 1) {
    throw new TypeError("WebAssembly.Instance(): Argument 0 must be a WebAssembly.Module");
  }
  const nt = new.target as { prototype: object };
  const pair = _wasmRaw.instantiate(mod, importObject, nt.prototype, _WasmMemory.prototype, _WasmTable.prototype, _WasmGlobal.prototype);
  _wasmExports.set(pair[0], pair[1]);
  return pair[0];
} as unknown as {
  new (mod: object, importObject?: object): { exports: Record<string, unknown> };
  prototype: Record<string, unknown>;
};
Object.defineProperty(_WasmInstance.prototype, Symbol.toStringTag, { value: "WebAssembly.Instance", writable: true, enumerable: false, configurable: true });
Object.defineProperty(_WasmInstance.prototype, "exports", {
  get(this: unknown): Record<string, unknown> {
    if (_wasmRaw.kind(this) !== 2) {
      throw new TypeError("WebAssembly.Instance.prototype.exports: Receiver is not a WebAssembly.Instance");
    }
    return _wasmExports.get(this as object)!;
  },
  enumerable: true, configurable: true,
});

const _wasmValidate = function validate(bytes: unknown): boolean {
  return _wasmRaw.validate(bytes);
};

const _wasmCompile = function compile(_bytes: unknown): Promise<object> {
  return Promise.reject(new _WasmCompileError("WebAssembly.compile(): Wasm code generation disallowed by embedder"));
};

const _wasmInstantiate = function instantiate(source: unknown, importObject?: unknown): Promise<unknown> {
  if (_wasmRaw.kind(source) === 1) {
    try {
      return Promise.resolve(new _WasmInstance(source as object, importObject as object | undefined));
    } catch (e) {
      return Promise.reject(e);
    }
  }
  if (_wasmIsBufferSource(source)) {
    return Promise.reject(new _WasmCompileError("WebAssembly.instantiate(): Wasm code generation disallowed by embedder"));
  }
  return Promise.reject(new TypeError("WebAssembly.instantiate(): Argument 0 must be a buffer source or a WebAssembly.Module object"));
};

const WebAssembly: Record<string, unknown> = {};
Object.defineProperty(WebAssembly, Symbol.toStringTag, { value: "WebAssembly", writable: false, enumerable: false, configurable: true });
for (const [name, value] of [
  ["CompileError", _WasmCompileError],
  ["LinkError", _WasmLinkError],
  ["RuntimeError", _WasmRuntimeError],
  ["Module", _WasmModule],
  ["Instance", _WasmInstance],
  ["Memory", _WasmMemory],
  ["Table", _WasmTable],
  ["Global", _WasmGlobal],
] as [string, unknown][]) {
  Object.defineProperty(WebAssembly, name, { value, writable: true, enumerable: false, configurable: true });
}
for (const [name, value] of [
  ["compile", _wasmCompile],
  ["instantiate", _wasmInstantiate],
  ["validate", _wasmValidate],
] as [string, unknown][]) {
  Object.defineProperty(WebAssembly, name, { value, writable: true, enumerable: true, configurable: true });
}
