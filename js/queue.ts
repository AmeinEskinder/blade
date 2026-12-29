// Queues: the binding that sends, and the batches a consumer gets. js/system/queue.ts keeps the
// messages, as { type, body, size, delay } with the body as text.

const _MAX_MESSAGE = 131072;
const _MAX_BATCH = 262144;
const _MAX_BATCH_COUNT = 100;
const _MAX_DELAY = 86400;

const _delaySeconds = (delay: unknown): number => {
  if (typeof delay !== "number" || !Number.isInteger(delay) || delay < 0 || delay > _MAX_DELAY) {
    throw new RangeError("delaySeconds must be a whole number from 0 to " + _MAX_DELAY);
  }
  return delay;
};

type QueueContentType = "json" | "text" | "bytes" | "v8";
interface QueueMetrics {
  backlogCount: number;
  backlogBytes: number;
  oldestMessageTimestamp?: Date;
}
interface QueueRetryOptions { delaySeconds?: number }
interface QueueSendOptions extends QueueRetryOptions { contentType?: QueueContentType }
interface QueueMessageInput extends QueueSendOptions { body: unknown }

/// The size is that of the message, before base64.
interface PackedMessage {
  type: QueueContentType;
  body: string;
  size: number;
  delay: number;
}
const _packMessage = (value: unknown, type: QueueContentType, delay: number): PackedMessage => {
  _delaySeconds(delay);
  if (type === "bytes") {
    if (!(value instanceof ArrayBuffer) && !ArrayBuffer.isView(value)) throw new TypeError('A "bytes" message must be a buffer');
    const bytes = _view(value);
    return { type, body: bytes.toBase64(), size: bytes.length, delay };
  }
  if (type === "text" && typeof value !== "string") throw new TypeError('A "text" message must be a string');
  const body = type === "text" ? value : type === "json" ? JSON.stringify(value) : type === "v8" ? _encode(value) : undefined;
  if (typeof body !== "string") throw new TypeError("Cannot send this body as contentType " + type);
  return { type, body, size: _utf8(body).length, delay };
};
const _unpackMessage = ({ type, body }: QueueMessage): unknown =>
  type === "bytes" ? Uint8Array.fromBase64(body).buffer : type === "text" ? body : type === "json" ? JSON.parse(body) : _decode(body);

const _queue = ({ queue, delivery_delay = 0 }: { queue: string; delivery_delay?: number }) => {
  const stub = _systemStub("$Queue", queue, ["push", "metrics"]);
  _delaySeconds(delivery_delay);
  const metrics = async (): Promise<QueueMetrics> => await stub.metrics() as QueueMetrics;
  const sendBatch = async (messages: Iterable<QueueMessageInput>, { delaySeconds = delivery_delay }: QueueRetryOptions = {}) => {
    const packed: PackedMessage[] = [];
    let total = 0;
    for (const { body, contentType = "json", delaySeconds: delay = delaySeconds } of messages) {
      if (packed.length === _MAX_BATCH_COUNT) throw new RangeError("sendBatch() takes at most 100 messages");
      const message = _packMessage(body, contentType, delay);
      if (message.size > _MAX_MESSAGE) throw new RangeError("A queue message holds at most 128 KiB");
      total += message.size;
      if (total > _MAX_BATCH) throw new RangeError("sendBatch() takes at most 256 KiB");
      packed.push(message);
    }
    const result = packed.length ? await stub.push(packed) as QueueMetrics : await metrics();
    return { metadata: { metrics: result } };
  };
  const binding = {
    metrics, sendBatch,
    send: async (body: unknown, { contentType, delaySeconds }: QueueSendOptions = {}) =>
      await sendBatch([{ body, contentType, delaySeconds }]),
  };
  _bindingMethods(binding);
  return binding;
};
_BINDINGS.queue = _queue;

/// A message a queue consumer gets: its id, when it was sent, its attempts, and its body.
interface QueueMessage {
  id: string;
  sent: number;
  attempts: number;
  type: QueueContentType;
  body: string;
}
// A direct call through a service binding has no queue to store the messages in.
const _queueArgs = (name: unknown, messages: unknown): [string, QueueMessage[]] => {
  if (typeof name !== "string") throw new TypeError("Failed to execute 'queue' on 'Fetcher': parameter 1 is not of type 'string'.");
  if (!Array.isArray(messages)) throw new TypeError("Failed to execute 'queue' on 'Fetcher': parameter 2 is not of type 'Array'.");
  return [name, messages.map(({ id, timestamp, attempts, body }) => {
    const sent = timestamp instanceof Date ? timestamp.getTime() : timestamp;
    if (typeof sent !== "number") throw new TypeError("Incorrect type for the 'timestamp' field on 'ServiceBindingQueueMessage': the provided value is not of type 'date'.");
    if (!Number.isInteger(attempts)) throw new TypeError("The value cannot be converted because it is not an integer.");
    if (body === undefined) throw new TypeError("Expected one of body or serializedBody for each message");
    return { id: String(id), sent, attempts, type: "v8", body: _encode(body) };
  })];
};

type QueueDecision = number | null;
const _queueDecide = new WeakMap<object, (outcome: QueueDecision) => void>();
const _queueDecideAll = new WeakMap<object, (outcome: QueueDecision) => void>();
const _queueDelayOf = (options?: QueueRetryOptions): number => options?.delaySeconds === undefined ? -1 : _delaySeconds(options.delaySeconds);

class _QueueMessage {
  declare id: string;
  declare timestamp: Date;
  declare attempts: number;
  declare body: unknown;
  constructor(message: QueueMessage, decide: (outcome: QueueDecision) => void) {
    this.id = message.id;
    this.timestamp = new Date(message.sent);
    this.attempts = message.attempts;
    this.body = _unpackMessage(message);
    _queueDecide.set(this, decide);
  }
  ack(): void { _queueDecide.get(this)?.(null); }
  retry(options?: QueueRetryOptions): void { _queueDecide.get(this)?.(_queueDelayOf(options)); }
}

class _QueueBatch {
  declare queue: string;
  declare messages: _QueueMessage[];
  declare metadata: { metrics: QueueMetrics };
  constructor(queue: string, messages: _QueueMessage[], metrics: QueueMetrics, decideAll: (outcome: QueueDecision) => void) {
    this.queue = queue;
    this.messages = messages;
    this.metadata = { metrics };
    _queueDecideAll.set(this, decideAll);
  }
  ackAll(): void { _queueDecideAll.get(this)?.(null); }
  retryAll(options?: QueueRetryOptions): void { _queueDecideAll.get(this)?.(_queueDelayOf(options)); }
}

// The first decision about a message stands. One with none follows the handler's outcome.
const _deliverQueue = async (target: WorkerHandlers | null | undefined, ctx: WorkerContext, who: string, queue: string, sent: QueueMessage[], metrics: QueueMetrics = { backlogCount: 0, backlogBytes: 0 }) => {
  if (typeof target?.queue !== "function") throw new Error(who + " has no queue handler");
  const decisions: (QueueDecision | undefined)[] = sent.map(() => undefined);
  let all: QueueDecision | undefined;
  const messages = sent.map((message, i) => new _QueueMessage(message, (outcome) => {
    if (all === undefined && decisions[i] === undefined) decisions[i] = outcome;
  }));
  const batch = new _QueueBatch(queue, messages, metrics, (outcome) => { if (all === undefined) all = outcome; });
  let failed = false;
  const fail = (error: unknown) => {
    _uncaught("Uncaught in queue", error);
    failed = true;
  };
  const waiting: Promise<unknown>[] = [];
  ctx.waitUntil = (work) => { waiting.push(Promise.resolve(work).catch(fail)); };
  try { await target.queue(batch, _env, ctx); } catch (e) { fail(e); }
  // Another waitUntil may have been registered by the batch that just settled.
  while (waiting.length) await Promise.all(waiting.splice(0));
  return { decisions, all, failed };
};

// The built-in queue needs one delay per message, null when done and -1 for its own delay.
_WORKER_EVENTS.queue = async (target, ctx, queue, sent, metrics) => {
  const { decisions, all, failed } = await _deliverQueue(target, ctx, "The main module", String(queue), sent as QueueMessage[], metrics as QueueMetrics);
  const fallback = all === undefined ? (failed ? -1 : null) : all;
  return decisions.map((decision) => decision === undefined ? fallback : decision);
};

// A service binding reports the decisions the handler made, including those for the whole batch.
const _serviceQueue = async (target: WorkerHandlers | null | undefined, ctx: WorkerContext, who: string, queue: string, sent: QueueMessage[]) => {
  const { decisions, all, failed } = await _deliverQueue(target, ctx, who, queue, sent);
  const delay = (n: number) => n < 0 ? {} : { delaySeconds: n };
  const retryBatch = typeof all === "number" ? { retry: true, ...delay(all) } : { retry: false };
  const explicitAcks = sent.filter((_, i) => decisions[i] === null).map((message) => message.id);
  const retryMessages = decisions.flatMap((n, i) => typeof n === "number" ? [{ msgId: sent[i].id, ...delay(n) }] : []);
  return { outcome: failed ? "exception" : "ok", ackAll: all === null, retryBatch, explicitAcks, retryMessages };
};
