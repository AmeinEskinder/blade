#!/usr/bin/env bash
# Checks and lints the packages of BLADE. A warning fails, advice does not.
set -euo pipefail
cd "$(dirname "$0")/.."
./scripts/prepare.sh
blood check
blood lint $(ls pkg)
