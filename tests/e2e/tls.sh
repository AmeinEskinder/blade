# Outbound mTLS and the environment-scoped bindings.
echo "# client TLS and bindings"
. tests/tcp/cert.sh
sed 's/serverAuth/clientAuth/' "$work/ext.cnf" >"$work/client.cnf"
openssl req -newkey ec -pkeyopt ec_paramgen_curve:secp384r1 -nodes \
    -keyout "$work/client.key" -out "$work/client.csr" -subj "/CN=blade-client" 2>/dev/null
openssl x509 -req -in "$work/client.csr" -CA "$work/ca.pem" -CAkey "$work/ca.key" -CAcreateserial \
    -out "$work/client.pem" -days 2 -extfile "$work/client.cnf" 2>/dev/null
cat "$work/ca.pem" >>"$work/client.pem"
app=tests/bindings/app
service=tests/bindings/inbox
refuse_client() {
    local why=$1 cert=$2 key=$3
    if timeout 8 ./bin/blade serve "$app" --service "$service" --port 0 --data "$work/data" --mtls-cert "client=$cert,$key" >"$work/error" 2>&1 ||
        ! grep -q -- '--mtls-cert' "$work/error"; then
        echo "FAIL  mTLS accepted $why"; cat "$work/error"; failed=1
    else echo "ok    mTLS refused $why"; fi
}
ln -s "$work/client.key" "$work/symlink"
refuse_client symlink "$work/client.pem" "$work/symlink"
ln "$work/client.pem" "$work/alias"
refuse_client hardlink "$work/client.pem" "$work/client.key"
rm "$work/alias"
refuse_client mismatch "$work/client.pem" "$work/srv.key"
refuse_client server-EKU "$work/srv.pem" "$work/srv.key"
cp "$work/client.key" "$work/data/key"
refuse_client data-directory "$work/client.pem" "$work/data/key"
truncate -s 65537 "$work/oversize"
refuse_client oversize "$work/oversize" "$work/client.key"

peer=$((port + 1))
node tests/bindings/server.mjs "$work" "$peer" &
server=$!
for _ in $(seq 100); do [[ -e "$work/ready" ]] && break; sleep 0.05; done
SSL_CERT_FILE="$work/ca.pem" fresh "$app" --service "$service" --cells 3 --allow-fetch 127.0.0.1 \
    --mtls-cert "client=$work/client.pem,$work/client.key"
check "client authentication" "$(get "CERT?port=$peer")" "TLSv1.3:blade-client"
check "incompatible client signature scheme" "$(get "CERT?port=$((peer + 2))")" "TLSv1.3:none"
for route in plain denied MISSING; do
    result=$(get "$route?port=$peer")
    check "mTLS blocked $route" "${result%% *}" error
done
for role in cell front egress; do
    for pid in $(processes "$role"); do
        if grep -aFq "$work/client.key" "/proc/$pid/cmdline" || [[ -e /proc/$pid/root$work/client.key ]]; then
            echo "FAIL  client key visible in $role"; failed=1
        fi
    done
done
check "local email" "$(get local)" "in@example.org:body"
check "service reply" "$(get reply)" "out@example.org:answer"
for route in background background-error; do
    expected=sent
    if [[ $route == background-error ]]; then expected="error handler failed"; fi
    check "email handler $route" "$(get "$route")" "$expected"
    for _ in $(seq 100); do
        received=$(get received)
        [[ $received == "out@example.org:$route" ]] && break
        sleep 0.05
    done
    check "waitUntil reply after $route" "$received" "out@example.org:$route"
done
check "forward headers" "$(get forward)" "yes"
check "oversized forward leaves email unclaimed" "$(get oversize)" "error Email rejected: Email exceeds 8 MiB"
check "email rejection" "$(get reject)" "error Email rejected: blocked"
for route in sender recipient; do check "email policy $route" "$(get "$route")" "error Email address is not allowed"; done
check "email headers" "$(get missing)" "error Missing email headers or header separator"
check "rate first" "$(get RL)" '{"success":true}'
check "legacy shares namespace" "$(get OLD)" '{"success":true}'
check "rate blocked across cells" "$(get RL)" '{"success":false}'
check "independent key" "$(get 'RL?other')" '{"success":true}'
version=$(get version)
check "metadata" "$(jq -r '[(.id|length),.tag,(.timestamp|endswith("Z"))]|@csv' <<<"$version")" '64,"sender",true'
check "same version across cells" "$(get version)" "$version"
check "analytics validation" "$(get metrics)" 'undefined:7'
sleep 10.1
check "rate window expires" "$(get RL)" '{"success":true}'
stop
python3 - "$work/data" <<'PY' || failed=1
import sqlite3, sys, time
from pathlib import Path
with sqlite3.connect(next(Path(sys.argv[1]).glob('part-*/$Analytics/*.sqlite'))) as db:
    assert db.execute('select idx, doubles, blobs from points').fetchall() == [('ok', '[2.5]', '["aGk=","AQI=","AAEC/w=="]')]
print("ok    analytics persisted immutable bytes")
# Leave one expired admission and 65,535 active ones, with the limited key first in line.
with sqlite3.connect(next(Path(sys.argv[1]).glob('part-*/$RateLimit/*.sqlite'))) as db:
    now = time.time_ns() // 1_000_000
    db.execute('delete from admissions')
    db.execute('insert into admissions(key, at_ms, delta) values (?, ?, 1)', ('expired', now - 60_000))
    db.execute('insert into admissions(key, at_ms, delta) values (?, ?, 2)', ('one', now))
    db.executemany('insert into admissions(key, at_ms, delta) values (?, ?, 1)', ((str(i), now) for i in range(65534)))
PY
start "$app" --service "$service" --email-endpoint "http://127.0.0.1:$((peer + 1))/mail/ai/run/"
check "expired admission frees the last slot" "$(get 'RL?last')" '{"success":true}'
check "full rate namespace refuses unrelated key" "$(get 'RL?new')" '{"success":false}'
check "unrelated key cannot evict active limit" "$(get RL)" '{"success":false}'
check "webhook send" "$(get webhook)" sent
check "webhook path and body" "$(cat "$work/received")" "/mail/ai/run/:out@example.org:in@example.org:body"
check "stable version after restart" "$(get version)" "$version"
