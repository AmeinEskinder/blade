#!/usr/bin/env python3
"""Tries to get out of the jails that `blade serve` makes. Usage: escape.py [BLADE]

blade runs with a `bwrap` that only writes down how it was called and the filter it got. Then the real
one makes the same jails around tests/escape.c instead of blade."""
import os, shutil, signal, socket, subprocess, sys, tempfile, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BLADE = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else f"{ROOT}/bin/blade")
BWRAP = "/usr/bin/bwrap"
WORKED, FAILED, KILLED = 0, 1, 128 + signal.SIGSYS
# What a role is meant to have. The fleet process sees all of the data, including partitions that
# no cell of this node owns.
GRANTED = {"cell": {"own_socket"}, "egress": {"own_socket", "ip_socket"}, "fleet": {"own_socket", "ip_socket", "read_other_partition"}}
# Only a binary with libraries may load code.
IF_DYNAMIC = {"make_code"}

work = tempfile.TemporaryDirectory()
os.chdir(work.name)
bad = 0


def check(name, ok, why=""):
    global bad
    print(f"ok    escape: {name}" if ok else f"FAIL  escape: {name}\n      {why}")
    bad += not ok


def free_port():
    with socket.create_server(("127.0.0.1", 0)) as s: return s.getsockname()[1]


def jails():
    """How blade calls bwrap for each role, and the filters."""
    with open("bwrap", "w") as f:
        f.write(f"""#!/bin/bash
# Cells record one file per shard: they start at once, and one file would hold whichever of
# them was last. The shard is the argument after the cell's /data.
role=; shard=; last=
for arg in "$@"; do
  [[ $last == /blade ]] && role=$arg
  [[ $last == /data && $role == cell ]] && shard="-$arg"
  last=$arg
done
role=$role$shard
[[ -e {work.name}/$role.args ]] && exit 1
cat > {work.name}/$role.filter
printf '%s\\0' "$@" > {work.name}/$role.new && mv {work.name}/$role.new {work.name}/$role.args
""")
    os.chmod("bwrap", 0o755)
    # Two cells, so shard 0 owns only the even partitions. The probe in part-1 is another
    # cell's data: reading it must fail in shard 0's jail, and work without one. With a
    # bucket the data directory holds replicas instead, so the fleet jail needs its own probe.
    record(["cell-0", "cell-1", "egress"], ["--allow-fetch", "example.com"], cells=2)
    write_probe("app/state/part-1/probe")
    # The others only start once the fleet process has reached the bucket.
    record(["fleet"], ["--bucket", "s3://none", "--endpoint", "http://127.0.0.1:1", "--advertise", f"127.0.0.1:{free_port()}"])
    write_probe("app/state/replicas/part-1/probe")
    # What is tested is shard 0's jail. The attempts look the filter up by role.
    shutil.copy("cell-0.filter", "cell.filter")
    files = {"cell": "cell-0", "egress": "egress", "fleet": "fleet"}
    return {role: open(f"{name}.args").read().split("\0")[:-1] for role, name in files.items()}


def record(roles, flags, cells=1):
    """Runs blade until it has started a process for each of `roles`."""
    blade = subprocess.Popen(
        [BWRAP, "--dev-bind", "/", "/", "--ro-bind", "bwrap", BWRAP, "--die-with-parent", BLADE, "serve", "app",
         "--port", "0", "--data", "app/state", "--cells", str(cells), *flags],
        stderr=subprocess.DEVNULL, env={**os.environ, "AWS_ACCESS_KEY_ID": "a", "AWS_SECRET_ACCESS_KEY": "b"})
    for _ in range(200):
        if all(os.path.exists(f"{role}.args") for role in roles): break
        time.sleep(0.05)
    else:
        raise SystemExit(f"FAIL  escape: blade did not start {roles}")
    blade.kill()
    blade.wait()


def attempt(args, name, filtered, role):
    """Runs one attempt in the jail that `args` make."""
    args = args[:args.index("--") + 1] + ["/blade", name]
    for i, arg in enumerate(args):
        if args[i - 2] in ("--ro-bind", "--bind"):
            if arg == "/blade": args[i - 1] = f"{work.name}/escape"
            # The socket was gone with its listener.
            if arg == "/link": args[i - 1] = f"{work.name}/escape"
    if not filtered:
        at = args.index("--seccomp")
        del args[at:at + 2]
    with open(f"{role}.filter", "rb") as filter:
        return subprocess.run([BWRAP, *args], stdin=filter, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def write_probe(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f: f.write("outside")


subprocess.run(["clang", "-static", "-O1", "-o", "escape", f"{ROOT}/tests/escape.c"], check=True)
# The data is in the app's directory, as it is by default, and so is that of an earlier run.
shutil.copytree(f"{ROOT}/examples/counter", "app")
write_probe("app/.blade/part-1/probe")
names = subprocess.run(["./escape"], check=True, capture_output=True, text=True).stdout.split()
# The probe exists before the attempts without a jail run. Jails clear the environment, so only
# those runs see its path.
write_probe("app/state/part-1/probe")
os.environ["BLADE_ESCAPE_PROBE"] = os.path.abspath("app/state/part-1/probe")
# Without a jail everything works, or the attempts would prove nothing.
free = {name for name in names if subprocess.run(["./escape", name], stderr=subprocess.DEVNULL).returncode == WORKED}
check("every attempt works without a jail", free == set(names), f"these do not: {sorted(set(names) - free)}")
for role, args in jails().items():
    dynamic = "LD_LIBRARY_PATH" in args
    ended = {name: attempt(args, name, True, role) for name in names}
    granted = GRANTED[role] | (IF_DYNAMIC if dynamic else set())
    wrong = {n: (r.returncode, r.stderr[-200:]) for n, r in ended.items() if (r.returncode == WORKED) != (n in granted) or r.returncode not in (WORKED, FAILED, KILLED)}
    check(f"{role}: nothing works that should not", not wrong, wrong)
    # The filter, and not only what else the jail lacks, stops most.
    killed = {n for n, r in ended.items() if r.returncode == KILLED}
    unfiltered = {n for n in killed if attempt(args, n, False, role).returncode == WORKED}
    check(f"{role}: the filter is what stops {len(killed)} of them", len(killed) >= 18 and killed == unfiltered, f"killed {sorted(killed)}, else worked {sorted(unfiltered)}")


def bundler():
    """What a hostile esbuild can do when blade runs it, and what it can without a jail."""
    subprocess.run(["clang", "-static", "-O1", "-o", "bundler", f"{ROOT}/tests/bundler.c"], check=True)
    os.makedirs("project/state")
    for path, text in {"outside": "x", "project/state/secret": "x", "project/worker.js": "", "project/wrangler.json": '{"main": "worker.js"}'}.items():
        with open(path, "w") as f: f.write(text)
    env = {**os.environ, "AWS_SECRET_ACCESS_KEY": "secret", "BLADE_ESBUILD": os.path.abspath("bundler")}
    with socket.create_server(("127.0.0.1", 0)) as listener:
        with open("project/port", "w") as f: f.write(str(listener.getsockname()[1]))
        free = subprocess.run([env["BLADE_ESBUILD"]], cwd="project", env=env, capture_output=True, text=True).stdout
        os.remove("project/written")
        port = free_port()
        blade = subprocess.Popen([BLADE, "serve", "project", "--data", "project/state", "--port", str(port)], stderr=subprocess.DEVNULL, env=env)
        try:
            for _ in range(200):
                try:
                    jailed = urllib.request.urlopen(f"http://127.0.0.1:{port}/").read().decode()
                    break
                except OSError: time.sleep(0.05)
            else: jailed = "blade did not start"
        finally:
            blade.kill()
            blade.wait()
    return free.split('"')[1].split(), jailed.split()


free, jailed = bundler()
check("a hostile bundler can do everything without a jail", len(free) == 7, free)
check("and only read the app in one", jailed == ["app"], jailed)
raise SystemExit(bad != 0)
