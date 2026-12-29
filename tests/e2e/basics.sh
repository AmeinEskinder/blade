# Options, storage, memory, hibernation and alarms of one object.
echo "# config"
tests/config.sh "$port" || failed=1

echo "# counter"
fresh examples/counter
check "worker answers" "$(get "")" "hello from blade"
get increment >/dev/null; get increment >/dev/null
check "counts" "$(get increment)" '{"stored":3,"inMemory":3,"alarms":0}'
check "objects are separate" "$(get increment/other)" '{"stored":1,"inMemory":1,"alarms":0}'
get alarm >/dev/null; sleep 1.6
check "alarm fires" "$(get stats)" '{"stored":3,"inMemory":3,"alarms":1}'

crash; start examples/counter
check "kill -9: storage stays, memory goes" "$(get stats)" '{"stored":3,"inMemory":0,"alarms":1}'

get increment >/dev/null; sleep 12
check "object hibernated" "$(grep -c 'hibernated Counter/' "$work/log" | awk '{print ($1 > 0)}')" 1
crash; start examples/counter --cells 3
check "hibernation outlives every process, and a new number of cells" "$(get stats)" '{"stored":4,"inMemory":1,"alarms":1}'
get increment >/dev/null
crash; start examples/counter
check "a used snapshot never comes back" "$(get stats)" '{"stored":5,"inMemory":0,"alarms":1}'

check "infinite loop is stopped" "$(get loop)" "Internal error"
check "regex bomb ends" "$(get regex | grep -cE 'Internal error|was stopped|false')" 1
check "an unfinished turn leaves nothing" "$(get half; get stats)" $'Internal error\n{"stored":5,"inMemory":0,"alarms":1}'

# Not even a process that hangs outlives blade, or it would keep the data.
slow=$(processes cell | head -1); kill -STOP "$slow"; kill -9 "$front"; wait "$front" 2>/dev/null
for _ in $(seq 40); do kill -0 "$slow" 2>/dev/null || break; sleep 0.05; done
check "a cell that hangs ends with blade" "$(kill -0 "$slow" 2>&1 | grep -c 'No such process')" 1
start examples/counter --cells 2
check "and leaves the data to the next one" "$(get stats)" '{"stored":5,"inMemory":0,"alarms":1}'
check "one blade per data directory" "$(timeout 20 ./bin/blade serve examples/counter --port 0 --data "$work/data" 2>&1 | sort -u)" "blade: Another blade uses this data directory"

get alarm >/dev/null; crash; sleep 1.2; start examples/counter --cells 2; sleep 0.5
check "alarm set before a crash fires after it" "$(get stats)" '{"stored":5,"inMemory":0,"alarms":2}'

echo "# flush"
tests/flush.sh $((port + 3)) || failed=1

. tests/e2e/migrations.inc
