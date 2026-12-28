// The envelope travels separately from the original MIME bytes.
const _mailAddress = (address: unknown): string => {
  if (typeof address !== "string" || address.length > 254 || !/^[^\s@<>,;:\x00-\x1f]+@[^\s@<>,;:\x00-\x1f]+$/.test(address)) {
    throw new TypeError("Invalid email address");
  }
  return address;
};

const _mailHeaders = (bytes: Uint8Array): Headers => {
  const text = new TextDecoder().decode(bytes.subarray(0, 65536));
  const end = text.search(/\r?\n\r?\n/);
  if (end < 1) throw new TypeError("Missing email headers or header separator");
  const headers = new Headers();
  for (const line of text.slice(0, end).replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon < 1) throw new TypeError("Invalid email header");
    headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
  }
  if (!headers.has("from") || !headers.has("to")) throw new TypeError("Missing From or To header");
  return headers;
};

class EmailMessage {
  declare readonly from: string;
  declare readonly to: string;
  declare readonly raw: ReadableStream<Uint8Array>;
  constructor(from: string, to: string, raw: string | ReadableStream<Uint8Array>) {
    this.from = _mailAddress(from);
    this.to = _mailAddress(to);
    if (typeof raw === "string") {
      const bytes = _utf8(raw);
      _mailHeaders(bytes);
      this.raw = ReadableStream.from([bytes]);
    } else {
      if (!(raw instanceof ReadableStream)) throw new TypeError("Expected a raw message or stream");
      this.raw = raw;
    }
  }
}

const _mailBytes = async (raw: ReadableStream<Uint8Array>): Promise<Uint8Array> => {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of raw) {
    if (!(chunk instanceof Uint8Array)) throw new TypeError("Expected email bytes");
    size += chunk.length;
    if (size > 8 * 1024 * 1024) throw new RangeError("Email exceeds 8 MiB");
    if (chunk.length) chunks.push(chunk.slice());
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of chunks) { bytes.set(part, at); at += part.length; }
  _mailHeaders(bytes);
  return bytes;
};

interface MailOptions {
  service?: string;
  destination_address?: string;
  allowed_destination_addresses?: string[];
  allowed_sender_addresses?: string[];
}

// A reply has a single return address. Only this call's callback crosses the
// service boundary, so the recipient needs no grant to call the sender.
const _deliverMail = async (target: string, from: string, to: string, bytes: Uint8Array, depth: number) => {
  if (depth >= 8) throw new Error("Too many email hops");
  const messageId = crypto.randomUUID();
  if (target === "net") {
    const body = JSON.stringify({ messageId, from, to, raw: bytes.toBase64() });
    const response = await _fetch("net", new Request("https://email.invalid/", { method: "POST", body }), { kind: "mail-webhook" });
    await response.body?.cancel();
    if (!response.ok) throw new Error("Email webhook failed with status " + response.status);
  } else {
    let replied = false;
    const reply = async (raw: unknown): Promise<void> => {
      if (replied || !(raw instanceof Uint8Array)) throw new TypeError("Invalid reply");
      replied = true;
      await _deliverMail(_localWorker, to, from, raw, depth + 1);
    };
    await _rpcCall({ t: "req", to: target, kind: "email", method: "email" }, [from, to, bytes, depth, reply]);
  }
  return { messageId };
};

const _sendEmail = (options: MailOptions, webhook: boolean) => {
  const target = options.service ? "service:" + options.service : webhook ? "net" : _localWorker;
  return {
    async send(message: unknown) {
      if (!(message instanceof EmailMessage)) throw new TypeError("Expected an EmailMessage");
      const from = _mailAddress(message.from);
      const to = _mailAddress(message.to);
      if ((options.destination_address !== undefined && options.destination_address !== to) ||
          (options.allowed_destination_addresses && !options.allowed_destination_addresses.includes(to)) ||
          (options.allowed_sender_addresses && !options.allowed_sender_addresses.includes(from))) {
        throw new Error("Email address is not allowed");
      }
      return _deliverMail(target, from, to, await _mailBytes(message.raw), 0);
    },
  };
};

const _receiveEmail = async (target: WorkerHandlers | null | undefined, ctx: WorkerContext, args: unknown[]): Promise<void> => {
  if (typeof target?.email !== "function") throw new Error("The Worker has no email handler");
  const [sender, recipient, bytes, depth, respond] = args;
  const from = _mailAddress(sender);
  const to = _mailAddress(recipient);
  if (!(bytes instanceof Uint8Array) || typeof depth !== "number" || typeof respond !== "function") throw new TypeError("Invalid email event");
  const headers = _mailHeaders(bytes);
  let rejection: string | undefined;
  let handled = false;
  const claim = () => {
    if (handled) throw new Error("Email has already been handled");
    handled = true;
  };
  await target.email({
    from, to, headers, raw: ReadableStream.from([bytes.slice()]), rawSize: bytes.length,
    get canBeForwarded() { return !handled; },
    setReject(reason: string) { claim(); rejection = String(reason); },
    async forward(rcptTo: string, extra?: Headers) {
      const recipient = _mailAddress(rcptTo);
      let prefix = "";
      for (const [name, value] of new Headers(extra)) {
        if (!name.toLowerCase().startsWith("x-")) throw new TypeError("Only X- headers can be added");
        prefix += name + ": " + value + "\r\n";
      }
      const head = _utf8(prefix);
      if (head.length + bytes.length > 8 * 1024 * 1024) throw new RangeError("Email exceeds 8 MiB");
      claim();
      const forwarded = new Uint8Array(head.length + bytes.length);
      forwarded.set(head);
      forwarded.set(bytes, head.length);
      return _deliverMail(_localWorker, from, recipient, forwarded, depth + 1);
    },
    async reply(message: EmailMessage) {
      if (!(message instanceof EmailMessage) || message.to !== from || message.from !== to) throw new TypeError("Invalid reply envelope");
      claim();
      await respond(await _mailBytes(message.raw));
      return { messageId: crypto.randomUUID() };
    },
  }, _env, ctx);
  if (rejection !== undefined) throw new Error("Email rejected: " + rejection);
};
