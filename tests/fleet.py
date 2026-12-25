#!/usr/bin/env python3
"""Runs several nodes on one bucket and takes them away in every way."""
import json, os, signal, socket, sqlite3, struct, threading, time
from pathlib import Path
from nodes import ENDPOINT, Node, bucket, in_background, run, took
from websocket import Socket

failed = False


def check(name, got, want=True):
    global failed
    if got == want:
        print(f"ok    fleet: {name}", flush=True)
    else:
        failed = True
        print(f"FAIL  fleet: {name}\n      got:  {got!r:.300}\n      want: {want!r:.300}", flush=True)


def hydration():
    if ENDPOINT: return
    a, b, c = Node(1), Node(2), Node(3)
    check("a large table", [a.get(f"fill/large/{i}") for i in range(12)], ["ok"] * 12)
    a.stop()
    before = bucket()
    total = sum(before["sizes"].values())
    check("several megabytes in the bucket", total > 8_000_000)
    # Leave time for a write before the background copy finishes.
    bucket(range_delay_ms=12)
    check("an indexed read after a move", b.get("row/large/2800"), "row2800")
    first = bucket()["ltx"]
    read = first["bytes"] - before["ltx"]["bytes"]
    check(f"only ranges for the first read ({read} of {total} bytes)",
          first["ranges"] > before["ltx"]["ranges"] and first["whole"] == before["ltx"]["whole"]
          and 0 < read < total // 6)
    check("a write while pages are still missing", b.get("change/large/2800"), "changed")
    check("the write did not wait for the copy", bucket()["ltx"]["bytes"] - before["ltx"]["bytes"] < total)
    b.crash()
    whole_before = bucket()["ltx"]["whole"]
    bucket(range_delay_ms=0, range_fail=1, ignore_range=1)
    check("a second move keeps the write", c.get("row/large/2800"), "changed")
    check("a retry and a server that ignores Range", bucket()["ltx"]["whole"], whole_before + 1)
    # Read only the main file, without asking the pager for any of the missing pages.
    end = time.monotonic() + 15
    whole = False
    while time.monotonic() < end and not whole:
        time.sleep(0.1)
        for path in Path(c.data).glob("**/Thing/*.sqlite"):
            try:
                db = sqlite3.connect(path.as_uri() + "?immutable=1", uri=True)
                try:
                    whole = (db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
                             and db.execute("SELECT count(*) FROM pages").fetchone() == (3072,)
                             and db.execute("SELECT label FROM pages WHERE k=2800").fetchone() == ("changed",))
                finally:
                    db.close()
            except sqlite3.DatabaseError:
                pass
    check("the whole database arrives in the background", whole)
    check("the other end of the table", c.get("row/large/27"), "row27")
    c.stop()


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
    head = json.dumps({"t": "join", "node": "someone", "key": "11" * 32, "proof": "00" * 32}).encode()
    stranger.sendall(struct.pack(">II", len(head) + 4, len(head)) + head)
    check("a node that does not know the secret is turned away", stranger.recv(1000), b"")

    if not ENDPOINT:
        tap = socket.create_server(("127.0.0.1", 0))
        tap_port = tap.getsockname()[1]
        tap_lock = threading.Lock()
        seen, tamper = [], [False]

        def pipe(src, dst, outbound):
            greeted = 0
            buf = bytearray()
            try:
                while chunk := src.recv(65536):
                    buf += chunk
                    while greeted < (1 if outbound else 2) and len(buf) >= 8:
                        rest, = struct.unpack(">I", buf[:4])
                        if len(buf) < 4 + rest: break
                        dst.sendall(buf[:4 + rest])
                        del buf[:4 + rest]
                        greeted += 1
                    if greeted >= (1 if outbound else 2) and buf:
                        raw = bytearray(buf)
                        buf.clear()
                        with tap_lock:
                            seen.append(bytes(raw))
                            if tamper[0]:
                                raw[-1] ^= 1
                                tamper[0] = False
                        dst.sendall(raw)
            except OSError:
                pass
            finally:
                for s in (src, dst):
                    try: s.shutdown(socket.SHUT_RDWR)
                    except OSError: pass
                src.close()

        def accept_tap():
            while True:
                try: client, _ = tap.accept()
                except OSError: return
                try:
                    upstream = socket.create_connection(("127.0.0.1", 8901), 5)
                except OSError:
                    client.close()
                    continue
                threading.Thread(target=pipe, args=(client, upstream, True), daemon=True).start()
                threading.Thread(target=pipe, args=(upstream, client, False), daemon=True).start()

        threading.Thread(target=accept_tap, daemon=True).start()
        bucket(rewrite={"127.0.0.1:8901": f"127.0.0.1:{tap_port}"})
        a.get("add/confidential/plain-secret-value")
        c_tap = Node(5)
        got = c_tap.get("list/confidential")
        with tap_lock: post_greeting = b"".join(seen)
        check("frames between nodes carry no cleartext heads or bodies",
              got == "plain-secret-value" and len(post_greeting) > 0
              and b"plain-secret-value" not in post_greeting and b"confidential" not in post_greeting and b'"t":' not in post_greeting)
        with tap_lock: tamper[0] = True
        refused = c_tap.get("list/confidential")
        recovered = c_tap.get("list/confidential")
        check("a tampered frame drops the link and a fresh link recovers",
              [refused == "plain-secret-value", recovered], [False, "plain-secret-value"])
        c_tap.stop()
        bucket(rewrite={})
        tap.close()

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


def everything():
    hydration()
    outages(merging(restarts(together())))
    return not failed


run(everything)
