#!/usr/bin/env bash
# Stages the pinned sources that Blood cannot fetch as packages: Bless is a workspace of its own, and three libraries are here to
# be patched. To try a change of Bless before it is pushed: BLESS=PATH, with its commit as `bless_commit`.
set -euo pipefail
cd "$(dirname "$0")/.."

bless_commit=b0f554c8885f231e19461355bb76c18ea07f9cef
blood_commit=0d07ddcf89721ce27cff19f8a346029fc0f28937 # v0.0.22

pin="$bless_commit $blood_commit $(cat patches/* | sha256sum)"

if [[ -f vendor/.pin && "$(cat vendor/.pin)" == "$pin" ]]; then exit 0; fi

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
fetch() { # url commit dir
    git init -q "$3"
    git -C "$3" fetch -q --depth=1 "$1" "$2"
    [[ "$(git -C "$3" rev-parse FETCH_HEAD)" == "$2" ]]
}
fetch "${BLESS:-https://github.com/ryuzcorp/bless.git}" "$bless_commit" "$stage/bless"
fetch https://github.com/anomalyco/blood.git "$blood_commit" "$stage/lang"

rm -rf vendor && mkdir -p vendor/bless
git -C "$stage/bless" archive "$bless_commit" LICENSE THIRD-PARTY.md js pkg scripts | tar xf - -C vendor/bless
# The command `bless` and its WebAssembly library are not part of BLADE.
rm -r vendor/bless/pkg/{command,guest,embed} vendor/bless/js/{command,guest,names.ts}
git -C "$stage/lang" archive "$blood_commit" pkg/bsqlite pkg/brotli pkg/http | tar xf - -C vendor --strip-components=1
# Its C interface.
rm -rf vendor/bsqlite/cabi
# What only its tests need is a package that Blood can fetch.
sed -i 's|Dep { name: "verify" }|Dep { name: "verify", source: .Blood }|' vendor/bsqlite/package.blood
# The streaming codecs and HTTP client extend the pinned Blood packages.
sed -i 's|"pkg/brotli/|"vendor/brotli/|g' vendor/brotli/package.blood
sed -i 's|"pkg/http/|"vendor/http/|g' vendor/http/package.blood
sed -i -E 's/Dep \{ name: "(tls|tls.io|schedule|verify)"/&, source: .Blood/' vendor/http/{,tls/}package.blood
# The batches of `regex` name files from the root of the workspace.
sed -i 's|"pkg/|"vendor/bless/pkg/|g' vendor/bless/pkg/regex/package.blood
for patch in patches/*.patch; do patch -s --no-backup-if-mismatch -d vendor -p1 <"$patch"; done
echo "$pin" > vendor/.pin
