#!/usr/bin/env bash
# Sets the release of Bless that everything here uses: scripts/use-bless.sh 0.1.0-beta.3
#
# To try one that is not out yet, give its tag to a commit of a checkout, and name that checkout in BLESS, here and for
# every script afterwards: BLESS=../bless scripts/use-bless.sh 0.1.0-beta.3. No file here learns where it is.
set -euo pipefail
cd "$(dirname "$0")/.."
sed -i -E "s|(github:ryuzcorp/bless#v)[^\"]*|\1$1|; s|BLESS_VERSION=v[^ ]+|BLESS_VERSION=v$1|" package.json
sed -i -E "s|(ryuzcorp/bless.git\", tag: \"v)[^\"]*|\1$1|" pkg/*/package.blood
. scripts/bless.sh
[[ -n ${BLESS-} ]] || nub install --ignore-scripts
blood pkg lock ${BLESS:+--offline}
# A tag that is not out may move, and Blood keeps to the commit it knows until told.
for name in $(sed -n 's/.*name: "\([^"]*\)".*bless\.git.*/\1/p' pkg/*/package.blood | sort -u); do blood pkg update "$name" ${BLESS:+--offline}; done
