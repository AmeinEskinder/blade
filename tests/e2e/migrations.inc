echo "# Durable Object class migrations"
app="$work/migrations"
service="$work/old"
mkdir -p "$app" "$service"
cp tests/migrations/worker.js "$service/worker.js"
sed -n '/^export default/,$p' tests/migrations/worker.js >"$app/worker.js"
echo '{"name":"svc","migrations":[{"tag":"one","new_sqlite_classes":["Room"]}]}' >"$service/wrangler.json"
echo '{"durable_objects":{"bindings":[{"name":"ROOMS","class_name":"Room","script_name":"svc"}]}}' >"$app/wrangler.json"
fresh "$app" --service "$service" --cells 1
written=$(get write)
check "SQL, KV, an alarm and live memory" "$(jq -c '.[1:] | [.[0],.[1],(.[2]>0),.[3]]' <<<"$written")" '["sql","kv",true,1]'
cold=$(jq -c '.[4] = 0' <<<"$written")
stop

migration_files() {
    python3 - "$work/data" "$1" <<'PY'
import sqlite3, sys
from pathlib import Path
root, cls = Path(sys.argv[1]), sys.argv[2]
objects = list(root.glob("part-*/*/*.sqlite"))
alarms = []
for db in root.glob("part-*/alarms.sqlite"):
    with sqlite3.connect(db) as con:
        alarms += con.execute("SELECT k FROM alarms").fetchall()
if cls == "gone":
    print(len(objects), len(alarms))
else:
    obj, = objects
    with sqlite3.connect(obj) as con:
        saved, = con.execute("SELECT snapshot IS NOT NULL FROM _blade_meta").fetchone()
    print(obj.parent.name, alarms == [(cls + "/" + obj.stem,)], saved)
PY
}
check "the old class has a snapshot" "$(migration_files Room)" "Room True 1"

sed -i 's/Room/Hall/g' "$service/worker.js" "$app/wrangler.json"
echo '{"name":"svc","migrations":[{"tag":"one","new_sqlite_classes":["Room"]},{"tag":"two","renamed_classes":[{"from":"Room","to":"Hall"}]}]}' >"$service/wrangler.json"
start "$app" --service "$service" --cells 2
check "rename moves the alarm and drops the stale snapshot" "$(migration_files Hall)" "Hall True 0"
check "the same named id still has SQL, KV and its alarm" "$(get read)" "$cold"
stop
start "$app" --service "$service" --cells 1
check "the rename runs only once" "$(get read)" "$cold"
stop

echo 'export default {};' >"$service/worker.js"
sed 's/Room/Meeting/g' tests/migrations/worker.js >"$app/worker.js"
transfer='{"tag":"three","transferred_classes":[{"from":"Hall","from_script":"svc","to":"Meeting"}]}'
echo "{\"durable_objects\":{\"bindings\":[{\"name\":\"ROOMS\",\"class_name\":\"Meeting\"}]},\"migrations\":[$transfer]}" >"$app/wrangler.json"
start "$app" --service "$service" --cells 1
check "the main Worker takes over the service's class" "$(get read)" "$cold"
stop
echo "{\"migrations\":[$transfer,{\"tag\":\"four\",\"deleted_classes\":[\"Meeting\"]}]}" >"$app/wrangler.json"
start "$app" --service "$service" --cells 1
check "deletion removes files and alarm entries" "$(migration_files gone)" "0 0"
stop
check "the ledger has all four tags" "$(jq -c .tags "$work/data/migrations.json")" '["one","two","three","four"]'
sed -i 's/Meeting/Changed/g' "$app/wrangler.json"
check "an edit to an applied step stops startup" "$(timeout 10 ./bin/blade serve "$app" --data "$work/data" --service "$service" --port 0 2>&1 | grep -c 'migrations.json does not match')" 1
echo '{}' >"$app/wrangler.json"
check "dropping applied tags stops startup" "$(timeout 10 ./bin/blade serve "$app" --data "$work/data" --service "$service" --port 0 2>&1 | grep -c 'migrations.json does not match')" 1
