#!/usr/bin/env python3
"""A WebSocket client in raw bytes, to send what no library would. Usage: sockets.py PORT"""
import base64, os, socket, struct, sys, time

PORT = int(sys.argv[1])
failed = False


def check(name, got, want):
    global failed
    if got == want:
        print(f"ok    socket: {name}")
    else:
        failed = True
        print(f"FAIL  socket: {name}\n      got:  {got!r:.300}\n      want: {want!r:.300}")


class Socket:
    def __init__(self, path):
        self.s = socket.create_connection(("127.0.0.1", PORT))
        self.s.settimeout(20)
        key = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall(f"GET {path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"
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


def closes_with(path, code, *frames):
    ws = Socket(path)
    ws.receive()
    for payload, how in frames:
        ws.send(payload, **how)
    got = ws.receive()
    return got == (8, struct.pack(">H", code)) and ws.receive() is None


room = "/room/" + os.urandom(4).hex()
a, b = Socket(room), Socket(room)
check("upgrade", (a.status, b.status), (101, 101))
check("greeting sent before the upgrade", (a.receive(), b.receive()), ((1, b"welcome 1"), (1, b"welcome 2")))
a.send("héllo".encode())
check("broadcast from the object", (a.receive(), b.receive()), ((1, "1: héllo".encode()),) * 2)
big = os.urandom(1 << 20)
check("1 MiB of bytes", b.echo(big, opcode=2), (2, big))
b.send(b"fra", fin=False)
b.send(b"", opcode=9)
check("ping between fragments", b.receive(), (10, b""))
b.send(b"gments", opcode=0)
check("fragments", (a.receive(), b.receive()), ((1, b"2: fragments"),) * 2)
check("automatic answer", a.echo(b"ping"), (1, b"pong"))
a.send(struct.pack(">H", 3001) + b"bye", opcode=8)
check("close", (a.receive(), a.receive()), ((8, struct.pack(">H", 3001) + b"bye"), None))
check("others hear of it", b.receive(), (1, b"1 left: 3001 bye true"))
if "--hibernate" in sys.argv:
    time.sleep(12)
    check("memory and attachment outlive hibernation", b.echo(b"count"), (1, b"messages 4, I am 2, open 1"))
b.s.close()

check("closed by the server", closes_with(room, 1000, (b"close me", {})), True)
check("over 1 MiB", closes_with(room, 1009, (bytes((1 << 20) + 1), {"opcode": 2})), True)
check("over 1 MiB in fragments", closes_with(room, 1009, (big, {"opcode": 2, "fin": False}), (b"x", {"opcode": 0})), True)
check("no mask", closes_with(room, 1002, (b"x", {"masked": False})), True)
check("not UTF-8", closes_with(room, 1007, (b"\xff", {"fin": False}), (b"\xfe", {"opcode": 0})), True)
check("continuing nothing", closes_with(room, 1002, (b"x", {"opcode": 0})), True)
worker = Socket("/echo-socket")
check("a socket kept by the worker", worker.echo(b"hi"), (1, b"worker: hi"))
check("no upgrade asked for", os.popen(f"curl -s -m 5 -o /dev/null -w '%{{http_code}}' localhost:{PORT}{room}").read(), "426")
sys.exit(failed)
