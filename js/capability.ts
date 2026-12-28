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
  (...args: unknown[]): RpcPromise;
}

interface CapStub {
  endpoint: RpcEndpoint;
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
    const endpoint: RpcEndpoint = { head: { t: "req", to: "cap", kind: "cap-rpc", cap }, hold: dup };
    const handle = Object.assign((...args: unknown[]) => _rpcPromise(endpoint, [], args), { dup, [Symbol.dispose]: dispose });
    const stub = new Proxy(handle, {
      get(target, name) {
        if (name === Symbol.dispose) return target[Symbol.dispose];
        if (name === "dup") return target.dup;
        if (name === Symbol.toStringTag) return "JsRpcStub";
        if (name === "toString") return () => "[object JsRpcStub]";
        if (typeof name !== "string" || name === "then" || name === "toJSON") return undefined;
        return _rpcProperty(endpoint, [name]);
      },
    });
    _capStubs.set(stub, { endpoint, dup, dispose });
    return stub;
  };
  return make();
};
