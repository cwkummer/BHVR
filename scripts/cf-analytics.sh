#!/bin/sh
# Usage: sh scripts/cf-analytics.sh [minutes | <from> [<to>]] [--json]
# Read only. Reports what a deployed Worker, its Durable Objects and its D1 database did in a time window, from Cloudflare's
# GraphQL analytics: per object (location, billed active time and GB-s, CPU, SQLite rows, WebSocket messages and
# connections, memory, errors), per object and minute (to see when a room was awake), Durable Object invocations by type,
# the Worker's own invocations, and the D1 queries that took longest.
#   minutes        the last <minutes> minutes (default 60)
#   <from> [<to>]  an ISO 8601 UTC window, e.g. 2026-12-12T13:00:00Z (to defaults to now)
#   --json         print the raw GraphQL result instead of the tables
# Settings: CF_WORKER (default bhvr-rpg-game, the dev Worker), CF_D1_NAME (default rpg-global-db-dev). Needs
# CLOUDFLARE_API_TOKEN (account analytics read), CLOUDFLARE_ACCOUNT_ID, curl and jq. Three API requests per run.
# Most datasets are sampled, so small counts are estimates; analytics arrive a few minutes late. See README.md (Deployment: Analytics).
set -eu
: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN}"
: "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"
command -v jq >/dev/null || { echo "jq is required" >&2; exit 2; }
worker="${CF_WORKER:-bhvr-rpg-game}"
d1_name="${CF_D1_NAME:-rpg-global-db-dev}"

json=0
from=""
to=""
for arg in "$@"; do
  case "$arg" in
    --json) json=1 ;;
    *) if [ -z "$from" ]; then from="$arg"; else to="$arg"; fi ;;
  esac
done

iso_ago() { date -u -d "@$(($(date -u +%s) - $1))" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v-"$1"S +%Y-%m-%dT%H:%M:%SZ; }
end=$(date -u +%Y-%m-%dT%H:%M:%SZ)
case "${from:-60}" in
  *[!0-9]*) start="$from"; end="${to:-$end}" ;;
  *) start=$(iso_ago $((${from:-60} * 60))) ;;
esac

api="https://api.cloudflare.com/client/v4"
auth="Authorization: Bearer $CLOUDFLARE_API_TOKEN"
namespaces=$(curl -sf "$api/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/durable_objects/namespaces" -H "$auth") ||
  { echo "Could not list Durable Object namespaces (check the token and account id)" >&2; exit 1; }
d1_id=$(curl -sf "$api/accounts/$CLOUDFLARE_ACCOUNT_ID/d1/database?name=$d1_name" -H "$auth" |
  jq -r --arg n "$d1_name" '[.result[] | select(.name == $n) | .uuid][0] // ""') ||
  { echo "Could not look up the D1 database $d1_name" >&2; exit 1; }

query='query($a:String!,$s:Time!,$e:Time!,$w:String!,$d:String!){viewer{accounts(filter:{accountTag:$a}){
obj:durableObjectsPeriodicGroups(limit:1000,filter:{datetime_geq:$s,datetime_leq:$e}){dimensions{namespaceId objectId coloCode} sum{activeTime cpuTime duration rowsRead rowsWritten inboundWebsocketMsgCount outboundWebsocketMsgCount subrequests exceededCpuErrors exceededMemoryErrors fatalInternalErrors} max{activeWebsocketConnections memoryUsageBytes}}
min:durableObjectsPeriodicGroups(limit:5000,filter:{datetime_geq:$s,datetime_leq:$e},orderBy:[datetimeMinute_ASC]){dimensions{namespaceId objectId datetimeMinute} sum{activeTime cpuTime outboundWebsocketMsgCount rowsWritten} max{activeWebsocketConnections}}
inv:durableObjectsInvocationsAdaptiveGroups(limit:1000,filter:{datetime_geq:$s,datetime_leq:$e}){dimensions{namespaceId type status} sum{requests errors wallTime} quantiles{cpuTimeP50 cpuTimeP99 wallTimeP50 wallTimeP99}}
wrk:workersInvocationsAdaptive(limit:1000,filter:{datetime_geq:$s,datetime_leq:$e,scriptName:$w}){dimensions{eventType status} sum{requests errors cpuTimeUs duration} quantiles{cpuTimeP50 cpuTimeP99 wallTimeP50 wallTimeP99}}
d1:d1QueriesAdaptiveGroups(limit:15,filter:{datetime_geq:$s,datetime_leq:$e,databaseId:$d},orderBy:[sum_queryDurationMs_DESC]){count dimensions{query} sum{queryDurationMs rowsRead rowsWritten} quantiles{queryDurationMsP50 queryDurationMsP95}}
}}}'
body=$(jq -n --arg q "$query" --arg a "$CLOUDFLARE_ACCOUNT_ID" --arg s "$start" --arg e "$end" --arg w "$worker" \
  --arg d "$d1_id" '{query:$q,variables:{a:$a,s:$s,e:$e,w:$w,d:$d}}')
result=$(curl -sf "$api/graphql" -H "$auth" -H 'Content-Type: application/json' -d "$body") ||
  { echo "GraphQL analytics request failed" >&2; exit 1; }
if [ "$(printf '%s' "$result" | jq '.errors | length')" != "0" ]; then
  printf '%s' "$result" | jq -r '.errors[].message' >&2
  exit 1
fi
if [ "$json" = 1 ]; then printf '%s\n' "$result"; exit 0; fi

# Durable Objects of this Worker only, named by class.
printf '%s' "$result" | jq -r --argjson ns "$namespaces" --arg w "$worker" --arg s "$start" --arg e "$end" --arg d1 "$d1_name" '
  ($ns.result | map(select(.script == $w)) | map({key: .id, value: .class}) | from_entries) as $cls
  | .data.viewer.accounts[0] as $r
  | def s(us): (us / 1e6 * 10 | round / 10);
    def ms(us): (us / 1e3 * 10 | round / 10);
    def row: map(tostring) | join("\t");
  "Worker \($w), \($s) to \($e)",
  "",
  "DURABLE OBJECTS (billed duration = active time x 128 MB)",
  (["class","object","colo","active_s","GB_s","cpu_ms","rows_rd","rows_wr","ws_out","ws_max","mem_MB","errors"] | row),
  ($r.obj[] | select($cls[.dimensions.namespaceId]) | [$cls[.dimensions.namespaceId], .dimensions.objectId[0:8],
    .dimensions.coloCode, s(.sum.activeTime), (.sum.duration * 100 | round / 100), ms(.sum.cpuTime), .sum.rowsRead,
    .sum.rowsWritten, .sum.outboundWebsocketMsgCount, .max.activeWebsocketConnections,
    (.max.memoryUsageBytes / 1048576 * 10 | round / 10),
    (.sum.exceededCpuErrors + .sum.exceededMemoryErrors + .sum.fatalInternalErrors)] | row),
  "",
  "PER MINUTE (active_s near 60 = awake the whole minute; low with sockets open = hibernating)",
  (["minute","class","object","active_s","cpu_ms","ws_out","ws_max","rows_wr"] | row),
  ($r.min[] | select($cls[.dimensions.namespaceId]) | [.dimensions.datetimeMinute[11:16], $cls[.dimensions.namespaceId],
    .dimensions.objectId[0:8], s(.sum.activeTime), ms(.sum.cpuTime), .sum.outboundWebsocketMsgCount,
    .max.activeWebsocketConnections, .sum.rowsWritten] | row),
  "",
  "DURABLE OBJECT INVOCATIONS (http = socket upgrades, wall time spans the connection; hibernation = WebSocket messages that woke or reached the object; jsrpc = calls from the Worker or another object)",
  (["class","type","status","requests","errors","cpu_p50_ms","cpu_p99_ms","wall_p50_ms","wall_p99_ms"] | row),
  ($r.inv | map(select($cls[.dimensions.namespaceId])) | sort_by($cls[.dimensions.namespaceId], .dimensions.type)[] |
    [$cls[.dimensions.namespaceId], .dimensions.type, .dimensions.status, .sum.requests, .sum.errors,
     ms(.quantiles.cpuTimeP50), ms(.quantiles.cpuTimeP99), ms(.quantiles.wallTimeP50), ms(.quantiles.wallTimeP99)] | row),
  "",
  "WORKER INVOCATIONS",
  (["event","status","requests","errors","cpu_total_ms","cpu_p50_ms","cpu_p99_ms","wall_p50_ms","wall_p99_ms"] | row),
  ($r.wrk[] | [.dimensions.eventType, .dimensions.status, .sum.requests, .sum.errors, ms(.sum.cpuTimeUs),
    ms(.quantiles.cpuTimeP50), ms(.quantiles.cpuTimeP99), ms(.quantiles.wallTimeP50), ms(.quantiles.wallTimeP99)] | row),
  "",
  "D1 \($d1): QUERIES BY TOTAL TIME (top 15)",
  (["count","total_ms","p50_ms","p95_ms","rows_rd","rows_wr","query"] | row),
  ($r.d1[] | [.count, (.sum.queryDurationMs * 100 | round / 100), .quantiles.queryDurationMsP50,
    .quantiles.queryDurationMsP95, .sum.rowsRead, .sum.rowsWritten, (.dimensions.query | gsub("\\s+"; " ") | .[0:90])] | row)
' | awk -F '\t' 'NF <= 1 { print; next } { for (i = 1; i <= NF; i++) printf "%-*s", (i == NF ? 0 : 13), $i; print "" }'
