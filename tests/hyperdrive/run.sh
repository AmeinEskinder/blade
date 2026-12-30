#!/usr/bin/env bash
# Also sourced by tests/e2e/network.sh, which already has the shared harness.
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
    set -uo pipefail
    cd "$(dirname "$0")/../.."
    port=${PORT:-8600}
    . tests/e2e/lib.sh
fi

echo "# Hyperdrive"
crash
if [[ -n $server ]]; then kill "$server" 2>/dev/null; fi
. tests/tcp/cert.sh
dbport=$((port + 2))
python3 tests/hyperdrive/server.py "$dbport" "$work/srv.pem" "$work/srv.key" >"$work/db-log" 2>&1 &
server=$!
cp -r tests/hyperdrive/app "$work/app"
printf 'BLADE_HYPERDRIVE_hd-1=postgres://plain:origin%%3Ap%%40ss@127.0.0.1:%s/sample\n' "$dbport" >"$work/app/.dev.vars"
printf 'BLADE_HYPERDRIVE_hd-3=postgres://legacy:origin%%3Ap%%40ss@127.0.0.1:%s/sample\n' "$dbport" >"$work/secrets"
hyperdrive_start() {
    CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_MYSQL="mysql://tunnel:origin%3Ap%40ss@127.0.0.1:$((dbport + 1))/sample" \
        SSL_CERT_FILE="$work/ca.pem" "$1" "$work/app" --cells 1 --service tests/hyperdrive/unbound --secrets "$work/secrets" \
        --hyperdrive "hd-2=postgresql://secure:origin%3Ap%40ss@localhost:$dbport/sample?sslmode=require"
}
hyperdrive_start fresh
info=$(get info)
check "synthetic Hyperdrive address and password" "$(jq -c '.[0:7]' <<<"$info")" '[true,5432,"sample",true,true,null,null]'
check "fresh token on each invocation" "$(jq -rn --argjson a "$info" --argjson b "$(get info)" '$a[7] != $b[7] and ($a[7] | length) >= 32')" true
for role in cell front egress; do
    check "database password absent from $role environment and arguments" "$(grep -achE 'origin%3A|origin:p@ss' /proc/"$(processes "$role")"/{environ,cmdline} | paste -sd,)" 0,0
done
jail="/proc/$(processes cell)/root/app"
check "local URL covered in the cell" "$(grep -ac localConnectionString "$jail/wrangler.json")" 0
check "dotenv covered in the cell" "$([[ "$jail/.dev.vars" -ef /dev/null ]] && echo covered)" covered
check "an ungranted Worker cannot dial the address" "$(get forge)" undefined
check "binding socket" "$(get direct)" 1I
check "node:net reuses the clean backend" "$(get net)" 1I
check "open transaction" "$(get dirty)" T
check "open transaction was dropped" "$(get direct)" 2I
check "failed transaction" "$(get failed)" E
check "failed transaction was dropped" "$(get net)" 3I
check "SCRAM over verified TLS" "$(get tls)" 4I
check "TLS session reused" "$(get tlsnet)" 4I
check "MD5" "$(get md5)" 5I
check "localConnectionString fallback" "$(get local)" 3306/local
check "MySQL tunnel with the Wrangler override" "$(get mysql)" pong
check "only five backend connections" "$(grep -c '^open ' "$work/db-log")" 5
check "both clean sessions reset before reuse" "$(grep -c '^1 DISCARD ALL' "$work/db-log")" 2
saved=$(get remember)
check "object retains a synthetic URL" "$(grep -cE '^postgres://hyperdrive:.*@.*\.hyperdrive\.local:5432/sample$' <<<"$saved")" 1
stop
check "no origin credential in the data directory" "$(grep -ralE 'origin%3A|origin:p@ss|plain:unused' "$work/data")" ""
hyperdrive_start start
check "snapshot restored" "$(get remember)" "$saved"
stop
kill "$server"
if grep -q Traceback "$work/db-log"; then cat "$work/db-log"; failed=1; fi

# The keeper plans migrations outside the cell, where the original config is still visible.
mkdir "$work/selected"
echo 'export default { fetch: (_, env) => new Response(env.DB.database) };' >"$work/selected/worker.js"
echo '{"migrations":[{"tag":"base"}],"env":{"prod":{"migrations":[{"tag":"prod"}],
    "hyperdrive":[{"binding":"DB","id":"selected","localConnectionString":"postgres://app@localhost/books"}]}}}' >"$work/selected/wrangler.json"
fresh "$work/selected" --env prod --cells 1
check "selected Hyperdrive database" "$(get database)" books
check "migrations use the same environment as Hyperdrive" "$(jq -c .tags "$work/data/migrations.json")" '["prod"]'
stop

python3 tests/fleet/s3.py "$((port + 4))" &
server=$!
base="http://127.0.0.1:$((port + 4))"
for _ in $(seq 100); do curl -fs "$base/_control" >/dev/null && break; sleep 0.05; done
AWS_ACCESS_KEY_ID=key AWS_SECRET_ACCESS_KEY=secret ./bin/blade deploy "$work/app" --service tests/hyperdrive/unbound \
    --bucket s3://test --endpoint "$base" >>"$work/log" 2>&1 || failed=1
sha=$(curl -fs "$base/test/app.json" | jq -r .sha256)
curl -fs "$base/test/apps/$sha.bundle" >"$work/upload"
check "deployed binding keeps its ID" "$(grep -ac '"id":"hd-1"' "$work/upload")" 1
check "deploy omits local credentials" "$(grep -acE 'localConnectionString|plain:unused|origin%3A' "$work/upload")" 0
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then exit "$failed"; fi
