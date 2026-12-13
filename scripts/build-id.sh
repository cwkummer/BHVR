#!/bin/sh
# Usage: sh scripts/build-id.sh
# Prints the id of this build: the short commit it is built from, with "-dirty-<time>" added when the working tree has
# uncommitted changes (so two different builds of one commit never share an id). `deploy:dev` and `deploy:prod` put it in
# the client bundle (VITE_BUILD_ID) and on the Worker (BUILD_ID), and the client asks the player to reload when the two
# differ (docs/client.md, "Build version check"). Prints nothing outside a git checkout, which turns the check off.
set -eu
cd "$(dirname "$0")/.."
sha=$(git rev-parse --short=12 HEAD 2>/dev/null) || exit 0
if [ -n "$(git status --porcelain 2>/dev/null)" ]; then
  printf '%s-dirty-%s\n' "$sha" "$(date -u +%Y%m%dT%H%M%SZ)"
else
  printf '%s\n' "$sha"
fi
