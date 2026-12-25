#!/usr/bin/env bash
# Stages the pinned sources that Blood cannot fetch as packages: Veia is a workspace of its own, and `bsqlite` is here to
# be patched. To try a change of Veia before it is pushed: VEIA=PATH, with its commit as `veia_commit`.
set -euo pipefail
cd "$(dirname "$0")/.."

veia_commit=87e88e5b43f1ba489f6690ba2d6da4eed46c76b7
blood_commit=0d07ddcf89721ce27cff19f8a346029fc0f28937 # v0.0.22

pin="$veia_commit $blood_commit $(cat patches/* | sha256sum)"

if [[ -f vendor/.pin && "$(cat vendor/.pin)" == "$pin" ]]; then exit 0; fi

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
fetch() { # url commit dir
    git init -q "$3"
    git -C "$3" fetch -q --depth=1 "$1" "$2"
    [[ "$(git -C "$3" rev-parse FETCH_HEAD)" == "$2" ]]
}
fetch "${VEIA:-https://github.com/ryuzcorp/veia.git}" "$veia_commit" "$stage/veia"
fetch https://github.com/anomalyco/blood.git "$blood_commit" "$stage/lang"

rm -rf vendor && mkdir -p vendor/veia
git -C "$stage/veia" archive "$veia_commit" LICENSE js pkg scripts | tar xf - -C vendor/veia
git -C "$stage/lang" archive "$blood_commit" pkg/bsqlite | tar xf - -C vendor --strip-components=1
# Its C interface.
rm -rf vendor/bsqlite/cabi
# What only its tests need is a package that Blood can fetch.
sed -i 's|Dep { name: "verify" }|Dep { name: "verify", source: .Blood }|' vendor/bsqlite/package.blood
# The batches of `regex` name files from the root of the workspace.
sed -i 's|"pkg/|"vendor/veia/pkg/|g' vendor/veia/pkg/regex/package.blood
for patch in patches/*.patch; do patch -s --no-backup-if-mismatch -d vendor -p1 <"$patch"; done
echo "$pin" > vendor/.pin
