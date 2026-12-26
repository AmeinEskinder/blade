# What programs can use: every app in tests/apps, services, npm packages.
for app in tests/apps/*/; do
    app=${app%/}
    name=$(basename "$app")
    echo "# $name"
    fresh "$app"
    check_app "$name" ""
    check_app "$name again" ""
    if grep -q after-restart "$app/worker.js"; then
        if [[ $name == storage ]]; then first=$(get bookmark); fi
        crash; start "$app"
        check_app "$name after a crash" after-restart
        if [[ $name == storage ]]; then
            second=$(get bookmark)
            if [[ "$first" =~ ^00000001-[0-9a-f]{16}$ && "$second" == "$first" ]]; then
                echo "ok    D1 bookmark survives a crash"
            else
                echo "FAIL  D1 bookmark survives a crash: '$first' then '$second'"
                failed=1
            fi
            get dump >"$work/dump.sqlite"
            python3 tests/sql/dump.py "$work/dump.sqlite" || failed=1
        fi
    fi
done

echo "# D1 over its storage limit"
fresh tests/apps/storage
check "fill D1" "$(get fill)" filled
crash; start tests/apps/storage --max-object-bytes 65536
check_app "full D1" shrink

echo "# RPC disposal and hibernation"
fresh tests/apps/rpc
before=$(grep -c 'hibernated Receiver/' "$work/log")
check "a live session keeps the VM past its idle time" "$(get hold)" 8
check "the VM stayed awake" "$(grep -c 'hibernated Receiver/' "$work/log")" "$before"
sleep 12
check "using released the last session and the VM hibernated" "$(grep -c 'hibernated Receiver/' "$work/log")" "$((before + 1))"

echo "# services"
fresh tests/services/main --service tests/services/auth --cells 1
check_app services ""
check_app "services again" ""
crash; start tests/services/main --service tests/services/auth
check "the service object's storage survives a crash" "$(get stored)" '["auth","records",2,{}]'
check_app "services across shards" ""
get keep >/dev/null; stop; start tests/services/main --service tests/services/auth
check "a stub in memory works after hibernation" "$(get kept)" '[true,"passed"]'

echo "# npm"
if [[ -d tests/npm/node_modules ]]; then
    fresh tests/npm
    check_app npm ""
    fresh tests/npm/wasm --cells 1
    for name in resvg yoga sql photon; do check_app "npm wasm" "$name"; done
else
    echo "skipped: npm --prefix tests/npm ci --ignore-scripts"
    [[ -z ${CI:-} ]] || failed=1
fi

echo "# context: async storage, hibernation and isolation"
fresh tests/apps/context
check_app "context" ""
check_app "context again" ""
echo_port=$((port + 2))
python3 tests/fetch/server.py "$echo_port" &
echo_server=$!
for _ in $(seq 100); do curl -s -o /dev/null "127.0.0.1:$echo_port/up" 2>/dev/null || curl -s -o /dev/null "127.0.0.1:$echo_port/" && break; sleep 0.05; done
fresh tests/apps/context --allow-fetch 127.0.0.1
check "context fetch" "$(get "fetch-echo?port=$echo_port" | jq -r .back | cut -d'|' -f1 | head -1)" fetch
python3 -c "
import sys; sys.path.insert(0, 'tests')
from websocket import Socket
s = Socket($port, '/ws-ctx')
assert s.status == 101, s.status
s.send(b'hi')
got = s.receive()
assert got == (1, b'seen:empty'), got
print('a socket event starts empty')
" || failed=1
seq 1 200 | xargs -P 200 -I{} sh -c 'curl -s -m 80 "localhost:'$port'/iso?tag={}"' >"$work/iso"
check "200 concurrent requests" "$(grep -o 'ok.:true' "$work/iso" | wc -l | tr -d ' ')" 200
check "200 distinct stores" "$(grep -o 'tag.:[0-9]*' "$work/iso" | sort -u | wc -l | tr -d ' ')" 200
check "no leaks" "$(grep -o bad "$work/iso" | wc -l | tr -d ' ')" 0
kill "$echo_server"; wait "$echo_server" 2>/dev/null
fresh tests/apps/context
check_app "context keeps" keep
stop; start tests/apps/context
check_app "context kept" kept

echo "# values of the language, after memory was saved and loaded"
fresh tests/apps/kept
check_app "values keep" keep
stop; start tests/apps/kept
check_app "values kept" kept

echo "# wasm, after memory was saved and loaded"
fresh tests/apps/wasm
check_app "wasm keeps" ""
stop; start tests/apps/wasm
check_app "wasm kept" after-hibernate
for i in 0 1 2 3 4 5 6; do check_app wasm "hostile/$i"; done
for loop in spin spin-js spin-table; do
    check "wasm: an endless loop of calls ends: $loop" "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "localhost:$port/$loop")" 500
done
check "wasm: the cells never got stuck" "$(grep -c 'is stuck' "$work/log")" 0
