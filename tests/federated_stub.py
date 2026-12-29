#!/usr/bin/env python3
# A loopback stub for every federated provider endpoint: the egress process
# points its exchange and resource URLs here when BLADE_FEDERATED_TEST_BASE
# names this origin. No cloud credentials exist; the secrets below are
# test-only markers the shell script asserts never reach Blade's logs or a
# guest. Usage: tests/federated_stub.py PORT LOGFILE.
import http.server, json, sys, threading, time, urllib.parse

PORT = int(sys.argv[1])
LOG = sys.argv[2]
log_lock = threading.Lock()

AWS_ID = "ASIASTUBID"
AWS_SECRET = "stub-aws-secret"
AWS_SESSION = "stub-session-secret"

def record(entry):
    with log_lock, open(LOG, "a") as f:
        f.write(json.dumps(entry) + "\n")

def headers_of(handler):
    return {k.lower(): v for k, v in handler.headers.items()}

class Stub(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _read(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        return self.rfile.read(n) if n else b""

    def _send(self, status, body, ctype="application/json", extra=()):
        if isinstance(body, dict):
            body = json.dumps(body)
        if isinstance(body, str):
            body = body.encode()
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in extra:
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _entry(self, body):
        return {
            "method": self.command,
            "path": self.path,
            "headers": headers_of(self),
            "body": body.decode("utf-8", "replace"),
        }

    def do_GET(self):
        self._handle(b"")

    def do_POST(self):
        self._handle(self._read())

    do_PUT = do_POST
    do_PATCH = do_POST
    do_DELETE = do_POST

    def _handle(self, body):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        entry = self._entry(body)
        entry["exchange"] = False
        form = urllib.parse.parse_qs(body.decode("utf-8", "replace"))

        def first(name):
            return form.get(name, [""])[0]

        if self.command == "POST" and path == "/":
            # AWS AssumeRoleWithWebIdentity.
            entry["exchange"] = True
            entry["role_arn"] = first("RoleArn")
            entry["jwt"] = first("WebIdentityToken")
            record(entry)
            arn = entry["role_arn"]
            if "slow" in arn:
                time.sleep(6)
            if "redir" in arn:
                return self._send(302, b"", extra=[("Location", f"http://127.0.0.1:{PORT}/elsewhere")])
            if "big" in arn:
                return self._send(200, b"x" * (2 * 1048576))
            xml = (
                "<AssumeRoleWithWebIdentityResponse><AssumeRoleWithWebIdentityResult><Credentials>"
                f"<AccessKeyId>{AWS_ID}</AccessKeyId><SecretAccessKey>{AWS_SECRET}</SecretAccessKey>"
                f"<SessionToken>{AWS_SESSION}</SessionToken>"
                "</Credentials></AssumeRoleWithWebIdentityResult></AssumeRoleWithWebIdentityResponse>"
            )
            return self._send(200, xml, "text/xml")
        if self.command == "POST" and path == "/v1/token":
            entry["exchange"] = True
            try:
                entry["jwt"] = json.loads(body or b"{}").get("subjectToken", "")
            except ValueError:
                entry["jwt"] = ""
            record(entry)
            return self._send(200, {"access_token": "ya29.stub", "token_type": "Bearer", "expires_in": 3600})
        if self.command == "POST" and path.startswith("/v1/projects/-/serviceAccounts/"):
            entry["exchange"] = True
            try:
                entry["jwt"] = json.dumps(json.loads(body or b"{}"))
            except ValueError:
                entry["jwt"] = ""
            record(entry)
            if path.endswith(":generateAccessToken"):
                return self._send(200, {"accessToken": "ya29.iam-stub", "expireTime": "2030-01-01T00:00:00Z"})
            if path.endswith(":generateIdToken"):
                return self._send(200, {"token": "idtok.stub"})
            if path.endswith(":signJwt"):
                return self._send(200, {"signedJwt": "signed.jwt.stub"})
            return self._send(404, {"error": "unknown"})
        if self.command == "POST" and path == "/token":
            entry["exchange"] = True
            entry["jwt"] = first("assertion")
            record(entry)
            return self._send(200, {"access_token": "oauth2.stub", "expires_in": 60})
        if self.command == "POST" and path == "/v1/oauth/token":
            entry["exchange"] = True
            try:
                entry["jwt"] = json.loads(body or b"{}").get("assertion", "")
            except ValueError:
                entry["jwt"] = ""
            record(entry)
            return self._send(200, {
                "access_token": "sk-ant-oat01-stub",
                "scope": "workspace:inference",
                "expires_in": 3600,
            })
        if self.command == "POST" and path == "/oauth/token":
            entry["exchange"] = True
            try:
                entry["jwt"] = json.loads(body or b"{}").get("subject_token", "")
            except ValueError:
                entry["jwt"] = ""
            record(entry)
            return self._send(200, {"access_token": "sk-openai-stub", "expires_in": 300})
        # Anything else is an authorized resource request.
        record(entry)
        self._send(200, {"ok": True, "path": path})

    def log_message(self, *args):
        pass

Stub(("127.0.0.1", PORT), Handler).serve_forever()
