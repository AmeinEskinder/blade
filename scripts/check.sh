#!/usr/bin/env bash
# Checks and lints the packages of BLADE. A warning fails, advice does not.
set -euo pipefail
cd "$(dirname "$0")/.."
# Nothing here may say where it was made.
if git grep --untracked -nIE '/(home|Users)/[A-Za-z]'; then echo "the path of a home folder, see above" >&2; exit 1; fi
. scripts/prepare.sh
blood check
blood lint $(ls pkg)
