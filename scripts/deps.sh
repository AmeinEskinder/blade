#!/usr/bin/env bash
# Stages the pinned sources that Blood cannot fetch as packages: PsychoScript lives below its
# repository root, and its own `regex` dependency must be a member of the same workspace. `bsqlite` is
# here to be patched. `rsa` is the arithmetic of Blood's `tls`, which that package keeps to itself. Two of the web's interfaces are finished libraries.
set -euo pipefail
cd "$(dirname "$0")/.."

ps_commit=430022e57b26604c9ea329e3c05abd0f8b3e83ba
blood_commit=0d07ddcf89721ce27cff19f8a346029fc0f28937 # v0.0.22
# Libraries in JavaScript: package, version, file, checksum.
libraries=(
    "web-streams-polyfill 4.5.1 dist/ponyfill.mjs a45995fc6f0af6e296dc8df1c77beaa4a60b05eafb2b5c197a3e6e53aeb386d8f31b56df13a7be38737186619bf54b177be81e5f8fe59ddc490e0b3bc1b60ef6"
    "urlpattern-polyfill 10.1.0 dist/urlpattern.js 2068caa7fa3434bdc1b28d4fca661444227130f3407ff20b3a97a774ff5fe41e9ed6b4c981d8223af81fa13f15c4201d63e5a2b1bf6e84668925fdf267657d9f"
)

pin="$ps_commit $blood_commit ${libraries[*]} $(cat patches/* | sha256sum)"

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
mkdir vendor/rsa
for file in sha2 hkdf bytes ct mont rsa rsa_sign; do
    git -C "$stage/lang" show "$blood_commit:pkg/tls/$file.blood" | sed -E 's/\btls([.]internal|[.]rsa_|;|$)/rsa\1/' >"vendor/rsa/$file.blood"
done
# Their batches name files from the root of the workspace.
sed -i 's|"pkg/|"vendor/|g' vendor/regex/package.blood vendor/verify/package.blood
for library in "${libraries[@]}"; do
    read -r name version file sha512 <<<"$library"
    curl -fsSL "https://registry.npmjs.org/$name/-/$name-$version.tgz" -o "$stage/$name.tgz"
    echo "$sha512  $stage/$name.tgz" | sha512sum -c --quiet
    mkdir "vendor/$name"
    tar -xzf "$stage/$name.tgz" -C "vendor/$name" --strip-components=1
    # What it exports, as names of the runtime that it becomes a part of.
    exports=$(sed -nE '$s/.*\bexport ?\{([^}]*)\};?$/\1/p' "vendor/$name/$file" | sed -E 's/(\w+) as (\w+)/\2:\1/g')
    {
        echo "const{$(sed -E 's/:\w+//g' <<<"$exports")}=(()=>{"
        sed -E -f patches/web-streams.sed -e '$s/\bexport ?\{[^}]*\};?$//' "vendor/$name/$file"
        echo "return{$exports}})();"
    } >"vendor/$name/library.js"
done
for patch in patches/*.patch; do patch -s --no-backup-if-mismatch -d vendor -p1 <"$patch"; done
echo "$pin" > vendor/.pin
