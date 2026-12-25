#!/usr/bin/env bash
# Embeds js/ and the runtime of Bless in the binary: Blood has no way to include a file, so this writes js.blood.
# After scripts/deps.sh.
set -euo pipefail
cd "$(dirname "$0")/.."

# In dependency order: a class must come after the one it extends.
runtime=(wasm web clone base encoding web-streams-polyfill streams form keys subtle wire websocket sockets http cache storage object workers bindings stores kv r2 d1 queue scheduled context intl main)
system=(system/classes system/queue system/schedule system/cron system/blobs system/kv system/r2 system/d1 system/start)
# The node: modules, as app.blood's node_source names them: one constant per module, so that a
# program holds only the modules it imports. Files under internal/ are shared pieces that no app
# may import; their constants carry the INTERNAL_ mark.
node=(buffer events util path posix path_win32 assert strict url querystring string_decoder process timers promises os diagnostics_channel punycode constants crypto
    stream stream_promises stream_consumers stream_web util_types zlib net tls)
nodeinternal=(errors codes system host path assert_error equal callable inspect types events next_tick buffer buffer_bytes querystring url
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
        case $file in
            *-polyfill) cat "vendor/bless/js/lib/$file/library.js" ;;
            *) if [[ -e js/$file.ts ]]; then cat "js/$file.ts"; else cat "vendor/bless/js/$file.ts"; fi ;;
        esac
    done
    echo '"####'
}
{
    echo '/// Written by scripts/js.sh. Do not edit.'
    echo 'namespace cell'
    echo
    echo '/// Which engine this is.'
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

./vendor/bless/scripts/intl/data.sh
