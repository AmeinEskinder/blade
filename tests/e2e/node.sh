#!/usr/bin/env bash
# The three-runtime crypto compatibility checks for this release.
node tests/node/check.mjs crypto || failed=1
