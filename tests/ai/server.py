"""A local Workers AI REST endpoint and an OpenAI-compatible one."""
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ack = threading.Event()


class Mock(BaseHTTPRequestHandler):
    def answer(self, data, mime="application/json"):
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("cf-ai-req-id", "req")
        self.send_header("cf-aig-log-id", "log")
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.headers.get_all("Authorization") != ["Bearer test-ai-secret"] or self.headers["host"] != f"127.0.0.1:{self.server.server_port}":
            return self.send_error(403)
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/v1/chat/completions" and body == {"model": "chat", "messages": [{"role": "user", "content": "hi"}]}:
            return self.answer(b'{"choices":[{"message":{"content":"hello"}}]}')
        model = self.path.removeprefix("/client/v4/accounts/example/ai/run/")
        if (model == "@cf/test/chat" and body == {"prompt": "hello"} and self.headers["x-test"] == "sent"
                and self.headers["cf-aig-gateway-id"] == "demo" and self.headers["cf-aig-skip-cache"] == "true"):
            return self.answer(b'{"success":true,"result":{"response":"ok"}}')
        if model == "image":
            return self.answer(bytes([0, 1, 2, 250]), "image/png")
        if model == "stream" and body == {"stream": True}:
            self.answer(b"data: hello\n\n", "text/event-stream")
            self.wfile.flush()
            if ack.wait(5):
                self.wfile.write(b"data: done\n\n")
            return
        if model == "ack":
            ack.set()
            return self.answer(b"{}")
        if model == "redirect":
            self.send_response(307)
            self.send_header("location", "/leaked")
            return self.end_headers()
        self.send_error(400)


ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Mock).serve_forever()
