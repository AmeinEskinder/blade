echo "# secrets and operator listener"
app="$work/app"
mkdir -p "$app" "$work/tail"
echo '{"name":"main","vars":{"TOKEN":"public"},"r2_buckets":[{"binding":"FILES","bucket_name":"ops"}],"tail_consumers":[{"service":"tail"}]}' >"$app/wrangler.json"
cat >"$app/worker.js" <<'JS'
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/store") await env.FILES.put("sample", "hello");
    return new Response(env.TOKEN);
  }
};
JS
echo '{"name":"tail"}' >"$work/tail/wrangler.json"
cat >"$work/tail/worker.js" <<'JS'
export default {
  tail([item], env) {
    const req = item.event.request;
    if (!req.url.endsWith("/trace")) return;
    for (const { headers } of [req, req.getUnredacted()]) {
      if (headers.authorization !== "REDACTED" || headers.cookie !== "REDACTED"
          || headers["x-probe"] !== "REDACTED" || headers["x-ordinary"] !== "visible") return;
    }
    if (env.TOKEN === undefined) console.log("redacted before delivery");
  }
};
JS
rm -rf "$work/data"
export BLADE_SECRET_KEY
BLADE_SECRET_KEY=$(openssl rand -hex 32)
printf %s "$BLADE_SECRET_KEY" | xxd -r -p | base64 >"$work/key"
secret() { ./bin/blade secret "$@" --data "$work/data"; }
printf '%s\n' opaque-test-value | secret put TOKEN || failed=1
check "only name and time listed" "$(secret list | grep -Ec '^TOKEN[[:space:]][0-9]+$')" 1
if grep -q opaque-test-value "$work/data/secrets.json"; then failed=1; fi
if BLADE_SECRET_KEY=$(openssl rand -hex 32) secret list 2>/dev/null; then echo "FAIL  accepted wrong key"; failed=1; fi
mkdir -p "$work/data/secrets"
cp "$work/data/secrets.json" "$work/data/secrets/prod.json"
if secret list --env prod 2>/dev/null; then echo "FAIL  accepted wrong environment"; failed=1; fi
sed -i s/TOKEN/OTHER/ "$work/data/secrets.json"
if secret list 2>/dev/null; then echo "FAIL  accepted changed name"; failed=1; fi
mv "$work/data/secrets/prod.json" "$work/data/secrets.json"
ln "$work/key" "$work/hardlink"
if secret list --secret-key-file "$work/key" 2>/dev/null; then echo "FAIL  accepted hard link"; failed=1; fi
rm "$work/hardlink"
cp "$work/key" "$work/data/key"
if secret list --secret-key-file "$work/data/key" 2>/dev/null; then echo "FAIL  accepted key in data"; failed=1; fi
rm "$work/data/key"
unset BLADE_SECRET_KEY
admin="127.0.0.1:$((port+1))"
start "$app" --cells 1 --admin "$admin" --secret-key-file "$work/key" --service "$work/tail" --allow-fetch example.org
check "secret overrides a var, public path stays with Worker" "$(get metrics)" opaque-test-value
curl -fsS -H 'Authorization: private' -H 'Cookie: private=1' -H 'X-Probe: opaque-test-value' -H 'X-Ordinary: visible' "localhost:$port/trace" >/dev/null || failed=1
for _ in $(seq 100); do grep -q 'redacted before delivery' "$work/log" && break; sleep 0.05; done
check "tail sees neither secret headers nor producer bindings" "$(grep -c 'redacted before delivery' "$work/log")" 1
check "liveness" "$(curl -fsS "$admin/healthz")" ok
check "readiness" "$(curl -fsS "$admin/readyz")" ready
check "admin never falls through" "$(curl -s -o /dev/null -w '%{http_code}' "$admin/trace")" 404
sleep 1.2
curl -fsS -D "$work/headers" "$admin/metrics" >"$work/metrics" || failed=1
check "Prometheus content type" "$(grep -ic 'content-type: text/plain; version=0.0.4' "$work/headers")" 1
for metric in '^blade_cells_up 1$' '^blade_requests_total\{kind="http",status="200"\} [1-9]' '^blade_request_duration_seconds_bucket\{le="\+Inf"\} [1-9]' '^blade_turns_total\{outcome="ok"\} [1-9]' '^blade_turn_cpu_seconds_total [0-9.]*[1-9]'; do
    check "$metric" "$(grep -Ec "$metric" "$work/metrics")" 1
done
if grep -Eq 'opaque-test-value|blade_fleet_' "$work/metrics"; then failed=1; fi
kill -9 $(processes cell)
sleep 0.1
check "not ready between cells" "$(curl -s -o /dev/null -w '%{http_code}' "$admin/readyz")" 503
for _ in $(seq 100); do curl -fs "$admin/readyz" >/dev/null && break; sleep 0.05; done
check "replacement cell" "$(curl -fsS "$admin/metrics" | grep -c '^blade_cell_restarts_total 1$')" 1
check "replacement has bindings" "$(get again)" opaque-test-value
stop
secret delete TOKEN --secret-key-file "$work/key" || failed=1
check "delete removes the binding" "$(secret list --secret-key-file "$work/key")" ""

echo "# secrets and metrics in the bucket"
endpoint="http://127.0.0.1:$((port+2))"
python3 tests/fleet/s3.py "$((port+2))" >>"$work/log" 2>&1 &
server=$!
export AWS_ACCESS_KEY_ID=key AWS_SECRET_ACCESS_KEY=secret
flags=(--bucket s3://test/ops --endpoint "$endpoint")
for _ in $(seq 100); do curl -fs "$endpoint/_control" >/dev/null && break; sleep 0.05; done
echo 'TOKEN=development-only' >"$app/.dev.vars"
printf %s bucket-value | ./bin/blade secret put TOKEN --env prod --secret-key-file "$work/key" "${flags[@]}" || failed=1
curl -fsS "$endpoint/test/ops/secrets/prod.json" >"$work/cipher" || failed=1
if grep -q bucket-value "$work/cipher"; then failed=1; fi
./bin/blade deploy "$app" --service "$work/tail" "${flags[@]}" >>"$work/log" 2>&1 || failed=1
./bin/blade serve --port "$port" --data "$work/data" --env prod --cells 1 --admin "$admin" --advertise "127.0.0.1:$((port+3))" --secret-key-file "$work/key" "${flags[@]}" >>"$work/log" 2>&1 &
front=$!
for _ in $(seq 300); do curl -fs "$admin/readyz" >/dev/null && break; sleep 0.05; done
check "bucket-only app with secret" "$(get metrics)" bucket-value
check "fleet write" "$(get store)" bucket-value
for _ in $(seq 100); do
    curl -fsS "$admin/metrics" >"$work/metrics"
    grep -q '^blade_fleet_uploads_total [1-9]' "$work/metrics" && grep -q '^blade_fleet_pending_ltx 0$' "$work/metrics" && break
    sleep 0.05
done
check "fleet counted successful uploads" "$(grep -c '^blade_fleet_uploads_total [1-9]' "$work/metrics")" 1
check "no pending commits" "$(grep -c '^blade_fleet_pending_ltx 0$' "$work/metrics")" 1
check "awake bucket counted" "$(grep -c '^blade_objects_awake [1-9]' "$work/metrics")" 1
stop
