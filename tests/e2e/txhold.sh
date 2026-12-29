# A write before an open transaction is not confirmed until it commits.
echo "# an open transaction holds the turn's answers"
fresh tests/apps/txhold
start_t=$(date +%s)
check "the answer comes back" "$(get hold-open)" "opened"
took=$(($(date +%s) - start_t))
check "it waited the whole transaction" "$([ "$took" -ge 2 ] && echo waited || echo "only ${took}s")" "waited"
check "both writes committed" "$(get read)" '{"held":"2","other":null}'

echo "# another request writes while a transaction is open"
fresh tests/apps/txhold
get hold-open >"$work/opened" &
open_pid=$!
sleep 0.5
start_t=$(date +%s)
check "the second answer comes back" "$(get write)" "wrote"
took=$(($(date +%s) - start_t))
wait "$open_pid"
check "the first answer arrived" "$(cat "$work/opened")" "opened"
check "the second answer waited too" "$([ "$took" -ge 2 ] && echo waited || echo "only ${took}s")" "waited"
check "both committed" "$(get read)" '{"held":"2","other":"1"}'

echo "# an open transaction neither spins the cell nor holds back others"
fresh tests/apps/txhold
get "hold-open/a?ms=5000" >"$work/opened" &
open_pid=$!
sleep 0.5
start_t=$(date +%s)
check "another object's answer comes back at once" "$(get write/b)" "wrote"
took=$(($(date +%s) - start_t))
check "it did not wait for the transaction" "$([ "$took" -lt 2 ] && echo fast || echo "only ${took}s")" "fast"
wait "$open_pid"
check "the first answer waited" "$(cat "$work/opened")" "opened"
check "both committed" "$(get read/a)" '{"held":"2","other":null}'
check "the other object committed" "$(get read/b)" '{"held":null,"other":"1"}'

echo "# a facet's open transaction holds its parent's answers"
fresh tests/apps/txhold
start_t=$(date +%s)
check "the facet answer comes back" "$(get facet-hold)" "facet-opened"
took=$(($(date +%s) - start_t))
check "it waited the whole transaction" "$([ "$took" -ge 2 ] && echo waited || echo "only ${took}s")" "waited"
check "the facet write committed" "$(get facet-read)" '{"held":"2","other":null}'

echo "# kill -9 loses no confirmed write"
fresh tests/apps/txhold
get hold-open >"$work/opened" &
open_pid=$!
sleep 0.5
crash
kill "$open_pid" 2>/dev/null
wait "$open_pid" 2>/dev/null
check "nothing was confirmed" "$(cat "$work/opened")" ""
start tests/apps/txhold
check "nothing unconfirmed was committed" "$(get read)" '{"held":null,"other":null}'

echo "# SIGTERM loses no confirmed write either"
fresh tests/apps/txhold
get hold-open >"$work/opened" &
open_pid=$!
sleep 0.5
stop
kill "$open_pid" 2>/dev/null
wait "$open_pid" 2>/dev/null
check "nothing was confirmed" "$(cat "$work/opened")" ""
start tests/apps/txhold
check "nothing unconfirmed was committed" "$(get read)" '{"held":null,"other":null}'

echo "# the same, on replicated storage"
crash
s3=$((port + 5))
python3 tests/fleet/s3.py "$s3" >>"$work/log" 2>&1 &
server=$!
rep=(tests/apps/txhold --bucket "s3://test/some/where" --endpoint "http://127.0.0.1:$s3" --advertise "127.0.0.1:$((port + 6))")
AWS_ACCESS_KEY_ID=key AWS_SECRET_ACCESS_KEY=secret start "${rep[@]}"
get hold-open >"$work/opened" &
open_pid=$!
sleep 0.5
crash
kill "$open_pid" 2>/dev/null
wait "$open_pid" 2>/dev/null
check "nothing was confirmed" "$(cat "$work/opened")" ""
AWS_ACCESS_KEY_ID=key AWS_SECRET_ACCESS_KEY=secret start "${rep[@]}"
check "nothing unconfirmed was committed" "$(get read)" '{"held":null,"other":null}'
kill "$server" 2>/dev/null
server=""
