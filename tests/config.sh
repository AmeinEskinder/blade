#!/usr/bin/env bash
# Checks that blade reads wrangler.json/wrangler.jsonc strictly: both files may hold comments
# and trailing commas, wrangler.json wins when both exist, and every key the config names is
# supported, harmless or refused with the key named. Called from e2e.sh; runs alone too.
set -uo pipefail
cd "$(dirname "$0")/.."
# Ports are shared with other test runs on this machine, so every server takes a free one
# rather than a fixed base.
work=$(mktemp -d)
failed=0
srv=""
p=0

stop() {
    if [[ -n $srv ]]; then kill -9 "$srv" 2>/dev/null; wait "$srv" 2>/dev/null; srv=""; fi
}
trap 'stop; rm -rf "$work"' EXIT

mkapp() { # name: an empty app directory with a worker that answers "up" on /up
    app=$work/apps/$1
    mkdir -p "$app"
    cat >"$app/worker.js" <<'EOF'
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/up") return new Response("up");
    return new Response("no");
  },
};
EOF
}

serve() { # app [args...]: starts blade; started=1 with the server running, else 0 with its log
    p=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
    rm -rf "$work/data"
    ./bin/blade serve "$1" --port "$p" --data "$work/data" "${@:2}" >"$work/log" 2>&1 &
    srv=$!
    started=0
    for _ in $(seq 200); do
        if curl -s -o /dev/null "localhost:$p/up"; then started=1; return; fi
        kill -0 "$srv" 2>/dev/null || break
        sleep 0.05
    done
    if kill -0 "$srv" 2>/dev/null; then echo "blade neither answered nor exited"; stop; return; fi
    wait "$srv"; code=$?
    srv=""
}

check_fail() { # name message...: blade must have exited with the exact line on stderr
    local name=$1 want="blade: $2"
    if [[ $started != 0 ]]; then echo "FAIL  $name"; echo "      blade started, want: $want"; failed=1; return; fi
    if [[ $code == 0 ]]; then echo "FAIL  $name"; echo "      exit 0, want failure: $want"; failed=1; return; fi
    if grep -qF "$want" "$work/log"; then echo "ok    $name"; else
        echo "FAIL  $name"; echo "      want: $want"; echo "      log:"; tail -5 "$work/log" | sed 's/^/      /'; failed=1
    fi
}

check_answer() { # name path want: the running app must answer want on path
    local name=$1 path=$2 want=$3 got
    if [[ $started == 0 ]]; then echo "FAIL  $name"; echo "      blade did not start"; tail -5 "$work/log" | sed 's/^/      /'; failed=1; return; fi
    got=$(curl -s -m 20 "localhost:$p/$path")
    if [[ $got == "$want" ]]; then echo "ok    $name"; else
        echo "FAIL  $name"; echo "      got:  $got"; echo "      want: $want"; failed=1
    fi
    stop
}

echo "# jsonc and precedence"
mkapp jsonc
cat >"$app/wrangler.jsonc" <<'EOF'
{
  // the entry point
  "main": "worker.js", /* trailing comma below */
  "vars": { "GREETING": "hi", },
}
EOF
cat >"$app/worker.js" <<'EOF'
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/up") return new Response("up");
    return new Response(env.GREETING ?? "no");
  },
};
EOF
serve "$app"
check_answer "comments and trailing commas" "" "hi"

mkapp both
echo '{"main": "worker.js"}' >"$app/wrangler.json"
echo '{"services": []}' >"$app/wrangler.jsonc"
serve "$app"
check_answer "wrangler.json wins over wrangler.jsonc" up "up"

mkapp bothbad
echo '{"main": "worker.js", "services": []}' >"$app/wrangler.json"
echo '{"main": "worker.js"}' >"$app/wrangler.jsonc"
serve "$app"
check_fail "the json file is the one read" 'wrangler.json: "services" is not supported'

mkapp badjsonc
printf '{"main": "worker.js" /* oops' >"$app/wrangler.jsonc"
serve "$app"
check_fail "an unclosed comment stops the start" "wrangler.json: a comment never ends"

echo "# refused keys"
mkapp unknown
echo '{"main": "worker.js", "services": []}' >"$app/wrangler.json"
serve "$app"
check_fail "unknown top-level key" 'wrangler.json: "services" is not supported'

mkapp scriptname
cat >"$app/wrangler.json" <<'EOF'
{"main": "worker.js", "durable_objects": {"bindings": [{"name": "D", "class_name": "D", "script_name": "other"}]}}
EOF
serve "$app"
check_fail "script_name is another worker" 'wrangler.json: "durable_objects.bindings[0].script_name" is not supported'

mkapp concurrency
cat >"$app/wrangler.json" <<'EOF'
{"main": "worker.js", "queues": {"consumers": [{"queue": "q", "max_concurrency": 1}]}}
EOF
serve "$app"
check_fail "max_concurrency changes delivery" 'wrangler.json: "queues.consumers[0].max_concurrency" is not supported'

mkapp events
echo '{"main": "worker.js", "triggers": {"events": []}}' >"$app/wrangler.json"
serve "$app"
check_fail "trigger events" 'wrangler.json: "triggers.events" is not supported'

mkapp codestrat
echo '{"main": "worker.js", "durable_objects": {"bindings": [], "code_update_strategy": "automatic"}}' >"$app/wrangler.json"
serve "$app"
check_fail "sections hold only what blade reads" 'wrangler.json: "durable_objects.code_update_strategy" is not supported'

mkapp baddate
echo '{"main": "worker.js", "compatibility_date": "2026-13-40"}' >"$app/wrangler.json"
serve "$app"
check_fail "impossible date" 'wrangler.json: "compatibility_date" "2026-13-40" is not a real date (YYYY-MM-DD)'

mkapp badflag
echo '{"main": "worker.js", "compatibility_flags": ["nodejs_compat", "fancy_future"]}' >"$app/wrangler.json"
serve "$app"
check_fail "unknown flag by name" 'wrangler.json: compatibility flag "fancy_future" is not supported'

mkapp limits
echo '{"main": "worker.js", "limits": {"cpu_ms": 100}}' >"$app/wrangler.json"
serve "$app"
check_fail "limits" 'wrangler.json: "limits" is not supported'

mkapp envkey
echo '{"main": "worker.js", "env": {"prod": {}}}' >"$app/wrangler.json"
serve "$app"
check_fail "environments" 'wrangler.json: "env" is not supported'

mkapp renamed
echo '{"main": "worker.js", "migrations": [{"tag": "v1", "renamed_classes": [{"from": "A", "to": "B"}]}]}' >"$app/wrangler.json"
serve "$app"
check_fail "renamed classes lose data" 'wrangler.json: "migrations[0].renamed_classes" is not supported'

mkapp nodemod
echo '{"main": "worker.js", "compatibility_flags": ["nodejs_compat"]}' >"$app/wrangler.json"
echo 'import fs from "node:fs"; export default { async fetch() { return new Response("up"); } };' >"$app/worker.js"
serve "$app"
check_fail "node modules name the module" "worker.js imports node:fs: node modules are not supported"

echo "# accepted configs"
mkapp keptflag
echo '{"main": "worker.js", "compatibility_flags": ["nodejs_compat"]}' >"$app/wrangler.json"
serve "$app"
check_answer "nodejs_compat is accepted" up "up"

mkapp harmless
cat >"$app/wrangler.json" <<'EOF'
{
  "$schema": "./node_modules/wrangler/config-schema.json",
  "name": "harmless",
  "main": "worker.js",
  "compatibility_date": "2026-12-23",
  "account_id": "abc",
  "workers_dev": false,
  "preview_urls": true,
  "routes": ["example.com/*"],
  "upload_source_maps": true,
  "minify": true,
  "keep_names": true,
  "keep_vars": true,
  "logpush": false,
  "placement": {"mode": "smart"},
  "dev": {"ip": "127.0.0.1"},
  "no_bundle": false,
  "observability": {"enabled": false}
}
EOF
serve "$app"
check_answer "harmless keys have no effect" up "up"

mkapp kvname
echo '{"main": "worker.js", "kv_namespaces": [{"binding": "KV"}]}' >"$app/wrangler.json"
cat >"$app/worker.js" <<'EOF'
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/up") return new Response("up");
    await env.KV.put("k", "v");
    return new Response(await env.KV.get("k"));
  },
};
EOF
serve "$app"
check_answer "kv without id binds by binding" "" "v"

mkapp d1name
echo '{"main": "worker.js", "d1_databases": [{"binding": "DB", "database_name": "app"}]}' >"$app/wrangler.json"
cat >"$app/worker.js" <<'EOF'
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/up") return new Response("up");
    return new Response(String(await env.DB.prepare("SELECT 1 + 1 AS two").first("two")));
  },
};
EOF
serve "$app"
check_answer "d1 without database_id binds by name" "" "2"

mkapp r2name
echo '{"main": "worker.js", "r2_buckets": [{"binding": "R"}]}' >"$app/wrangler.json"
cat >"$app/worker.js" <<'EOF'
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/up") return new Response("up");
    await env.R.put("k", "v");
    return new Response((await env.R.get("k")).body);
  },
};
EOF
serve "$app"
check_answer "r2 without bucket_name binds by binding" "" "v"

[[ $failed == 0 ]] && echo "all passed"
exit $failed
