/// Channels between two ends in the same VM, as `MessageChannel` has them: what is posted into one port is cloned and
/// comes out of the other as an event, in a turn of its own.

interface PortState {
  /// Null once closed, or handed over.
  peer: PortState | null;
  port: MessagePort | null;
  /// What came before anyone listened.
  waiting: { data: unknown; ports: MessagePort[] }[];
  started: boolean;
}
const _portStates = new WeakMap<MessagePort, PortState>();
const _portState = (port: MessagePort): PortState => {
  const state = _portStates.get(port);
  if (state === undefined) throw new TypeError("Illegal invocation");
  return state;
};
const _noState = (): PortState => ({ peer: null, port: null, waiting: [], started: false });
let _makingPort: PortState | null = null;
const _newPort = (state: PortState): MessagePort => {
  _makingPort = state;
  return new MessagePort();
};
/// Hands a port over to a new one, and leaves it closed.
const _movePort = (from: MessagePort, to: MessagePort): void => {
  const state = _portState(from);
  state.port = to;
  state.started = false;
  _portStates.set(to, state);
  _portStates.set(from, _noState());
};
const _deliver = (state: PortState): void => {
  setTimeout(() => {
    if (!state.started || state.port === null) return;
    const next = state.waiting.shift();
    if (next !== undefined) state.port.dispatchEvent(new MessageEvent("message", next));
  }, 0);
};

class MessagePort extends EventTarget {
  #onmessage: EventListener | null = null;
  constructor() {
    if (_makingPort === null) throw new TypeError("Illegal constructor");
    super();
    const state = _makingPort;
    _makingPort = null;
    state.port = this;
    _portStates.set(this, state);
    super.addEventListener("message", (event: Event) => {
      if (typeof this.#onmessage === "function") this.#onmessage.call(this, event);
      else this.#onmessage?.handleEvent(event);
    });
  }
  get onmessage(): EventListener | null { return this.#onmessage; }
  set onmessage(listener: unknown) {
    this.#onmessage = typeof listener === "function" || (typeof listener === "object" && listener !== null) ? listener as EventListener : null;
    this.start();
  }
  postMessage(message: unknown, options?: Iterable<unknown> | { transfer?: Iterable<unknown> }): void {
    const { peer } = _portState(this);
    const given = options === undefined || options === null ? [] : Symbol.iterator in options ? options : options.transfer ?? [];
    const { value, ports } = _cloneFor(message, [...given], this);
    if (peer === null) return;
    peer.waiting.push({ data: value, ports });
    if (peer.started) _deliver(peer);
  }
  start(): void {
    const state = _portState(this);
    if (state.started) return;
    state.started = true;
    for (let i = state.waiting.length; i > 0; i--) _deliver(state);
  }
  close(): void {
    const state = _portState(this), { peer } = state;
    state.peer = null;
    if (peer !== null) peer.peer = null;
  }
}
_setTag(MessagePort.prototype, "MessagePort");

class MessageChannel {
  #ports: [MessagePort, MessagePort];
  constructor() {
    const one = _noState(), two = _noState();
    one.peer = two;
    two.peer = one;
    this.#ports = [_newPort(one), _newPort(two)];
  }
  get port1(): MessagePort { return this.#ports[0]; }
  get port2(): MessagePort { return this.#ports[1]; }
}
_setTag(MessageChannel.prototype, "MessageChannel");
