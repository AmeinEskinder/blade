#!/usr/bin/env bash
# Builds bin/blade. Needs Blood 0.0.19, clang and git.
set -euo pipefail
cd "$(dirname "$0")/.."
./scripts/deps.sh
mkdir -p bin
./scripts/js.sh
blood check blade
blood build blade.main -o bin/blade
