// Local HTTP/1.1 WebSocket peer shared by the differential, IPv6 and WPT tests.
import { createHash } from "node:crypto";

export function attachWebSocketPeer(server) {
  // A WebSocket peer for outbound-socket probes: `/ws-url` answers the first
  // message with the request target and offered subprotocol, `/ws-echo`
  // echoes every data frame with its opcode intact.
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://helper.test");
    if (url.pathname === "/ws-decline") {
      socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      return;
    }
    if (!["/ws-url", "/ws-echo", "/echo", "/handshake_no_extensions"].includes(url.pathname)) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const protocols = req.headers["sec-websocket-protocol"]?.split(",").map((p) => p.trim()) ?? [];
    const selected = protocols.includes("chat") && protocols.includes("blade") ? "blade" : protocols[0];
    const accept = createHash("sha1")
      .update(String(req.headers["sec-websocket-key"] ?? "") + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write([
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      ...(selected ? [`Sec-WebSocket-Protocol: ${selected}`] : []),
      "",
      "",
    ].join("\r\n"));
    let received = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    const drain = () => {
      for (;;) {
        const parsed = readClientFrame(received);
        if (!parsed) return;
        received = received.subarray(parsed.consumed);
        const frame = parsed.frame;
        if (frame.opcode === 8) {
          socket.write(serverWebsocketFrame(8, frame.payload));
          socket.end();
          return;
        }
        if (frame.opcode === 9) {
          socket.write(serverWebsocketFrame(10, frame.payload));
          continue;
        }
        if (frame.opcode !== 1 && frame.opcode !== 2) continue;
        if (url.pathname === "/ws-url") {
          socket.write(serverWebsocketFrame(1, JSON.stringify({
            target: req.url,
            protocol: req.headers["sec-websocket-protocol"] ?? null,
          })));
        } else {
          socket.write(serverWebsocketFrame(frame.opcode, frame.payload));
        }
      }
    };
    socket.on("data", (chunk) => {
      received = Buffer.concat([received, chunk]);
      try {
        drain();
      } catch {
        socket.destroy();
      }
    });
    socket.on("error", () => {});
    // Sockets of an HTTP server stay half open, and then the server never closes.
    socket.on("end", () => socket.end());
    if (received.length) drain();
  });
}

/** One unmasked server frame (RFC 6455). */
function serverWebsocketFrame(opcode, payload) {
  const bytes = Buffer.from(payload);
  let header;
  if (bytes.length < 126) header = Buffer.from([0x80 | opcode, bytes.length]);
  else if (bytes.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(bytes.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(bytes.length), 2);
  }
  return Buffer.concat([header, bytes]);
}

/** One masked client frame from `buffer`, or null when incomplete. */
function readClientFrame(buffer) {
  if (buffer.length < 2) return null;
  const opcode = buffer[0] & 0x0f;
  const masked = (buffer[1] & 0x80) !== 0;
  let length = buffer[1] & 0x7f;
  let at = 2;
  if (length === 126) {
    if (at + 2 > buffer.length) return null;
    length = buffer.readUInt16BE(at);
    at += 2;
  } else if (length === 127) {
    if (at + 8 > buffer.length) return null;
    length = Number(buffer.readBigUInt64BE(at));
    at += 8;
  }
  let mask = null;
  if (masked) {
    if (at + 4 > buffer.length) return null;
    mask = buffer.subarray(at, at + 4);
    at += 4;
  }
  if (at + length > buffer.length) return null;
  const raw = Buffer.from(buffer.subarray(at, at + length));
  if (mask) for (let i = 0; i < raw.length; i++) raw[i] ^= mask[i % 4];
  return { consumed: at + length, frame: { opcode, payload: raw } };
}
