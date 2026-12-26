#!/usr/bin/env python3
"""Kills, freezes and starves nodes at random while clients write, and checks that every confirmed
write is there, once, in order. Usage: chaos.py SEED SECONDS [peers]
With `peers` the nodes confirm writes to each other, and keep their disks."""
import os, random, signal, sys, threading, time
from nodes import ENDPOINT, Node, bucket, run

SEED, SECONDS = int(sys.argv[1]), int(sys.argv[2])
PEERS = sys.argv[3:] == ["peers"]
OBJECTS = [f"object{i}" for i in range(12)]
CLIENTS = 8
live = {}
# By object: when each confirmed write began and ended, the count it was told, and what it wrote.
confirmed = {name: [] for name in OBJECTS}
refused = 0
stop = threading.Event()
lock = threading.Lock()


def client(number):
    global refused
    choose = random.Random(f"{SEED} {number}")
    for turn in range(10**9):
        if stop.is_set(): return
        name, what = choose.choice(OBJECTS), f"c{number}t{turn}"
        begun = time.monotonic()
        try:
            count = live[choose.choice([1, 2, 3])].get(f"add/{name}/{what}", timeout=60)
        except Exception:
            count = ""
        ended = time.monotonic()
        with lock:
            if count.isdigit(): confirmed[name].append((begun, ended, int(count), what))
            else: refused += 1
        time.sleep(choose.random() * 0.02 if count.isdigit() else 0.1)


def revive():
    for number, node in list(live.items()):
        if node.process.poll() is not None: live[number] = Node(number, node.data, peers=PEERS)


def disturb(choose):
    number = choose.choice([1, 2, 3])
    node = live[number]
    what = choose.choice(["crash", "stop", "cell", "fleet", "freeze"] + ([] if ENDPOINT else ["slow", "errors"]))
    if what in ("crash", "stop"):
        getattr(node, what)()
        live[number] = Node(number, node.data if PEERS or choose.random() < 0.5 else None, peers=PEERS)
    elif what in ("cell", "fleet"):
        for pid in node.role(what)[:1]: os.kill(pid, signal.SIGKILL)
    elif what == "freeze":
        node.signal(signal.SIGSTOP)
        time.sleep(choose.uniform(1, 14))
        node.signal(signal.SIGCONT)
    elif what == "slow":
        bucket(delay_ms=choose.choice([50, 300]))
        time.sleep(3)
        bucket(delay_ms=0)
    else:
        bucket(fail=choose.randint(3, 40))
    time.sleep(1)
    revive()


def wrong(name):
    """What is wrong with the object, compared with what clients were told."""
    there = live[1].get(f"list/{name}").split(",")
    if len(set(there)) != len(there): yield "a write is there twice"
    writes = sorted(confirmed[name], key=lambda write: write[1])
    for _, _, count, what in writes:
        if there[count - 1:count] != [what]: yield f"{what} is not at {count}"
    # A write that began after another one had ended comes after it.
    for i, (begun, _, count, what) in enumerate(writes):
        before = [write[2] for write in writes[:i] if write[1] < begun]
        if before and max(before) >= count: yield f"{what} came too early"


def test():
    choose = random.Random(SEED)
    for number in (1, 2, 3): live[number] = Node(number, peers=PEERS)
    clients = [threading.Thread(target=client, args=(number,), daemon=True) for number in range(CLIENTS)]
    for thread in clients: thread.start()
    end = time.monotonic() + SECONDS
    disturbances = 0
    while time.monotonic() < end:
        time.sleep(choose.uniform(0.5, 5))
        disturb(choose)
        disturbances += 1
    stop.set()
    for thread in clients: thread.join()
    revive()
    problems = [f"{name}: {problem}" for name in OBJECTS for problem in wrong(name)]
    for problem in problems[:20]: print(f"      {problem}")
    writes = sum(map(len, confirmed.values()))
    print(f"{'FAIL' if problems else 'ok  '}  chaos: seed {SEED}, {disturbances} disturbances, {writes} writes confirmed, {refused} not")
    return not problems and writes > 0


run(test)
