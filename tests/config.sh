#!/usr/bin/env bash
# Which config files blade reads, and what it says about one it cannot use. The rules themselves are
# in pkg/config/config_tests.blood. Usage: config.sh PORT
set -uo pipefail
cd "$(dirname "$0")/.."
port=$1
app=$(mktemp -d)
trap 'rm -rf "$app"' EXIT
failed=0

check() { # name want: what the app answers, or why it does not start
    local got
    rm -rf "$app/data"
    ./bin/blade serve "$app" --port "$port" --data "$app/data" --cells 1 2>"$app/log" &
    for _ in $(seq 200); do
        got=$(curl -s -m 20 "localhost:$port/") && break
        got=$(grep -a '^blade: ' "$app/log") && break
        sleep 0.05
    done
    kill -9 $! 2>/dev/null
    wait $! 2>/dev/null
    if [[ $got == "$2" ]]; then echo "ok    config: $1"; else echo "FAIL  config: $1"; echo "      got:  $got"; echo "      want: $2"; failed=1; fi
}

echo 'export default { fetch: async (_, env) => new Response(env.WORD) };' >"$app/worker.js"
echo '{ "main": "worker.js", /* no more */ "vars": { "WORD": "hi // there", }, }' >"$app/wrangler.jsonc"
check "comments and last commas" "hi // there"
echo '{ "vars": { "WORD": "json" } }' >"$app/wrangler.json"
check "wrangler.json comes first" "json"
echo '{ "assets": {} }' >"$app/wrangler.json"
check "an unknown key" 'blade: wrangler.json: "assets" is not supported'
echo '{ "services": [{ "binding": "S", "service": "missing" }] }' >"$app/wrangler.json"
check "a missing service worker" 'blade: wrangler.json binds service "missing"; pass --service DIR for it'

cat >"$app/wrangler.json" <<'EOF'
{ "kv_namespaces": [{ "binding": "KV" }], "d1_databases": [{ "binding": "DB", "database_name": "app" }], "r2_buckets": [{ "binding": "R2" }] }
EOF
cat >"$app/worker.js" <<'EOF'
export default {
  async fetch(_, { KV, DB, R2 }) {
    await KV.put("k", "kv");
    await R2.put("k", "r2");
    return Response.json([await KV.get("k"), await DB.prepare("SELECT 'd1' AS x").first("x"), await (await R2.get("k")).text()]);
  },
};
EOF
check "bindings without ids" '["kv","d1","r2"]'

echo 'import fs from "node:fs"; export default {};' >"$app/worker.js"
check "node modules" "blade: worker.js imports node:fs: node modules are not supported"
echo 'import { z } from "zod"; export default {};' >"$app/worker.js"
check "a package without esbuild" "blade: worker.js imports zod: for packages, install esbuild in the app (npm i -D esbuild)"
exit $failed
