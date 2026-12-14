#!/bin/sh
# Usage: sh scripts/remote-bots.sh secret <file> | seed <count> | status | clear
# Prepares the deployed dev Worker (bhvr-rpg-game, D1 rpg-global-db-dev) for the full-match load test's LOAD_TARGET mode.
# Dev only: there is no way to point it at prod. Every command but status changes the remote dev deployment.
#
#   secret <file>  Generates a new random JWT_SECRET, writes it to <file> (mode 600; keep it out of git) and sets it on the
#                  dev Worker. Everyone signed in to dev is signed out (they sign in with Google again).
#   seed <count>   Adds bot users loadbot0 .. loadbot<count-1> to dev D1 (existing ones are kept) and takes every bot out
#                  of any match it was left in.
#   status         Counts the bot users, those still in a match, and the matches of the last day by status.
#   clear          Deletes every bot user. Their finished matches stay in the matches table.
#
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (as for deploy:dev). See docs/load-tests.md (Against the deployed dev Worker).
set -eu
db="rpg-global-db-dev"
start_dir=$PWD
cd "$(dirname "$0")/../apps/server"
export WRANGLER_SEND_METRICS=false

d1() { bunx wrangler d1 execute "$db" --remote --command "$1"; }

case "${1:-}" in
  secret)
    file="${2:?usage: sh scripts/remote-bots.sh secret <file>}"
    case "$file" in /*) ;; *) file="$start_dir/$file" ;; esac
    umask 077
    openssl rand -hex 32 | tr -d '\n' > "$file"
    bunx wrangler secret put JWT_SECRET --env="" < "$file"
    echo "JWT_SECRET replaced on the dev Worker; the value is in $file"
    ;;
  seed)
    count="${2:?usage: sh scripts/remote-bots.sh seed <count>}"
    case "$count" in '' | *[!0-9]*) echo "count must be a number" >&2; exit 2 ;; esac
    [ "$count" -ge 1 ] && [ "$count" -le 2000 ] || { echo "count must be 1 to 2000" >&2; exit 2; }
    # One INSERT per 500 bots: D1 refuses a single statement over 100 KB, which 2000 bots in one would pass.
    inserts=$(awk -v n="$count" 'BEGIN {
      for (i = 0; i < n; i++) {
        if (i % 500 == 0) printf "%sINSERT OR IGNORE INTO users (id, google_sub, email, username, username_key) VALUES ", (i ? ";" : "")
        printf "%s(\x27loadbot%d\x27,\x27sub-loadbot%d\x27,\x27loadbot%d@example.test\x27,\x27Loadbot%d\x27,\x27loadbot%d\x27)", (i % 500 ? "," : ""), i, i, i, i, i
      }
      printf ";"
    }')
    d1 "$inserts UPDATE users SET match_id = NULL WHERE id LIKE 'loadbot%';"
    ;;
  status)
    d1 "SELECT COUNT(*) AS bots, SUM(match_id IS NOT NULL) AS in_a_match FROM users WHERE id LIKE 'loadbot%'; SELECT status, COUNT(*) AS matches FROM matches WHERE created_at > (strftime('%s','now') - 86400) * 1000 GROUP BY status;"
    ;;
  clear)
    d1 "DELETE FROM users WHERE id LIKE 'loadbot%';"
    ;;
  *)
    echo "usage: sh scripts/remote-bots.sh secret <file> | seed <count> | status | clear" >&2
    exit 2
    ;;
esac
