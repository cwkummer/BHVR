#!/bin/sh
# Usage: ALLOWED_COMMIT_EMAILS="a@example.com b@example.com" sh scripts/check-authors.sh [revision range]
# Fails if any commit in the range (default: all of HEAD's history) has an author or committer email that is not in
# ALLOWED_COMMIT_EMAILS (separated by spaces or commas, case ignored). In CI the list comes from the GitHub Actions
# repository variable of the same name, so no address is committed. An empty list is an error, so a missing variable
# cannot let every commit through. Needs the full history (a shallow clone only checks what it has).
range="${1:-HEAD}"
allowed=$(printf '%s' "${ALLOWED_COMMIT_EMAILS:-}" | tr ',[:upper:]' ' [:lower:]')
if [ -z "$(printf '%s' "$allowed" | tr -d ' ')" ]; then
  echo "ALLOWED_COMMIT_EMAILS is empty: set it (in CI, as a repository variable) to the allowed commit emails" >&2
  exit 2
fi

if [ "$(git rev-parse --is-shallow-repository)" = "true" ]; then
  echo "Warning: this clone is shallow, so older commits are not checked (git fetch --unshallow to check them all)." >&2
fi

lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
# The log is read first, so a range git cannot resolve fails here instead of looking like a clean history.
log=$(git log --format='%h %ae %ce' "$range") || { echo "Could not read the commits in $range." >&2; exit 2; }
bad=$(printf '%s\n' "$log" | while read -r sha author committer; do
  for entry in "author $author" "committer $committer"; do
    role=${entry%% *}
    email=$(lower "${entry#* }")
    case " $allowed " in
      *" $email "*) ;;
      *) echo "$sha $role $email" ;;
    esac
  done
done)

if [ -n "$bad" ]; then
  echo "Commits with an author or committer email that is not allowed:" >&2
  printf '%s\n' "$bad" >&2
  echo "Fix the identity (git config user.name / user.email) and rewrite those commits; see docs/contributing.md." >&2
  exit 1
fi
echo "All commits in $range use allowed author and committer emails."
