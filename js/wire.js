// Frames to and from the cell process; docs/architecture.md has their meaning. A frame leaves
// only after the turn that sent it has committed.

// The largest body sent with its head instead of as a stream, and the largest piece of a stream.
const _INLINE = 1048576;
const _PIECE = 65536;
const _CREDIT = 262144;

let _lastId = 0;
const _send = (head, payload) => { __blade_send(payload ?? null, JSON.stringify(head)); };

// Requests this VM is waiting for.
const _calls = new Map();
// `send` sends the request under the number it gets.
const _call = (send) => {
  const id = ++_lastId;
  send(id);
  return new Promise((resolve, reject) => { _calls.set(id, { resolve, reject }); });
};
const _answered = (head, payload) => {
  const call = _calls.get(head.id);
  if (!call) return;
  _calls.delete(head.id);
  if (!head.error) return call.resolve({ head, payload });
  const error = _makeError(head.error.name, head.error.message);
  error.remote = true;
  call.reject(error);
};

// Bodies on their way out, by stream number.
const _outgoing = new Map();
const _sendBody = (head, body) => {
  if (body === null || body === undefined) return _send(head);
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  if (bytes instanceof Uint8Array && bytes.length <= _INLINE) return _send({ ...head, body: true }, bytes);
  const sid = ++_lastId;
  _send({ ...head, body: sid });
  _pump(sid, bytes instanceof Uint8Array ? ReadableStream.from([bytes]) : bytes);
};
const _pump = async (sid, stream) => {
  const reader = stream.getReader();
  const out = { credit: _CREDIT, cancelled: false, wake: null, reader };
  _outgoing.set(sid, out);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (out.cancelled) return;
      if (done) return _send({ t: "end", sid });
      if (!ArrayBuffer.isView(value)) throw new TypeError("A body stream must produce bytes");
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      for (let at = 0; at < bytes.length;) {
        const n = Math.min(_PIECE, bytes.length - at);
        // Sending less than that would make the credit come back in ever smaller amounts.
        while (out.credit < n) {
          await new Promise((resolve) => { out.wake = resolve; });
          if (out.cancelled) return;
        }
        _send({ t: "data", sid }, bytes.subarray(at, at + n));
        out.credit -= n;
        at += n;
      }
    }
  } catch (e) {
    if (!out.cancelled) _send({ t: "end", sid, error: _failure(e).message });
  } finally {
    _outgoing.delete(sid);
  }
};
const _credited = ({ sid, bytes }) => {
  const out = _outgoing.get(sid);
  if (!out) return;
  out.credit += bytes;
  out.wake?.();
};
const _cancelled = ({ sid }) => {
  const out = _outgoing.get(sid);
  if (!out) return;
  out.cancelled = true;
  out.wake?.();
  out.reader.cancel(new Error("The reader went away")).catch(() => {});
};

// Bodies on their way in. Credit is returned as the program reads, so an unread body stops its
// sender instead of filling this VM.
const _incoming = new Map();
const _receive = (sid) => {
  const body = { pieces: [], ended: false, error: null, wake: null };
  _incoming.set(sid, body);
  return new ReadableStream({
    async pull(controller) {
      if (body.pieces.length === 0 && !body.ended) await new Promise((resolve) => { body.wake = resolve; });
      if (body.pieces.length > 0) {
        const piece = body.pieces.shift();
        controller.enqueue(piece);
        if (!body.ended) _send({ t: "credit", sid, bytes: piece.length });
      } else if (body.error !== null) {
        controller.error(new TypeError(body.error));
      } else {
        controller.close();
      }
    },
    cancel() {
      if (_incoming.delete(sid)) _send({ t: "cancel", sid });
    },
  }, { highWaterMark: 0 });
};
const _received = ({ sid }, payload) => {
  const body = _incoming.get(sid);
  if (!body) return;
  body.pieces.push(Uint8Array.fromBase64(payload));
  body.wake?.();
};
const _ended = ({ sid, error }) => {
  const body = _incoming.get(sid);
  if (!body) return;
  _incoming.delete(sid);
  body.ended = true;
  body.error = error ?? null;
  body.wake?.();
};

// The body a head announces: null, bytes, or a stream.
const _bodyOf = (head, payload) =>
  head.body === true ? Uint8Array.fromBase64(payload) : typeof head.body === "number" ? _receive(head.body) : null;

// Encoded values: text in the payload, or a stream when it is too long for one frame.
const _MAX_TEXT = 33554432;
const _sendText = (head, text) => {
  if (text.length <= _INLINE / 4) return _send(head, text);
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > _MAX_TEXT) throw new RangeError("The value is too large: 32 MiB is the most");
  _sendBody(head, bytes);
};
const _textOf = async (head, payload) => {
  if (head.body === undefined) return payload;
  return new TextDecoder().decode(await _collect(_bodyOf(head, payload), _MAX_TEXT));
};

// Reads a body to its end: null, bytes, or a stream of bytes.
const _collect = async (body, limit) => {
  if (body === null) return new Uint8Array(0);
  if (body instanceof Uint8Array) return body;
  const pieces = [];
  let length = 0;
  for await (const piece of body) {
    if (!(piece instanceof Uint8Array)) throw new TypeError("A body stream must produce bytes");
    pieces.push(piece);
    length += piece.length;
    if (length > limit) throw new RangeError("The body is too large");
  }
  if (pieces.length === 1) return pieces[0];
  const all = new Uint8Array(length);
  let at = 0;
  for (const piece of pieces) { all.set(piece, at); at += piece.length; }
  return all;
};

const _failure = (e) =>
  e instanceof Error ? { name: String(e.name), message: String(e.message) } : { name: "Error", message: String(e) };
