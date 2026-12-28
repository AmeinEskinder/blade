#!/usr/bin/env bash
# Writes docs/changelog.md, a page of the site, from the releases on GitHub. Needs gh.
set -euo pipefail
cd "$(dirname "$0")/.."
new=$(mktemp)
trap 'rm -f "$new"' EXIT
cat >"$new" <<'END'
---
title: Changelog
description: Every release of BLADE.
group: Project
order: 14
edit: false
---
END
# The headings of a release go below its name.
gh api --paginate repos/ryuzcorp/blade/releases --jq '.[] | select(.draft | not) |
    "\n## \(.name)\n\n[\(.published_at[:10])](\(.html_url))\n\n\(.body | gsub("\r"; "") | gsub("(?<start>^|\n)##"; "\(.start)###"))"' >>"$new"
cat "$new" >docs/changelog.md
