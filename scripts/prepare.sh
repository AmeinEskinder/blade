#!/usr/bin/env bash
# Fetches and writes what the sources need before anything is built. Needs Blood 0.0.22 and git.
set -euo pipefail
cd "$(dirname "$0")/.."
./scripts/deps.sh
blood pkg fetch
./scripts/js.sh
