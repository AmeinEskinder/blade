#!/usr/bin/env bash
# e2e.sh [PART…]: runs the built binary against real processes and files: every promise that README.md and docs make. The parts are the
# files in tests/e2e. They mostly wait, so without names all run at once.
set -uo pipefail
cd "$(dirname "$0")/.."
port=${PORT:-8600}
if [[ $# == 1 ]]; then
    . tests/e2e/lib.sh
    . "tests/e2e/$1.sh"
    [[ $failed == 0 ]] || { echo "--- log of $1"; tail -60 "$work/log"; }
    exit $failed
fi

parts=("$@")
[[ $# -gt 0 ]] || parts=(units basics apps storage assets events network tls jail limits fleet tails services blood oidc artifacts)
out=$(mktemp -d) failed=0 running=()
trap 'rm -rf "$out"' EXIT
for i in "${!parts[@]}"; do
    PORT=$((port + 20 * i)) "$0" "${parts[i]}" >"$out/$i" 2>&1 &
    running+=($!)
done
for i in "${!parts[@]}"; do
    wait "${running[i]}" || failed=1
    cat "$out/$i"
done
[[ $failed == 0 ]] && echo "all passed"
exit $failed
