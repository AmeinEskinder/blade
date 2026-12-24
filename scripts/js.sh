#!/usr/bin/env bash
# Embeds js/ in the binary: Blood has no way to include a file, so this writes js.blood.
set -euo pipefail
cd "$(dirname "$0")/.."

# In dependency order: a class must come after the one it extends.
runtime=(web clone streams base form subtle wire websocket http storage object workers bindings stores kv r2 d1 queue scheduled context main)
system=(system/classes system/queue system/schedule system/cron system/blobs system/kv system/r2 system/d1 system/start)

out=pkg/cell/js.blood
new=$(mktemp)
trap 'rm -f "$new"' EXIT

constant() {
    local name=$1
    shift
    echo "priv const $name: str = r####\""
    for file in "$@"; do cat "js/$file.ts"; done
    echo '"####'
}
{
    echo '/// Written by scripts/js.sh from js/. Do not edit.'
    echo 'namespace cell'
    echo
    echo '/// What every VM of an app starts with, before the modules of the program.'
    constant RUNTIME_JS open "${runtime[@]}" global close
    echo
    echo '/// The program of the built-in objects, up to the call that starts it.'
    constant SYSTEM_JS "${runtime[@]}" "${system[@]}"
} >"$new"
# An unchanged file keeps its time stamp and its place in the compiler's cache.
cmp -s "$new" "$out" || cp "$new" "$out"
