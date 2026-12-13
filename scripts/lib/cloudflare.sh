# Shared by cf-analytics.sh and do-locations.sh (sourced, not run). Read-only calls to Cloudflare's API.
# Needs CLOUDFLARE_API_TOKEN (a token that can read account analytics and Workers) and CLOUDFLARE_ACCOUNT_ID, plus curl and jq.
: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN}"
: "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"
command -v jq >/dev/null || { echo "jq is required" >&2; exit 2; }

api="https://api.cloudflare.com/client/v4"
auth="Authorization: Bearer $CLOUDFLARE_API_TOKEN"

# The UTC time $1 seconds ago, as 2026-12-12T13:00:00Z (GNU date, else BSD date).
iso_ago() { date -u -d "@$(($(date -u +%s) - $1))" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v-"$1"S +%Y-%m-%dT%H:%M:%SZ; }

# The account's Durable Object namespaces (JSON), so output can name Lobby and GameRoom instead of ids.
namespaces=$(curl -sf "$api/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/durable_objects/namespaces" -H "$auth") ||
  { echo "Could not list Durable Object namespaces (check the token and account id)" >&2; exit 1; }

# Sends a GraphQL analytics request ($1 is the JSON body), prints the result, and exits with the API's messages if it failed.
graphql() {
  result=$(curl -sf "$api/graphql" -H "$auth" -H 'Content-Type: application/json' -d "$1") ||
    { echo "GraphQL analytics request failed" >&2; exit 1; }
  if [ "$(printf '%s' "$result" | jq '.errors | length')" != "0" ]; then
    printf '%s' "$result" | jq -r '.errors[].message' >&2
    exit 1
  fi
  printf '%s' "$result"
}
