#!/usr/bin/env bash
# Stages the pinned sources that Blood cannot fetch as packages: PsychoScript lives below its
# repository root, and its own `regex` dependency must be a member of the same workspace. `bsqlite` is
# here to be patched.
set -euo pipefail
cd "$(dirname "$0")/.."

ps_commit=430022e57b26604c9ea329e3c05abd0f8b3e83ba
blood_commit=37743b769c9addf5c6ed0357caede6d6e8979992 # v0.0.21

pin="$ps_commit $blood_commit $(cat patches/*.patch | sha256sum)"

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
for patch in patches/*.patch; do patch -s --no-backup-if-mismatch -d vendor -p1 <"$patch"; done
echo "$pin" > vendor/.pin
