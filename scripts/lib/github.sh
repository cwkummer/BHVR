# Shared by ci-watch.sh and ship-main.sh (sourced, not run). Needs the `gh` CLI (REST only).
#
# The repository: REPO if set, else "repository" in package.json (so a stale or recreated origin URL cannot break the
# GitHub requests), else the origin remote. Run from the repository root.
repo="${REPO:-$(sed -n 's/^[[:space:]]*"repository"[[:space:]]*:[[:space:]]*"github:\([^"]*\)".*/\1/p' package.json 2>/dev/null | head -1)}"
repo="${repo:-$(git remote get-url origin | sed -E 's#^.*github\.com[:/]##; s#\.git$##')}"

# Waits $1 seconds without sleep.
pause() { timeout "$1" tail -f /dev/null; }

# One GitHub API request on the repository: $1 is the path under repos/<repo>/, $2 the jq filter. A failed request is
# tried three times, five seconds apart, and then ends with gh's message (a renamed repository, a lost login) instead of
# waiting for an answer that never comes.
api() {
  tries=0
  while :; do
    out=$(gh api "repos/$repo/$1" --jq "$2" 2>&1) && { printf '%s\n' "$out"; return 0; }
    tries=$((tries + 1))
    if [ "$tries" -ge 3 ]; then
      echo "GitHub request for $repo failed: $out" >&2
      echo "If the repository was renamed, point origin at the new name (git remote set-url origin <url>) or set REPO=owner/name." >&2
      return 1
    fi
    pause 5
  done
}

# Prints the check suite id of the newest workflow run of commit $1 (on branch $2 when given, else on any branch other
# than `main`), waiting up to a minute for GitHub to register it after a push. Prints nothing if none appeared.
find_suite() {
  if [ -n "$2" ]; then
    query="actions/runs?head_sha=$1&branch=$2&per_page=1"
    pick='.workflow_runs[0].check_suite_id // ""'
  else
    query="actions/runs?head_sha=$1&per_page=100"
    pick='[.workflow_runs[] | select(.head_branch != "main")][0].check_suite_id // ""'
  fi
  n=0
  suite=$(api "$query" "$pick") || return 1
  while [ -z "$suite" ] && [ "$n" -lt 12 ]; do
    pause 5
    n=$((n + 1))
    suite=$(api "$query" "$pick") || return 1
  done
  printf '%s\n' "$suite"
}
