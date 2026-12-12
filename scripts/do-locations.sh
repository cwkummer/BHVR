#!/bin/sh
# Usage: sh scripts/do-locations.sh [days]
# Lists the deployed Durable Objects that were active in the last <days> days (default 7) and the Cloudflare data
# center each one ran in, from Cloudflare's GraphQL analytics (durableObjectsPeriodicGroups, coloCode). Read only.
# Needs CLOUDFLARE_API_TOKEN (a token that can read account analytics and Workers) and CLOUDFLARE_ACCOUNT_ID, plus
# curl and jq. Analytics keep a limited history, so old or idle objects may not appear.
days="${1:-7}"
case "$days" in '' | *[!0-9]*) echo "usage: sh scripts/do-locations.sh [days]" >&2; exit 2 ;; esac
: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN}"
: "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"
command -v jq >/dev/null || { echo "jq is required" >&2; exit 2; }

api="https://api.cloudflare.com/client/v4"
auth="Authorization: Bearer $CLOUDFLARE_API_TOKEN"
end=$(date -u +%Y-%m-%dT%H:%M:%SZ)
start=$(date -u -d "@$(($(date -u +%s) - days * 86400))" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null ||
  date -u -v-"${days}"d +%Y-%m-%dT%H:%M:%SZ)

# Namespace id -> "Class (script)", so the output names Lobby and GameRoom instead of ids.
namespaces=$(curl -sf "$api/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/durable_objects/namespaces" -H "$auth") ||
  { echo "Could not list Durable Object namespaces (check the token and account id)" >&2; exit 1; }

query='query($a:String!,$s:Time!,$e:Time!){viewer{accounts(filter:{accountTag:$a}){durableObjectsPeriodicGroups(limit:10000,filter:{datetime_geq:$s,datetime_leq:$e},orderBy:[datetimeHour_ASC]){dimensions{coloCode namespaceId objectId name datetimeHour}}}}}'
body=$(jq -n --arg q "$query" --arg a "$CLOUDFLARE_ACCOUNT_ID" --arg s "$start" --arg e "$end" \
  '{query:$q,variables:{a:$a,s:$s,e:$e}}')
result=$(curl -sf "$api/graphql" -H "$auth" -H 'Content-Type: application/json' -d "$body") ||
  { echo "GraphQL analytics request failed" >&2; exit 1; }
if [ "$(printf '%s' "$result" | jq '.errors | length')" != "0" ]; then
  printf '%s' "$result" | jq -r '.errors[].message' >&2
  exit 1
fi

echo "Durable Objects active $start to $end"
printf '%s' "$result" | jq -r --argjson ns "$namespaces" '
  ($ns.result | map({key: .id, value: "\(.class) (\(.script))"}) | from_entries) as $names
  | [.data.viewer.accounts[0].durableObjectsPeriodicGroups[].dimensions]
  | group_by(.namespaceId + .objectId)
  | map({
      class: ($names[.[0].namespaceId] // .[0].namespaceId),
      name: (.[0].name // "-"),
      colos: (map(.coloCode) | unique | join(",")),
      first: .[0].datetimeHour,
      last: .[-1].datetimeHour
    })
  | sort_by(.class, .first)
  | (["CLASS", "NAME", "COLO", "FIRST SEEN", "LAST SEEN"],
     (.[] | [.class, .name, .colos, .first, .last]))
  | @tsv' | awk -F '\t' '{ printf "%-28s %-24s %-8s %-22s %s\n", $1, $2, $3, $4, $5 }'
