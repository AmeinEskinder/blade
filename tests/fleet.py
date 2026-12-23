#!/usr/bin/env python3
"""Runs several nodes on one bucket and takes them away in every way. Needs bin/blade."""
import json, os, shutil, signal, socket, struct, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request
from websocket import Socket

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S3_PORT = 8790
work = tempfile.mkdtemp()
log = open(f"{work}/log", "ab")
failed = False
nodes = []


def check(name, got, want=True):
    global failed
    if got == want:
        print(f"ok    fleet: {name}", flush=True)
    else:
        failed = True
        print(f"FAIL  fleet: {name}\n      got:  {got!r:.300}\n      want: {want!r:.300}", flush=True)


def bucket(**change):
    """Changes how the S3 server behaves, or asks what it has seen."""
    data = json.dumps(change).encode() if change else None
    with urllib.request.urlopen(f"http://127.0.0.1:{S3_PORT}/_control", data) as answer:
        return json.loads(answer.read() or b"{}")


class Node:
    def __init__(self, number, data=None):
        self.port = 8800 + number
        self.data = data or tempfile.mkdtemp(dir=work)
        self.process = subprocess.Popen(
            [f"{ROOT}/bin/blade", "serve", f"{ROOT}/tests/fleet", "--port", str(self.port), "--data", self.data, "--cells", "2",
             "--bucket", "s3://test/some/where", "--endpoint", f"http://127.0.0.1:{S3_PORT}", "--advertise", f"127.0.0.1:{8900 + number}"],
            stdout=log, stderr=log, env={**os.environ, "AWS_ACCESS_KEY_ID": "key", "AWS_SECRET_ACCESS_KEY": "secret"})
        nodes.append(self)
        self.wait_until_up()

    def wait_until_up(self):
        for _ in range(400):
            if self.process.poll() is not None:
                raise SystemExit("a node did not start:\n" + open(f"{work}/log").read()[-3000:])
            try:
                return self.get("up")
            except (OSError, urllib.error.URLError):
                time.sleep(0.05)
        raise SystemExit("a node is not up")

    def get(self, path, body=None, timeout=40):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/{path}", body, timeout) as answer:
                data = answer.read()
        except urllib.error.HTTPError as e:
            data = e.read()
        return data if body or path.startswith("download") else data.decode()

    def processes(self):
        """The front process and everything below it."""
        found, level = [self.process.pid], [self.process.pid]
        while level:
            out = subprocess.run(["pgrep", "-P", ",".join(map(str, level))], capture_output=True, text=True).stdout
            level = [int(pid) for pid in out.split()]
            found += level
        return found

    def signal(self, which):
        for pid in self.processes():
            try:
                os.kill(pid, which)
            except ProcessLookupError:
                pass

    def role(self, role):
        out = []
        for pid in self.processes():
            args = open(f"/proc/{pid}/cmdline").read().split("\0")
            if args[0].endswith("/blade") and args[1] == role:
                out.append(pid)
        return out

    def crash(self):
        self.signal(signal.SIGKILL)
        self.process.wait()

    def stop(self):
        self.process.terminate()
        self.process.wait()


def took(run):
    start = time.monotonic()
    result = run()
    return result, time.monotonic() - start


def in_background(run):
    out = {}

    def go():
        try:
            out["result"] = run()
        except Exception as e:
            out["result"] = f"failed: {e}"
    thread = threading.Thread(target=go)
    thread.start()
    return thread, out


def together():
    a, b = Node(1), Node(2)
    check("an object is the same from every node", [a.get("add/one/x"), b.get("add/one/y"), a.get("list/one"), b.get("remember/one")], ["1", "2", "x,y", "2"])

    def add(node, who):
        for i in range(50):
            node.get(f"add/busy/{who}{i}")
    threads = [threading.Thread(target=add, args=(node, who)) for node, who in ((a, "a"), (b, "b"), (a, "c"), (b, "d"))]
    for t in threads: t.start()
    for t in threads: t.join()
    written = b.get("list/busy").split(",")
    check("200 writes from both nodes at once", (len(written), len(set(written))), (200, 200))
    check("a chain of writes and timers", b.get("steps/chain/20"), "20")
    a.get("put/key/value")
    check("KV is shared", b.get("get/key"), "value")
    data = os.urandom(6_000_000)
    a.get("upload/file", data)
    check("R2 is shared, 6 MB", b.get("download/file") == data)
    a.get("add/stream/x")
    check("bodies stream between nodes", b.get("fetch/stream", data) == data)

    a.get("add/talk/first")
    stranger = socket.create_connection(("127.0.0.1", 8901), 5)
    stranger.recv(1000)
    head = json.dumps({"t": "join", "node": "someone", "nonce": "00", "proof": "00" * 32}).encode()
    stranger.sendall(struct.pack(">II", len(head) + 4, len(head)) + head)
    check("a node that does not know the secret is turned away", stranger.recv(1000), b"")

    near, far = Socket(a.port, "/fetch/talk"), Socket(b.port, "/fetch/talk")
    check("WebSockets through another node", [near.echo(b"hi"), far.echo(b"ho"), near.echo(b"hm")], [(1, b"hi 2"), (1, b"ho 3"), (1, b"hm 4")])
    a.crash()
    check("they close when the object's node dies", far.receive(), (8, b"\x03\xf4The app was stopped and will restart"))

    count, seconds = took(lambda: b.get("list/busy"))
    check("a dead node's objects come back with every write", sorted(count.split(",")), sorted(written))
    check(f"within 15 seconds ({seconds:.1f})", seconds < 15)
    check("and go on", [b.get("add/busy/z"), b.get("get/key"), b.get("download/file") == data], ["201", "value", True])
    return b


def restarts(b):
    c = Node(1)
    check("a new node finds them", c.get("list/one"), "x,y")
    c.get("add/mine/x")
    c.crash()
    c = Node(1, c.data)
    count, seconds = took(lambda: c.get("add/mine/y"))
    check(f"a node that restarts has its own at once ({seconds:.1f} s)", (count, seconds < 3), ("2", True))

    [c.get("add/sleeper/x") for _ in range(3)]
    time.sleep(12)
    c.stop()
    memory, seconds = took(lambda: b.get("remember/sleeper"))
    check(f"memory moves with a hibernated object ({seconds:.1f} s)", (memory, seconds < 3), ("3", True))

    c = Node(1, c.data)
    c.get("add/cell/x")
    for pid in c.role("cell"): os.kill(pid, signal.SIGKILL)
    time.sleep(2)
    check("a cell that dies loses nothing", c.get("add/cell/y"), "2")

    c.get("wake/alarm/2000")
    c.crash()
    time.sleep(24)
    check("an alarm runs once although its node died", b.get("list/alarm"), "alarm")
    return b


def merging(b):
    for i in range(300): b.get(f"churn/heavy/{i}")
    [b.get("add/heavy/x") for _ in range(20)]
    time.sleep(1)
    changes = [k for k in bucket()["keys"] if "/Thing/" in k and k.endswith(".ltx")]
    most = max(sum(k.startswith(p) for k in changes) for p in {k.split("/ltx/")[0] for k in changes})
    check(f"changes are merged (at most {most} files)", most < 40)
    b.crash()
    d = Node(3)
    check("and restored from what is left", (d.get("list/heavy"), d.get("churn/heavy/300")), (",".join("x" * 20), "40"))
    return d


def outages(d):
    d.get("add/outage/x")
    bucket(down=True)
    thread, out = in_background(lambda: d.get("add/outage/y"))
    time.sleep(3)
    check("no answer while the bucket cannot be reached", out, {})
    bucket(down=False)
    thread.join()
    check("the answer comes once it can", out.get("result"), "2")

    e = Node(4)
    d.get("add/split/x")
    d.signal(signal.SIGSTOP)
    count, seconds = took(lambda: e.get("add/split/y"))
    check(f"a node that hangs is replaced ({seconds:.1f} s)", count, "2")
    thread, out = in_background(lambda: d.get("add/split/late", timeout=8))
    d.signal(signal.SIGCONT)
    thread.join()
    check("and cannot confirm a write when it wakes up", out["result"] not in ("2", "3"))
    check("it ends instead", d.process.wait(20) != 0)
    check("what counts is what the new one has", e.get("list/split"), "x,y")

    fleet = e.role("fleet")[0]
    root = sorted(os.listdir(f"/proc/{fleet}/root"))
    check("the process with the credentials does not see the app", "app" not in root and "data" in root)
    seen = "".join(open(f"/proc/{pid}/cmdline").read() for pid in e.processes())
    check("the secret is on no command line", "secret" not in seen)
    bucket(down=True)
    check("a node that loses the bucket for long ends", e.process.wait(30) != 0)
    bucket(down=False)


server = subprocess.Popen([sys.executable, f"{ROOT}/tests/fleet/s3.py", str(S3_PORT)], stdout=log, stderr=log)
try:
    time.sleep(0.5)
    outages(merging(restarts(together())))
finally:
    for node in nodes:
        if node.process.poll() is None: node.crash()
    server.kill()
    if failed: print("--- log\n" + open(f"{work}/log").read()[-5000:])
    shutil.rmtree(work, ignore_errors=True)
sys.exit(failed)
