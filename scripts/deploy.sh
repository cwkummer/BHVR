#!/bin/sh
# Usage: sh scripts/deploy.sh <dev|prod> [--dry-run]
# The steps that put a build on a Worker, shared by `bun run deploy:dev`, `bun run deploy:prod` and the "Deploy to dev" job
# in CI: apply the D1 migrations, build the client with the build id, and deploy the Worker with the same id. The checks that
# come before (typecheck, tests) are the callers' business. BUILD_ID in the environment is used as the id; without it the
# id comes from scripts/build-id.sh (see docs/client.md, "Build version check").
#
# With --dry-run nothing remote is touched: the migrations are skipped and wrangler only bundles and validates the Worker.
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (not for a dry run) and, for the client, VITE_GOOGLE_CLIENT_ID.
set -eu
cd "$(dirname "$0")/.."
target="${1:-}"
dry_run="${2:-}"
case "$target" in
  dev) set -- --env="" ;;
  prod) set -- --env prod ;;
  *) echo "usage: sh scripts/deploy.sh <dev|prod> [--dry-run]" >&2; exit 2 ;;
esac
case "$dry_run" in
  "" | --dry-run) ;;
  *) echo "usage: sh scripts/deploy.sh <dev|prod> [--dry-run]" >&2; exit 2 ;;
esac

BUILD_ID="${BUILD_ID:-$(sh scripts/build-id.sh)}"
export BUILD_ID

[ -n "$dry_run" ] || bun run "db:migrate:$target"
VITE_BUILD_ID="$BUILD_ID" bun --filter client build
cd apps/server
# "$@" is the wrangler environment flag chosen above; an empty BUILD_ID (outside a git checkout) turns the check off.
bunx wrangler deploy "$@" --var "BUILD_ID:$BUILD_ID" ${dry_run:+"$dry_run"}
