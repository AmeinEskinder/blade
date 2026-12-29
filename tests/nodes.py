"""Several nodes on one bucket, for fleet.py and chaos.py. Needs bin/blade."""
import json, os, shutil, signal, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# The nodes listen from here on, for one another 100 higher; the S3 server 180 higher.
FIRST = int(os.environ.get("FLEET_PORT", 8800))
S3_PORT = FIRST + 180
# A distinct credential so a project path containing "secret" cannot match the probe.
S3_SECRET = os.environ.get("AWS_SECRET_ACCESS_KEY", "blade-fleet-test-credential-8472")
# Another S3 server and its bucket. The usual credentials are in the environment.
ENDPOINT = os.environ.get("BLADE_TEST_S3")
BUCKET = os.environ.get("BLADE_TEST_BUCKET", "test")
work = tempfile.mkdtemp()
log = open(f"{work}/log", "ab")
nodes = []


def bucket(**change):
    """Changes how the S3 server behaves, or asks what it has seen."""
    data = json.dumps(change).encode() if change else None
    with urllib.request.urlopen(f"http://127.0.0.1:{S3_PORT}/_control", data) as answer:
        return json.loads(answer.read() or b"{}")


class Node:
    def __init__(self, number, data=None, app="tests/fleet", prefix="some/where", cells=2, peers=False, advertise="127.0.0.1", secrets=None):
        self.port = FIRST + number
        self.data = data or tempfile.mkdtemp(dir=work)
        directory = [f"{ROOT}/{app}"] if app else []
        self.process = subprocess.Popen(
            [f"{ROOT}/bin/blade", "serve", *directory, "--port", str(self.port), "--data", self.data, "--cells", str(cells),
             "--bucket", f"s3://{BUCKET}/{prefix}", "--endpoint", ENDPOINT or f"http://127.0.0.1:{S3_PORT}", "--advertise", f"{advertise}:{FIRST + 100 + number}",
             "--confirm", "peers" if peers else "bucket"] + (["--secrets", secrets] if secrets else []),
            stdout=log, stderr=log, env={"AWS_ACCESS_KEY_ID": "key", "AWS_SECRET_ACCESS_KEY": S3_SECRET, **os.environ})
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
            try:
                args = open(f"/proc/{pid}/cmdline").read().split("\0")
            except FileNotFoundError:
                continue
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


def run(test):
    """Runs `test`, and leaves nothing behind."""
    server = None if ENDPOINT else subprocess.Popen([sys.executable, f"{ROOT}/tests/fleet/s3.py", str(S3_PORT)], stdout=log, stderr=log)
    ok = False
    try:
        time.sleep(0.5)
        ok = test()
    finally:
        for node in nodes:
            if node.process.poll() is None: node.crash()
        if server: server.kill()
        if not ok:
            said = open(f"{work}/log").read()
            print("--- errors\n" + "\n".join(line for line in said.split("\n") if line.startswith(("[error]", "[blade] stopped", "[blade] cell")))[:8000])
            print("--- log\n" + said[-5000:])
        shutil.rmtree(work, ignore_errors=True)
    sys.exit(not ok)
