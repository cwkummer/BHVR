#!/bin/sh
# Usage: sh scripts/ship-main.sh <sha> [branch]
# Waits for the branch CI of one commit (its newest workflow run on `branch`, or on any branch but `main` when none is
# named; gives up if no run appears within a minute). Only if every check succeeded and `main` can be fast-forwarded to
# it, pushes the commit to `main`, then watches the `main` CI and confirms `origin/main` equals the commit. Never forces or merges.
# Skipped jobs count as green: on a branch the "Deploy to dev" job is skipped (it runs only on `main`), and on `main` the
# workflow skips the checks the branch run already passed.
# Needs the `gh` CLI (REST only). Meant to run as a background task. The repository comes from `repository` in
# package.json, else the `origin` remote; set REPO=owner/name to override.
# Exits 1 if GitHub requests keep failing (three tries) or the push to `main` is refused.
[ -n "$1" ] || { echo "usage: sh scripts/ship-main.sh <sha> [branch]" >&2; exit 2; }
dir=$(cd "$(dirname "$0")" && pwd)
cd "$dir/.." || exit 1
. "$dir/lib/github.sh"
# The final check compares full hashes, so a short one is resolved first.
SHA=$(git rev-parse --verify --quiet "$1^{commit}") || { echo "$1 is not a commit in this repository." >&2; exit 2; }

# The commit's branch run: only its check runs count, and the run itself must have completed (a run cancelled by a newer
# push is not green).
suite=$(find_suite "$SHA" "$2") || exit 1
[ -n "$suite" ] || { echo "No branch CI run for $SHA appeared within a minute: main NOT pushed." >&2; exit 1; }
run_status='[.workflow_runs[] | select(.check_suite_id == '"$suite"')][0] | "\(.status) \(.conclusion)"'
while :; do
  state=$(api "actions/runs?head_sha=$SHA&per_page=100" "$run_status") || exit 1
  [ "${state%% *}" = completed ] && break
  pause 5
done
checks() { api "commits/$SHA/check-runs?per_page=100" "{check_runs: [.check_runs[] | select(.check_suite.id == $suite)]} | $1"; }
echo "Branch CI for $SHA:"
summary=$(checks '.check_runs[] | "  \(.name): \(.conclusion)  \(.started_at) -> \(.completed_at)"') || exit 1
printf '%s\n' "$summary"
total=$(checks '.check_runs | length') || exit 1
bad=$(checks '[.check_runs[] | select(.conclusion != "success" and .conclusion != "skipped")] | length') || exit 1
if [ "$total" = 0 ] || [ "$bad" != 0 ]; then
  echo "Branch CI is not green: main NOT pushed."; exit 1
fi
git fetch -q origin main
if ! git merge-base --is-ancestor origin/main "$SHA"; then
  echo "main is not an ancestor of $SHA: not a fast-forward, main NOT pushed."; exit 1
fi
pushed=$(git push origin "$SHA:refs/heads/main" 2>&1) || { echo "$pushed" | tail -3; echo "Push to main failed."; exit 1; }
printf '%s\n' "$pushed" | tail -2
# Wait up to a minute for the `main` run to register before watching it. If none appears (the push changed nothing, so
# no run started), watch what exists.
main_runs() { gh api "repos/$repo/actions/runs?head_sha=$SHA&branch=main&per_page=1" --jq '.total_count' 2>/dev/null || echo 0; }
n=0
found=$(main_runs)
while [ "$found" = 0 ] && [ "$n" -lt 12 ]; do pause 5; n=$((n + 1)); found=$(main_runs); done
echo "Main CI for $SHA:"
if [ "$found" != 0 ]; then
  sh "$dir/ci-watch.sh" "$SHA" main || exit 1
else
  echo "No new main run appeared within a minute: showing the runs that exist."
  sh "$dir/ci-watch.sh" "$SHA" || exit 1
fi
git fetch -q origin main
echo "origin/main is $(git rev-parse origin/main); commit is $SHA"
[ "$(git rev-parse origin/main)" = "$SHA" ] && echo "main is up to date with the commit."
