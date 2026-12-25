#!/usr/bin/env bash
# Stages the pinned sources that Blood cannot fetch as packages: PsychoScript lives below its
# repository root, and its own `regex` dependency must be a member of the same workspace. `bsqlite` is
# here to be patched. The web's streams are a finished library.
set -euo pipefail
cd "$(dirname "$0")/.."

ps_commit=430022e57b26604c9ea329e3c05abd0f8b3e83ba
blood_commit=0d07ddcf89721ce27cff19f8a346029fc0f28937 # v0.0.22
streams=web-streams-polyfill-4.5.1.tgz
streams_sha512=a45995fc6f0af6e296dc8df1c77beaa4a60b05eafb2b5c197a3e6e53aeb386d8f31b56df13a7be38737186619bf54b177be81e5f8fe59ddc490e0b3bc1b60ef6

pin="$ps_commit $blood_commit $streams_sha512 $(cat patches/* | sha256sum)"

if [[ -f vendor/.pin && "$(cat vendor/.pin)" == "$pin" ]]; then exit 0; fi

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
fetch() { # url commit dir
    git init -q "$3"
    git -C "$3" fetch -q --depth=1 "$1" "$2"
    [[ "$(git -C "$3" rev-parse FETCH_HEAD)" == "$2" ]]
}
fetch https://github.com/anomalyco/psychoscript.git "$ps_commit" "$stage/ps"
fetch https://github.com/anomalyco/blood.git "$blood_commit" "$stage/lang"

rm -rf vendor && mkdir -p vendor
git -C "$stage/ps" archive "$ps_commit" blood/psychoscript | tar xf - -C "$stage"
# Only the core, which has no capabilities: not `host` (files, processes, network) nor `ffi`.
rm -rf "$stage/blood/psychoscript/host" "$stage/blood/psychoscript/ffi"
mv "$stage/blood/psychoscript" vendor/psychoscript
git -C "$stage/ps" show "$ps_commit:LICENSE" > vendor/psychoscript/LICENSE
git -C "$stage/lang" archive "$blood_commit" pkg/regex pkg/verify pkg/bsqlite | tar xf - -C vendor --strip-components=1
# Its C interface.
rm -rf vendor/bsqlite/cabi
# Their batches name files from the root of the workspace.
sed -i 's|"pkg/|"vendor/|g' vendor/regex/package.blood vendor/verify/package.blood
curl -fsSL "https://registry.npmjs.org/web-streams-polyfill/-/$streams" -o "$stage/$streams"
echo "$streams_sha512  $stage/$streams" | sha512sum -c --quiet
mkdir vendor/web-streams
tar -xzf "$stage/$streams" -C vendor/web-streams --strip-components=1 package/LICENSE package/dist/ponyfill.mjs package/types/ponyfill.d.mts
# Its classes, as names of the runtime that this becomes a part of.
sed -E -f patches/web-streams.sed -e 's/\bexport\{([A-Za-z,]*)\};?$/return{\1}})();/' vendor/web-streams/dist/ponyfill.mjs >"$stage/streams.js"
names=$(sed -nE 's/.*return\{([A-Za-z,]*)\}\}\)\(\);$/\1/p' "$stage/streams.js")
{ echo "const{$names}=(()=>{"; cat "$stage/streams.js"; } >vendor/web-streams/streams.js
rm -r vendor/web-streams/dist
for patch in patches/*.patch; do patch -s --no-backup-if-mismatch -d vendor -p1 <"$patch"; done
echo "$pin" > vendor/.pin
