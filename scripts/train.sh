#!/usr/bin/env bash
# train.sh BINARY: serves tests/training and asks it things, so that a build that counts what runs learns what BLADE does.
# Its processes stay in their jails, but a stand-in for bwrap lets them write their counts.
set -euo pipefail
cd "$(dirname "$0")/.."
binary=$(realpath "$1") port=${PORT:-8789} counts=$(dirname "$LLVM_PROFILE_FILE")
work=$(mktemp -d) server=
trap '[[ -z $server ]] || kill "$server" 2>/dev/null; rm -rf "$work"' EXIT

cat >"$work/bwrap" <<E2
#!/bin/bash
cat >/dev/null # the filter of system calls, which knows nothing of counts
own=\$(mktemp -d "$counts/jail.XXXXXX")
before=()
while [[ \$1 != --remount-ro || \$2 != / ]]; do
    if [[ \$1 == --seccomp ]]; then shift 2; continue; fi
    before+=("\$1")
    shift
done
exec "$work/real" "\${before[@]}" --bind "\$own" /counts --setenv LLVM_PROFILE_FILE /counts/%p.profraw "\$@"
E2
chmod +x "$work/bwrap"
cp /usr/bin/bwrap "$work/real"

/usr/bin/bwrap --dev-bind / / --ro-bind "$work/bwrap" /usr/bin/bwrap --die-with-parent \
    "$binary" serve tests/training --port "$port" --data "$work/data" >"$work/log" 2>&1 &
server=$!
at=localhost:$port
for _ in $(seq 200); do curl -s -o /dev/null "$at/up" && break; sleep 0.05; done
[[ $(curl -s "$at/up") == ok ]] || { cat "$work/log" >&2; exit 1; }

# From a few clients at a time; every client keeps its connection.
ask() { curl -sf -o /dev/null "$@"; }
asked=()
for room in 1 2 3 4; do
    ask "$at/send/room$room?author=[1-600]" & asked+=($!)
    ask -H 'content-type: application/json' -d '{"body":"hello \"there\", <b>you</b> — ünïcode"}' "$at/send/room$room?n=[1-600]" & asked+=($!)
    ask "$at/recent/room$room?n=[1-400]" & asked+=($!)
    ask "$at/stream/room$room?n=[1-300]" & asked+=($!)
done
ask "$at/send/room[1-150]" & asked+=($!)
for one in "${asked[@]}"; do wait "$one"; done
sleep 0.5 # alarms
# BLADE itself, below bwrap: then its processes end by themselves, and write their counts.
kill "$(pgrep -P "$server")"
wait "$server" || true
server=
