# Configuration

Everything the Worker and the client read from their environment, with defaults and allowed values. None of the optional variables is set in `apps/server/wrangler.jsonc`: the defaults live in code, so a deployment runs the real game unless someone overrides a value on purpose. Tests and load tests set them through `startServer` (see [integration-tests.md](integration-tests.md)).

## Secrets

| Name               | Where                                                                | What                                                                                                                                |
| ------------------ | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `JWT_SECRET`       | `apps/server/.dev.vars` locally, `wrangler secret put` when deployed | Signs session JWTs and WebSocket tickets. At least 32 characters; the Worker refuses to issue tokens with a shorter or missing one. |
| `GOOGLE_CLIENT_ID` | the same                                                             | The Google OAuth client id that ID tokens must be issued for.                                                                       |

Never commit either. `.dev.vars` is git-ignored.

## Client build

| Name                    | Where                                                     | What                                                                                                                                                                                         |
| ----------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_BUILD_ID`         | the environment of the build; `scripts/deploy.sh` sets it | The id of this build (`scripts/build-id.sh`), compiled into the bundle. The page asks for a reload when the server reports a different one. Unset in development, which turns the check off. |
| `VITE_GOOGLE_CLIENT_ID` | `apps/client/.env.local`, or the environment of the build | The same Google client id, compiled into the bundle. Without it the sign-in screen shows "Missing VITE_GOOGLE_CLIENT_ID".                                                                    |

## Match settings (`MATCH_*`)

Read by `matchConfigFromEnv` in `apps/server/src/match-config.ts`. Each must be a whole number in its range; anything missing, empty or out of range falls back to the default, so a typo never breaks a deployment, it is just ignored. The lobby and each match room read these once, when the Durable Object starts (a deploy restarts them), not on every request or alarm.

| Variable                     | Default | Range           | What                                                                                                                                               |
| ---------------------------- | ------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MATCH_SIZE`                 | 20      | 10 or 20        | The game size the server is launched with. It sets the player limits below and the map: 64 buildings (8 × 8) for 10 players, 121 (11 × 11) for 20. |
| `MATCH_MAX_PLAYERS`          | size    | 2 to 20         | Test setting. Most players in a match; a queue never starts a match with more. Defaults to `MATCH_SIZE`.                                           |
| `MATCH_MIN_PLAYERS`          | size    | 2 to 20         | Test setting. Fewest players that may start a match; never above the maximum. Defaults to `MATCH_SIZE`. It lets a match start with fewer players.  |
| `MATCH_START_WAIT_SECONDS`   | 10      | 0 to 3600       | The "game is about to start" countdown, from the moment the minimum is queued (the game size, so a full queue). Tests set it lower, or 0.          |
| `MATCH_MAX_MINUTES`          | 20      | 1 to 1440       | The match time limit; when it runs out the survivors share first place.                                                                            |
| `MATCH_NO_SHOW_SECONDS`      | 30      | 1 to 3600       | A roster player who never connects forfeits this long after the start.                                                                             |
| `MATCH_ABSENT_SECONDS`       | 60      | 1 to 3600       | A player who drops forfeits after being away this long.                                                                                            |
| `MATCH_SOCKET_SILENCE_MS`    | 15000   | 200 to 300000   | A socket silent this long (no ping) is closed and its player counted as away.                                                                      |
| `MATCH_LIVENESS_CHECK_MS`    | 5000    | 50 to 60000     | How often the room looks for silent sockets while any are open.                                                                                    |
| `MATCH_NITRO_MS`             | 30000   | 100 to 3600000  | How long a Nitro lasts once used (trips take two thirds of the time meanwhile).                                                                    |
| `MATCH_FINALIZE_RETRY_MS`    | 5000    | 50 to 60000     | How long a finished match waits before trying again to record its result in D1.                                                                    |
| `MATCH_TRAVEL_STEP_MS`       | 5000    | 10 to 60000     | One cell of a trip's straight-line distance (a diagonal neighbour takes √2 times as long); a fled duel's trip too.                                 |
| `MATCH_TRIP_ANNOUNCE_MS`     | 0       | 0 to 60000      | Trips, rockets and duel buildings are announced in batches this often (ms); 0 (the default) announces each at once.                                |
| `MATCH_DUEL_AVOID_DELAY_MS`  | 3000    | 0 to 60000      | Extra trip time for a player who walked into a building with a running duel and leaves before it ends; 0 turns it off.                             |
| `MATCH_ALARM_TICK_MS`        | 0 (off) | 0 to 5000       | Rounds the room's alarm up to the next multiple, so events in one tick share an alarm. Off by default; see [decisions.md](decisions.md).           |
| `MATCH_BUILDINGS_PER_PLAYER` | 6       | 1 to 8          | The least buildings on the map for each player; the count is rounded up to fill the grid. A test setting; the game uses 6.                         |
| `MATCH_ORDERED_START`        | off     | `1` turns it on | Test knob: players start in buildings 0, 1, 2… in roster order instead of spread evenly across the map.                                            |

## Duel timing (`DUEL_*`)

Read by `duelConfigFromEnv` in `apps/server/src/room/duels.ts`. Each is checked on its own; anything invalid keeps the default.

| Variable               | Default | Range       | What                                                                                      |
| ---------------------- | ------- | ----------- | ----------------------------------------------------------------------------------------- |
| `DUEL_ROUND_MS`        | 2750    | 50 to 60000 | The length of a duel round.                                                               |
| `DUEL_ACTION_GRACE_MS` | 250     | 0 to 5000   | How long after the round's end a late choice still counts. 0 means late choices never do. |

`DUEL_PAUSE_ENABLED` is not a timing: `1` lets real players pause their duels (a Pause button on the duel screen). It is set in the top-level `vars` of `wrangler.jsonc`, so it is on in dev and absent in prod (environments do not inherit `vars`). Anything but `1` leaves it off. Accounts with an `@example.test` email (the test and load-test bots) can never pause. See `docs/decisions.md`.

The other duel numbers (stat arrays, damage, hit points) are in `shared/duel-config.ts` and are not configurable per deployment. That includes the flee rules: `FLEE_FROM_ROUND` (3: Flee cannot be chosen before this round), and `ROOM_BOT_ATTACK_DICE` and `ROOM_BOT_DEFENSE_DICE` (5 each: the dice a fill-queue bot rolls when it attacks or defends against a non-bot, 6 against another fill-queue bot) and `FLEE_FIRST_CHANCE_PCT` (50: the first attempt works this often; the next always works).

## Items (`shared/item-config.ts`)

Every item number is in `ITEM_CONFIG` and is not configurable per deployment: change it in the file. The rules that use it are in `apps/server/src/room/items.ts`.

| Setting                                                                         | Default                                                                                                         | What                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lootSlots(rng)`, `GEAR_CHANCE_PCT`, `CONSUMABLE_CHANCE_PCT`                    | a gear slot 75% and a consumable slot 75%, rolled separately (two draws)                                        | Called once per building when the match is created: one loot item per entry it returns, so a building holds none, one or both. It gets the random source, so another formula can return any number of slots (for example `rng.nextInt(3) + 1`).                                                 |
| `GEAR_KIND_WEIGHTS`                                                             | weapon 1, armor 1                                                                                               | What a gear slot holds.                                                                                                                                                                                                                                                                         |
| `WEAPON_BONUS_WEIGHTS`, `ARMOR_BONUS_WEIGHTS`                                   | +1/+2/+3 at 50/35/15, +1/+2 at 60/40                                                                            | The bonus of a weapon or armor. A player's total stops at `DUEL_CONFIG.WEAPON_MAX` (7) and `ARMOR_MAX` (5).                                                                                                                                                                                     |
| `CONSUMABLE_FAMILY_WEIGHTS`, `HEAL_SIZE_WEIGHTS`, `HEAL_DICE`, `HEAL_DIE_SIDES` | heal 70, haste 10, chicken 10, rocket 10 (70/10/10/10%); minor 50, medium 35, large 15; 3, 6, 9 four-sided dice | What a consumable slot holds, and how many hit points a heal restores (3d4, 6d4, 9d4).                                                                                                                                                                                                          |
| `STACK_MAX`                                                                     | minor heal 3, medium heal 4, large heal 5, haste 2, chicken 2, rocket 2                                         | The most a player carries of each consumable kind.                                                                                                                                                                                                                                              |
| `ROCKET`                                                                        | `RANGE_STEPS` 2, `SPEED_MULTIPLIER` 5, `DAMAGE_DICE` 5 of `DAMAGE_DIE_SIDES` 4                                  | How far a rocket reaches (steps in any direction), how many times faster than a trip its flight on the screens is (a one-step rocket flies for 1 s at the production pace; the flight is only for show), and its damage in hit points (5d4, dealt when it is fired, ignoring damage reduction). |
| `USES_PER_ROUND`                                                                | 1                                                                                                               | Consumables a player may use in one round of a duel.                                                                                                                                                                                                                                            |
| `DEFEAT_LOOT`                                                                   | 1 weapon, 1 armor, 2 consumables                                                                                | What is drawn at random from a player who loses a duel or forfeits: the winner takes what they can carry, the rest of the draw goes into the building, and the loser's other items are lost.                                                                                                    |

Weights are whole numbers, and a table's weights need not add up to 100. Each loot item is one row written in the room's SQLite when the match is created, and each pickup is another, so more loot costs writes (see [decisions.md](decisions.md), "Items").

## Diagnostics

| Variable      | Default | What                                                                                                                                                                                                                                                            |
| ------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MATCH_STATS` | off     | `1` makes each room log one `[match-stats]` line when its match ends (messages, storage rows, alarm rows, trips, duels, rounds) and every D1 statement log `[d1] read` or `[d1] write`. The full-match load test turns it on. It changes nothing the game does. |

## Bindings in `wrangler.jsonc`

| Binding          | What                                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DB`             | The global D1 database (`rpg-global-db-dev`, or `rpg-global-db-prod` with `--env prod`).                                                            |
| `GAME_ROOM`      | The `GameRoom` Durable Object namespace: one object per match.                                                                                      |
| `LOBBY`          | The `Lobby` Durable Object namespace: one object per region.                                                                                        |
| `AUTH_LIMITER`   | Sign-in rate limit per client IP: 10 a minute.                                                                                                      |
| `TICKET_LIMITER` | Rate limit per user and route, 120 a minute each, for joining (the lobby is polled once a second), renaming, leaving the queue and leaving a match. |

Rate-limit bindings are not inherited by environments, so the `prod` section repeats them with its own `namespace_id`s. Both limiters fail open: if the limiter itself errors, the request is allowed.

## URLs

Both environments set `workers_dev: true` and `preview_urls: false`, each in its own section because environments do not inherit them. With no custom domain or route, the `workers.dev` address is the only URL: `bhvr-rpg-game.cwkummer.workers.dev` for dev and `bhvr-rpg-game-prod.cwkummer.workers.dev` for prod. Per-version preview URLs stay off: Google sign-in rejects origins that are not listed on the OAuth client, and a preview would use the live D1 database. When prod gets a custom domain, set its `workers_dev` to `false` so it has one address.

## Where the test settings come from

The integration and load tests start the Worker with shortened timers, from `apps/server/integration/support/pace.ts`. The fast pace is a tenth of production with floors on timers that would break below them. When you add a timer to the server, give it a variable here, scale it in `paceAt` and pass it through `startServer`, or the tests will run it at production speed. The load-test settings (`LOAD_*`) are in [load-tests.md](load-tests.md).
