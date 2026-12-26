// The value never leaves this VM. Each time it goes out it gets a new handle, so one
// receiver can go away while another still uses it.
interface CapExport {
  value: object;
  refs: number;
}
const _capExports = new Map<number, CapExport>();
const _capOwners = new WeakMap<object, CapExport>();
const _capStubs = new WeakMap<object, CapStub>();
const _capImports = new Map<number, { refs: number }>();
const _MAX_CAPS = 4096;
const _DISPOSED = "RPC stub used after being disposed.";

const _exportCap = (id: number, value: object): void => {
  let owner = _capOwners.get(value);
  if (!owner) {
    owner = { value, refs: 0 };
    _capOwners.set(value, owner);
  }
  if (!_capExports.size) __bless_hold(true);
  owner.refs++;
  _capExports.set(id, owner);
};
const _dropRef = (owner: CapExport): void => {
  if (--owner.refs) return;
  const value = owner.value;
  _capOwners.delete(value);
  _disposeResult(value);
};
const _releaseCap = ({ cap }: FrameHead): void => {
  if (typeof cap !== "number") return;
  const owner = _capExports.get(cap);
  if (!owner) return;
  _capExports.delete(cap);
  if (!_capExports.size) __bless_hold(false);
  _dropRef(owner);
};

interface RemoteHandle extends Disposable {
  dup(): RemoteHandle;
  (...args: unknown[]): Promise<unknown>;
}

interface CapStub {
  call: (method: string | null, get: boolean, args: unknown[]) => Promise<unknown>;
  dup: () => RemoteHandle;
  dispose: () => void;
}

// One handle on the link can have several local users. A parameter lives for the call.
// A dup() of it, including one passed on to another VM, lives until disposed in turn.
const _capStub = (cap: number): RemoteHandle => {
  const share = { refs: 0 };
  _capImports.set(cap, share);
  const make = (): RemoteHandle => {
    share.refs++;
    let disposed = false;
    const dup = (): RemoteHandle => {
      if (disposed) throw new Error(_DISPOSED);
      if (_capImports.get(cap) !== share) throw new TypeError("The RPC target is gone");
      return make();
    };
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      if (!--share.refs && _capImports.get(cap) === share) {
        _capImports.delete(cap);
        _send({ t: "cap-release", cap });
      }
    };
    const call = (method: string | null, get: boolean, args: unknown[]): Promise<unknown> => {
      if (disposed) return Promise.reject(new Error(_DISPOSED));
      if (_capImports.get(cap) !== share) return Promise.reject(new TypeError("The RPC target is gone"));
      return _rpcCall({ t: "req", id: 0, kind: "cap-rpc", to: "cap", cap, method, get }, args);
    };
    const handle = Object.assign((...args: unknown[]) => call(null, false, args), { dup, [Symbol.dispose]: dispose });
    const stub = new Proxy(handle, {
      get(target, name) {
        if (name === Symbol.dispose) return target[Symbol.dispose];
        if (name === "dup") return target.dup;
        if (name === Symbol.toStringTag) return "JsRpcStub";
        if (name === "toString") return () => "[object JsRpcStub]";
        if (typeof name !== "string" || name === "then" || name === "toJSON") return undefined;
        // A property becomes a call when invoked, a read when awaited.
        const invoke = (...args: unknown[]) => call(name, false, args);
        return Object.defineProperty(invoke, "then", {
          value: (resolve: (v: unknown) => void, reject: (e: unknown) => void) => call(name, true, []).then(resolve, reject),
        });
      },
    });
    _capStubs.set(stub, { call, dup, dispose });
    return stub;
  };
  return make();
};

const _invokeCap = (target: object, head: FrameHead, args: unknown[]): unknown => {
  const name = head.method;
  if (name !== null && typeof name !== "string") throw new TypeError("Invalid RPC method");
  const remote = _capStubs.get(target);
  if (remote) return remote.call(name, head.get === true, args);
  if (name === null) {
    if (typeof target !== "function") throw new TypeError("The RPC target is not a function.");
    return target(...args);
  }
  // Look up the descriptor on the prototype itself. An own property must not shadow it.
  if (target instanceof RpcTarget && name !== "constructor") {
    for (let p = Object.getPrototypeOf(target); p && p !== RpcTarget.prototype && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
      const field = Object.getOwnPropertyDescriptor(p, name);
      if (!field) continue;
      const value: unknown = field.get ? field.get.call(target) : field.value;
      if (head.get === true) return typeof value === "function" ? value.bind(target) : value;
      if (typeof value === "function") return Reflect.apply(value, target, args);
      break;
    }
  }
  throw new TypeError('The RPC receiver does not implement the method "' + name + '".');
};
