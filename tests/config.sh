#!/usr/bin/env bash
# Which config files blade reads, and what it says about one it cannot use. The rules themselves are
# in pkg/config/config_tests.blood. Usage: config.sh PORT
set -uo pipefail
cd "$(dirname "$0")/.."
port=$1
app=$(mktemp -d)
trap 'rm -rf "$app"' EXIT
failed=0

check() { # name want [option...]: what the app answers, or why it does not start
    local got name=$1 want=$2
    shift 2
    rm -rf "$app/data"
    : >"$app/log" # the background process empties it later than the first look at it
    ./bin/blade serve "$app" --port "$port" --data "$app/data" --cells 1 "$@" 2>"$app/log" &
    for _ in $(seq 200); do
        got=$(curl -s -m 20 "localhost:$port/") && break
        got=$(grep -a '^blade: ' "$app/log") && break
        sleep 0.05
    done
    kill -9 $! 2>/dev/null
    wait $! 2>/dev/null
    if [[ $got == "$want" ]]; then echo "ok    config: $name"; else echo "FAIL  config: $name"; echo "      got:  $got"; echo "      want: $want"; failed=1; fi
}

echo 'export default { fetch: async (_, env) => new Response(env.WORD) };' >"$app/worker.js"
echo '{ "main": "worker.js", /* no more */ "vars": { "WORD": "hi // there", }, }' >"$app/wrangler.jsonc"
check "comments and last commas" "hi // there"
echo '{ "vars": { "WORD": "json" } }' >"$app/wrangler.json"
check "wrangler.json comes first" "json"
echo '{ "ai": {} }' >"$app/wrangler.json"
check "an unknown key" 'blade: wrangler.json: "ai" is not supported'
echo '{ "assets": {} }' >"$app/wrangler.json"
check "no asset directory" 'blade: wrangler.json: "assets.directory" must be a non-empty relative path inside the app'
echo '{ "assets": { "directory": "missing" } }' >"$app/wrangler.json"
check "missing asset directory" 'blade: assets.directory must name a directory in the app, without links or .blade'
ln -s . "$app/link"
echo '{ "assets": { "directory": "link/data" } }' >"$app/wrangler.json"
check "a link on the way to the assets" 'blade: assets.directory must name a directory in the app, without links or .blade'
echo '{ "assets": { "directory": "." } }' >"$app/wrangler.json"
echo 'ok' >"$app/index.html"
echo '/old / 301' >"$app/_redirects"
printf '/*\n  X-Test: ok\n' >"$app/_headers"
check "rules among the assets" ok
echo '/old javascript:alert(1)' >"$app/_redirects"
check "redirect scheme" 'blade: _redirects:1: expected a local path or HTTP(S) URL'
echo '/old /new 400' >"$app/_redirects"
check "redirect status" 'blade: _redirects:1: invalid redirect status 400'
printf '# a comment\n/broken\n' >"$app/_redirects"
check "missing destination" 'blade: _redirects:2: expected <from> <to> [status]'
rm "$app/_redirects"
printf '/ok\n  Bad Header: bad\n' >"$app/_headers"
check "bad header name" 'blade: _headers:2: invalid header name'
printf '/*\n  broken\n' >"$app/_headers"
check "bad header line" 'blade: _headers:2: expected Header: Value or ! Header'
truncate -s 262145 "$app/_headers"
check "oversized headers" 'blade: _headers: expected a regular file without links of at most 262144 bytes'
rm "$app/_headers" "$app/index.html"
ln -s worker.js "$app/.assetsignore"
check "linked ignore file" 'blade: .assetsignore: expected a regular file without links of at most 262144 bytes'
rm "$app/.assetsignore"
echo '{ "assets": { "directory": ".", "run_worker_first": true } }' >"$app/wrangler.json"
check "Worker first without main" 'blade: wrangler.json: "assets.run_worker_first" needs a main module'
echo '{ "services": [{ "binding": "S", "service": "missing" }] }' >"$app/wrangler.json"
check "a missing service" 'blade: wrangler.json binds the service "missing": give its directory with --service'

echo '{ "services": [{ "binding": "S", "service": "other", "props": [] }] }' >"$app/wrangler.json"
check "service props must be an object" 'blade: wrangler.json: "services[0].props" must be an object'
echo '{ "durable_objects": { "bindings": [{ "name": "ROOM", "class_name": "Room", "script_name": "" }] } }' >"$app/wrangler.json"
check "an empty script_name" 'blade: wrangler.json: "durable_objects.bindings[0].script_name" must be a non-empty string'

other=$app/other
mkdir "$other"
echo 'export class Room {} export default { fetch() {} };' >"$other/worker.js"
objects='"durable_objects": { "bindings": [{ "name": "ROOM", "class_name": "Room" }] }'
echo "{ \"name\": \"app\", $objects }" >"$app/wrangler.json"
service() { # name config want
    echo "$2" >"$other/wrangler.json"
    check "$1" "blade: $3" --service "$other"
}
service "a service without a name" '{}' '--service number 1 needs a "name" in its wrangler.json'
service "a service with the app's name" '{ "name": "app" }' 'two Workers have the name "app"'
service "a class in two Workers" "{ \"name\": \"other\", $objects }" 'two Workers have the Durable Object class "Room"'
service "a service blade cannot run" '{ "name": "other", "ai": {} }' '--service number 1: wrangler.json: "ai" is not supported'

echo '{ "durable_objects": { "bindings": [{ "name": "ROOM", "class_name": "Room", "script_name": "other" }] } }' >"$app/wrangler.json"
check "an object of a missing service" 'blade: wrangler.json binds the service "other": give its directory with --service'
echo '{ "name": "other", "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Room"] }] }' >"$other/wrangler.json"
echo 'export default { fetch: () => new Response("ok") };' >"$app/worker.js"
check "a class bound only by the caller" ok --service "$other"
echo 'export default {};' >"$other/worker.js"
service "a missing class in the service" '{ "name": "other" }' 'Error: The main module does not export a Durable Object class Room'
echo '{ "queues": { "consumers": [{ "queue": "jobs" }] } }' >"$app/wrangler.json"
service "two consumers of one queue" '{ "name": "other", "queues": { "consumers": [{ "queue": "jobs" }] } }' 'two consumers for the queue "jobs"'
echo 'export default { fetch: () => new Response("ok") };' >"$app/worker.js"
echo '{ "name": "app" }' >"$app/wrangler.json"
service "a service missing its own binding" '{ "name": "other", "services": [{ "binding": "X", "service": "missing" }] }' 'service "other": wrangler.json binds the service "missing": give its directory with --service'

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
check "a node module that is not there" "blade: worker.js imports node:fs, which is not supported"
echo 'import { inspect } from "util"; export default { fetch: () => Response.json([inspect([1])]) };' >"$app/worker.js"
check "node modules without the flag" 'blade: worker.js imports util, which needs "nodejs_compat" in compatibility_flags'
echo '{"main": "worker.js", "compatibility_flags": ["nodejs_als"]}' >"$app/wrangler.json"
check "nodejs_als is not for all of them" 'blade: worker.js imports util, which needs "nodejs_compat" in compatibility_flags'
echo '{"main": "worker.js", "compatibility_flags": ["nodejs_compat"]}' >"$app/wrangler.json"
check "and with it" '["[ 1 ]"]'
echo 'import { z } from "zod"; export default {};' >"$app/worker.js"
check "a package without esbuild" "blade: worker.js imports zod: for packages, install esbuild in the app (npm i -D esbuild)"
exit $failed
