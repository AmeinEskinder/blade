"""A WebSocket client in raw bytes, to send what no library would."""
import base64, os, socket, struct


class Socket:
    def __init__(self, port, path, host="127.0.0.1", tls=None):
        self.s = socket.create_connection((host, port))
        if tls: self.s = tls.wrap_socket(self.s, server_hostname=host)
        authority = f"[{host}]:{port}" if ":" in host else "x"
        self.s.settimeout(20)
        key = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall(f"GET {path} HTTP/1.1\r\nHost: {authority}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"
                       f"Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {key}\r\n\r\n".encode())
        self.buffer = b""
        while b"\r\n\r\n" not in self.buffer:
            self.buffer += self.s.recv(65536)
        head, self.buffer = self.buffer.split(b"\r\n\r\n", 1)
        self.status = int(head.split()[1])

    def send(self, payload, opcode=1, fin=True, masked=True):
        n = len(payload)
        size = bytes([n]) if n < 126 else b"\x7e" + struct.pack(">H", n) if n < 65536 else b"\x7f" + struct.pack(">Q", n)
        head = bytes([(128 if fin else 0) | opcode, size[0] | (128 if masked else 0)]) + size[1:]
        self.s.sendall(head + (b"\0\0\0\0" if masked else b"") + payload)

    def take(self, n):
        while len(self.buffer) < n:
            piece = self.s.recv(1 << 20)
            if not piece:
                raise EOFError
            self.buffer += piece
        out, self.buffer = self.buffer[:n], self.buffer[n:]
        return out

    def receive(self):
        """The next frame as (opcode, payload), or None once the connection has ended."""
        try:
            opcode, n = self.take(2)
            if n == 126:
                n = struct.unpack(">H", self.take(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self.take(8))[0]
            return opcode & 15, self.take(n)
        except (EOFError, ConnectionResetError):
            return None

    def echo(self, payload, **how):
        self.send(payload, **how)
        return self.receive()
