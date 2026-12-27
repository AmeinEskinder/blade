#!/usr/bin/env bash
# flush.sh PORT: no object answers before its writes are on the disk, and writes that come together share the wait for it.
# Nothing short of cutting the power shows a missing flush, so a library in the cells looks at the order of their calls.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $(nm -D bin/blade 2>/dev/null | grep -c fdatasync) == 0 ]]; then echo "skipped: a static blade loads no library"; exit 0; fi
port=$1 work=$(mktemp -d) server=
trap '[[ -z $server ]] || kill -9 "$server" 2>/dev/null; rm -rf "$work"' EXIT
clang -shared -fPIC -O1 -o "$work/flush.so" tests/flush.c

# A stand-in for bwrap that puts the library into the jails.
cat >"$work/bwrap" <<E2
#!/bin/bash
cat >/dev/null # the filter of system calls, which does not know the library
before=()
while [[ \$1 != --remount-ro || \$2 != / ]]; do
    if [[ \$1 == --seccomp ]]; then shift 2; continue; fi
    before+=("\$1")
    shift
done
exec "$work/real" "\${before[@]}" --ro-bind "$work/flush.so" /flush.so --setenv LD_PRELOAD /flush.so "\$@"
E2
chmod +x "$work/bwrap"
cp /usr/bin/bwrap "$work/real"
/usr/bin/bwrap --dev-bind / / --ro-bind "$work/bwrap" /usr/bin/bwrap --die-with-parent \
    ./bin/blade serve examples/counter --cells 1 --port "$port" --data "$work/data" >"$work/log" 2>&1 &
server=$!
for _ in $(seq 200); do curl -s -o /dev/null "localhost:$port/up" && break; sleep 0.05; done

curl -s -o /dev/null "localhost:$port/increment"
before=$(grep -c flush "$work/log" || true)
seq 160 | xargs -P 16 -I{} curl -s -o /dev/null "localhost:$port/increment"
stored=$(curl -s "localhost:$port/stats" | jq .stored) flushes=$(($(grep -c flush "$work/log") - before))
failed=0
check() { if [[ $2 == "$3" ]]; then echo "ok    flush: $1"; else echo "FAIL  flush: $1"; echo "      got:  $2"; echo "      want: $3"; failed=1; fi; }
check "every write counts" "$stored" 161
check "none is confirmed before the disk has it" "$(grep -c early "$work/log" || true)" 0
check "161 writes share $flushes flushes" "$((flushes > 0 && flushes < 100))" 1
all=$(grep -c "^synced" "$work/log"); curl -s -o /dev/null "localhost:$port/increment/another"
check "a new object waits for the disk 4 times" "$(($(grep -c "^synced" "$work/log") - all))" 4
[[ $failed == 0 ]] || tail -20 "$work/log"
exit $failed
