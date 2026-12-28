#!/usr/bin/env python3
"""run.py ROUNDS OUT.json [DIR]: the same app on bin/blade and on workerd, in turns, with the server on cores 0 to 7 and the
load on core 8. Both keep their files in DIR, which should be on a real disk: how long that takes to write is most of what a
write takes. Needs clang and the packages of tests/workerd. chart.py draws the result."""
import array, glob, json, os, shutil, signal, subprocess, sys, tempfile, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
PORT = "9301"
BLADE = [f"{ROOT}/bin/blade", "serve", f"{HERE}/app", "--port", PORT]
WORKERD = glob.glob(f"{os.path.realpath(f'{ROOT}/tests/workerd/node_modules/workerd')}/../@cloudflare/workerd-*/bin/workerd")[0]
SERVERS = {
    "workerd": lambda data: [WORKERD, "serve", f"{HERE}/app/workerd.capnp", "-d", f"disk={data}"],
    "blade": lambda data: [*BLADE, "--data", data, "--cells", "1"],
    "blade4": lambda data: [*BLADE, "--data", data, "--cells", "4"],
}


def many(what, name, count):
    return [f"/{what}/{name}{i}" for i in range(count)]


LOADS = {  # connections, paths
    "plain_c1": (1, ["/plain"]), "plain_c32": (32, ["/plain"]),
    "read_c1": (1, ["/read/a"]), "read_c16": (16, ["/read/a"]), "read_many_c16": (16, many("read", "m", 64)),
    "write_c1": (1, ["/write/a"]), "write_c16": (16, ["/write/a"]), "write_many_c16": (16, many("write", "m", 64)),
    "compute_c1": (1, ["/compute/a"]), "ws_c1": (1, ["/ws/a"]), "ws_c16": (16, ["/ws/a"]),
}
FOR_CELLS = ("plain_c32", "write_many_c16", "read_many_c16")
ASLEEP_S = 15  # both have put idle objects to sleep by then


def get(path):
    return urllib.request.urlopen(f"http://127.0.0.1:{PORT}{path}", timeout=20).read().decode()


def memory_mb(pid):
    kb, level = 0, [str(pid)]
    while level:
        for p in level:
            for line in open(f"/proc/{p}/smaps_rollup"):
                if line.startswith("Pss:"):
                    kb += int(line.split()[1])
        level = subprocess.run(["pgrep", "-P", ",".join(level)], capture_output=True, text=True).stdout.split()
    return kb / 1024


class Server:
    def __init__(self, name):
        shutil.rmtree(data, ignore_errors=True)
        os.makedirs(data)
        self.of = result.setdefault(name, {})
        began = time.perf_counter()
        self.process = subprocess.Popen(["taskset", "-c", "0-7", *SERVERS[name](data)], stdout=subprocess.DEVNULL, stderr=open(f"{work}/log", "w"))
        while True:
            try:
                get("/ping/boot")
                break
            except OSError:
                if self.process.poll() is not None:
                    sys.exit(open(f"{work}/log").read())
                time.sleep(0.001)
        self.of.setdefault("boot", []).append((time.perf_counter() - began) * 1000)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.process.send_signal(signal.SIGTERM)
        self.process.wait()

    def load(self, connections, amount, paths, key=None):
        p = subprocess.run(["taskset", "-c", "8", f"{work}/load", PORT, str(connections), amount, *paths], capture_output=True)
        if p.returncode:
            sys.exit(p.stderr.decode())
        took = sorted(array.array("I", p.stdout))
        at = lambda part: took[min(len(took) - 1, int(len(took) * part))] / 1e6
        secs = json.loads(p.stderr.splitlines()[-1])["secs"]
        if key:
            self.of.setdefault(key, []).append(dict(n=len(took), rps=len(took) / secs, p50=at(0.5), p99=at(0.99), p999=at(0.999)))


def measure(name):
    with Server(name) as s:
        for key, (connections, paths) in LOADS.items():
            if name == "blade4" and key not in FOR_CELLS:
                continue
            s.load(connections, "1", paths)
            s.load(connections, "4", paths, key)
    if name == "blade4":
        return
    with Server(name) as s:
        s.load(1, "0.5", ["/write/a"])
        s.load(1, "x1", many("write", "n", 300), "create")
        time.sleep(ASLEEP_S)
        s.load(1, "x1", many("read", "n", 300), "wake")
    with Server(name) as s:
        time.sleep(1)
        memory = {0: memory_mb(s.process.pid)}
        for count in (100, 250, 500):
            s.load(1, "x1", many("write", "o", count))
            memory[count] = memory_mb(s.process.pid)
        time.sleep(ASLEEP_S)
        memory["asleep"] = memory_mb(s.process.pid)
        s.of.setdefault("memory", []).append(memory)


rounds, out = int(sys.argv[1]), sys.argv[2]
work = tempfile.mkdtemp(dir=sys.argv[3] if len(sys.argv) > 3 else ".")
data, result = f"{work}/data", {}
try:
    subprocess.run(["clang", "-O2", "-o", f"{work}/load", f"{HERE}/load.c"], check=True)
    for i in range(rounds):
        for name in list(SERVERS)[:: 1 if i % 2 == 0 else -1]:
            measure(name)
        json.dump(result, open(out, "w"))
        print(f"round {i + 1} of {rounds}", flush=True)
finally:
    shutil.rmtree(work, ignore_errors=True)
