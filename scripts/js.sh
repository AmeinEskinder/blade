#!/usr/bin/env bash
# Embeds js/ in the binary: Blood has no way to include a file, so this writes js.blood. After scripts/deps.sh.
set -euo pipefail
cd "$(dirname "$0")/.."

# In dependency order: a class must come after the one it extends.
runtime=(wasm web clone base encoding web-streams-polyfill streams form keys subtle wire websocket sockets http cache storage object workers bindings stores kv r2 d1 queue scheduled context intl main)
system=(system/classes system/queue system/schedule system/cron system/blobs system/kv system/r2 system/d1 system/start)
# The node: modules, as app.blood's node_source names them: one constant per module, so that a
# program holds only the modules it imports. Files under internal/ are shared pieces that no app
# may import; their constants carry the INTERNAL_ mark.
node=(buffer events util path posix assert strict url querystring string_decoder process timers promises os diagnostics_channel punycode constants crypto
    stream stream_promises stream_consumers stream_web util_types zlib net tls)
nodeinternal=(errors path assert equal callable
    stream_state stream_finished stream_readable stream_writable stream_duplex stream_web stream_pipeline stream_operators)
# What js/intl.ts loads.
intl=(collator date decimal duration list locale names number offsets plural relative segmenter tags)
nodeconst() {
    case $1 in
        strict) printf STRICT ;; posix) printf POSIX ;; promises) printf PROMISES ;;
        string_decoder) printf STRING_DECODER ;; diagnostics_channel) printf DIAGNOSTICS_CHANNEL ;;
        *) printf '%s' "$1" | tr 'a-z' 'A-Z' ;;
    esac
}

out=pkg/cell/js.blood
new=$(mktemp)
trap 'rm -f "$new"' EXIT

constant() {
    local name=$1
    shift
    echo "priv const $name: str = r####\""
    for file in "$@"; do
        if [[ $file == *-polyfill ]]; then cat "vendor/$file/library.js"; else cat "js/$file.ts"; fi
    done
    echo '"####'
}
{
    echo '/// Written by scripts/js.sh from js/. Do not edit.'
    echo 'namespace cell'
    echo
    echo '/// Which PsychoScript this is, with our patches.'
    echo "priv const ENGINE_PIN: str = \"$(sha256sum <vendor/.pin | cut -c1-16)\""
    echo
    echo '/// What every VM of an app starts with, before the modules of the program.'
    constant RUNTIME_JS open "${runtime[@]}" language urlpattern-polyfill global messages close
    echo
    echo '/// The program of the built-in objects, up to the call that starts it.'
    constant SYSTEM_JS "${runtime[@]}" "${system[@]}"
    echo
    echo '/// The node: modules, one per constant; a program holds only the ones it imports.'
    for name in "${node[@]}"; do constant "NODE_$(nodeconst "$name")_JS" "node/$name"; done
    for name in "${nodeinternal[@]}"; do constant "NODE_INTERNAL_$(nodeconst "$name")_JS" "node/internal/$name"; done
    for name in "${intl[@]}"; do constant "INTL_${name^^}_JS" "intl/$name"; done
} >"$new"
# An unchanged file keeps its time stamp and its place in the compiler's cache.
cmp -s "$new" "$out" || cp "$new" "$out"

{
    echo '/// Written by scripts/js.sh from js/intl/data.txt. Do not edit.'
    echo 'namespace intl'
    echo
    echo '/// Which data this is: a program that has used it starts anew with another.'
    echo "pub const DATA_PIN: str = \"$(sha256sum <js/intl/data.txt | cut -c1-16)\""
    printf 'priv const DATA: str = "'
    awk 'NR > 1 { printf "\\n" } { sub("\t", "\\t"); printf "%s", $0 }' js/intl/data.txt
    echo '"'
} >"$new"
cmp -s "$new" pkg/intl/data.blood || cp "$new" pkg/intl/data.blood
