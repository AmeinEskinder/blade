#!/usr/bin/env bash
# Builds bin/blade. Needs Blood 0.0.22, clang and git. `--static` makes the binary of a release: it runs on any Linux, and is
# optimized by what a first build ran, see scripts/train.sh. That needs clang, lld and llvm 23, and musl-dev.
set -euo pipefail
cd "$(dirname "$0")/.."
./scripts/deps.sh
blood pkg fetch
mkdir -p bin
./scripts/js.sh
blood check
# Only the packages of BLADE. A warning fails the build, advice does not.
blood lint $(ls pkg)
if [[ ${1:-} == --static ]]; then
    TRAIN=./scripts/train.sh vendor/bless/scripts/release.sh --target "$(uname -m)-unknown-linux-musl" blade.main bin/blade
else
    blood build blade.main -o bin/blade
fi
