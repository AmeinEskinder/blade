# One object that takes too much.
echo "# limits"
crash
echo "# 120 MB of bodies through a Worker and an object that may use 64"
fresh tests/apps/growth --cells 1
head -c 20000 /dev/zero | tr '\0' a >"$work/body"
curl -s --data-binary "@$work/body" -w '%{http_code} \n' "127.0.0.1:$port/[1-6000]" | sort | uniq -c | sed 's/^ *//' >"$work/codes"
check "every request is answered" "$(cat "$work/codes")" "6000 20000200 "
check "no VM was stopped" "$(grep -c '\] stopped' "$work/log")" 0
crash
python3 tests/limits.py ./bin/blade "$port" || failed=1
