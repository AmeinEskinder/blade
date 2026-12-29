"""A PostgreSQL origin. Count physical sockets and insist on the operator's login."""
import base64
import hashlib
import hmac
import os
import socketserver
import ssl
import struct
import sys
import threading

port, cert, key = sys.argv[1:]
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(cert, key)
lock = threading.Lock()
connections = 0


def word(n):
    return struct.pack("!I", n)


def message(tag, data):
    return tag + word(4 + len(data)) + data


def md5(data):
    return hashlib.md5(data).hexdigest().encode()


class Session(socketserver.BaseRequestHandler):
    def read(self, size):
        data = bytearray()
        while len(data) < size:
            part = self.sock.recv(size - len(data))
            if not part:
                raise EOFError
            data += part
        return bytes(data)

    def packet(self):
        size = int.from_bytes(self.read(4), "big")
        assert 4 <= size <= 65536
        return self.read(size - 4)

    def password(self, code, challenge=b""):
        packet = message(b"R", word(code) + challenge)
        self.sock.sendall(packet[:3])
        self.sock.sendall(packet[3:])
        assert self.read(1) == b"p"
        return self.packet()

    def login(self, user, tls):
        secret = b"origin:p@ss"
        if user == b"plain":
            assert self.password(3) == secret + b"\0"
        elif user == b"legacy":
            salt = os.urandom(4)
            assert self.password(5, salt) == b"md5" + md5(md5(secret + user) + salt) + b"\0"
        else:
            assert user == b"secure" and tls
            initial = self.password(10, b"SCRAM-SHA-256\0\0")
            method, rest = initial.split(b"\0", 1)
            assert method == b"SCRAM-SHA-256" and rest[4:].startswith(b"n,,n=,r=")
            first = rest[7:]
            nonce = first.split(b"r=")[1] + b"server"
            salt = os.urandom(16)
            challenge = b"r=" + nonce + b",s=" + base64.b64encode(salt) + b",i=4096"
            final, proof = self.password(11, challenge).split(b",p=")
            assert final == b"c=biws,r=" + nonce
            auth = b",".join([first, challenge, final])
            salted = hashlib.pbkdf2_hmac("sha256", secret, salt, 4096)
            client = hmac.digest(salted, b"Client Key", "sha256")
            signature = hmac.digest(hashlib.sha256(client).digest(), auth, "sha256")
            assert base64.b64decode(proof) == bytes(a ^ b for a, b in zip(client, signature))
            server = hmac.digest(salted, b"Server Key", "sha256")
            verifier = b"v=" + base64.b64encode(hmac.digest(server, auth, "sha256"))
            self.sock.sendall(message(b"R", word(12) + verifier))

    def handle(self):
        global connections
        with lock:
            connections += 1
            number = connections
            print("open", number, flush=True)
        self.sock = self.request
        try:
            startup = self.packet()
            tls = startup == word(80877103)
            if tls:
                self.sock.sendall(b"S")
                self.sock = context.wrap_socket(self.sock, server_side=True)
                startup = self.packet()
            assert startup[:4] == word(196608)
            pairs = startup[4:-1].split(b"\0")
            params = dict(zip(pairs[::2], pairs[1::2]))
            assert params[b"database"] == b"sample"
            self.login(params[b"user"], tls)
            self.sock.sendall(message(b"R", word(0)) + message(b"S", b"server_version\x0016.1\0")
                              + message(b"K", word(111) + word(222)) + message(b"Z", b"I"))
            status = b"I"
            while True:
                assert self.read(1) == b"Q"
                query = self.packet()[:-1]
                print(number, query.decode(), flush=True)
                data = b""
                if query == b"DISCARD ALL":
                    assert status == b"I"
                elif query == b"BEGIN":
                    status = b"T"
                elif query == b"FAIL":
                    status = b"E"
                else:
                    value = str(number).encode()
                    field = b"n\0" + struct.pack("!IhIhih", 0, 0, 23, 4, -1, 0)
                    data = message(b"T", b"\0\1" + field)
                    data += message(b"D", b"\0\1" + word(len(value)) + value)
                reply = data + message(b"C", query + b"\0") + message(b"Z", status)
                self.sock.sendall(reply[:-1])
                self.sock.sendall(reply[-1:])
        except (EOFError, ConnectionResetError):
            pass
        finally:
            self.sock.close()


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


class Tunnel(socketserver.StreamRequestHandler):
    def handle(self):
        assert self.rfile.read(4) == b"ping"
        self.wfile.write(b"pong")


with Server(("127.0.0.1", int(port)), Session) as server, Server(("127.0.0.1", int(port) + 1), Tunnel) as tunnel:
    threading.Thread(target=tunnel.serve_forever, daemon=True).start()
    print("ready", flush=True)
    server.serve_forever()
