echo "# secrets from a file and the operator listener"
app="$work/app"
mkdir -p "$app" "$work/tail"
cat >"$app/wrangler.json" <<'JSON'
{"name":"main","vars":{"TOKEN":"public"},"durable_objects":{"bindings":[{"name":"COUNT","class_name":"Keeper"}]},"migrations":[{"tag":"v1","new_sqlite_classes":["Keeper"]}],"tail_consumers":[{"service":"tail"}]}
JSON
cat >"$app/worker.js" <<'JS'
import { DurableObject } from "cloudflare:workers";
export class Keeper extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.n = 0; this.env = env; }
  async fetch(request) {
    if (new URL(request.url).pathname === "/count") return new Response(String(++this.n));
    return new Response(this.env.TOKEN);
  }
}
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/up") return new Response("up");
    if (path === "/bulk") {
      for (let i = 0; i < 150; i++) await env.COUNT.get(env.COUNT.idFromName("bulk" + i)).fetch("http://do/count");
      return new Response("bulk");
    }
    if (path === "/count") return env.COUNT.get(env.COUNT.idFromName("one")).fetch(request);
    return env.COUNT.get(env.COUNT.idFromName("one")).fetch(request);
  }
};
JS
echo '{"name":"tail"}' >"$work/tail/wrangler.json"
cat >"$work/tail/worker.js" <<'JS'
export default {
  tail([item], env) {
    const req = item.event.request;
    if (!req.url.endsWith("/trace")) return;
    const head = req.headers;
    if (head.authorization !== "REDACTED" || head.cookie !== "REDACTED") return;
    if (head["x-probe"] !== "file-value" || head["x-ordinary"] !== "visible") return;
    if (env.TOKEN !== undefined) return;
    console.log("workerd view kept, services get no secrets");
  }
};
JS
rm -rf "$work/data"
printf 'TOKEN=file-value\nEXTRA=1\n' >"$work/secrets"
admin="127.0.0.1:$((port+1))"
start "$app" --cells 1 --admin "$admin" --secrets "$work/secrets" --service "$work/tail" --allow-fetch example.org
check "secrets override vars" "$(get token)" file-value
check "a variable of the object" "$(get count)" 1
check "and again" "$(get count)" 2
before=$(grep -c 'hibernated Keeper/' "$work/log")
for _ in $(seq 600); do [ "$(grep -c 'hibernated Keeper/' "$work/log")" -gt "$before" ] && break; sleep 0.1; done
check "hibernation keeps the variable" "$(get count)" 3
curl -fsS -H 'Authorization: private' -H 'Cookie: private=1' -H 'X-Probe: file-value' -H 'X-Ordinary: visible' "localhost:$port/trace" >/dev/null || failed=1
for _ in $(seq 100); do grep -q 'workerd view kept, services get no secrets' "$work/log" && break; sleep 0.05; done
check "tails keep the workerd view and services get no secrets" "$(grep -c 'workerd view kept, services get no secrets' "$work/log")" 1
check "liveness" "$(curl -fsS "$admin/healthz")" ok
check "readiness" "$(curl -fsS "$admin/readyz")" ready
check "admin never falls through" "$(curl -s -o /dev/null -w '%{http_code}' "$admin/trace")" 404
sleep 1.2
curl -fsS -D "$work/headers" "$admin/metrics" >"$work/metrics" || failed=1
check "Prometheus content type" "$(grep -ic 'content-type: text/plain; version=0.0.4' "$work/headers")" 1
for metric in '^blade_cells_up 1$' '^blade_requests_total\{kind="http",status="200"\} [1-9]' '^blade_request_duration_seconds_bucket\{le="\+Inf"\} [1-9]' '^blade_turns_total\{outcome="ok"\} [1-9]' '^blade_turn_cpu_seconds_total [0-9.]*[1-9]'; do
    check "$metric" "$(grep -Ec "$metric" "$work/metrics")" 1
done
if grep -Eq 'file-value|blade_fleet_' "$work/metrics"; then failed=1; fi
kill -9 $(processes cell)
sleep 0.1
check "front answers while a cell restarts" "$(curl -fsS "$admin/healthz")" ok
check "not ready between cells" "$(curl -s -o /dev/null -w '%{http_code}' "$admin/readyz")" 503
for _ in $(seq 100); do curl -fs "$admin/readyz" >/dev/null && break; sleep 0.05; done
check "replacement cell" "$(curl -fsS "$admin/metrics" | grep -c '^blade_cell_restarts_total 1$')" 1
check "replacement has bindings" "$(get token)" file-value
stop
printf 'TOKEN=new-value\n' >"$work/secrets"
start "$app" --cells 1 --admin "$admin" --secrets "$work/secrets" --service "$work/tail"
check "a changed secret reaches the app" "$(get token)" new-value
check "a changed secret leaves stale snapshots behind" "$(get count)" 1
echo 'TOKEN=development-only' >"$app/.dev.vars"
stop
start "$app" --cells 1 --admin "$admin" --secrets "$work/secrets" --service "$work/tail"
check "development values win locally" "$(get token)" development-only
rm "$app/.dev.vars"
check "many objects to hibernate" "$(get bulk)" bulk
: >"$work/readyz"
( for _ in $(seq 500); do code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$admin/readyz" 2>/dev/null) || break; echo "$code" >>"$work/readyz"; sleep 0.02; done ) & poll=$!
for _ in $(seq 100); do grep -q '^200$' "$work/readyz" && break; sleep 0.05; done
kill -TERM "$front"
for _ in $(seq 200); do kill -0 "$front" 2>/dev/null || break; sleep 0.05; done
wait "$front" 2>/dev/null; front=""
wait "$poll" 2>/dev/null
seen503=0; bad=0
while read -r code; do
  if [ "$code" = 503 ]; then seen503=1
  elif [ "$seen503" = 1 ]; then bad=1; fi
done <"$work/readyz"
check "readyz refuses from the start of the shutdown drain" "$seen503$bad" 10

echo "# secrets from a file with a bucket"
endpoint="http://127.0.0.1:$((port+2))"
python3 tests/fleet/s3.py "$((port+2))" >>"$work/log" 2>&1 &
server=$!
export AWS_ACCESS_KEY_ID=key AWS_SECRET_ACCESS_KEY=secret
flags=(--bucket s3://test/ops --endpoint "$endpoint")
for _ in $(seq 100); do curl -fs "$endpoint/_control" >/dev/null && break; sleep 0.05; done
echo 'TOKEN=development-only' >"$app/.dev.vars"
printf 'TOKEN=bucket-value\n' >"$work/bucket-secrets"
./bin/blade deploy "$app" --service "$work/tail" "${flags[@]}" >>"$work/log" 2>&1 || failed=1
./bin/blade serve --port "$port" --data "$work/data" --cells 1 --admin "$admin" --advertise "127.0.0.1:$((port+3))" --secrets "$work/bucket-secrets" "${flags[@]}" >>"$work/log" 2>&1 &
front=$!
for _ in $(seq 300); do curl -fs "$admin/readyz" >/dev/null && break; sleep 0.05; done
check "bucket nodes read the secrets file, not local dotenv" "$(get token)" bucket-value
check "fleet write" "$(get count)" 1
rm "$app/.dev.vars"
for _ in $(seq 100); do
    curl -fsS "$admin/metrics" >"$work/metrics"
    grep -q '^blade_fleet_uploads_total [1-9]' "$work/metrics" && grep -q '^blade_fleet_pending_ltx 0$' "$work/metrics" && break
    sleep 0.05
done
check "fleet counted successful uploads" "$(grep -c '^blade_fleet_uploads_total [1-9]' "$work/metrics")" 1
check "no pending commits" "$(grep -c '^blade_fleet_pending_ltx 0$' "$work/metrics")" 1
check "awake bucket counted" "$(grep -c '^blade_objects_awake [1-9]' "$work/metrics")" 1
stop
kill "$server" 2>/dev/null
