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

echo "# A cache over its storage limit"
fresh tests/apps/storage --max-object-bytes 1048576
check_app "full cache" cache-full

echo "# facet hibernation, crash recovery and deletion"
fresh tests/apps/facets
check_app "facet seed" keep
stop; start tests/apps/facets
check_app "facet wake" kept
crash
# Rewrite the page directory in the format used by the previous release.
python3 - "$work/data" <<'PYTHON' || failed=1
import pathlib, sqlite3, sys
path, = pathlib.Path(sys.argv[1]).glob("part-*/Parent/*.sqlite")
with sqlite3.connect(path) as db:
    db.execute("CREATE TABLE _blade_facets(path TEXT PRIMARY KEY, image BLOB NOT NULL) WITHOUT ROWID")
    facets = db.execute("SELECT facet, page_count FROM _blade_facet_meta").fetchall()
    assert facets
    for facet, count in facets:
        pages = db.execute("SELECT bytes FROM _blade_facet_pages WHERE facet=? ORDER BY page_no", (facet,))
        image = b"".join(row[0] for row in pages)
        assert len(image) == 4096 * count and image.startswith(b"SQLite format 3")
        db.execute("INSERT INTO _blade_facets VALUES(?, ?)", (facet, image))
    db.execute("DROP TABLE _blade_facet_pages")
    db.execute("DROP TABLE _blade_facet_meta")
PYTHON
start tests/apps/facets
check_app "facet recovery" recover

echo "# RPC disposal and hibernation"
fresh tests/apps/rpc
before=$(grep -c 'hibernated Receiver/' "$work/log")
check "a live session keeps the VM past its idle time" "$(get hold)" 8
check "the VM stayed awake" "$(grep -c 'hibernated Receiver/' "$work/log")" "$before"
sleep 12
check "using released the last session and the VM hibernated" "$(grep -c 'hibernated Receiver/' "$work/log")" "$((before + 1))"

echo "# caches and R2 across cells"
fresh tests/apps/storage --cells 4
check "populate the shared caches" "$(get cache-write)" ok
for _ in 1 2 3 4; do get cache-read; echo; done >"$work/hits"
check "a hit in each of four VMs" "$(jq -s '[.[] | select(.result == "ok") | .cell] | unique | length' "$work/hits")" 4
check_app "cache" cache-delete
stop
python3 - "$work/data" <<'PY' || failed=1
import base64, pathlib, sqlite3, sys
key = b"customer-key-0123456789abcdefxyz"
files = list(pathlib.Path(sys.argv[1]).glob("part-*/$R2/*.sqlite*"))
assert files
for path in files:
    data = path.read_bytes()
    for secret in (key, key.hex().encode(), base64.b64encode(key), b"the encrypted cross-cell value"):
        assert secret not in data, path
print("R2 keeps neither the customer key nor the plaintext")
with sqlite3.connect(next(path for path in files if path.suffix == ".sqlite")) as db:
    blob, at, chunk = db.execute("SELECT blob, at, bytes FROM chunks WHERE blob = (SELECT json_extract(blobs, '$[0].id') FROM objects WHERE key = 'cross-cell')").fetchone()
    changed = chunk[:-1] + bytes([chunk[-1] ^ 1])
    db.execute("UPDATE chunks SET bytes = ? WHERE blob = ? AND at = ?", (changed, blob, at))
PY
start tests/apps/storage --cells 4
check_app "after restart" cache-restart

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
    echo "skipped: nub -C tests/npm ci --ignore-scripts"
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

echo "# Point-in-time recovery"
fresh tests/apps/pitr
a=$(get write/1)
at=$(date +%s%3N)
sleep .025
b=$(get write/2)
check "bookmarks sort by commit" "$([[ -n $a && $a < $b ]] && echo yes)" yes
check "the latest commit at an earlier time" "$(get at/$at)" "$a"
check "a restore returns the current point" "$(get schedule/$a)" "$b"
check "the current session still has its writes" "$(get read)" '["2","2","2",4102444800002,2]'
check "abort" "$(get reset)" aborted
check "SQL, KV, facet and alarm restore without VM memory" "$(get read)" '["1","1","1",4102444800001,0]'
check "undo followed by abort in the same turn" "$(get reset/$b)" aborted
check "undo restored everything" "$(get read)" '["2","2","2",4102444800002,0]'
get schedule/$a >/dev/null
crash; start tests/apps/pitr
check "a pending restore survives a crash" "$(get read)" '["1","1","1",4102444800001,0]'
get schedule/$b >/dev/null
get "schedule/$(get mark)" >/dev/null
stop; start tests/apps/pitr
check "the current bookmark cancels the restore" "$(get read)" '["1","1","1",4102444800001,0]'
get schedule/$b >/dev/null
sleep 12
check "hibernation starts a fresh session at the selected point" "$(get read)" '["2","2","2",4102444800002,0]'
