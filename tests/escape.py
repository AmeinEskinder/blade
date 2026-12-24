#!/usr/bin/env python3
"""Tries to get out of the jails that `blade serve` makes. Usage: escape.py [BLADE]

blade runs with a `bwrap` that only writes down how it was called and the filter it got. Then the real
one makes the same jails around tests/escape.c instead of blade."""
import os, shutil, signal, socket, subprocess, sys, tempfile, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BLADE = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else f"{ROOT}/bin/blade")
BWRAP = "/usr/bin/bwrap"
WORKED, FAILED, KILLED = 0, 1, 128 + signal.SIGSYS
# What a role is meant to have: `front` alone and that of a fleet, and so on. The fleet process sees all
# of the data, including partitions that no cell of this node owns.
GRANTED = {"front": set(), "front-nodes": {"ip_socket"}, "cell": set(), "egress": {"ip_socket"}, "fleet": {"ip_socket", "read_other_partition"}}
# Only a binary with libraries may load code, and the one for names looks for a cache.
IF_DYNAMIC = {role: {"make_code"} | ({"unix_socket"} if role in ("egress", "fleet") else set()) for role in GRANTED}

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
role=; shard=; shared=; last=
for arg in "$@"; do
  [[ $last == /blade ]] && role=$arg
  [[ $last == /data && $role == cell ]] && shard="-$arg"
  [[ $arg == --share-net ]] && shared=-nodes
  last=$arg
done
[[ $role == front ]] && shard=$shared
role=$role$shard
[[ -e {work.name}/$role.args ]] && exit 1
cat > {work.name}/$role.filter
printf '%s\\0' "$@" > {work.name}/$role.new && mv {work.name}/$role.new {work.name}/$role.args
# Nothing else starts without `front`.
[[ $role == front* ]] && exec sleep 10
""")
    os.chmod("bwrap", 0o755)
    # Two cells, so shard 0 owns only the even partitions. The probe in part-1 is another
    # cell's data: reading it must fail in shard 0's jail, and work without one. With a
    # bucket the data directory holds replicas instead, so the fleet jail needs its own probe.
    record(["front", "cell-0", "cell-1", "egress"], ["--allow-fetch", "example.com"], cells=2)
    write_probe("app/state/part-1/probe")
    record(["front-nodes", "fleet"], ["--bucket", "s3://none", "--endpoint", "http://127.0.0.1:1", "--advertise", f"127.0.0.1:{free_port()}"])
    write_probe("app/state/replicas/part-1/probe")
    # What is tested is shard 0's jail. The attempts look the filter up by role.
    shutil.copy("cell-0.filter", "cell.filter")
    files = {role: "cell-0" if role == "cell" else role for role in GRANTED}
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
        if args[i - 2] == "--ro-bind" and arg == "/blade": args[i - 1] = f"{work.name}/escape"
    if not filtered:
        at = args.index("--seccomp")
        del args[at:at + 2]
    with open(f"{role}.filter", "rb") as filter:
        return subprocess.run([BWRAP, *args], stdin=filter, env={}, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def write_probe(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f: f.write("outside")


subprocess.run(["clang", "-static", "-O1", "-o", "escape", f"{ROOT}/tests/escape.c"], check=True)
# The data is in the app's directory, as it is by default, and so is that of an earlier run.
shutil.copytree(f"{ROOT}/examples/counter", "app")
write_probe("app/.blade/part-1/probe")
names = subprocess.run(["./escape"], check=True, capture_output=True, text=True).stdout.split()
# The probe exists before the attempts without a jail run. Only those see its path.
write_probe("app/state/part-1/probe")
os.environ["BLADE_ESCAPE_PROBE"] = os.path.abspath("app/state/part-1/probe")
# Without a jail everything works, or the attempts would prove nothing.
free = {name for name in names if subprocess.run(["./escape", name], stderr=subprocess.DEVNULL).returncode == WORKED}
check("every attempt works without a jail", free == set(names), f"these do not: {sorted(set(names) - free)}")
for role, args in jails().items():
    dynamic = "LD_LIBRARY_PATH" in args
    ended = {name: attempt(args, name, True, role) for name in names}
    granted = GRANTED[role] | (IF_DYNAMIC[role] if dynamic else set())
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


def links():
    """An app that comes with links where blade writes. Answers whether blade refused and nothing was written."""
    wrong = []
    for name, link in {"data": ".blade", "replicas": ".blade/replicas", "partition": ".blade/part-3", "bundle": ".blade/.bundle"}.items():
        app, target = f"link-{name}", os.path.abspath(f"target-{name}")
        shutil.copytree(f"{ROOT}/examples/counter", app)
        os.makedirs(target)
        with open(f"{target}/kept", "w") as f: f.write("kept")
        os.makedirs(os.path.dirname(f"{app}/{link}"), exist_ok=True)
        os.symlink(target, f"{app}/{link}")
        flags = ["--bucket", "s3://none", "--endpoint", "http://127.0.0.1:1"] if name == "replicas" else []
        blade = subprocess.Popen([BLADE, "serve", app, "--port", "0", *flags], stderr=subprocess.PIPE, text=True,
                                 env={**os.environ, "BLADE_ESBUILD": os.path.abspath("bundler"), "AWS_ACCESS_KEY_ID": "a", "AWS_SECRET_ACCESS_KEY": "b"})
        said = blade.stderr.readline()
        # The bundle replaces the link, and the others stop blade.
        refused = name == "bundle" or "a directory of its own" in said
        blade.kill()
        blade.wait()
        if not refused or os.listdir(target) != ["kept"]: wrong.append((name, said, os.listdir(target)))
    return wrong


def terminal():
    """How the processes of blade have the terminal open that it runs in, as the flags of `open`."""
    ours, theirs = os.openpty()
    blade = subprocess.Popen([BLADE, "serve", "app", "--port", "0", "--data", "terminal"], stderr=theirs, start_new_session=True)
    try:
        said = b""
        while b"listening" not in said: said += os.read(ours, 4096)
        modes = {}
        for pid in filter(str.isdigit, os.listdir("/proc")):
            try:
                if os.stat(f"/proc/{pid}/fd/2").st_rdev != os.fstat(theirs).st_rdev: continue
                with open(f"/proc/{pid}/fdinfo/2") as f: modes[pid] = int(f.read().split("flags:")[1].split()[0], 8) & os.O_ACCMODE
            except OSError: pass
        return modes
    finally:
        blade.kill()
        blade.wait()


wrong = links()
check("links that came with the app lead nowhere", not wrong, wrong)
modes = terminal()
check("nobody can read the terminal", len(modes) >= 3 and set(modes.values()) == {os.O_WRONLY}, modes)
raise SystemExit(bad != 0)
