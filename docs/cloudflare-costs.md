# Cloudflare costs

What a match costs to run on Cloudflare, what the Free and $5 Workers Paid plans cover, and what is billed beyond them. Prices are from the live Cloudflare pricing pages read on 2026-12-19. Re-check them before relying on any number here:

- Workers: https://developers.cloudflare.com/workers/platform/pricing/
- Durable Objects: https://developers.cloudflare.com/durable-objects/platform/pricing/
- D1: https://developers.cloudflare.com/d1/platform/pricing/

## What is billed

| Product                 | Meter                                                               | Free plan            | Workers Paid ($5/month minimum)                    |
| ----------------------- | ------------------------------------------------------------------- | -------------------- | -------------------------------------------------- |
| Worker                  | Requests (a WebSocket upgrade is one; its messages are not)         | 100,000 / day        | 10 million / month, then $0.30 per million         |
| Worker                  | CPU time                                                            | 10 ms per invocation | 30 million ms / month, then $0.02 per million ms   |
| Durable Object          | Requests: HTTP, RPC calls, alarms, incoming WebSocket messages      | 100,000 / day        | 1 million / month, then $0.15 per million          |
| Durable Object          | Duration, wall clock at 128 MB, while active or unable to hibernate | 13,000 GB-s / day    | 400,000 GB-s / month, then $12.50 per million GB-s |
| Durable Object (SQLite) | Rows read                                                           | 5 million / day      | 25 billion / month, then $0.001 per million        |
| Durable Object (SQLite) | Rows written (each `setAlarm` and each delete is one)               | 100,000 / day        | 50 million / month, then $1.00 per million         |
| Durable Object (SQLite) | Stored data                                                         | 5 GB total           | 5 GB-month, then $0.20 per GB-month                |
| D1                      | Rows read                                                           | 5 million / day      | 25 billion / month, then $0.001 per million        |
| D1                      | Rows written                                                        | 100,000 / day        | 50 million / month, then $1.00 per million         |
| D1                      | Stored data                                                         | 5 GB total           | 5 GB included, then $0.75 per GB-month             |

Rules that matter for this app:

- Incoming WebSocket messages to a Durable Object are billed at 20 to 1 as requests. Outgoing messages and protocol pings are free.
- Each RPC method call on a Durable Object stub is one billed request.
- Duration is billed while the object is active, or idle but unable to hibernate. Pending timers and I/O keep it from hibernating. This is why batching trip announcements with a timer cost about 14 times the duration (see `decisions.md`, "Trips, duel buildings and rockets are announced at once").
- The Durable Object's CPU time is not a billed meter. The Worker's CPU time is.
- Overage is rounded up to the next billing unit (usually the next million) before the rate applies.
- Free plan limits reset at 00:00 UTC, and an operation past a limit fails. Paid allowances are monthly.
- D1 and Durable Object rows use the same rates and allowances. These tables treat the two products' meters as separate, as the pricing pages list them. Verify on the invoice.
- Storage is not a cost here. A room's Durable Object storage is deleted after the match, and D1 holds about 1.3 KB per match (about 2 KB with overhead), so 5 GB covers about 2.5 million matches. DO storage billing started in January 2026.

## Measured usage per match

One real run, from Cloudflare's GraphQL analytics (`bun run cf:analytics`): a 20-player match on dev with 20 socket bots, announcements at once (`MATCH_TRIP_ANNOUNCE_MS` 0, the default), window 2026-12-19 08:55 to 09:10 UTC. The match lasted 527 s.

| Meter                       | Per match | Source                                                                                                  |
| --------------------------- | --------: | ------------------------------------------------------------------------------------------------------- |
| DO requests (billing units) |   1,061.9 | 741 + 1 alarms, 22 HTTP, 241 RPC (19 room, 222 lobby), 2 lobby alarms, and 1,097 incoming messages / 20 |
| DO duration                 | 2.62 GB-s | room 17.4 s active (2.22 GB-s) and lobby 3.1 s (0.40 GB-s)                                              |
| DO rows read                |    10,030 | room 10,028, lobby 2                                                                                    |
| DO rows written             |     2,650 | room 2,628, lobby 22                                                                                    |
| Worker requests             |       267 | 245 fetches and 22 WebSocket upgrades                                                                   |
| Worker CPU                  |    664 ms | 598 ms and 66 ms                                                                                        |
| D1 rows read                |       176 |                                                                                                         |
| D1 rows written             |        30 |                                                                                                         |

Alarms are a large share of the rows written: about 740 per match, each one a request and a row written. The load tests now count them (`MATCH_STATS=1`, see `docs/load-tests.md`), so the per-statement report shows how many of the rows written are alarm rows.

## Cost per 1,000 matches, once the free allowance is spent

Every meter charged at its overage rate, with no allowance deducted:

| Product             | Meter        | Per 1,000 matches |
| ------------------- | ------------ | ----------------: |
| Durable Objects     | Requests     |            $0.159 |
| Durable Objects     | Duration     |            $0.033 |
| Durable Objects     | Rows read    |            $0.010 |
| Durable Objects     | Rows written |            $2.650 |
| **Durable Objects** |              |        **$2.852** |
| Workers             | Requests     |            $0.080 |
| Workers             | CPU time     |            $0.013 |
| **Workers**         |              |        **$0.093** |
| D1                  | Rows read    |           $0.0002 |
| D1                  | Rows written |            $0.030 |
| **D1**              |              |        **$0.030** |
| **Total**           |              |         **$2.98** |

Nitro (and Stealth) change little: a stealth trip is written in the same statement as any trip, and a Nitro costs two rows when used (the item and the roster row, plus an alarm set when it speeds up a trip). They are not in the measurement above.

That is about $0.003 per match. Durable Object rows written are 89% of it.

## Matches that fit in each plan

How many matches use up each meter's included amount. The lowest number in a column is the one that limits you.

| Meter           | Paid plan, per month | Free plan, per day |
| --------------- | -------------------: | -----------------: |
| DO requests     |              **941** |                 94 |
| DO duration     |              152,671 |              4,961 |
| DO rows read    |            2,492,522 |                498 |
| DO rows written |               18,867 |             **37** |
| Worker requests |               37,453 |                374 |
| Worker CPU      |               45,167 | see the note below |
| D1 rows read    |          142,045,454 |             28,409 |
| D1 rows written |            1,666,666 |              3,333 |

- **Free plan:** about 37 matches a day (about 1,100 a month), limited by Durable Object rows written. Past it, writes fail.
- **Paid plan:** 941 matches a month before the first overage, limited by Durable Object requests. The $5 minimum covers all of them.
- The Free plan allows 10 ms of CPU per Worker invocation. The measured p99 is 13 ms, so some invocations would be cut off there.

## Total monthly bill

The $5 minimum plus each meter's overage, counted per meter against its own allowance:

| Matches per month | Estimated bill |
| ----------------: | -------------: |
|             1,000 |          $5.01 |
|             5,000 |          $5.65 |
|            10,000 |          $6.44 |
|           100,000 |        $241.52 |
|         1,000,000 |      $2,881.66 |

Duration is a small line only because the room hibernates between messages. If something keeps a room awake (a timer, a pending promise), duration jumps and becomes the largest line. Batching trips at 1 s used 30.3 GB-s per match against 2.22 GB-s.

## How good these numbers are

- They come from one match. A human match will differ: people send fewer messages than bots and some matches end early. Message counts and alarms move the request and row lines.
- The lobby's 222 RPC calls in that window include the load test's own polling, so DO requests may be overstated. A pull of a quiet hour on real traffic would tighten it.
- Matches with room bots and no sockets cannot hibernate and cost much more duration (34 GB-s for one measured match).
- A duel choice that changes nothing (Attack over an empty choice) is no longer written; see `decisions.md`. In a local run, choices had been 17% of the room's SQL rows written, so the per-match rows above are now somewhat high. Re-measure to update them. Gear is no longer written either (98 more rows per game in the same run); see `decisions.md`.
- The biggest saving available is fewer alarms: about 740 per match, each one a request and a row written.

Re-measure with `bun run cf:analytics <from> <to>` after a load run (see `load-tests.md`), then update the per-match table and recompute.

- Local quick load run (5 matches of 20 players, fast pace, `MATCH_STATS=1`), per game, after the room's writes were cut further: 2,259 rows written (1,568 SQL plus 691 alarm), where the run before was 2,692 (2,002 plus 690). Arrivals into buildings with nothing to pick up are no longer written (121 arrival writes instead of 503), and a fighter leaving a duel is written once; see `decisions.md`. The per-match figures above predate these cuts and are about 16% high for rows written.
