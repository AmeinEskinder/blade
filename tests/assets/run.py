"""Static files, through the front, the binding and another Worker's object."""
from contextlib import contextmanager
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

port = int(sys.argv[1])


@contextmanager
def serve(app, assets, worker=False, service=None, bundle=False):
    config = {"assets": {"directory": "./public/", **assets}, "compatibility_date": "2025-04-01"}
    if worker:
        config["main"] = "worker.js"
        config["assets"]["binding"] = "FILES"
        shutil.copy("tests/assets/worker.js", app)
    args = ["./bin/blade", "serve", app, "--port", str(port), "--cells", "1", "--data", app / "public/state"]
    if service:
        config["services"] = [{"binding": "OTHER", "service": "other"}]
        config["durable_objects"] = {"bindings": [{"name": "ROOM", "class_name": "Room", "script_name": "other"}]}
        args.extend(["--service", service])
    (app / "wrangler.jsonc").write_text("// assets\n" + json.dumps(config))
    env = os.environ.copy()
    if bundle:
        env["BLADE_ESBUILD"] = str(next(Path("tests/npm/node_modules/@esbuild").glob("linux-*/bin/esbuild")).resolve())
    proc = subprocess.Popen(args, env=env)
    try:
        for _ in range(200):
            if proc.poll() is not None:
                raise RuntimeError("blade ended")
            try:
                conn = HTTPConnection("127.0.0.1", port, timeout=5)
                conn.connect()
                conn.close()
                break
            except ConnectionRefusedError:
                time.sleep(.05)
        else:
            raise RuntimeError("blade did not start")
        yield
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=15)


def check(path, status, body=b"", method="GET", headers=None, **expected):
    conn = HTTPConnection("127.0.0.1", port, timeout=15)
    try:
        conn.request(method, path, headers=headers or {})
        response = conn.getresponse()
        got = response.read()
        assert response.status == status, (method, path, response.status, got[:100], status)
        assert got == body, (method, path, len(got), got[:100], len(body), body[:100])
        for name, value in expected.items():
            assert response.getheader(name.replace("_", "-")) == value, (path, name, value, response.getheaders())
        return response.headers
    finally:
        conn.close()


with tempfile.TemporaryDirectory() as work:
    app = Path(work)
    public = app / "public"
    files = {"index.html": "home", "about.html": "about", "docs/index.html": "docs", "404.html": "root",
             "docs/404.html": "local", "café au lait.txt": "coffee", "same.txt": "main", "pass": "through",
             "api/app": "static", "api/static/logo.svg": "logo", "app.css": "css", "empty": "", "a.wasm": "wasm"}
    for path, text in files.items():
        (public / path).parent.mkdir(parents=True, exist_ok=True)
        (public / path).write_text(text)
    binary = bytes(range(256)) * 12289
    (public / "large.bin").write_bytes(binary)
    (app / "outside").write_text("private")
    (public / "link").symlink_to("/app/outside")
    (public / "dir").symlink_to("/data")
    (public / "other").symlink_to("/service-assets/0")
    (public / "alias").hardlink_to(app / "outside")
    (public / ".blade").mkdir()
    (public / ".blade/secret").write_text("previous run")
    (public / ".env").write_text("KEY=1")
    (public / ".dev.vars").write_text("KEY=1")
    os.mkfifo(public / "pipe")
    with serve(app, {}):
        assert not (app / "worker.js").exists()
        check("/", 200, b"home", content_type="text/html; charset=utf-8")
        check("/index.html", 307, location="/")
        check("/missing", 404)
        check("/caf%C3%A9%20au%20lait.txt", 200, b"coffee", content_type="text/plain; charset=utf-8")
        check("/app.css", 200, b"css", content_type="text/css; charset=utf-8")
        check("/a.wasm", 200, b"wasm", content_type="application/wasm")
        check("/same.txt", 405, method="POST", allow="GET, HEAD")
        check("/missing", 404, method="POST")
        check("/empty", 200, content_length="0")
        check("/empty", 416, headers={"Range": "bytes=0-"}, content_range="bytes */0")
        for path in ["/about/", "/about.html", "/about/index.html"]:
            check(path + "?a=1&b=2", 307, location="/about?a=1&b=2")
        check("/about", 200, b"about")
        check("/docs/", 200, b"docs")
        for path in ["/docs", "/docs.html", "/docs/index", "/docs/index.html"]:
            check(path, 307, location="/docs/")
        info = check("/large.bin", 200, binary, content_type="application/octet-stream",
                     accept_ranges="bytes", content_length=str(len(binary)))
        tag = info["etag"]
        assert tag.startswith('"') and tag.endswith('"') and info["cache-control"]
        check("/large.bin", 200, method="HEAD", etag=tag, content_length=str(len(binary)))
        for value in [tag, "*", '"miss", W/' + tag]:
            check("/large.bin", 304, headers={"If-None-Match": value}, etag=tag, cache_control=info["cache-control"])
        for bounds, start, end in [("10-12", 10, 13), ("-20", len(binary)-20, len(binary)), ("65535-", 65535, len(binary))]:
            check("/large.bin", 206, binary[start:end], headers={"Range": "bytes=" + bounds},
                  content_length=str(end-start), content_range=f"bytes {start}-{end-1}/{len(binary)}")
        check("/large.bin", 416, headers={"Range": "bytes=9999999-"}, content_range=f"bytes */{len(binary)}")
        print("ok    assets: no script, redirects, types, HEAD, conditions, ranges and streamed bytes")

    for mode, slash in [("force-trailing-slash", "/"), ("drop-trailing-slash", "")]:
        with serve(app, {"html_handling": mode}):
            for name in ["about", "docs"]:
                check("/" + name + slash, 200, name.encode())
                check("/" + name + ("" if slash else "/"), 307, location="/" + name + slash)
                check("/" + name + "/index.html", 307, location="/" + name + slash)
                check("/" + name + ".html", 307, location="/" + name + slash)
    with serve(app, {"html_handling": "none"}):
        check("/", 404)
        check("/about", 404)
        check("/about.html", 200, b"about")
        check("/docs/index.html", 200, b"docs")
    with serve(app, {"not_found_handling": "404-page"}):
        check("/missing", 404, b"root")
        check("/docs/a/b", 404, b"local")
    with serve(app, {"not_found_handling": "single-page-application"}):
        check("/missing", 200, b"home")
    print("ok    assets: both slashes, neither, nearest 404 and the single page")

    with serve(app, {"not_found_handling": "single-page-application"}, worker=True):
        check("/missing", 200, b"home", headers={"Sec-Fetch-Mode": "navigate"})
        check("/missing", 200, b"worker GET")
        check("/binding/missing", 200, b"home")
        check("/same.txt", 200, b"worker POST", method="POST")
    with serve(app, {"run_worker_first": True}, worker=True):
        check("/same.txt", 200, b"worker GET")
        check("/pass", 200, b"through")
        check("/binding/large.bin", 200, binary, content_length=str(len(binary)))
        check("/binding/missing", 404)
        check("/binding/same.txt", 405, method="POST", allow="GET, HEAD")
    service = app / "service"
    (service / "public").mkdir(parents=True)
    (service / "public/same.txt").write_text("other")
    (service / "wrangler.json").write_text(json.dumps({"name": "other", "main": "worker.js",
        "assets": {"directory": "public", "binding": "FILES"}}))
    (service / "worker.js").write_text("""
        export class Room {
          constructor(ctx, env) { this.env = env; }
          fetch(req) { return this.env.FILES.fetch(req); }
        }
        export default { fetch() { return new Response("not a file"); } };
    """)
    bundled = Path("tests/npm/node_modules").exists()
    assert bundled or not os.getenv("CI")
    rules = ["/api/*", "!/api/static/*", "/api/static/logo.svg"]
    with serve(app, {"run_worker_first": rules}, worker=True, service=service, bundle=bundled):
        if bundled:
            for name in [".bundle", ".bundle-service-0"]:
                assert (public / "state" / name / "worker.js").is_file()
        check("/api/app", 200, b"worker GET")
        check("/api/static/logo.svg", 200, b"logo", content_type="image/svg+xml")
        check("/elsewhere", 200, b"worker GET")
        check("/same.txt", 200, b"main")
        check("/service", 200, b"other")
        check("/object", 200, b"other")
        check("/raw", 200, b"[null,null,null,null,null,null]")
        assert (public / "state/part-0/alarms.sqlite").read_bytes().startswith(b"SQLite")
        for path in [".env", ".dev.vars", "state/part-0/alarms.sqlite", ".blade/secret", "link", "dir/part-0/alarms.sqlite", "alias",
                     "other/same.txt", "pipe", "%2e%2e%2foutside", "%00", "%ff", "same.txt%00"]:
            check("/" + path, 200, b"worker GET")
            check("/binding/" + path, 404)
        print("ok    assets: Worker first, binding, services, object, mounted data and links, bundled =", bundled)
