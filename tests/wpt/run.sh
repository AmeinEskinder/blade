#!/usr/bin/env bash
# The tests of the web platform, on a running blade. Fetches them once. Needs bin/blade, and .bless/bless from `nub run bless`. Arguments go to run.mjs.
set -euo pipefail
cd "$(dirname "$0")/../.."

revision=a5a31d7582af9a8c2f89b24921346de8ccf043bd
suite=tests/wpt/.suite
if [[ ! -d $suite/websockets ]]; then
    work=$(mktemp -d tests/wpt/.fetch.XXXX)
    trap 'rm -rf "$work"' EXIT
    git init -q "$work"
    git -C "$work" remote add origin https://github.com/web-platform-tests/wpt
    git -C "$work" sparse-checkout set --no-cone $(.bless/bless tests/wpt/run.mjs --directories)
    git -C "$work" fetch -q --depth 1 --filter=blob:none origin "$revision"
    git -C "$work" checkout -q FETCH_HEAD
    rm -rf "$work/.git"
    if [[ -d $suite ]]; then mv "$work/websockets" "$suite/"; else mv "$work" "$suite"; fi
fi
.bless/bless tests/wpt/run.mjs "$@"
