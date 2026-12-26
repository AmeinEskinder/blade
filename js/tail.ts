// The cell opens one trace per invocation. Its number follows the handler and the work it leaves
// behind through the same asynchronous context as AsyncLocalStorage.
interface TraceRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  getUnredacted(): TraceRequest;
}
interface TraceItem<RequestInfo = TraceRequest, Message = unknown> {
  event: { request: RequestInfo; response?: { status: number } }
    | { cron: string; scheduledTime: number } | { queue: string; batchSize: number } | { rpcMethod: string } | null;
  eventTimestamp: number;
  scriptName: string | null;
  entrypoint?: string;
  logs: { timestamp: number; level: string; message: unknown[] }[];
  exceptions: { timestamp: number; name: string; message: string }[];
  diagnosticsChannelEvents: { timestamp: number; channel: string; message: Message }[];
  outcome: "ok" | "exception" | "exceededCpu" | "exceededMemory" | "canceled";
  executionModel: "stateless";
  truncated: boolean;
  cpuTime: number;
  wallTime: number;
}

const _TRACE_KEY = {};
interface Invocation {
  id: number;
  tail: boolean;
  pending: number;
  records: number;
  bytes: number;
  truncated: boolean;
  failed: boolean;
  recording: boolean;
}

const _invocation = (): Invocation | undefined => {
  const ctx = __ps_async_ctx_get() as AsyncContext;
  if (ctx?.[0] === _TRACE_KEY) return ctx[1] as Invocation;
  return undefined;
};

// Never hold references to the program's values. Send each observation while the turn is still
// running so even a fatal VM limit leaves the cell what was recorded before it.
const _record = (kind: "channel" | "log" | "exception" | "event", value: unknown, channel?: string): void => {
  const run = _invocation();
  if (!run || run.tail || !run.pending || run.recording) return;
  if (++run.records > 128 && kind !== "exception") { run.truncated = true; return; }
  run.recording = true;
  try {
    // Channel messages use structured clone, so a Date, a buffer or a cyclic value survives.
    const text = JSON.stringify(kind === "channel" ? { timestamp: Date.now(), channel, message: _encode(value) } : value);
    if (text.length > 65536 - run.bytes) { run.truncated = true; return; }
    run.bytes += text.length;
    _send({ t: "trace", id: run.id, kind }, text);
  } catch {
    // An unprintable value must not change what the program does.
    run.truncated = true;
  } finally {
    run.recording = false;
  }
};

// Bless calls this before formatting a console line or notifying a channel's subscribers.
const _observe = (name: string, message: unknown, channel: boolean): void => {
  if (channel) _record("channel", message, name);
  else _record("log", { timestamp: Date.now(), level: name, message });
};

const _uncaught = (where: string, error: unknown): void => {
  const run = _invocation();
  if (!run || run.tail) return console.error(where, error);
  run.failed = true;
  const failure = _failure(error);
  _record("exception", { timestamp: Date.now(), ...failure });
  __bless_log("error", where + " " + failure.name + ": " + failure.message);
};

const _settled = (run: Invocation): void => {
  if (--run.pending) return;
  // Only a tail holds its answer for waitUntil. A producer has already sent its response.
  if (run.tail) _send({ t: "res", id: run.id });
  else _send({ t: "trace", id: run.id, kind: "done", truncated: run.truncated, failed: run.failed });
};

const _waitUntil = (work: unknown): void => {
  const run = _invocation();
  const waiting = Promise.resolve(work).catch((e) => { _uncaught("Uncaught in waitUntil", e); });
  if (run?.pending) {
    run.pending++;
    waiting.then(() => _settled(run));
  }
};

interface TraceRequestData { url: string; method: string; headers: [string, string][] }
const _tailRequest = ({ url, method, headers: pairs }: TraceRequestData): TraceRequest => {
  const headers = Object.fromEntries(new Headers(pairs));
  const original: TraceRequest = { url, method, headers, getUnredacted() { return original; } };
  const safe = { ...headers };
  for (const key of Object.keys(safe)) {
    if (/^(cookie|set-cookie)$|auth|jwt|key|secret|token/i.test(key)) safe[key] = "REDACTED";
  }
  return { ...original, headers: safe };
};

const _tail = async (payload: string): Promise<void> => {
  const raw: TraceItem<TraceRequestData, string> = JSON.parse(payload);
  const event = raw.event;
  const item: TraceItem = {
    ...raw,
    event: event && "request" in event ? { ...event, request: _tailRequest(event.request) } : event,
    diagnosticsChannelEvents: raw.diagnosticsChannelEvents.map(entry => ({ ...entry, message: _decode(entry.message) })),
  };
  const ctx = _workerContext({});
  const target = _workerHandlers(_app?.default, ctx);
  if (typeof target?.tail !== "function") throw new Error("The main module has no tail handler");
  await target.tail([item], _env, ctx);
};

const _invokeWorker = async (run: Invocation, head: FrameHead, payload: string): Promise<void> => {
  try {
    if (run.tail) await _tail(payload);
    else await _serve(head, payload);
  } catch (e) {
    _uncaught("Uncaught in tail", e);
  } finally {
    _settled(run);
  }
};

const _request = (head: FrameHead, payload: string, traced: boolean): void => {
  const tail = head.kind === "event" && head.method === "tail";
  if (!tail && !traced) { void _serve(head, payload); return; }
  const run: Invocation = { id: Number(head.id), tail, pending: 1, bytes: 0, records: 0, truncated: false, failed: false, recording: false };
  _alsIn([_TRACE_KEY, run], () => _invokeWorker(run, head, payload), undefined, []);
};
