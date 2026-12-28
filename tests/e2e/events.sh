# Cron triggers and outgoing fetch.
echo "# cron"
cp -r tests/cron "$work/cron"
{ cat js/system/schedule.ts; echo 'export { _nextRun, _parseCron };'; } >"$work/cron/schedule.ts"
fresh "$work/cron" --service tests/services/auth
check_app cron ""
for _ in $(seq 70); do [[ $(get runs | jq length) -ge 2 ]] && break; sleep 1; done
check "a run that fails is made again" "$(get runs)" '[["* * * * *",0],["* * * * *",0]]'
check "the same trigger runs on the service too" "$(get service-cron)" '["auth","* * * * *",0,{}]'

# A run that beta.1 planned: triggers were strings, without the Worker they belong to.
stop
python3 - "$work/data" <<'PY'
import glob, json, sqlite3, sys, time
past = (int(time.time() // 60) * 60 - 300) * 1000
for path in glob.glob(sys.argv[1] + "/part-*/$Cron/*.sqlite"):
    con = sqlite3.connect(path)
    run = {"at": past, "crons": ["* * * * *"], "tries": 1, "triggers": json.dumps(["* * * * *"])}
    con.execute("UPDATE _blade_kv SET v = ? WHERE k = 'run'", (json.dumps(run),))
    con.execute("UPDATE _blade_meta SET alarm = ?", (past,))
    con.commit(); con.close()
for path in glob.glob(sys.argv[1] + "/part-*/alarms.sqlite"):
    con = sqlite3.connect(path)
    con.execute("UPDATE alarms SET due = ? WHERE k LIKE '$Cron/%'", (past,))
    con.commit(); con.close()
PY
start "$work/cron"
for _ in $(seq 50); do [[ $(get runs | jq length) -ge 3 ]] && break; sleep 0.1; done
check "an overdue run survives the upgrade from beta.1" "$(get runs | jq '.[-1][1]')" 0

echo "# fetch"
python3 tests/fetch/server.py 8790 &
server=$!
for _ in $(seq 100); do curl -s -o /dev/null localhost:8790/length && break; sleep 0.05; done
fresh tests/fetch --allow-fetch localhost
check_app fetch ""
check "a decoded br body can be passed on" "$(curl -s --compressed "localhost:$port/proxy-br")" "information compression international development transformation dictionary example"
check "a producer may use one buffer for all its chunks" "$(get refilled | fold -w1 | uniq -c | tr -s ' \n' ' ')" " 600000 A 600000 B 600000 C 600000 D "
for path in proxy again manual; do
    check "a client can read what was compressed: $path" "$(curl -s --compressed "localhost:$port/$path" || echo "curl: $?")" "$([[ $path = manual ]] && echo by hand || echo compressed text)"
done
fresh tests/fetch --allow-fetch '*'
check "* does not allow the operator's own network" "$(get alone)" "TypeError: fetch failed: no public address for localhost"
egress=/proc/$(processes egress | tail -1)
check "jail of egress: neither the app nor its data" "$(ls "$egress/root" | grep -vx 'lib\|lib64' | tr '\n' ' ')" "blade dev etc "
fresh tests/fetch
check "nothing is allowed unless it is asked for" "$(get alone)" "TypeError: Outbound fetch is disabled; start blade with --allow-fetch HOST"
kill "$server"
