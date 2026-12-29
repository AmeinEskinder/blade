// A property is a path, not a request. A call (or awaiting a property) fixes its arguments
// and schedules a send. Until the microtask runs, dependent calls can join the same request.
interface RpcEndpoint {
  head: FrameHead | (() => Promise<FrameHead>);
  hold?: () => RemoteHandle;
}
interface RpcPromise extends Promise<unknown>, Disposable {
  (...args: unknown[]): RpcPromise;
  dup(): RpcPromise;
}
interface RpcPath {
  endpoint: RpcEndpoint;
  parent?: RpcPending;
  keys: string[];
  canceled?: boolean;
}

// Each step starts on the receiver (-1) or an earlier step. References replace argument
// slots with earlier results. An empty path duplicates the result of a previous step.
type RpcOp = { op: "get"; key: string } | { op: "call"; method: string | null; args: unknown[] };
interface RpcStep {
  on: number;
  ops: RpcOp[];
  refs: [number, number][];
  intermediate: boolean;
}
type RpcReply = { value: unknown; deferred?: boolean } | { error: ReturnType<typeof _failure> };
const _rpcPaths = new WeakMap<object, RpcPath>();
const _sameEndpoint = (a: RpcEndpoint, b: RpcEndpoint): boolean =>
  a === b || (typeof a.head !== "function" && typeof b.head !== "function" && JSON.stringify(a.head) === JSON.stringify(b.head));

const _rpcProperty = (endpoint: RpcEndpoint, keys: string[], parent?: RpcPending): RpcPromise =>
  _rpcProxyPath({ endpoint, keys, parent });
const _rpcPromise = (endpoint: RpcEndpoint, keys: string[], args: unknown[], parent?: RpcPending): RpcPromise =>
  _rpcCallProxy(new RpcPending({ endpoint, parent, keys }, args));
const _rpcCallProxy = (parent: RpcPending): RpcPromise =>
  _rpcProxyPath({ endpoint: parent.path.endpoint, keys: [], parent });

const _rpcProxyPath = (path: RpcPath): RpcPromise => {
  const { endpoint, parent, keys } = path;
  const property = keys.length !== 0;
  const tag = property ? "JsRpcProperty" : "JsRpcPromise";
  let read: RpcPending | undefined;
  const evaluate = (): RpcPending => property ? read = new RpcPending(path) : parent!;
  const invoke = (...args: unknown[]) => _rpcCallProxy(new RpcPending(path, args));
  const proxy = new Proxy(invoke, {
    get(_, name) {
      if (name === Symbol.toStringTag) return tag;
      if (name === Symbol.dispose) return () => {
        if (property && _rpcDisposeCancels()) path.canceled = true;
        (property ? read : parent)?.dispose();
      };
      if (name === "toString") return () => "[object " + tag + "]";
      if (name === "then" || name === "catch" || name === "finally") {
        const promise = evaluate().read(true);
        return promise[name].bind(promise);
      }
      if (name === "dup") return () => _rpcCallProxy(new RpcPending({ endpoint, keys: [], parent: evaluate() }));
      if (typeof name !== "string" || name === "toJSON") return undefined;
      return _rpcProxyPath({ ...path, keys: [...keys, name] });
    },
  });
  _rpcPaths.set(proxy, path);
  // The promise methods and disposer are supplied by the get trap.
  return proxy as RpcPromise;
};

// A later call can join several previously independent groups. Preserve the order
// in which the user invoked their methods, regardless of the order of its arguments.
let _rpcOrder = 0;
class RpcPending {
  order = 0;
  path: RpcPath;
  args?: unknown[];
  inputs = new Map<number, RpcPending>();
  batch: Set<RpcPending> | null = new Set();
  answer = Promise.withResolvers<unknown>();
  observed = false;
  requested = false;
  disposed = false;
  settled = false;
  held?: RemoteHandle;
  result: unknown;
  deferred = false;
  constructor(path: RpcPath, args?: unknown[]) {
    const previous = path.parent;
    if (previous?.settled && !previous.disposed && path.keys.length) {
      const endpoint = _rpcDestination(previous.result);
      if (endpoint) path = { endpoint, keys: path.keys, canceled: path.canceled };
    }
    this.path = path;
    this.args = args;
    // Intermediate calls have no user rejection handler. Their errors travel down the chain.
    this.answer.promise.catch(_disposesNothing);
    try {
      if (path.canceled) throw new DOMException(_rpcCanceled, "AbortError");
      if (path.parent?.disposed) throw new Error("RPC promise used after being disposed.");
      if (!path.parent) this.held = path.endpoint.hold?.();
      if (path.parent?.batch) this.batch = path.parent.batch;
      for (let i = 0; args && i < args.length; i++) {
        const value = args[i];
        const input = typeof value === "function" && _rpcPaths.get(value);
        if (!input) continue;
        const source = input.keys.length ? new RpcPending(input) : input.parent!;
        this.inputs.set(i, source);
        if (!source.batch || path.parent?.batch === null || source.path.parent?.batch === null || !_sameEndpoint(path.endpoint, source.path.endpoint)) continue;
        if (source.batch !== this.batch) {
          for (const other of this.batch!) {
            source.batch.add(other);
            other.batch = source.batch;
          }
          this.batch = source.batch;
        }
      }
      this.order = ++_rpcOrder;
      if (!this.batch!.size) queueMicrotask(() => { if (this.batch) _dispatchRpc(this.batch); });
      this.batch!.add(this);
    } catch (e) {
      this.batch = null;
      this.fail(e);
    }
  }
  read(claim = false): Promise<unknown> {
    this.observed ||= claim;
    this.requested = true;
    if (this.deferred) {
      this.deferred = false;
      const load = this.result as RemoteHandle;
      load().then((value) => this.finish(value), (error) => this.fail(error)).finally(() => load[Symbol.dispose]());
    }
    return this.answer.promise;
  }
  finish(value: unknown, deferred = false): void {
    if (this.settled) return _disposeResult(value);
    this.result = value;
    if (!this.observed && value !== null && (typeof value === "function" || typeof value === "object")) _keepRpcResult(this);
    if (deferred) {
      this.deferred = true;
      if (this.requested) this.read();
      return;
    }
    this.settled = true;
    this.answer.resolve(value);
  }
  fail(error: unknown): void {
    this.settled = true;
    this.answer.reject(error);
  }
  dispose(): void {
    if (this.disposed) return;
    if (!this.settled && !this.deferred && !_rpcDisposeCancels()) return;
    this.disposed = true;
    _disposeResult(this.result);
    if (!this.settled) this.fail(new DOMException(_rpcCanceled, "AbortError"));
  }
}

const _rpcOps = (keys: string[], args?: unknown[]): RpcOp[] => {
  const path = args ? keys.slice(0, -1) : keys;
  const ops: RpcOp[] = path.map((key) => ({ op: "get", key }));
  if (args) ops.push({ op: "call", method: keys.at(-1) ?? null, args });
  return ops;
};

// Only calls connected by a result travel together. Unrelated requests can still run
// concurrently, even on the same connection.
const _dispatchRpc = (batch: Set<RpcPending>): void => {
  const calls = [...batch];
  for (const call of calls) call.batch = null;
  const single = calls.length === 1 ? calls[0] : undefined;
  const solo = single && !single.disposed && !single.path.parent && !single.inputs.size &&
    typeof single.path.endpoint.head !== "function" ? _rpcOps(single.path.keys, single.args) : [];
  if (solo.length === 1) {
    // A call nothing joined: the old wire format, without the pipeline machinery.
    const only = solo[0];
    const head = single!.path.endpoint.head as FrameHead;
    const get = only.op === "get";
    _rpcExchange({ ...head, method: get ? only.key : only.method, get }, get ? [] : only.args)
      .then((value) => single!.finish(value), (error) => single!.fail(error))
      .finally(() => single!.held?.[Symbol.dispose]());
    return;
  }
  _dispatchPipeline(calls);
};

const _dispatchPipeline = async (calls: RpcPending[]): Promise<void> => {
  calls.sort((a, b) => a.order - b.order);
  try {
    const indices = new Map<RpcPending, number>();
    const steps: RpcStep[] = [];
    const active: RpcPending[] = [];
    // A branch or a dup may still need a result whose original promise was disposed.
    const needed = new Set(calls.filter((call) => !call.disposed));
    for (let i = calls.length - 1; i >= 0; i--) {
      const call = calls[i];
      if (!needed.has(call)) continue;
      if (call.path.parent) needed.add(call.path.parent);
      for (const input of call.inputs.values()) needed.add(input);
    }
    for (const call of calls) {
      if (!needed.has(call)) continue;
      const { parent, keys } = call.path;
      const on = parent ? indices.get(parent) : -1;
      const args = call.args?.slice();
      const refs: [number, number][] = [];
      for (const [i, input] of call.inputs) {
        const index = indices.get(input);
        if (index === undefined) args![i] = await input.read();
        else {
          args![i] = null;
          refs.push([i, index]);
          steps[index].intermediate = true;
        }
      }
      const ops = _rpcOps(keys, args);
      if (on === undefined) {
        // A chain extended after the send continues on the already pending answer.
        const value = await parent!.read();
        call.finish(await _runRpcOps(value, ops));
        continue;
      }
      if (on >= 0) steps[on].intermediate = true;
      indices.set(call, steps.length);
      active.push(call);
      steps.push({ on, ops, refs, intermediate: false });
    }
    if (!active.length) return;
    const endpoint = active[0].path.endpoint;
    const head = typeof endpoint.head === "function" ? await endpoint.head() : endpoint.head;
    const first = steps[0].ops[0];
    const method = first.op === "get" ? first.key : first.method;
    if (steps.length === 1 && steps[0].ops.length === 1) {
      const result = await _rpcExchange({ ...head, method, get: first.op === "get" }, first.op === "get" ? [] : first.args);
      active[0].finish(result);
      return;
    }
    for (let i = 0; i < steps.length; i++) {
      if (active[i].observed) steps[i].intermediate = false;
    }
    const replies = await _rpcExchange({ ...head, method, pipeline: true }, steps, _readRpcReplies);
    if (!Array.isArray(replies) || replies.length !== active.length) throw new TypeError("Invalid RPC reply");
    for (let i = 0; i < active.length; i++) {
      const reply: RpcReply = replies[i];
      if ("error" in reply) {
        const error = _makeError(reply.error.name, reply.error.message);
        active[i].fail(Object.assign(error, { remote: true }));
      } else {
        active[i].finish(reply.value, reply.deferred);
      }
    }
  } catch (error) {
    for (const call of calls) if (!call.settled) call.fail(error);
  } finally {
    for (const call of calls) call.held?.[Symbol.dispose]();
  }
};

const _noRpcMember = (name: string): TypeError => new TypeError('The RPC receiver does not implement the method "' + name + '".');

const _reservedRpcMember = (name: string): TypeError => new TypeError("'" + name + "' is a reserved method and cannot be called over RPC.");

// Only application prototypes expose a target's interface. In particular an instance
// field (including ctx and env) cannot shadow or add a method. Data uses own keys only.
const _rpcMember = (target: unknown, name: string): unknown => {
  if (name.startsWith("_") || name === "prototype" || Object.hasOwn(Object.prototype, name)) throw _noRpcMember(name);
  if (name === "dup" || (target instanceof DurableObject && _HANDLERS.includes(name)) ||
      (target instanceof WorkerEntrypoint && _ENTRYPOINT_HANDLERS.includes(name))) {
    throw _reservedRpcMember(name);
  }
  if (target instanceof RpcTarget || target instanceof DurableObject || target instanceof WorkerEntrypoint) {
    for (let p = Object.getPrototypeOf(target); p && p !== Object.prototype && p !== RpcTarget.prototype &&
         p !== DurableObject.prototype && p !== WorkerEntrypoint.prototype; p = Object.getPrototypeOf(p)) {
      const field = Object.getOwnPropertyDescriptor(p, name);
      if (field) {
        if (field.get) return field.get.call(target);
        if (typeof field.value === "function") return field.value;
        break;
      }
    }
  } else if (target !== null && typeof target === "object" &&
             (Array.isArray(target) || Object.getPrototypeOf(target) === Object.prototype || Object.getPrototypeOf(target) === null) &&
             Object.hasOwn(target, name)) return Reflect.get(target, name);
  throw _noRpcMember(name);
};

// A method may return a delegated binding or a forwarded capability.
const _rpcDestination = (value: unknown): RpcEndpoint | undefined => {
  if (!value || (typeof value !== "object" && typeof value !== "function")) return;
  const remote = _capStubs.get(value);
  if (remote) return remote.endpoint;
  const to = _bindingProxies.get(value);
  if (!to) return;
  if (!("$" in to)) return { head: { t: "req", kind: "rpc", to } };
  if (to.$ === "service") return { head: { t: "req", kind: "rpc", to: to.to, entrypoint: to.entrypoint, props: to.props } };
};

const _runRpcOps = async (target: unknown, ops: RpcOp[]): Promise<unknown> => {
  if (!ops.length) return typeof target === "function" ? _capStubs.get(target)?.dup() ?? target : target;
  const path: string[] = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const name = op.op === "get" ? op.key : op.method;
    const remote = _rpcDestination(target);
    if (remote) {
      // A forwarded capability keeps its remaining path on the next link too.
      const keys: string[] = [];
      for (const step of ops.slice(i)) {
        if (step.op === "call") {
          if (step.method !== null) keys.push(step.method);
          return new RpcPending({ endpoint: remote, keys }, step.args).read();
        }
        keys.push(step.key);
      }
      return new RpcPending({ endpoint: remote, keys }).read();
    }
    if (name !== null) path.push(name);
    const value = name === null ? target : _rpcMember(target, name);
    if (op.op === "call") {
      if (typeof value !== "function") throw new TypeError('"' + (path.join(".") || "(this)") + '" is not a function.');
      return Reflect.apply(value, name === null ? undefined : target, op.args);
    }
    if (i === ops.length - 1) return typeof value === "function" && !_capStubs.has(value) ? value.bind(target) : value;
    target = await value;
    if (target === null || (typeof target !== "object" && typeof target !== "function")) throw _noRpcMember(op.key);
  }
};

const _rpcStep = (step: unknown, index: number): RpcStep => {
  const invalid = () => new TypeError("Invalid RPC pipeline");
  if (!step || typeof step !== "object" || !("on" in step && typeof step.on === "number" && Number.isInteger(step.on) &&
      step.on >= -1 && step.on < index && "ops" in step && Array.isArray(step.ops) && "refs" in step &&
      Array.isArray(step.refs) && "intermediate" in step && typeof step.intermediate === "boolean")) throw invalid();
  const { on, ops, refs, intermediate } = step;
  if (!ops.length && on === -1) throw invalid();
  for (const [i, op] of ops.entries()) {
    if (op?.op === "get" && typeof op.key === "string") continue;
    if (op?.op !== "call" || i !== ops.length - 1 || (typeof op.method !== "string" && op.method !== null) || !Array.isArray(op.args)) throw invalid();
  }
  const last = ops.at(-1);
  for (const ref of refs) {
    if (!Array.isArray(ref) || ref.length !== 2 || !Number.isInteger(ref[0]) || !Number.isInteger(ref[1]) ||
        ref[0] < 0 || last?.op !== "call" || ref[0] >= last.args.length || ref[1] < 0 || ref[1] >= index) throw invalid();
  }
  return { on, ops, refs, intermediate };
};

const _serveRpc = async (target: object, head: FrameHead, args: unknown[]): Promise<void> => {
  const response = { t: "res", id: head.id };
  const forwarded = _capStubs.get(target);
  if (!head.pipeline) {
    const name = head.method;
    if (typeof name !== "string" && (name !== null || head.get)) throw new TypeError("Invalid RPC method");
    const result = await _runRpcOps(target, _rpcOps(name === null ? [] : [name], head.get ? undefined : args));
    try { _rpcEncode(response, result); }
    finally { if (forwarded) _disposeResult(result); }
    return;
  }
  // Array.map supplies each step with its index, which bounds its backward references.
  const steps = args.map(_rpcStep);
  const replies: RpcReply[] = [];
  const at = (index: number): unknown => {
    if (index === -1) return target;
    const reply = replies[index];
    if ("error" in reply) throw _makeError(reply.error.name, reply.error.message);
    return reply.value;
  };
  try {
    if (forwarded) {
      // Preserve the pipeline when a stub has crossed another VM. The export's
      // in-flight reference keeps its imported handle live for this request.
      const source = forwarded.endpoint.head;
      const fields = typeof source === "function" ? await source() : source;
      const rows = await _rpcExchange({ ...fields, method: head.method, pipeline: true }, steps, _readRpcReplies);
      if (!Array.isArray(rows) || rows.length !== steps.length) throw new TypeError("Invalid RPC reply");
      replies.push(...rows);
    } else for (const { on, ops, refs } of steps) {
      try {
        const last = ops.at(-1);
        if (last?.op === "call") for (const [slot, index] of refs) last.args[slot] = at(index);
        replies.push({ value: await _runRpcOps(at(on), ops) });
      } catch (e) { replies.push({ error: _failure(e) }); }
    }
    // Never clone an intermediate data graph merely to keep the promise reusable.
    // If the caller later awaits it, the returned function materializes it once.
    const handles = new Map<object, number>();
    _rpcSend(response, () => JSON.stringify(replies.map((reply, i) => {
      if ("error" in reply) return reply;
      const { value } = reply;
      // Fluent methods often return the same receiver dozens of times. Give the
      // caller independent shares of one handle instead of exhausting the frame.
      if ((typeof value === "function" && !_bindingProxies.has(value)) || value instanceof RpcTarget) {
        const previous = handles.get(value);
        if (previous !== undefined) return { duplicate: previous };
        handles.set(value, i);
      }
      const deferred = !forwarded && !head.caps && steps[i].intermediate && value !== null &&
        typeof value === "object" && !(value instanceof RpcTarget) && !_bindingProxies.has(value) && !(Symbol.dispose in value);
      const text = _encode(deferred ? () => value : value, _rpcWrite);
      return { text, deferred: deferred || reply.deferred, caps: _attachments?.caps.length ?? 0, streams: _attachments?.streams.length ?? 0 };
    })));
  } finally {
    if (forwarded) for (const reply of replies) if ("value" in reply) _disposeResult(reply.value);
  }
};

// Each result owns its own slice of the attachments, even if another branch of
// the same pipeline received a handle to the same target.
const _readRpcReplies = (text: string, received: Received): RpcReply[] => {
  let cap = 0, stream = 0;
  const rows = JSON.parse(text);
  if (!Array.isArray(rows)) throw new TypeError("Invalid RPC reply");
  const replies: RpcReply[] = [];
  for (const row of rows) {
    if ("error" in row) {
      replies.push({ error: row.error });
      continue;
    }
    if ("duplicate" in row) {
      const original = replies[row.duplicate];
      const handle = original && "value" in original && typeof original.value === "function" && _capStubs.get(original.value);
      if (!handle) throw new TypeError("Invalid RPC duplicate");
      replies.push({ value: handle.dup() });
      continue;
    }
    const value = _rpcRevive(row.text, received);
    const caps = received.caps.slice(cap, row.caps);
    const streams = received.streams.slice(stream, row.streams);
    cap = row.caps;
    stream = row.streams;
    const dispose = caps.length || streams.length ? () => _disposeReceived(caps, streams) : _disposesNothing;
    replies.push({ value: _rpcResult({ value, dispose }), deferred: row.deferred });
  }
  return replies;
};

// A promise can outlive its first dependent call. Keep unclaimed handles for the
// invocation, including waitUntil, then give them back without relying on GC.
const _keepRpcResult = (call: RpcPending): void => {
  const event = _event();
  if (event?.pending) (event.rpc ??= new Set()).add(call);
  else _disposeResult(call.result);
};
const _releaseRpcResults = (event: EventState): void => {
  if (--event.pending!) return;
  for (const call of event.rpc ?? []) if (!call.observed) _disposeResult(call.result);
  event.rpc?.clear();
};
