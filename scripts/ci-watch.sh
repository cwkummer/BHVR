#!/bin/sh
# Usage: sh scripts/ci-watch.sh <sha> [branch]
# Waits until every check run on a commit has completed (or been cancelled), then prints each job's result with its
# start and end times. With a branch, only that branch's run counts: the commit's newest workflow run on that branch,
# so a commit pushed to both a branch and `main` reports each separately. For failed jobs it also prints the failing test names and error lines from the job log.
# Needs the `gh` CLI (REST only). Meant to run as a background task after a push. The repository comes from `repository`
# in package.json, else the `origin` remote; set REPO=owner/name to override. Exits 1 if GitHub requests keep failing (three tries).
sha="$1"
branch="$2"
[ -n "$sha" ] || { echo "usage: sh scripts/ci-watch.sh <sha> [branch]" >&2; exit 2; }
dir=$(cd "$(dirname "$0")" && pwd)
cd "$dir/.." || exit 1
. "$dir/lib/github.sh"

# The commit's check runs, as {check_runs: [...]}, limited to one branch's run when a branch is given; $1 is applied to it.
runs() { api "commits/$sha/check-runs?per_page=100" "{check_runs: [.check_runs[]$filter]} | $1"; }

# With a branch, find that branch's workflow run for the commit (its check suite holds the run's jobs).
filter=""
if [ -n "$branch" ]; then
  suite=$(find_suite "$sha" "$branch") || exit 1
  [ -n "$suite" ] || { echo "No CI run for $sha on $branch appeared within a minute." >&2; exit 1; }
  filter=" | select(.check_suite.id == $suite)"
fi
# Give GitHub up to a minute to register the runs after a push.
n=0
total=$(runs '.check_runs | length') || exit 1
while [ "$total" = "0" ] && [ "$n" -lt 12 ]; do pause 5; n=$((n + 1)); total=$(runs '.check_runs | length') || exit 1; done
# A job that needs others (the deploy on `main`) has no check until they finish, so "every check is done" can be true
# while the run still has a job to start. Wait for the workflow runs themselves to complete as well, then for every check.
run_query="actions/runs?head_sha=$sha&per_page=100${branch:+&branch=$branch}"
running() { api "$run_query" '[.workflow_runs[] | select(.status != "completed")] | length'; }
checks_open() { runs '[.check_runs[] | select(.status != "completed")] | length'; }
open=$(checks_open) || exit 1
active=$(running) || exit 1
until [ "$open" = "0" ] && [ "$active" = "0" ]; do
  pause 10
  active=$(running) || exit 1
  open=$(checks_open) || exit 1
done

summary=$(runs '.check_runs[] | "\(.name): \(.conclusion)  \(.started_at) -> \(.completed_at)"') || exit 1
[ -z "$summary" ] || printf '%s\n' "$summary"
failed=$(runs '.check_runs[] | select(.conclusion == "failure") | .id') || exit 1
for id in $failed; do
  echo "--- failure details (job $id)"
  gh api "repos/$repo/actions/jobs/$id/logs" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' \
    | grep -E "===== FAIL|\(fail\)|^[0-9TZ:.-]+ error:|FAILED:|error TS" | cut -c1-220 | head -25
done
