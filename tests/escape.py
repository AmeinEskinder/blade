#!/usr/bin/env python3
"""Tries to get out of the jails that `blade serve` makes. Usage: escape.py [BLADE]

blade runs with a `bwrap` that only writes down how it was called and the filter it got. Then the real
one makes the same jails around tests/escape.c instead of blade."""
import os, shutil, signal, socket, subprocess, sys, tempfile, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BLADE = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else f"{ROOT}/bin/blade")
BWRAP = "/usr/bin/bwrap"
WORKED, FAILED, KILLED = 0, 1, 128 + signal.SIGSYS
# What a role is meant to have.
GRANTED = {"cell": {"own_socket"}, "egress": {"own_socket", "ip_socket"}, "fleet": {"own_socket", "ip_socket"}}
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
role=; for arg in "$@"; do [[ $last == /blade ]] && role=$arg; last=$arg; done
[[ -e {work.name}/$role.args ]] && exit 1
cat > {work.name}/$role.$$.filter
printf '%s\\0' "$@" > {work.name}/$role.$$.args
if ln {work.name}/$role.$$.filter {work.name}/$role.filter 2>/dev/null; then
    ln {work.name}/$role.$$.args {work.name}/$role.args
fi
rm -f {work.name}/$role.$$.filter {work.name}/$role.$$.args
""")
    os.chmod("bwrap", 0o755)
    shutil.copytree(f"{ROOT}/examples/counter", "app")
    record(["cell", "egress"], ["--allow-fetch", "example.com"])
    # The others only start once the fleet process has reached the bucket.
    record(["fleet"], ["--bucket", "s3://none", "--endpoint", "http://127.0.0.1:1", "--advertise", f"127.0.0.1:{free_port()}"])
    return {role: open(f"{role}.args").read().split("\0")[:-1] for role in GRANTED}


def record(roles, flags):
    """Runs blade until it has started a process for each of `roles`."""
    blade = subprocess.Popen(
        [BWRAP, "--dev-bind", "/", "/", "--ro-bind", "bwrap", BWRAP, "--die-with-parent", BLADE, "serve", "app",
         "--port", "0", "--cells", "2", *flags],
        stderr=subprocess.DEVNULL, env={**os.environ, "AWS_ACCESS_KEY_ID": "a", "AWS_SECRET_ACCESS_KEY": "b"})
    for _ in range(200):
        if all(os.path.exists(f"{role}.args") for role in roles): break
        time.sleep(0.05)
    else:
        raise SystemExit(f"FAIL  escape: blade did not start {roles}")
    blade.kill()
    blade.wait()


def attempt(args, name, filtered, role, *extra):
    """Runs one attempt in the jail that `args` make."""
    args = args[:args.index("--") + 1] + ["/blade", name, *extra]
    for i, arg in enumerate(args):
        if i >= 2 and args[i - 2] in ("--ro-bind", "--bind"):
            if arg == "/blade": args[i - 1] = f"{work.name}/escape"
            # The socket was gone with its listener.
            if arg == "/link": args[i - 1] = f"{work.name}/escape"
    if not filtered:
        at = args.index("--seccomp")
        del args[at:at + 2]
    with open(f"{role}.filter", "rb") as filter:
        return subprocess.run([BWRAP, *args], stdin=filter, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


subprocess.run(["clang", "-static", "-O1", "-o", "escape", f"{ROOT}/tests/escape.c"], check=True)
names = subprocess.run(["./escape"], check=True, capture_output=True, text=True).stdout.split()
# Without a jail everything works, or the attempts would prove nothing.
free = {name for name in names if subprocess.run(["./escape", name], stderr=subprocess.DEVNULL).returncode == WORKED}
check("every attempt works without a jail", free == set(names), f"these do not: {sorted(set(names) - free)}")
recorded = jails()
for role, args in recorded.items():
    dynamic = "LD_LIBRARY_PATH" in args
    ended = {name: attempt(args, name, True, role) for name in names}
    granted = GRANTED[role] | (IF_DYNAMIC if dynamic else set())
    wrong = {n: (r.returncode, r.stderr[-200:]) for n, r in ended.items() if (r.returncode == WORKED) != (n in granted) or r.returncode not in (WORKED, FAILED, KILLED)}
    check(f"{role}: nothing works that should not", not wrong, wrong)
    # The filter, and not only what else the jail lacks, stops most.
    killed = {n for n, r in ended.items() if r.returncode == KILLED}
    unfiltered = {n for n in killed if attempt(args, n, False, role).returncode == WORKED}
    check(f"{role}: the filter is what stops {len(killed)} of them", len(killed) >= 18 and killed == unfiltered, f"killed {sorted(killed)}, else worked {sorted(unfiltered)}")

cell = recorded["cell"]
shard = int(cell[cell.index("cell") + 4])
for p in range(16):
    with open(f"app/.blade/{p}/secret", "w") as f: f.write("x")
own = {p for p in range(16) if p % 2 == shard}
read = {p for p in range(16) if attempt(cell, "read", True, "cell", f"/data/{p}/secret").returncode == WORKED}
wrote = {p for p in range(16) if attempt(cell, "write", True, "cell", f"/data/{p}/probe").returncode == WORKED}
hidden = {p for p in range(16) if attempt(cell, "read", True, "cell", f"/app/.blade/{p}/secret").returncode == WORKED}
check("cell: sees and writes only its own shard's partitions", read == own and wrote == own, f"own {sorted(own)}, read {sorted(read)}, wrote {sorted(wrote)}")
check("cell: hides APP/.blade under /app while keeping app files",
      not hidden and attempt(cell, "read", True, "cell", "/app/worker.js").returncode == WORKED and attempt(cell, "write", True, "cell", "/app/.blade/probe").returncode == FAILED,
      f"visible in /app/.blade: {sorted(hidden)}")
check("cell: cannot write to /data outside its partitions", attempt(cell, "write", True, "cell", "/data/probe").returncode == FAILED)
raise SystemExit(bad != 0)
