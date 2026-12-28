#!/usr/bin/env python3
"""Tries to get out of the jails that `blade serve` makes. Usage: escape.py [BLADE]

blade runs with a `bwrap` that only writes down how it was called and the filter it got. Then the real
one makes the same jails around tests/escape.c instead of blade."""
import ctypes, os, shutil, signal, socket, subprocess, sys, tempfile, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BLADE = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else f"{ROOT}/bin/blade")
BWRAP = "/usr/bin/bwrap"
WORKED, FAILED, KILLED = 0, 1, 128 + signal.SIGSYS
# What a role is meant to have: `front` alone and that of a fleet, and so on. The fleet process sees all
# of the data, including partitions that no cell of this node owns.
GRANTED = {"front": set(), "front-nodes": {"ip_socket"}, "cell": set(), "egress": {"ip_socket"}, "fleet": {"ip_socket", "read_other_partition"}}
# A dynamic libc looks for a cache of names. The loader has finished before the second filter.
IF_DYNAMIC = {role: {"unix_socket"} if role in ("egress", "fleet") else set() for role in GRANTED}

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
    args = args[:args.index("--") + 1] + ["/blade", *(["--jailed", role] if filtered else []), name]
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


def static_probe(name, *sources):
    # Zig's clang driver links the native GNU target dynamically even with -static.
    target = ["-target", f"{os.uname().machine}-linux-musl"] if b"ziglang" in subprocess.check_output(["clang", "--version"]) else []
    subprocess.run(["clang", *target, "-static", "-O1", "-o", name, f"{ROOT}/tests/{name}.c", *sources], check=True)


handover = f"{ROOT}/pkg/handover"
static_probe("escape", f"{handover}/handover.c", f"{handover}/jail.c", f"{handover}/partition.c")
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
recorded = jails()
for role, args in recorded.items():
    dynamic = "LD_LIBRARY_PATH" in args
    ended = {name: attempt(args, name, True, role) for name in names}
    granted = GRANTED[role] | (IF_DYNAMIC[role] if dynamic else set())
    wrong = {n: (r.returncode, r.stderr[-200:]) for n, r in ended.items() if (r.returncode == WORKED) != (n in granted) or r.returncode not in (WORKED, FAILED, KILLED)}
    check(f"{role}: nothing works that should not", not wrong, wrong)
    # The filter, and not only what else the jail lacks, stops most.
    killed = {n for n, r in ended.items() if r.returncode == KILLED}
    if role in ("cell", "fleet"):
        for name in ("data_execve", "data_execveat"):
            check(f"{role}: {name} killed after writing a static ELF", name in killed and name in free, ended[name])
    # /bin/sh itself is absent from the mount namespace.
    check(f"{role}: execve blocked at entry", "run_shell" in killed)
    killed.discard("run_shell")
    unfiltered = {n for n in killed if attempt(args, n, False, role).returncode == WORKED}
    check(f"{role}: the filter is what stops {len(killed)} of them", len(killed) >= 18 and killed == unfiltered, f"killed {sorted(killed)}, else worked {sorted(unfiltered)}")


def quota():
    """Direct syscalls in a cell, bypassing storage. The supervising process owns the budget."""
    subprocess.run(["clang", "-shared", "-fPIC", "-pthread", "-o", "quota.so", f"{handover}/quota.c", f"{handover}/handover.c"], check=True)
    lib = ctypes.CDLL("./quota.so")
    data = os.path.abspath("app/state")
    # The local keeper counts the partition roots and their descendants, excluding replicas.
    count = sum(1 + sum(len(dirs) + len(files) for _, dirs, files in os.walk(f"{data}/{name}"))
                for name in os.listdir(data) if name.startswith("part-"))
    if lib.blade_quota_init(os.fsencode(data), ctypes.c_uint64(count + 16), 0): return False
    channel = lib.blade_quota_channel()
    try:
        args = recorded["cell"]
        cmd = args[:args.index("--") + 1] + ["/blade", "--quota", str(channel)]
        cmd[cmd.index("/blade") - 1] = f"{work.name}/escape"
        with open("cell.filter", "rb") as flt:
            result = subprocess.run([BWRAP, *cmd], stdin=flt, env={}, pass_fds=(channel,), timeout=15)
        return result.returncode == 0
    finally:
        os.close(channel)


check("cell: kernel stops file and directory creation at the keeper quota", quota())


def bundler():
    """What a hostile esbuild can do when blade runs it, and what it can without a jail."""
    static_probe("bundler")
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
        open("project/leave-a-link", "w").close()
        link = subprocess.run([BLADE, "serve", "project", "--data", "project/state", "--port", str(port)], stderr=subprocess.PIPE, text=True, env=env, timeout=20).stderr
    return free.split('"')[1].split(), jailed.split(), link


free, jailed, link = bundler()
check("a hostile bundler can do everything without a jail", len(free) == 7, free)
check("and only read the app in one", jailed == ["app"], jailed)
check("and blade takes no link from it", "link.wasm, which is not part of a program" in link, link)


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


def attempt_args(args, extra, role):
    """Runs `escape` with `extra` argv inside the jail that `args` make."""
    cmd = args[:args.index("--") + 1] + ["/blade", *extra]
    for i, arg in enumerate(cmd):
        if cmd[i - 2] == "--ro-bind" and arg == "/blade": cmd[i - 1] = f"{work.name}/escape"
    with open(f"{role}.filter", "rb") as filter:
        return subprocess.run([BWRAP, *cmd], stdin=filter, env={}, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def proc_limits(root_pid, role):
    """Reads `Max processes` and `Max file size` from /proc/<pid>/limits of `root_pid`'s `blade ROLE`."""
    children = {}
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            with open(f"/proc/{pid}/stat") as f:
                ppid = int(f.read().split(") ", 1)[1].split()[1])
            children.setdefault(ppid, []).append(int(pid))
        except OSError: pass
    stack, seen = [root_pid], set()
    while stack:
        cur = stack.pop()
        if cur in seen: continue
        seen.add(cur)
        try:
            with open(f"/proc/{cur}/cmdline", "rb") as f: cmd = f.read().split(b"\0")
            if len(cmd) >= 2 and cmd[0].endswith(b"blade") and cmd[1] == role.encode():
                out = {}
                with open(f"/proc/{cur}/limits") as f:
                    for line in f:
                        if line.startswith("Max processes"): out["nproc"] = line.split()[2:4]
                        elif line.startswith("Max file size"): out["fsize"] = line.split()[3:5]
                return out
        except OSError: pass
        stack.extend(children.get(cur, []))
    return {}


def real_limits():
    """Checks RLIMIT_NPROC on egress/fleet and RLIMIT_FSIZE on cell inside live blade processes."""
    port = free_port()
    blade = subprocess.Popen(
        [BLADE, "serve", "app", "--port", str(port), "--data", "limits-data", "--cells", "1",
         "--max-object-bytes", "262144", "--allow-fetch", "example.com"],
        stderr=subprocess.DEVNULL, env={**os.environ, "AWS_ACCESS_KEY_ID": "a", "AWS_SECRET_ACCESS_KEY": "b"})
    try:
        for _ in range(200):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{port}/")
                break
            except OSError: time.sleep(0.05)
        cell_lim = proc_limits(blade.pid, "cell")
        egress_lim = proc_limits(blade.pid, "egress")
    finally:
        blade.terminate()
        blade.wait(timeout=15)
    # Also check fleet's RLIMIT_NPROC on a live fleet process.
    fport = free_port()
    fblade = subprocess.Popen(
        [BLADE, "serve", "app", "--port", str(fport), "--data", "limits-fleet", "--cells", "1",
         "--bucket", "s3://none", "--endpoint", "http://127.0.0.1:1", "--advertise", f"127.0.0.1:{free_port()}"],
        stderr=subprocess.DEVNULL, env={**os.environ, "AWS_ACCESS_KEY_ID": "a", "AWS_SECRET_ACCESS_KEY": "b"})
    fleet_lim = {}
    try:
        for _ in range(100):
            fleet_lim = proc_limits(fblade.pid, "fleet")
            if fleet_lim.get("nproc") == ["256", "256"]: break
            if fblade.poll() is not None: break
            time.sleep(0.05)
    finally:
        fblade.terminate()
        fblade.wait(timeout=15)
    return cell_lim, egress_lim, fleet_lim


base = "app/state/part-0"
write_probe(f"{base}/real/file")
os.symlink("real", f"{base}/link")
os.symlink("file", f"{base}/real/link")
for fallback in (0, 1):
    r = attempt_args(recorded["cell"], ["--beneath", str(fallback)], "cell")
    check(f"cell: no data links (fallback={fallback})", r.returncode == 0 and open(f"{base}/real/file").read() == "outside", r)
os.unlink(f"{base}/link")
os.unlink(f"{base}/real/link")

def rejected_data(data):
    result = subprocess.run([BLADE, "serve", "app", "--port", "0", "--data", data, "--max-data-bytes", "65536"],
                            capture_output=True, timeout=15)
    return result.returncode == 1 and b"file count" in result.stderr


os.makedirs("unsafe/part-0")
os.symlink("../part-1", "unsafe/part-0/Class")
check("keeper refuses a nested link before opening storage", rejected_data("unsafe"))
os.unlink("unsafe/part-0/Class")
for i in range(1024): open(f"unsafe/part-0/empty-{i}", "w").close()
check("keeper refuses too many empty files at startup", rejected_data("unsafe"))

wrong = links()
check("links that came with the app lead nowhere", not wrong, wrong)
modes = terminal()
check("nobody can read the terminal", len(modes) >= 3 and set(modes.values()) == {os.O_WRONLY}, modes)
cell_args = open("cell-0.args").read().split("\0")[:-1]
for role in ("egress", "fleet"):
    r = attempt_args(open(f"{role}.args").read().split("\0")[:-1], ["--thread-limit", "16"], role)
    check(f"{role}: RLIMIT_NPROC stops threads inside user namespace", r.returncode in (0, 3), f"rc={r.returncode} stderr={r.stderr}")
# Run `prlimit --fsize=262144` around escape --fsize-test in the cell jail.
fsize_bytes = 262144
cmd = ["/usr/bin/prlimit", f"--fsize={fsize_bytes}", "--", BWRAP] + cell_args[:cell_args.index("--") + 1] + ["/blade", "--fsize-test", str(fsize_bytes)]
for i, arg in enumerate(cmd):
    if cmd[i - 2] == "--ro-bind" and arg == "/blade": cmd[i - 1] = f"{work.name}/escape"
with open("cell.filter", "rb") as flt:
    r = subprocess.run(cmd, stdin=flt, env={}, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
check("cell: RLIMIT_FSIZE stops oversized file writes", r.returncode == 0, f"rc={r.returncode} stderr={r.stderr}")
cell_lim, egress_lim, fleet_lim = real_limits()
check("cell: live process has finite RLIMIT_FSIZE", cell_lim.get("fsize") == ["268697600", "268697600"], cell_lim)
check("egress: live process lowered soft and hard RLIMIT_NPROC", egress_lim.get("nproc") == ["320", "320"], egress_lim)
check("fleet: live process lowered soft and hard RLIMIT_NPROC", fleet_lim.get("nproc") == ["256", "256"], fleet_lim)
raise SystemExit(bad != 0)
