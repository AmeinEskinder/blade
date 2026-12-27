#!/usr/bin/env bash
# Stages the pinned sources that Blood cannot fetch as packages: Bless is a workspace of its own, and `bsqlite`, `http` and `tls` are
# here to be patched. To try a change of Bless before it is pushed: BLESS=PATH, with its commit as `bless_commit`.
set -euo pipefail
cd "$(dirname "$0")/.."

bless_commit=df15f122c4139c7e41148b85582573233ca469ba
blood_commit=0d07ddcf89721ce27cff19f8a346029fc0f28937 # v0.0.22

pin="$bless_commit $blood_commit $(cat scripts/deps.sh patches/* | sha256sum)"

if [[ -f vendor/.pin && "$(cat vendor/.pin)" == "$pin" ]]; then exit 0; fi

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
fetch() { # url commit dir
    git init -q "$3"
    # GitHub sometimes refuses a public repository to a machine of its own.
    for wait in 5 20 0; do git -C "$3" fetch -q --depth=1 "$1" "$2" && break; sleep $wait; done
    [[ "$(git -C "$3" rev-parse FETCH_HEAD)" == "$2" ]]
}
fetch "${BLESS:-https://github.com/ryuzcorp/bless.git}" "$bless_commit" "$stage/bless"
fetch https://github.com/anomalyco/blood.git "$blood_commit" "$stage/lang"

rm -rf vendor && mkdir -p vendor/bless
git -C "$stage/bless" archive "$bless_commit" LICENSE THIRD-PARTY.md js pkg scripts | tar xf - -C vendor/bless
# The command `bless` and its WebAssembly library are not part of BLADE.
rm -r vendor/bless/pkg/{command,guest,embed} vendor/bless/js/{command,guest,names.ts}
git -C "$stage/lang" archive "$blood_commit" pkg/bsqlite pkg/http pkg/tls | tar xf - -C vendor --strip-components=1
# Its C interface.
rm -rf vendor/bsqlite/cabi
# What only its tests need is a package that Blood can fetch.
sed -i 's|Dep { name: "verify" }|Dep { name: "verify", source: .Blood }|' vendor/{bsqlite,tls}/package.blood
sed -i 's|"pkg/|"vendor/|g' vendor/{http,tls,tls/io}/package.blood
sed -i -E 's/Dep \{ name: "(schedule|verify)"/&, source: .Blood/' vendor/http/{,tls/}package.blood
sed -i 's/name: "tls", source: .Blood/name: "tls"/' vendor/bless/pkg/crypto/package.blood
# Their batches name files from the root of the workspace.
sed -i 's|"pkg/|"vendor/bless/pkg/|g' vendor/bless/pkg/{regex,brotli}/package.blood
for patch in patches/*.patch; do patch -s -F0 --no-backup-if-mismatch -d vendor -p1 <"$patch"; done
echo "$pin" > vendor/.pin
