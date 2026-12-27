#!/usr/bin/env python3
"""chart.py IN.json OUT.svg COMMIT: draws the medians of a result of run.py. Needs matplotlib."""
import json, sys
from statistics import median
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

source, target, commit = sys.argv[1:]
result = json.load(open(source))
BLADE, CELLS, WORKERD, INK, FAINT = "#fb4a1c", "#ffb199", "#1b4fdb", "#111", "#666"


def values(server, keys, field="p99", scale=1):
    of = result[server]
    return [median(round[field] for round in of[key]) * scale if key in of else None for key in keys]


def panel(ax, title, note, labels, series, unit, text):
    ax.text(0, 1.13, title, transform=ax.transAxes, size=13, weight="bold", color=INK)
    ax.text(0, 1.045, note, transform=ax.transAxes, size=9.5, color=FAINT)
    ax.set_facecolor("white")
    ax.set_axisbelow(True)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    width = 0.8 / len(series)
    for i, (color, heights) in enumerate(series):
        for x, height in enumerate(heights):
            if height is None:
                continue
            at = x + (i - (len(series) - 1) / 2) * width
            ax.bar(at, height, width, color=color)
            ax.text(at, height, text(height), ha="center", va="bottom", size=9, color=INK)
    ax.set_xticks(range(len(labels)), labels, weight="bold", size=9.5, color=INK)
    ax.set_ylabel(unit, color=FAINT)
    ax.grid(axis="y", color="#e4e4de", lw=0.8)
    ax.margins(y=0.12)


def ms(value):
    return f"{value:.3f}" if value < 0.1 else f"{value:.2f}" if value < 10 else f"{value:.1f}"


def pair(keys):
    return [(BLADE, values("blade", keys)), (WORKERD, values("workerd", keys))]


plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 10, "svg.fonttype": "path", "svg.hashsalt": "blade"})
fig, ax = plt.subplots(2, 2, figsize=(14.5, 9.2), facecolor="#fafaf8")
fig.subplots_adjust(left=0.075, right=0.965, top=0.835, bottom=0.1, hspace=0.5, wspace=0.17)
fig.text(0.04, 0.94, "BLADE", color=BLADE, size=21, weight="bold")
fig.text(0.122, 0.94, "vs workerd: Durable Objects (p99)", color=INK, size=21, weight="bold")
rounds = len(result["blade"]["boot"]) // 3
fig.text(0.04, 0.912, f"Same app and SQLite Durable Object on both · AMD Ryzen AI MAX+ 395, Linux, NVMe · no answer before the disk has the write · median of {rounds} rounds", color=FAINT, size=10)
for x, color, name in ((0.59, BLADE, "BLADE main, 1 cell"), (0.725, CELLS, "BLADE, 4 cells"), (0.837, WORKERD, "workerd 2026-12-11")):
    fig.patches.append(plt.Rectangle((x, 0.943), 0.009, 0.014, transform=fig.transFigure, color=color))
    fig.text(x + 0.013, 0.944, name, size=9.5, weight="bold")

panel(ax[0, 0], "Awake object: reads, messages, JavaScript", "Lower is better · p99 latency (ms), one object",
      ["SQL read\n1 client", "SQL read\n16 clients", "WebSocket\n1 client", "WebSocket\n16 clients", "JavaScript\n500 records"],
      pair(["read_c1", "read_c16", "ws_c1", "ws_c16", "compute_c1"]), "p99 (ms)", ms)
panel(ax[0, 1], "Writes, new and sleeping objects", "Lower is better · p99 latency (ms) · BLADE wakes with its memory, workerd without",
      ["Write\n1 client", "Write\n16 clients", "New object\nfirst write", "Wake\nand read"],
      pair(["write_c1", "write_c16", "create", "wake"]), "p99 (ms)", ms)
counts = ["0", "100", "250", "500", "asleep"]
panel(ax[1, 0], "Memory by number of awake objects", "Lower is better · PSS of all processes (MB)",
      ["None", "100", "250", "500", "500 asleep"],
      [(color, [median(m[c] for m in result[name]["memory"]) for c in counts]) for color, name in ((BLADE, "blade"), (WORKERD, "workerd"))],
      "MB", lambda mb: f"{mb:.0f}")
rates = ["plain_c32", "read_many_c16", "ws_c16"]
panel(ax[1, 1], "Throughput", "Higher is better · thousand per second · one object lives in one cell",
      ["Plain Worker\n32 clients", "SQL reads, 64 objects\n16 clients", "WebSocket, 1 object\n16 clients"],
      [(color, values(name, rates, "rps", 0.001)) for color, name in ((BLADE, "blade"), (CELLS, "blade4"), (WORKERD, "workerd"))],
      "thousand per second", lambda k: f"{k:.0f}k")
fig.text(0.04, 0.027, f"BLADE {commit}, release build · closed loop over keep-alive loopback, server on 8 cores, load on another · 4 s per test and round, new and woken objects: {rounds} × 300 · tests/bench", size=9, color=FAINT)
fig.savefig(target, facecolor=fig.get_facecolor(), metadata={"Date": None} if target.endswith("svg") else None, dpi=110)
