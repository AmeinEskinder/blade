#!/usr/bin/env bash
# The language's own tests, on the interpreter. Fetches them once. Arguments go to run.mjs.
set -euo pipefail
cd "$(dirname "$0")/../.."

revision=3bdf15a6e251c469fea90cc613486b84272785a7
suite=tests/test262/.suite
if [[ ! -d $suite ]]; then
    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    git init -q "$work"
    git -C "$work" fetch -q --depth 1 https://github.com/tc39/test262 "$revision"
    git -C "$work" checkout -q FETCH_HEAD
    mkdir "$suite"
    mv "$work/test" "$work/harness" "$suite"
fi
blood build test262.main -o bin/test262
node --disable-warning=ExperimentalWarning tests/test262/run.mjs "$@"
