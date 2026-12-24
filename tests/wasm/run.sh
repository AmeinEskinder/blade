#!/usr/bin/env bash
# WebAssembly's own tests of version 2.0, on the interpreter in pkg/wasm. Fetches them, and what turns them into JSON, once.
set -euo pipefail
cd "$(dirname "$0")/../.."

spec=fffc6e12fa454e475455a7b58d3b5dc343980c10
suite=tests/wasm/.suite
if [[ ! -d $suite ]]; then
    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    git init -q "$work/spec"
    git -C "$work/spec" fetch -q --depth 1 https://github.com/WebAssembly/spec "$spec"
    git -C "$work/spec" checkout -q FETCH_HEAD
    case $(uname -m) in
        x86_64) tools=wasm-tools-1.264.0-x86_64-linux sha256=cd8f0476b2cf39b5ea938b1617cfd26b288323049ba623db111b49da718fd4a1 ;;
        aarch64) tools=wasm-tools-1.264.0-aarch64-linux sha256=1646cc35fb7c740c466595608588ee82e98b09f46b3976c6c79340c942df5bda ;;
        *) echo "no wasm-tools for $(uname -m)"; exit 1 ;;
    esac
    curl -fsSL -o "$work/tools.tar.gz" "https://github.com/bytecodealliance/wasm-tools/releases/download/v1.264.0/$tools.tar.gz"
    echo "$sha256  $work/tools.tar.gz" | sha256sum -c - >/dev/null
    tar -xzf "$work/tools.tar.gz" -C "$work"
    for test in "$work"/spec/test/core/*.wast "$work"/spec/test/core/simd/*.wast; do
        name=$(basename "$test" .wast)
        mkdir -p "$work/suite/$name"
        "$work/$tools/wasm-tools" json-from-wast "$test" --wasm-dir "$work/suite/$name" -o "$work/suite/$name/$name.json"
    done
    mv "$work/suite" "$suite"
fi
blood build wasm_spec.main -o bin/wasm_spec
./bin/wasm_spec "$suite" "$@"
