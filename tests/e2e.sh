#!/usr/bin/env bash
# Runs the built binary against real processes and files: every promise the README makes.
set -uo pipefail
cd "$(dirname "$0")/.."
port=${PORT:-8791}
work=$(mktemp -d)
failed=0
front=""

start() { # app
    ./bin/blade serve "$1" --port "$port" --data "$work/data" >>"$work/log" 2>&1 &
    front=$!
    for _ in $(seq 100); do
        curl -s -o /dev/null "localhost:$port/" && return
        kill -0 "$front" 2>/dev/null || break
        sleep 0.05
    done
    echo "blade did not start"; cat "$work/log"; exit 1
}
crash() { # everything, at once, without a chance to save
    local cell; cell=$(cell_pid)
    kill -9 "$front" $cell; wait "$front" 2>/dev/null
}
# The innermost child of the jail: bwrap, its init, then blade itself.
cell_pid() {
    local p=$front next
    while next=$(pgrep -P "$p" | head -1) && [[ -n $next ]]; do p=$next; done
    echo "$p"
}
get() { curl -s -m 15 "localhost:$port/$1"; }
check() { # name got want
    if [[ $2 == "$3" ]]; then echo "ok    $1"; else echo "FAIL  $1"; echo "      got:  $2"; echo "      want: $3"; failed=1; fi
}
trap 'kill -9 $front 2>/dev/null; rm -rf "$work"' EXIT

echo "# counter"
start examples/counter
check "worker answers" "$(get "")" "hello from blade"
get increment >/dev/null; get increment >/dev/null
check "counts" "$(get increment)" '{"stored":3,"inMemory":3,"alarms":0}'
check "objects are separate" "$(get increment/other)" '{"stored":1,"inMemory":1,"alarms":0}'
get alarm >/dev/null; sleep 1.6
check "alarm fires" "$(get stats)" '{"stored":3,"inMemory":3,"alarms":1}'

crash; start examples/counter
check "kill -9: storage stays, memory goes" "$(get stats)" '{"stored":3,"inMemory":0,"alarms":1}'

get increment >/dev/null; sleep 11
check "object hibernated" "$(grep -c 'hibernated Counter/' "$work/log" | awk '{print ($1 > 0)}')" 1
crash; start examples/counter
check "hibernation outlives both processes" "$(get stats)" '{"stored":4,"inMemory":1,"alarms":1}'
get increment >/dev/null
crash; start examples/counter
check "a used snapshot never comes back" "$(get stats)" '{"stored":5,"inMemory":0,"alarms":1}'

check "infinite loop is stopped" "$(get loop)" "Internal error"
check "regex bomb ends" "$(get regex | grep -cE 'Internal error|was stopped|false')" 1
check "an unfinished event leaves nothing" "$(get half; get stats)" $'Internal error\n{"stored":5,"inMemory":0,"alarms":1}'

get alarm >/dev/null; crash; sleep 1.2; start examples/counter; sleep 0.5
check "alarm set before a crash fires after it" "$(get stats)" '{"stored":5,"inMemory":0,"alarms":2}'
crash

echo "# probe"
rm -rf "$work/data"; start tests/probe
for t in sql kv transactions alarms escapeSql escapeVm escapeIds random calls storage stack; do
    check "$t" "$(get $t)" ok
done
check "errors hide their text" "$(get throw)" "Internal error"
check "an event that never settles ends" "$(get never)" "Internal error"
check "memory hog is stopped" "$(get hog)" "Internal error"
check "slow SQL is stopped" "$(get slowSql)" "Internal error"
stuck=$(cell_pid); kill -STOP "$stuck"
check "a stuck process is killed" "$(get ping)" "The app was stopped and will restart"
check "and replaced" "$(get ping)" '"pong"'
check "and gone" "$(kill -0 "$stuck" 2>&1 | grep -c 'No such process')" 1
head -c 300000 /dev/urandom >"$work/bytes"
curl -s -D "$work/head" -H 'x-sent: yes' --data-binary @"$work/bytes" "localhost:$port/echo" -o "$work/back"
check "300 KB of bytes round trip" "$(cmp "$work/bytes" "$work/back" && echo same)" same
check "status and headers" "$(tr -d '\r' <"$work/head" | grep -icE '^(HTTP/1.1 202|x-got: yes|content-length: 300000)')" 3
get poison >/dev/null; sleep 2.5
check "an alarm that never returns is stopped" "$(get poisoned)" 0

cell=$(cell_pid); jail="/proc/$cell"
check "jail: no network" "$(awk 'NR>2 && $1!="lo:"' "$jail/net/dev" | wc -l)" 0
check "jail: no home, no /etc" "$(ls "$jail/root" | tr '\n' ' ')" "app blade data dev lib lib64 proc tmp usr "
check "jail: no capabilities" "$(awk '/CapEff/{print $2}' "$jail/status")" 0000000000000000

check "jail: no terminal" "$(ps -o tty= -p "$cell" | tr -d ' ')" "?"
kill -9 "$front"; sleep 1
check "the cell process ends with the front one" "$(kill -0 "$cell" 2>&1 | grep -c 'No such process')" 1

[[ $failed == 0 ]] && echo "all passed" || { echo "--- log"; tail -40 "$work/log"; }
exit $failed
