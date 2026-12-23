#!/usr/bin/env python3
"""What tests/fetch talks to: server.py PORT."""
import gzip, http.server, socketserver, sys, time, zlib

BOMB = gzip.compress(bytes(10_000_000)) * 10


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args): pass

    def answer(self, status, headers=(), body=b""):
        self.send_response(status)
        for name, value in [*headers, ("content-length", str(len(body)))]: self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD": self.wfile.write(body)

    def handle_any(self):
        body = self.rfile.read(int(self.headers.get("content-length", 0)))
        path = self.path
        if path.startswith("/redirect/"):
            status, target = path[len("/redirect/"):].split("/", 1)
            self.answer(int(status), [("location", target)])
        elif path == "/loop": self.answer(302, [("location", "/loop")])
        elif path == "/big":
            self.answer(200, [], b"0123456789abcdef" * 1_250_000)
        elif path == "/length": self.answer(200, [], str(len(body)).encode())
        elif path == "/hang": time.sleep(30)
        elif path == "/drip":
            self.send_response(200); self.send_header("transfer-encoding", "chunked"); self.end_headers()
            for i in range(3): self.wfile.write(b"1\r\n%d\r\n" % i); self.wfile.flush(); time.sleep(0.2)
            self.wfile.write(b"0\r\n\r\n")
        elif path == "/broken":
            self.send_response(200); self.send_header("content-length", "10"); self.end_headers()
            self.wfile.write(b"half"); self.close_connection = True
        elif path == "/gzip":
            self.answer(200, [("content-encoding", "gzip")], gzip.compress(b"compressed text"))
        elif path == "/deflate":
            self.answer(200, [("content-encoding", "deflate")], zlib.compress(b"deflated text"))
        elif path == "/bad-gzip":
            self.answer(200, [("content-encoding", "gzip")], gzip.compress(b"truncated")[:-4])
        elif path == "/bomb":
            self.answer(200, [("content-encoding", "gzip")], BOMB)
        elif path == "/reset":
            self.send_response(205); self.end_headers()
        else:
            lines = [f"{self.command} {path}", *(f"{k.lower()}: {v}" for k, v in self.headers.items()), body.decode()]
            self.answer(200, [("set-cookie", "a=1"), ("set-cookie", "b=2")], "\n".join(lines).encode())

    do_GET = do_POST = do_PUT = do_HEAD = handle_any


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    request_queue_size = 200


Server(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
