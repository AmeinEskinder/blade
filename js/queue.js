// Queues: the binding that sends, and the batches a consumer gets. js/system/queue.js keeps the
// messages, as { type, body, size, delay } with the body as text.

const _MAX_MESSAGE = 131072;
const _MAX_BATCH = 262144;
const _MAX_BATCH_COUNT = 100;
const _MAX_DELAY = 86400;

const _delaySeconds = (delay) => {
  if (!Number.isInteger(delay) || delay < 0 || delay > _MAX_DELAY) {
    throw new RangeError("delaySeconds must be a whole number from 0 to " + _MAX_DELAY);
  }
  return delay;
};

const _packMessage = (value, type, delay) => {
  _delaySeconds(delay);
  if (type === "bytes") {
    if (!(value instanceof ArrayBuffer) && !ArrayBuffer.isView(value)) throw new TypeError("A \"bytes\" message must be a buffer");
    const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return { type, body: bytes.toBase64(), size: bytes.length, delay };
  }
  if (type === "text" && typeof value !== "string") throw new TypeError("A \"text\" message must be a string");
  const body = type === "text" ? value : type === "json" ? JSON.stringify(value) : type === "v8" ? _encode(value) : undefined;
  if (typeof body !== "string") throw new TypeError("Cannot send this body as contentType " + type);
  return { type, body, size: new TextEncoder().encode(body).length, delay };
};
const _unpackMessage = ({ type, body }) =>
  type === "bytes" ? Uint8Array.fromBase64(body).buffer : type === "text" ? body : type === "json" ? JSON.parse(body) : _decode(body);

_BINDINGS.queue = ({ queue, delivery_delay = 0 }) => {
  const stub = _systemStub("$Queue", queue, ["push"]);
  _delaySeconds(delivery_delay);
  const send = async (messages) => {
    let total = 0;
    for (const { size } of messages) {
      if (size > _MAX_MESSAGE) throw new RangeError("A queue message holds at most 128 KB");
      total += size;
    }
    if (messages.length > _MAX_BATCH_COUNT) throw new RangeError("sendBatch() takes at most 100 messages");
    if (total > _MAX_BATCH) throw new RangeError("sendBatch() takes at most 256 KB");
    if (messages.length > 0) await stub.push(messages);
  };
  return {
    send: async (body, { contentType = "json", delaySeconds = delivery_delay } = {}) =>
      await send([_packMessage(body, contentType, delaySeconds)]),
    sendBatch: async (messages, options = {}) => await send(Array.from(messages, (m) =>
      _packMessage(m.body, m.contentType ?? "json", m.delaySeconds ?? options.delaySeconds ?? delivery_delay))),
  };
};

// Answers with what to do about each message, in order: null when it is done with, or the delay
// before the next attempt, -1 for the consumer's own.
_WORKER_EVENTS.queue = async (target, queue, sent) => {
  if (typeof target?.queue !== "function") throw new Error("The main module has no queue handler");
  // The first decision about a message stands; one with none follows the handler's outcome.
  const outcomes = sent.map(() => undefined);
  const decide = (i, outcome) => { if (outcomes[i] === undefined) outcomes[i] = outcome; };
  const delayOf = (options) => options?.delaySeconds === undefined ? -1 : _delaySeconds(options.delaySeconds);
  const batch = {
    queue,
    messages: sent.map((message, i) => ({
      id: message.id,
      timestamp: new Date(message.sent),
      attempts: message.attempts,
      body: _unpackMessage(message),
      ack() { decide(i, null); },
      retry(options) { decide(i, delayOf(options)); },
    })),
    ackAll() { sent.forEach((_, i) => { decide(i, null); }); },
    retryAll(options) { const delay = delayOf(options); sent.forEach((_, i) => { decide(i, delay); }); },
  };
  const waiting = [];
  const ctx = { ..._workerContext, waitUntil(work) { waiting.push(work); } };
  let outcome = null;
  try {
    await target.queue(batch, _env, ctx);
    await Promise.all(waiting);
  } catch (e) {
    console.error("Uncaught in queue", e);
    outcome = -1;
  }
  return outcomes.map((decided) => decided === undefined ? outcome : decided);
};
