#!/usr/bin/env python3
"""An S3 server in memory. It takes any bucket name and any signature. Usage: s3.py PORT

POST /_control takes {"delay_ms": N, "fail": N, "down": BOOL}: how long every request takes, how
many of the next ones get a 503, and whether connections close without an answer. range_delay_ms
and range_fail apply only to ranges. ignore_range answers the next N ranges with the whole file.
write_delay_ms delays PUT and HEAD. reject_ltx refuses changes that begin while set, and the hints
about alarms, which are written ahead of them. reject_wake refuses only hints. expire removes leases."""

import hashlib, json, re, sys, time, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qsl, quote, unquote

STORE, UPLOADS, COUNTS, MODIFIED = {}, {}, {}, {}
LTX = {"ranges": 0, "whole": 0, "bytes": 0}
CONTROL = {"write_delay_ms": 0, "reject_ltx": False, "reject_wake": False, "delay_ms": 0, "fail": 0, "down": False, "rewrite": {}, "range_delay_ms": 0, "range_fail": 0, "ignore_range": 0}
LOCK, SEQ = threading.Lock(), [0]
def etag(data): return '"%s"' % hashlib.md5(data).hexdigest()
def err(code, msg): return "<Error><Code>%s</Code><Message>%s</Message></Error>" % (code, msg)

class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "FakeS3/1"
    disable_nagle_algorithm = True

    def log_message(self, *a):
        pass

    def send(self, status, body=b"", extra=None):
        if isinstance(body, str): body = body.encode()
        self.send_response(status)
        if status != 204:
            self.send_header("Content-Length", str(len(body)))
            for k, v in (extra or {}).items(): self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD": self.wfile.write(body)
        else: self.end_headers()

    def route(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n) if n else b""
        if urlsplit(self.path).path == "/_control":
            return self.control(body)
        with LOCK:
            down = CONTROL["down"]
            delay, fail = CONTROL["delay_ms"], CONTROL["fail"] > 0
            if self.command in ("HEAD", "PUT"): delay += CONTROL["write_delay_ms"]
            reject = self.command == "PUT" and (self.path.endswith(".ltx") or "/wake/" in self.path) and CONTROL["reject_ltx"]
            if self.command == "PUT" and "/wake/" in self.path and CONTROL["reject_wake"]: reject = True
            if reject: COUNTS["rejected"] = COUNTS.get("rejected", 0) + 1
            CONTROL["fail"] = max(0, CONTROL["fail"] - 1)
            COUNTS[self.command] = COUNTS.get(self.command, 0) + 1
        if down:
            self.close_connection = True
            try: self.connection.shutdown(2)
            except OSError: pass
            return
        if delay: time.sleep(delay / 1000.0)
        if fail or reject: return self.send(503, "slow down")
        parts = urlsplit(self.path)
        q = dict(parse_qsl(parts.query, keep_blank_values=True))
        segs = parts.path.lstrip("/").split("/", 1)
        if len(segs) < 2 and "list-type" not in q:
            return self.send(404, "no bucket")
        key, c = unquote(segs[1]) if len(segs) > 1 else "", self.command
        if c == "PUT": return self.put(key, q, body)
        if c == "GET": return self.list(q) if "list-type" in q else self.get(key)
        if c == "HEAD": return self.get(key)
        if c == "DELETE": return self.delete(key, q)
        if c == "POST": return self.post(key, q)
        return self.send(400, "no such method")

    do_PUT = do_GET = do_HEAD = do_DELETE = do_POST = route

    def control(self, body):
        if self.command == "GET":
            with LOCK:
                r = {"requests": dict(COUNTS), "keys": sorted(STORE), "ltx": dict(LTX),
                     "owners": {k: json.loads(v) for k, v in STORE.items() if k.endswith("/own.json")},
                     "sizes": {k: len(v) for k, v in STORE.items() if k.endswith(".ltx")}}
            return self.send(200, json.dumps(r))
        try:
            cmd = json.loads(body or b"{}")
        except ValueError:
            return self.send(400, "bad control")
        with LOCK:
            for k in ("write_delay_ms", "reject_ltx", "reject_wake", "delay_ms", "fail", "range_delay_ms", "range_fail", "ignore_range"):
                if k in cmd: CONTROL[k] = int(cmd[k])
            for name in cmd.get("expire", []):
                for key in list(STORE):
                    if key.endswith(f"/nodes/{name}.json"): del STORE[key]
            for key in cmd.get("age", []):
                MODIFIED[key] = time.time() - 2 * 86400
            if "page_size" in cmd: CONTROL["page_size"] = cmd["page_size"]
            if "down" in cmd:
                CONTROL["down"] = bool(cmd["down"])
            if "rewrite" in cmd:
                CONTROL["rewrite"] = dict(cmd["rewrite"])
        self.send(200, "{}")

    def put(self, key, q, body):
        copy = self.headers.get("x-amz-copy-source")
        if copy is not None:
            src = unquote(copy).lstrip("/").split("/", 1)
            match = self.headers.get("x-amz-copy-source-if-match")
            with LOCK:
                data = STORE.get(src[1]) if len(src) > 1 else None
                refused = data is not None and match is not None and match != etag(data)
                if data is not None and not refused:
                    STORE[key] = data
                    MODIFIED[key] = time.time()
            if data is None: return self.send(404, err("NoSuchKey", "missing"))
            if refused: return self.send(412, err("PreconditionFailed", "source changed"))
            return self.send(200, "<CopyObjectResult><ETag>%s</ETag></CopyObjectResult>" % etag(data))
        if "uploadId" in q and "partNumber" in q:
            with LOCK:
                up = UPLOADS.get(q["uploadId"])
                ok = up is not None and up[0] == key
                if ok:
                    up[1][int(q["partNumber"])] = bytes(body)
            return self.send(200 if ok else 404, "" if ok else err("NoSuchUpload", "missing"),
                             {"ETag": etag(body)} if ok else None)
        new, match = self.headers.get("If-None-Match") == "*", self.headers.get("If-Match")
        with LOCK:
            current = STORE.get(key)
            refused = (new and current is not None) or (match is not None and (current is None or match != etag(current)))
            if not refused:
                STORE[key] = body
                MODIFIED[key] = time.time()
        if refused: return self.send(412, err("PreconditionFailed", "the condition does not hold"))
        self.send(200, "", {"ETag": etag(body)})

    def get(self, key):
        with LOCK:
            data = STORE.get(key)
            rewrite = dict(CONTROL["rewrite"])
        if data is None: return self.send(404, err("NoSuchKey", "missing"))
        tag = etag(data)
        if self.command == "GET" and "/nodes/" in f"/{key}":
            for old, new in rewrite.items():
                data = data.replace(old.encode(), new.encode())
        headers = {"ETag": tag, "Accept-Ranges": "bytes"}
        status = 200
        if self.command == "GET":
            value = self.headers.get("Range", "")
            with LOCK:
                delay = CONTROL["range_delay_ms"]
                fail = value and CONTROL["range_fail"] > 0
                if fail: CONTROL["range_fail"] -= 1
                elif value and CONTROL["ignore_range"] > 0:
                    CONTROL["ignore_range"] -= 1
                    value = ""
            if value and delay: time.sleep(delay / 1000)
            if fail: return self.send(503, "slow down")
            match = re.fullmatch(r"bytes=([0-9]+)-([0-9]+)", value, re.I)
            if match:
                first, last = map(int, match.groups())
                if first <= last:
                    if first >= len(data):
                        return self.send(416, b"", {"Content-Range": f"bytes */{len(data)}"})
                    last = min(last, len(data) - 1)
                    headers["Content-Range"] = f"bytes {first}-{last}/{len(data)}"
                    status, data = 206, data[first:last + 1]
            if key.endswith(".ltx"):
                with LOCK:
                    LTX["ranges" if status == 206 else "whole"] += 1
                    LTX["bytes"] += len(data)
        self.send(status, data, headers)

    def delete(self, key, q):
        with LOCK:
            if "uploadId" in q:
                UPLOADS.pop(q["uploadId"], None)
            else:
                match = self.headers.get("If-Match")
                if match is not None and key in STORE and match != etag(STORE[key]):
                    return self.send(412, err("PreconditionFailed", "object changed"))
                STORE.pop(key, None)
                MODIFIED.pop(key, None)
        self.send(204, "")

    def list(self, q):
        prefix = unquote(q.get("prefix", "")); start = unquote(q.get("start-after", q.get("continuation-token", "")))
        urlenc = q.get("encoding-type") == "url"
        try: maxn = min(int(q.get("max-keys", "1000")), 1000)
        except ValueError: maxn = 1000
        with LOCK:
            maxn = min(maxn, CONTROL.get("page_size", 1000))
            names = sorted((k, len(v), MODIFIED[k]) for k, v in STORE.items() if k.startswith(prefix) and k > start)
        more, names = len(names) > maxn, names[:maxn]
        out = ['<?xml version="1.0" encoding="UTF-8"?><ListBucketResult>',
               "<IsTruncated>%s</IsTruncated>" % ("true" if more else "false")]
        for k, size, modified in names:
            shown = quote(k, safe="-_.~/") if urlenc else k.replace("&", "&amp;").replace("<", "&lt;")
            stamp = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(modified))
            out.append(f"<Contents><Key>{shown}</Key><Size>{size}</Size><LastModified>{stamp}</LastModified></Contents>")
        self.send(200, "".join(out) + "</ListBucketResult>")

    def post(self, key, q):
        if "uploads" in q:
            with LOCK:
                SEQ[0] += 1; uid = "upload-%d" % SEQ[0]; UPLOADS[uid] = (key, {})
            return self.send(200, "<InitiateMultipartUploadResult><UploadId>%s</UploadId></InitiateMultipartUploadResult>" % uid)
        if "uploadId" in q:
            with LOCK:
                up = UPLOADS.pop(q["uploadId"], None)
            nums = sorted(up[1]) if up is not None and up[0] == key else []
            if not nums or nums != list(range(1, len(nums) + 1)):
                return self.send(400, err("InvalidPart", "parts"))
            data = b"".join(up[1][n] for n in nums)
            with LOCK:
                STORE[key] = data
                MODIFIED[key] = time.time()
            tag = '"%s-%d"' % (hashlib.md5(b"".join(hashlib.md5(up[1][n]).digest() for n in nums)).hexdigest(), len(nums))
            return self.send(200, "<CompleteMultipartUploadResult><ETag>%s</ETag></CompleteMultipartUploadResult>" % tag)
        return self.send(400, "no such post")

server = ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H)
server.daemon_threads = True
server.serve_forever()
