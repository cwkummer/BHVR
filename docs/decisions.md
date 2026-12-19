# Decisions

This is the log of decisions that shape the code, the tests and the way we work, with the reason for each. Read it before changing one of these things: the reason is often not visible in the code. A decision stays in force until a later entry replaces it.

## How to add an entry

Add new entries at the end of their section, newest last. Use this shape:

```
### <Short title>

- **Date:** YYYY-MM-DD, and the commit that made the change if there is one.
- **Decision:** what we do.
- **Why:** the reason, with numbers if we measured something.
- **Rejected:** what we considered and did not choose, and why.
- **Where:** the files, settings or docs that carry it.
```

When a decision changes, add a new entry that says it replaces the old one, and mark the old one "Replaced by" instead of deleting it.

A **Where** list names the files as they were when the entry was written. Later renames, squashed migrations and deleted files do not update it, so a path in an old entry may no longer exist (for example the early `drizzle-do/migrations/000N_*.sql` names, squashed into one `0000`, or `room/bots.ts`, moved into `shared/bot-moves.ts`).

## Contents

- [Game server](#game-server)
- [Tests and pace](#tests-and-pace)
- [Bots](#bots)
- [CI and releases](#ci-and-releases)
- [Documentation](#documentation)

## Game server

### Alarm tick coalescing is off by default

- **Date:** 2026-12-11, commit `2132534`.
- **Decision:** `MATCH_ALARM_TICK_MS` defaults to 0, so every due event gets its own alarm and nothing is rounded to a tick.
- **Why:** an A/B run at production pace with 20 matches compared no tick against a 100 ms tick. CPU was 11.2% on average with no tick and 10.3% with the tick, a gain too small to matter. Round lateness at the median was 1 ms with no tick and 100 ms with it, because the tick delays resolution to the next boundary.
- **Rejected:** a 100 ms tick, for the 100 ms of lateness it adds to every round.
- **Where:** `apps/server/src/match-config.ts`; the setting is `MATCH_ALARM_TICK_MS` (0 to 5000). The load test can set it with `LOAD_TICK_MS`.

### Four buildings per player on the map

- **Date:** 2026-12-11, commit `91ebffb`.
- **Decision:** the map has 4 buildings per player by default (80 buildings for 20 players). `MATCH_BUILDINGS_PER_PLAYER` (1 to 8) overrides it.
- **Why:** the load tests had used 2 buildings per player, which made players meet far more often than in the real game and understated match length and load. The load test now defaults to the game's value.
- **Where:** `shared/building-map.ts`, `apps/server/src/match-config.ts`; `LOAD_BUILDINGS_PER_PLAYER` in the load test.
- **Changed by:** [The map is always a full grid](#the-map-is-always-a-full-grid) (4 per player is now the least), and [A server runs 10 or 20 players, on 64 or 121 buildings](#a-server-runs-10-or-20-players-on-64-or-121-buildings) (the game now uses 6, so 121 buildings for 20 players).

### A server runs 10 or 20 players, on 64 or 121 buildings

- **Decision:** a server is launched with a game size of 10 or 20 players (`MATCH_SIZE`, default 10, stored in the match config like the 15 second lobby wait). The size is both the most and the fewest players of a match, so a match starts when it is full and the lobby countdown no longer applies; `MATCH_MAX_PLAYERS` and `MATCH_MIN_PLAYERS` stay as test settings (2 to 20) and win over the size. The game uses 6 buildings per player (was 4), which gives an 8 × 8 map (64 buildings) for 10 players and an 11 × 11 map (121) for 20. Start spots: 20 players use the equal lattice (rows 0, 3, 6, 9, columns 1, 3, 5, 7, 9); 10 players use a fixed staggered layout of rows of 2, 3, 2 and 3 (rows 1, 3, 5, 7; columns 1 and 5, 0, 3 and 6, 1 and 5, 0, 3 and 6), every player at least 2.2 cells from the next.
- **Changed by:** the default size is now 20 (see "Admins can fill the queue with server-played bots", its 2026-12-16 update), and the lobby countdown does apply to a full queue (see [The lobby has one countdown](#the-lobby-has-one-countdown-10-seconds-from-when-the-minimum-is-queued)).
- **Why:** two fixed sizes keep the balance and the map the same for every match of a server. Ten players do not divide into a grid, so their layout is written out.
- **Where:** `apps/server/src/match-config.ts`, `shared/building-map.ts`, `apps/server/src/room/travel.ts` (`FIXED_LAYOUTS`), `docs/configuration.md`, `README.md`. The integration server still allows 2 to 20 players.

### Heals restore 2d6, 4d6 and 6d6 hit points

- **Replaced by** "Loot rolls at 75% and heals are 3d4, 6d4 and 9d4" (2026-12-18).
- **Decision:** `HEAL_DICE` is 2, 4 and 6 six-sided dice (was 1, 2, 3), and the heals are labelled "2D6 Heal", "4D6 Heal" and "6D6 Heal" (were "D6 Heal", "2D6 Heal", "3D6 Heal"). On average they restore 7, 14 and 21 hit points against 39 to 45 at full health. The chances of each heal are unchanged.
- **Where:** `shared/item-config.ts`, the item, duel and client tests, `README.md`, `docs/configuration.md`.

### A consumable is a heal 60%, haste 20% or chicken 20% of the time

- **Replaced by** "Loot rolls at 75% and heals are 3d4, 6d4 and 9d4" (2026-12-18).
- **Decision:** `CONSUMABLE_FAMILY_WEIGHTS` is heal 6, haste 2, chicken 2 (was 1, 1, 1). Within heals the sizes stay 50/35/15%, so per consumable slot the D6, 2D6 and 3D6 heals are 30%, 21% and 9%.
- **Where:** `shared/item-config.ts`, `apps/server/src/__tests__/items.test.ts`, `docs/configuration.md`, `README.md`.

### The lobby has one countdown: 10 seconds, from when the minimum is queued

- **Decision:** the lobby has a single countdown, `startWaitSeconds` (`MATCH_START_WAIT_SECONDS`, default 10, was 15), which begins when `minPlayers` are queued and ends in the match starting; a full queue no longer starts a match at once. With the game size as the minimum (the production setting) that means 10 seconds after the queue is full, shown on the lobby screen as "Game starts in Ns". `MATCH_MIN_PLAYERS` stays as a test setting. Tests that need an instant start set the wait to 0 (bot matches, one DO test helper); the integration server keeps 1 second.
- **Why:** with the minimum equal to the maximum, the old 15 second wait could never run, so there were two settings for one wait.
- **Where:** `apps/server/src/lobby.ts`, `apps/server/src/match-config.ts`, `docs/configuration.md`, `README.md`, the lobby tests.

### Heals are named by their dice

- **Decision:** the three heals are shown as "D6 Heal", "2D6 Heal" and "3D6 Heal" (were "Minor", "Medium" and "Large heal"). They are short enough that the narrow-screen "Med heal" name is gone.
- **Where:** `shared/item-config.ts`, `apps/client/src/components/MatchHeader.tsx`, `docs/client.md`.

### Fighters have 30 + 3 × Stamina hit points

- **Decision:** `HP_BASE` is 30 (was 10), so a Stamina 3, 4 or 5 fighter has 39, 42 or 45 hit points. Duels last about twice as long: 10.99 rounds on average (was 5.78). Field win rates run from 47.98% (A3/D4/S5) to 51.91% (A4/D5/S3) (were 47.26% to 52.74%), so the Stamina 5 builds lose their edge. The balance targets in `apps/server/scripts/duel-targets.ts` were re-baselined to the new exact values.
- **Why:** longer duels give healing and item choices more room.
- **Where:** `shared/duel-config.ts`, `apps/server/scripts/duel-targets.ts`, the duel, room, DO and integration tests (hit points in half-points: 78, 84, 90).

### A late duel choice still counts for a grace period

- **Date:** recorded 2026-12-11 (setting `DUEL_ACTION_GRACE_MS`, commit `2132534`).
- **Decision:** the room accepts a choice for 250 ms after a round's deadline before it resolves the round. The setting is `DUEL_ACTION_GRACE_MS` (0 to 5000).
- **Why:** a choice made just before the client's bar empties needs time to reach the server. The setting is a variable so that tests can scale it with the pace (25 ms at the fast pace).
- **Where:** `shared/duel-config.ts`, the README's duel section.

### Worker CPU is reported two ways

- **Date:** 2026-12-11, commit `2132534`.
- **Decision:** load reports show the Worker's CPU for all threads and for its main thread.
- **Why:** the Worker's event loop runs on one thread, so the main-thread figure shows how close the Worker is to its limit. The all-threads figure also counts helper threads.
- **Where:** `apps/server/integration/support/usage-log.ts` (`worker_cpu_pct`, `worker_main_cpu_pct`).

### Items: loot in buildings, gear tracked as items, nothing shown about anyone else's gear

- **Date:** 2026-12-13.
- **Decision:** every building starts the match with loot (`ITEM_CONFIG.lootSlots`: one piece of gear and one consumable by default), picked up by arriving, with these rules.
  - **Pickup:** a player takes everything in the building they can carry. The loot of the building a player starts in is only theirs once they come back to it. An arrival that starts a duel takes nothing until it wins; the winner who arrived takes the building's loot first, then loots the loser. Fleeing takes nothing.
  - **Gear:** weapon +1 to +3 (50/35/15%) and armor +1 to +2 (60/40%) add straight to the player's weapon and armor bonus, up to +7 and +5, and stack. Gear is not an inventory item, but it is still a row in the `items` table, because it can be looted. A piece that would pass the maximum stays in the building.
  - **Consumables:** three heals (2d6, 4d6, 6d6 hit points, 50/35/15% of heals; were 1d6, 2d6, 3d6 before HP base 30), haste and chicken (heals 60%, haste 20%, chicken 20% of consumables; was a third each, changed 2026-12-16), carried up to 3 of each of the five kinds, one use per round, free. A heal works when used and is refused at full health. Haste makes its user attack first that round (the coin still decides when both use it). Chicken makes its user flee that round and nothing hits them.
  - **Looting:** one weapon, one armor and two consumables are drawn at random from what the loser held. The winner takes the drawn items they can carry; the drawn items they cannot carry go into the building. The loser's other items are lost. A player who forfeits is treated the same way with no winner: the drawn items go into the building they were last in and the rest are lost. When a defeat ends the match nothing moves. (Corrected on 2026-12-13 before the first push: the first version left the loser's undrawn items in the building.) Lost items are not deleted: they stay on the eliminated player's rows where nobody can reach them, because deleting them would cost a row write each.
  - **Secrecy:** gear and loot are never shown to other players. The duel screen shows the other fighter's build but not their gear, and the dice and totals of an attack are not sent at all (a total gives the weapon or armor away, and the +1 against armor of +3 or more gives that away too), so a log line is only "A attacks B: 1.5 damage" or "blocked". Both fighters are told which consumable was used, as it shows in the round anyway.
- **Changed by:** the numbers here are the first ones. Later entries changed them: "Loot rolls at 75% and heals are 3d4, 6d4 and 9d4" (loot chance, heal dice, carry limits), "Haste strikes twice and locks Attack; chicken locks Flee", "The Rocket" (a sixth consumable, weights 70/10/10/10) and "A server runs 10 or 20 players" (121 buildings, not 80). `docs/configuration.md` has the current values.
- **Why:** it gives players a reason to move around the map and a reward for winning, and gives the duel decisions beyond Attack or Flee. Every number is in `shared/item-config.ts` so balance can be tuned without touching the rules, and the count of items per building is a function so it can become a random formula.
- **Storage:** one row per item in a new `items` table (room migration `0005`, `WITHOUT ROWID`, no index), with a copy of the whole table kept in memory by `room/item-store.ts` so that questions such as "what is in this building" do not read every row. Each item is written when the match is created (a 20-player match has 80 buildings, so 160 inserts, in batches of 20 rows) and each pickup, loot transfer, drop and use is one row written. `battles` gets two columns written with the duel itself: `uses_json` (this round's items) and `arriver_id` (who may take the building's loot if they win). The arrival `SELF_UPDATE` is sent once, after any duel start and pickup, so a player who finds loot is told once.
- **Rejected:** deriving the starting loot from a seed and storing only what moves (fewer writes at the start, but more code and a second source of truth for what lies where; revisit if rows written matter, see "No further cuts to room writes"). Putting loot in D1 or on accounts (items are for one match). Sending the dice and totals and hiding only the bonus fields (the opponent could still work out the gear). A separate pending-pickup column on the roster (the flag lives in the duel row instead, which is written anyway).
- **Tests changed with it:** the integration check of a duel's rounds (`expectConsistentRounds`) no longer asserts the dice, totals and the +1 armor bonus, which a client no longer receives, and the duel screen's log lines no longer say "9 vs 6"; both were approved before the change. The rules' formula is still tested directly in `duel.test.ts`. Other tests only gained the new fields in their fixtures.
- **Where:** `shared/item-config.ts`, `shared/protocol.ts`, `apps/server/src/room/items.ts`, `room/item-store.ts`, `room/duels.ts`, `room/snapshots.ts`, `duel/rules.ts` (`RoundEffects`), `game-room.ts`, `db/do-schema.ts`, `drizzle-do/migrations/0005_items.sql`, `apps/client/src/components/BattleModal.tsx`, `integration/support/bot.ts`, `do-tests/game-room-items.do.test.ts`, `src/__tests__/items.test.ts`.

### A page left open across a deploy is told to reload

- **Date:** 2026-12-13.
- **Decision:** the client bundle and the Worker get the same build id at deploy (`scripts/build-id.sh`: the short commit, with `-dirty-<time>` when the tree has uncommitted changes; `deploy:dev` and `deploy:prod` set `VITE_BUILD_ID` for the client build and `--var BUILD_ID:…` for the Worker). The Worker sends its id in an `X-Build-Id` header on every `/api/*` answer and in `SYNC_STATE.buildId`. The client (`src/build.ts`) compares it with its own and, when they differ, shows a blocking "A new version is available" prompt with a Reload button (`UpdateRequired`). A build or server with no id is never out of date.
- **Why:** it is a single-page app, so a tab opened before a deploy keeps its old code. After the items deploy a player on an old tab could still join a match and play it with no item buttons and a broken duel log, and nothing told them. Reloading is safe mid-match, because the room restores the player's place and duel.
- **Rejected:** having the server refuse an old client (every deploy would throw players out of their matches, and a match can outlast a deploy); polling a version file (a second request path for the same information); a service worker (more moving parts than the problem needs); a version number kept by hand (it would be forgotten, where the commit is always right).
- **Where:** `scripts/build-id.sh`, `package.json` (`deploy:dev`, `deploy:prod`), `apps/server/src/index.ts`, `apps/server/src/game-room.ts`, `shared/protocol.ts`, `apps/client/src/build.ts`, `components/UpdateRequired.tsx`, `App.tsx`, `api/client.ts`, `hooks/useGameRoom.ts`, `apps/client/src/__tests__/build.test.tsx`, `apps/server/integration/build-version.integration.test.ts`.
- **Changed by:** [An out-of-date page reloads itself](#an-out-of-date-page-reloads-itself) (the prompt is now the fallback).

### The duel screen: a health bar on each side, whole numbers beside them, a plain log, and a match timer

- **Date:** 2026-12-13.
- **Decision:** the duel dialog is wide (about 56 rem) with a tall health bar on each side: the player's on the left, the other fighter's on the right (across the top on a narrow screen). The number beside a bar is a whole number, rounded down (`wholeHp`), so a fighter on 8.5 hit points shows 8. Every other place keeps the real value: the header's HP, the damage and heal amounts in the log. The stats (attack, defense, stamina) are no longer shown under the names. The log is one plain line a hit ("R1: Bob hits Chris for 1.5 damage.", with 0 for a blocked attack, no ">" prefix) and the text "one item per round" is gone. All five consumables are always shown as large buttons with what they do, greyed out when the player has none, has used one this round or is a heal at full health. The main screen shows a match timer (time left to the match's limit on the server's clock, red for the last two minutes), and it stays visible over the duel.
- **Why:** the owner asked for it after playing a duel on dev: the old dialog was small, items were hidden when the player carried none (so it looked as if there were no items), and the log showed dice-style detail that is no longer sent. A player also had no way to see how long the match had left.
- **Rejected:** showing halves beside the bars (it clutters a number that is read at a glance), hiding items the player has none of (it hid the feature), a timer only inside the duel (the clock matters on the map as well).
- **Tests changed with it:** the duel screen's own tests expected "HP 8.5 / 10", "R1: Me attacks Bob: 1.5 damage", "blocked", the stats line and items hidden when none are carried; they now expect the whole-number HP beside the bar, the plain log lines and the always-listed items, and gained tests for the bar sides, the timer and the clock text. These are exactly the behaviours the owner changed.
- **Where:** `apps/client/src/components/BattleModal.tsx`, `components/MatchTimer.tsx`, `screen-text.ts` (`clockText`, `isLowOnTime`, `wholeHp`), `App.tsx`, `apps/client/src/__tests__/`.

### The map is always a full grid

- **Date:** 2026-12-13.
- **Decision:** the number of buildings is the players times `MATCH_BUILDINGS_PER_PLAYER` (4), rounded up to fill the grid that holds them, so the last row is never short: 2 players get 9 buildings (3 × 3), 10 get 42 (7 × 6), 20 get 81 (9 × 9). Counts that already fill a grid (100 players, 400) are unchanged. The client rebuilds the same grid from `MatchInfo.buildingCount`. The geometry still handles any count, so the unit tests for a part-filled grid build one directly (`buildingMapOfSize(8)`) instead of through `buildingMapFor(2)`, and the map-size tests now expect the rounded-up counts. The protocol integration test that sends a trip to a building that does not exist now takes the count from `buildingMapFor(2)` (building 8 exists in a 2-player match now).
- **Changed by:** [A server runs 10 or 20 players](#a-server-runs-10-or-20-players-on-64-or-121-buildings): the game uses 6 per player, so 10 players get 64 buildings and 20 get 121 (the 4 and the counts above are the first values; the rounding rule is unchanged).
- **Why:** the owner asked for no incomplete rows: a short last row looked unfinished. The extra buildings (at most one row's worth less one) make players meet slightly less often.
- **Where:** `shared/building-map.ts` (`buildingMapFor`), `apps/server/src/__tests__/building-map.test.ts`.

### The match panel: big health bar, item badges, a kill-only feed, beside the map on a desktop

- **Date:** 2026-12-13.
- **Decision:** the old header above the map becomes `MatchHeader`, a panel to the left of the map on a desktop and above it on a narrower screen. It shows the name over a large health bar, whole hit points and the gear bonuses under it, the match clock with "6 of 10" players left in its box, a badge per consumable (name left, count right, greyed at 0; "Med heal" on a narrow screen), a "?" button for the rules, and a feed of kills only ("HH:MM:SS Ann killed Bob.", never scrolling, the latest that fit, kept until 30 and never expiring). Finds are no longer listed in the panel: they open a popup (`FoundPopup`) that stays until the player presses Exit. Removed: the connection line while connected, the sign-out button and its confirmation (`SignOutConfirm`), the place line (`PlaceLine`, "You are in building B2" or the trip), the "In a match" line, the rules blurb and the "Travel to" dropdown (a building is clicked instead). Every building shows its name on every map size; large maps used to show only the player's own. The player's own dot while travelling comes from their own trip, so it shows from the moment they leave (the public announcement can come a second later) and waits at the destination until they are inside.
- **Why:** the owner asked for it while looking at mockups: the header took a third of a phone's height for text the player rarely reads, finds disappeared before they could be read, and the map overflowed the window.
- **Rejected:** keeping finds in the feed (they pushed kills out), a scrolling feed (it competes with the map for attention).
- **Tests changed with it:** the hook's kill-feed test expected 4 kept and a 12-second expiry, and its item tests checked the list of finds; they now expect 30 kept, no expiry, a period at the end and the `found` popup. The tests for `PlaceLine`, `placeText` and `SignOutConfirm` were deleted with them. The map's dropdown test was deleted and the "names only on small maps" tests became "names on every map". New tests cover the panel, the popup, `timeOfDayText` and the player's own travelling dot.
- **Where:** `apps/client/src/components/MatchHeader.tsx`, `FoundPopup.tsx`, `BuildingMap.tsx`, `MatchTimer.tsx`, `App.tsx`, `hooks/useGameRoom.ts`, `screen-text.ts`, `apps/client/src/__tests__/`, `docs/client.md`.

### An out-of-date page reloads itself

- **Date:** 2026-12-13.
- **Decision:** when the page finds the server on another build, it reloads at once, showing "Updating to the new version…", instead of waiting for the player to press Reload. It does so once per server build: it notes the build in `sessionStorage` before reloading, and if it is still out of date for that build afterwards it shows the old prompt with the Reload button. Without working storage it shows the button. This replaces the prompt in [A page left open across a deploy is told to reload](#a-page-left-open-across-a-deploy-is-told-to-reload); the build ids and how they are compared are unchanged.
- **Why:** the owner asked for it. An old page cannot play the new version, so there is nothing to gain by waiting, and a reload mid-match costs only a moment because the room keeps the player's place and duel.
- **Rejected:** waiting for a quiet moment (the end of a duel) before reloading: until then the old page plays the new server badly. Reloading every time without a guard: a cached old bundle would reload forever.
- **Tests changed with it:** the prompt's test expected it to wait for a click; it now expects a reload by itself, and new tests cover the once-per-build guard, a later deploy, missing storage and the button fallback.
- **Where:** `apps/client/src/build.ts` (`shouldAutoReload`), `components/UpdateRequired.tsx`, `App.tsx`, `apps/client/src/__tests__/build.test.tsx`, `docs/client.md`.

### A dev-only Pause button on the duel screen, for real players only

- **Date:** 2026-12-14.
- **Decision:** in the dev deployment a real player sees a Pause button on the duel screen (it becomes Resume while paused). A pause stops that duel's round for both fighters: the room's alarm ignores the duel, and no choice or item is accepted until it is resumed, which moves the round's times later by the time spent paused, so the round gets back the time it had left. Either fighter may resume if they are a real player (a bot cannot, so a real player's duel against a bot stays in their hands). The match clock, trips and other duels are not paused. When the match's time limit passes, every paused duel is resumed by the room, because a match waits for its running duels before it ends and a paused one would hold it open for good.
- **How it is switched on:** the Worker variable `DUEL_PAUSE_ENABLED=1` in the top-level (dev) `vars` of `wrangler.jsonc`. Environments do not inherit `vars`, so prod has none and the feature is off there; `config.test.ts` checks that. It is the only entry in `wrangler.jsonc` `vars` (the other settings have code defaults and none is set in the file), because a setting that is on in dev and off everywhere else cannot have its dev value as the code default.
- **Real players only:** the Worker, when it upgrades the socket and the setting is on, reads the account's email and sets the header `X-Can-Pause-Duels` for any email that does not end in `@example.test` (the address every test and load-test bot is seeded with; a real player signs in with Google and has their own). It deletes that header from the client's request first. The room accepts it only when its own `DUEL_PAUSE_ENABLED` is on, keeps it in the socket's attachment and checks it on every `DUEL_PAUSE` message. The client is told in `SYNC_STATE.canPauseDuels` and shows the button only then; the checks that count are on the server.
- **Why:** to watch and inspect a duel at leisure on the dev deployment (the round is 2.75 s).
- **Rejected:** pausing in the client only (the round runs on the server, so nothing would stop); a flag stored with the user (needs a D1 migration, and the email already says who is a bot); one fighter pausing a duel against a real player and the other unable to resume it.
- **Where:** `shared/protocol.ts` (`DUEL_PAUSE`, `DUEL_PAUSE_CHANGED`, `BattleState.pausedAt`, `SYNC_STATE.canPauseDuels`), `shared/duel-playback.ts` (`withPauseChanged`), `apps/server/src/game-room.ts` (`setDuelPaused`, `applyDuelPause`, `resumePausedDuelsIfTimeUp`), `apps/server/src/index.ts`, `apps/server/src/player-identity.ts` (`isBotEmail`), `apps/server/src/room/queries.ts`, `apps/server/drizzle-do/migrations/0001_*.sql` (the `battles.paused_at` column), `apps/client/src/components/BattleModal.tsx`, `apps/server/integration/battle-pause.integration.test.ts`.

### Loot rolls at 75% and heals are 3d4, 6d4 and 9d4

- **Date:** 2026-12-18.
- **Decision:** replaces "Heals restore 2d6, 4d6 and 6d6 hit points" and "A consumable is a heal 60%, haste 20% or chicken 20% of the time".
  - **Loot per building:** a gear slot is there with probability `GEAR_CHANCE_PCT` (75%) and a consumable slot with `CONSUMABLE_CHANCE_PCT` (75%), rolled separately by `lootSlots`, so a building holds nothing (about 6%), one item (about 38%) or both (about 56%). The weapon and armor tables are unchanged. The two draws are always made, gear first.
  - **A consumable is** a heal 70%, haste 15% or chicken 15% (the rocket joins later). Heal sizes stay 50/35/15%.
  - **Heals** restore 3d4, 6d4 and 9d4 hit points (`HEAL_DICE` 3, 6, 9 and `HEAL_DIE_SIDES` 4; on average 7.5, 15 and 22.5, against 6d6-based 7, 14 and 21 before), labelled "3D4 Heal", "6D4 Heal" and "9D4 Heal".
  - **Carry limits** are per kind, `STACK_MAX`: 3 minor heals, 4 medium heals, 5 large heals, 2 haste and 2 chicken (was 3 of each).
- **Why:** less loot makes each item matter more and fewer items to stack into one reliable build; d4 dice make a heal's size more predictable; carrying fewer haste and chicken and more of the big heals keeps healing the main use of loot.
- **Where:** `shared/item-config.ts`, `apps/server/src/room/items.ts` (`canTake`), `apps/server/src/__tests__/items.test.ts`, `apps/server/do-tests/game-room-items.do.test.ts`, the client tests that name the heals, `README.md`, `docs/configuration.md`.

### Haste strikes twice and locks Attack; chicken locks Flee

- **Date:** 2026-12-18.
- **Decision:** a fighter who uses haste attacks first and then makes one extra attack straight away, then the other fighter attacks once (A, A, B). Using haste locks that fighter's choice to Attack for the round (the server writes the choice and `recordDuelAction` ignores later changes), and using chicken locks Flee the same way. If both use haste the coin picks who goes first and each attacks twice (A, A, B, B). The coin is still drawn first and each attack draws its own dice in order. The extra attack is skipped if the defender is already defeated or used chicken. A bot never uses haste in a round it flees.
- **Why:** before, haste only chose who struck first, which is worth little; two strikes make it a real choice. Locking the choice avoids a hasted fighter who "flees" and still attacks, and keeps the buttons honest.
- **Rejected:** attacking first twice in a round for the haste user and also letting them keep their Flee choice (conflicting: a fleeing fighter would attack); a second strike drawn by a separate coin.
- **Where:** `apps/server/src/duel/rules.ts` (`resolveRound`), `apps/server/src/game-room.ts` (`useItem`, `recordDuelAction`), `shared/bot-moves.ts` (`chooseItem`), `apps/client/src/components/BattleModal.tsx`, `shared/item-config.ts` (label), `README.md`, `docs/bots.md`.

### Flee opens in round 3 and can fail; bots flee by hit points

- **Date:** 2026-12-18.
- **Decision:** choosing Flee is refused before round 3 (`FLEE_FROM_ROUND`, the room and the Flee button enforce it). The first attempt works 50% of the time (`FLEE_FIRST_CHANCE_PCT`); after a failed attempt the next one always works. A failed fleer makes no attack, still takes the opponent's attack, stays in the duel, and the log reads "X tried to flee but failed". A chicken always escapes, in any round. The failed attempts are read from earlier rounds' `failedFleeIds` in `rounds_json`, so there is no schema change. Bots no longer flee at random (1 round in 10): a bot flees from round 3 when its hit points are below 25% (hunters) or 50% (others), and a bot whose flee failed flees again the next round. A bot that wants to flee and has a chicken uses it, in any round.
- **Why:** an early flee made duels too easy to escape; a chance to fail, and a gate, make a duel a commitment, and the chicken becomes the sure way out. Bots that flee when hurt behave like players and exercise the failed-flee path.
- **Rejected:** a random flee for bots (it ignored the state of the duel); letting a failed fleer still attack.
- **Where:** `shared/duel-config.ts`, `apps/server/src/duel/rules.ts` (`resolveRound`), `apps/server/src/room/duels.ts`, `apps/server/src/game-room.ts` (`recordDuelAction`, `botsPlayRound`, `botHunts`), `shared/bot-moves.ts` (`wantsToFlee`, `chooseAction`, `chooseItem`), `shared/protocol.ts` (`DuelRound.failedFleeIds`), `apps/client/src/components/BattleModal.tsx`, the integration helpers `untilRound` and `fleeUntilGone`, `README.md`, `docs/bots.md`, `docs/client.md`, `docs/configuration.md`.
- **Replaced:** the 1-in-10 random flee for bots (see "One copy of the bot rules" in the review log).

### Fill-queue bots attack with 5d6

- **Date:** 2026-12-18.
- **Decision:** a bot the room plays for an admin ("Fill with bots") rolls `ROOM_BOT_ATTACK_DICE` (5) dice when it attacks, instead of 6. Its defense roll stays 6d6. The count is stored on the duel's fighter (`StoredFighter.attackDice`, set from `Duelist.isBot`), never sent to players, and a missing value means `DICE_COUNT`, so duels stored earlier are unchanged. Test bots in the integration and load tests are real accounts and keep 6d6.
- **Why:** the room bots are filler opponents; a slightly weaker attack makes them beatable without changing how a player's duel works.
- **Changed (2026-12-18):** the 5 dice apply only when the opponent is not a room bot. Two room bots fighting each other roll 6d6 each, so they stay evenly matched. `createDuelFighters` sets `attackDice` from `isBot` of the fighter and of the opponent.
- **Changed (2026-12-18, later):** defense gets the same rule: a room bot defends with `ROOM_BOT_DEFENSE_DICE` (5) dice against a non-bot, 6 against another room bot (`StoredFighter.defenseDice`, `Fighter.defenseDice`, also never sent). The bot is now weaker both ways, so the "Decision" line's "Its defense roll stays 6d6" no longer holds.
- **Rejected:** a lower Attack stat (visible and misleading).
- **Where:** `shared/duel-config.ts`, `apps/server/src/duel/rules.ts` (`rollDice`, `Fighter.attackDice`), `apps/server/src/room/duels.ts`, `apps/server/src/game-room.ts` (`duelist`), tests in `duel.test.ts`, `room-logic.test.ts`, `game-room.do.test.ts`, `docs/bots.md`, `docs/configuration.md`.

### Leaving a building with a running duel costs 3 seconds; duel buildings show red

- **Date:** 2026-12-18.
- **Decision:** a player who walked into a building where a duel was already running, and leaves before it ends, has their trip made `MATCH_DUEL_AVOID_DELAY_MS` (3 s) longer and is sent `TRAVEL_DELAYED {ms}`, which the client shows as a small, closable notice ("Delayed avoiding the ongoing duel (+3 s)") that goes away on arrival. A player who was in the building before the duel started is not delayed (`battles.started_at <= roster.arrived_at` decides; the duel's start time is stored in the new column, DO migration `0003`). Bots get the delay too. The extra time is part of the public trip, so other players can see it (accepted). The buildings with a running duel are public: `SYNC_STATE.duelBuildings` and `DUEL_BUILDINGS`, batched with the trip announcements, and the map draws them red with a flash every 5 seconds (`.duel-flash`, off for reduced motion).
- **Why:** a third player waiting beside a duel could step out for free; the delay makes waiting inside or leaving a real choice. The red building tells everyone where a fight is.
- **Reverses:** the earlier decision to drop "buildings red during battle"; Chris asked for it again with this change.
- **Rejected:** hiding the delay from other players (a separate private trip time would break the shared trip timing); a modal dialog for the notice.
- **Where:** `apps/server/src/game-room.ts` (`beginTrip`, `announceDuelBuildings`), `room/queries.ts`, `db/do-schema.ts`, `drizzle-do/migrations/0003_*`, `match-config.ts`, `shared/protocol.ts`, `apps/client/src/components/BuildingMap.tsx`, `TravelDelayNotice.tsx`, `hooks/useGameRoom.ts`, `index.css`, `integration/support/pace.ts`, `docs/configuration.md`, `docs/client.md`, `CLAUDE.md`.

## Tests and pace

### The integration suite and the load tests share one fast pace

- **Date:** 2026-12-11, commit `2132534`.
- **Decision:** every timer on the test server is a tenth of its production length, defined once in `support/pace.ts`. The integration suite and the load tests both use it, and they share the bots and the match runner.
- **Why:** two sets of timings meant a number measured in one did not match the other, and two bot scripts drifted apart. One pace and one set of bots means a measurement means the same thing everywhere.
- **Where:** `apps/server/integration/support/pace.ts` and `bot-matches.ts`; `docs/integration-tests.md`.

### Some timers are not shrunk all the way

- **Date:** 2026-12-11, commits `b1c6fb1` and `db57dfd`.
- **Decision:** the lobby poll stays at 1 s. The client ping, the socket silence limit and the silence check have floors of 1 s, 3 s and 1 s. All other timers, including the forfeit timers and the liveness checks, are exactly a tenth of production.
- **Why:** joins are limited to 120 a minute per user in `wrangler.jsonc`, which no pace changes, so polling every 100 ms would be refused. A silence limit of 1.5 s would drop healthy sockets when the test process stalls.
- **Rejected:** scaling these timers by exactly a tenth.
- **Where:** `support/pace.ts` (`MIN_LOBBY_POLL_MS`, `MIN_PING_MS`, `MIN_SOCKET_SILENCE_MS`, `MIN_LIVENESS_CHECK_MS`).

### Every new timer is scaled by the pace

- **Date:** 2026-12-11, commits `b1c6fb1` and `db57dfd`.
- **Decision:** when a timer is added to the server, it is also scaled in `paceAt()` and passed to the Worker in `support/server.ts`.
- **Why:** the forfeit and liveness timers were found running at production speed in the fast tests, which hid stalls and made tests slow. They are now settings with server defaults, scaled by the pace.
- **Where:** `support/pace.ts`, `support/server.ts`.

### Each integration test file gets its own server

- **Decision:** every file boots its own `wrangler dev` with a fresh database, on its own port.
- **Why:** files then cannot interfere, so they run in parallel. A full run takes about as long as the slowest file.
- **Where:** `apps/server/scripts/run-integration.sh`, `docs/integration-tests.md`.

### Load tests are not part of CI

- **Decision:** load tests need `LOAD_TEST=1` and are never run by `test:integration` or CI.
- **Why:** they take minutes to hours and use the whole machine, and their numbers only compare one change with another on the same machine.
- **Where:** `package.json`, `docs/load-tests.md`.

## Bots

### Waits in buildings are random

- **Date:** 2026-12-11.
- **Decision:** a bot waits 1 to 2 s one time in five and 3 to 8 s four times in five, for hunters too.
- **Why:** with a fixed wait, two hunters that leave their buildings at the same moment swap places and wait the same time again, so they swap forever. In a simulation with a fixed wait, about half of the two-hunter trials never met. Random waits break the tie. The simulation disagreed with a live run before, so it is a guide, not proof.
- **Rejected:** a fixed hunter wait; and "hold a beat, don't chase players in transit", which was replaced by the intercept-and-wait rule below.
- **Where:** `support/bot.ts` (`dwell`), `docs/bots.md`.

### Bots turn aggressive late in a match

- **Date:** 2026-12-11.
- **Decision:** at the 5-minute mark each surviving bot has a seeded 50% chance of hunting. At 10 minutes all of them hunt. Times scale with the pace.
- **Why:** without hunting, bots wander at random, and since players in buildings are invisible, matches can run to the time limit. A load test that always runs to the limit does not show how long matches really last.
- **Where:** `support/bot-moves.ts` (`isHunting`).
- **Update (2026-12-16): 4 and 8 minutes.** The times are now 4 minutes (half of the bots) and 8 minutes (all of them), 24 s and 48 s at the fast pace, so that matches on the larger maps get to the hunting stage sooner. The dropper's 5 minutes is unchanged.

### Hunters go to where a player is heading, and wait for the first arrival

- **Date:** 2026-12-11, commit `9da97a4`.
- **Decision:** a hunter heads for the nearest player it knows of. For a player on a trip, that is the trip's destination. A hunter in a building that somebody is heading for waits for the first arrival only, for at most 10.1 s (1.1 s at the fast pace; changed on 2026-12-12, see below). This wait replaces the regular wait and is never added to it.
- **Why:** a diagnostic run showed slow endings with most survivors on trips at once, each chasing a position another had just left. An arrival starts a duel at once, so waiting for later arrivals adds nothing. A trip of two steps takes 10 s, so 10.1 s covers it.
- **Rejected:** waiting for the last arrival; adding 1.5 s of slack after the arrival; adding the incoming wait to the regular wait.
- **Where:** `support/bot-moves.ts` (`nearestOpponent`, `incomingTo`), `support/bot.ts`, `support/pace.ts` (`incomingWaitMs`).

### A hunter always moves two steps toward a distant player

- **Date:** 2026-12-12.
- **Decision:** when the player a hunter is heading for is more than two steps away, the hunter always takes a two-step move (the one that ends closest to that player). A target within two steps is still reached directly. Wanderers keep one step 80% and two steps 20%.
- **Why:** in load runs the last two players took up to 24 to 41 s at the fast pace (4 to 7 production minutes) to meet while the Worker was nearly idle. With one-step moves most of the time, a distant target takes many hops, each with a dwell in a building, so longer moves should shorten the search. The effect has not been measured yet.
- **Where:** `support/bot-moves.ts` (`moveToward`).

### A hunter waits for the duel, not for the announced arrival time

- **Date:** 2026-12-12.
- **Decision:** a hunter in a building that somebody is heading for stays until a duel starts, for at most 11 s (1.1 s at the fast pace) counted from the moment it hears of the incoming player (it was first counted from the hunter's own arrival, changed the same day). It no longer leaves when the announced arrival time is reached. This supersedes the wait in the entry above ("the first arrival", 10.1 s); the rest of that entry stands.
- **Why:** a bot trace of the slowest games showed 27 waits, and in all but a few the hunter left in the same tenth of a second as the announced arrival. The room completes an arrival a few milliseconds after its announced time (3 to 9 ms at the median, "trip arrival reached the player" in the load report), so a hunter that leaves at that moment is gone before the duel can start, and the two keep missing each other. The longest trip takes 10 s, so 11 s covers it and the arrival.
- **Where:** `support/bot.ts`, `support/pace.ts` (`incomingWaitMs`).

### Wanderers keep out of buildings other players are heading for

- **Date:** 2026-12-12.
- **Decision:** a bot that is not hunting never picks a building that another player is known to be heading for, unless every building within two steps is one of those. A hunter does not avoid anything.
- **Why:** asked for so that wandering bots do not walk into a building where a player is about to arrive, which leaves duels to the hunters and to chance meetings. Its effect on how long matches last has not been measured yet.
- **Where:** `support/bot-moves.ts` (`pickMove`, `World.headedTo`), `support/bot.ts`.

### Players start spread evenly across the map

- **Date:** 2026-12-12.
- **Decision:** the room places the players in distinct buildings spread evenly over the map instead of distinct buildings chosen at random. The players are split into rows as evenly as the grid allows, the rows are spaced evenly down the map, and the players of a row are spaced evenly along it. For 20 players on the 80-building map that is four rows of five, two cells apart. The spots are the same in every match; which player stands on which spot is random. `MATCH_ORDERED_START=1` (buildings 0, 1, 2…, used by tests) is unchanged.
- **Why:** asked for, so that a match starts with the players spread over the map rather than possibly clumped. This is a server rule, so it applies to real matches too. Its effect on how long matches last has not been measured yet.
- **Alternative not taken:** an even spread with a random building inside each region would keep the layout different from match to match. It was not chosen; the spots are the same every match.
- **Where:** `apps/server/src/room/travel.ts` (`startingBuildings`, `spreadBuildings`), `apps/server/src/__tests__/pairing.test.ts`.
- **Update (2026-12-16): equal whole-cell gaps.** Rows and columns were placed at fractions of the map size, so on the 11 × 11 map of 6 buildings per player the row gaps were uneven (3, 2, 3). Spots are now an equal lattice: one whole-cell gap between every two rows and between every two players of a row (`evenPositions`), as close to map size ÷ count as fits, centred so the margins at the two ends differ by at most one cell. The 9 × 9 layout is unchanged (four rows of five, two apart); on 11 × 11 the rows are 3 apart (rows 0, 3, 6, 9) and the columns 2 apart (columns 1, 3, 5, 7, 9). Map sizes where the old fractions rounded differently may move a spot by a cell.

### Every bot hunts once three or fewer players are left

- **Date:** 2026-12-12.
- **Decision:** a bot hunts when the match is down to three players or fewer (as that bot knows it), whatever the time and whether or not it drew into the half that hunts from five minutes. The time rules (half of the bots from 5 minutes, all from 10 minutes) are unchanged.
- **Why:** in the load runs the last two players sometimes wandered for 10 to 18 s at the fast pace (about 2 to 3 production minutes) before the 10-minute mark made them hunters, and met within 4 to 6 s once they did. Hunting from three left removes most of that wandering. The effect on match length has not been measured yet.
- **Where:** `support/bot-moves.ts` (`isHunting`, `HUNT_ALL_WHEN_ALIVE`), `support/bot.ts`.

### Bots know only what the room announces

- **Decision:** a bot sees trips (and who was killed), not players standing in buildings.
- **Why:** a real client has the same information, so bots do not find each other faster than a real player could.

### Three bots a match drop their connection

- **Date:** 2026-12-11, commit `2132534`.
- **Decision:** the load test makes three bots per match close their connection 5 minutes in (30 s at the fast pace) and reconnect 20 s later (2 s). The `bots-match` integration test uses one.
- **Why:** it exercises the absent timer, the liveness checks and reconnecting during a duel or a trip, at the proportion real play shows.
- **Where:** `support/bot.ts` (`dropAtMs`, `reconnectDelayMs`).

### Bot matches on a deployed Worker allow other players

- **Date:** 2026-12-13.
- **Decision:** when the load test plays against a deployed Worker (`LOAD_TARGET`), people may be in the bots' matches. `expectMatchesFinished` takes `allowOthers`: every bot must be placed exactly once and everyone else once too, but the roster size and the winner are not checked. `startBotMatches` takes `allowOthers` as well: a room counts as running from its first bot, because a match only exists once its whole roster has queued, and the bots in a room need not add up to a batch. The test then checks the bots' total across rooms instead of each room, and the report lists the other players and their places. A local run is as strict as before.
- **Why:** the 9-bot match on dev on 2026-12-13 played to the end but failed the test, because the owner had joined the lobby and the results held 10 players, not 9. A deployed Worker is shared and its lobby cannot tell a bot from a person, so the test must not fail because of who else queued.
- **Rejected:** a bot-only lobby on dev (it would need another Worker setting and a different lobby from the one being measured), and skipping the roster check on dev altogether (a bot missing from the results would then go unnoticed).
- **Where:** `apps/server/integration/support/bot-matches.ts`, `apps/server/integration/load/full-match.load.test.ts`, `apps/server/src/__tests__/bot-matches.test.ts`, `docs/load-tests.md`.

## CI and releases

### The integration job is skipped on `main` for a commit that already passed

- **Decision:** on a push to `main`, the integration job first checks whether the same commit already passed it on a branch. If so, it skips the rest.
- **Why:** the commit was already tested; repeating a two-minute suite on `main` adds nothing.
- **Where:** `.github/workflows/ci.yml`.

### The typecheck and unit test job is skipped on `main` the same way

- **Date:** 2026-12-12, commit `1862bcd`.
- **Decision:** the same lookup was added to the "Typecheck and unit tests" job. A skipped job still reports success, in a few seconds. If the branch run had not finished or had failed, `main` runs everything.
- **Why:** with only the integration job skipped, `main` still repeated lint, typecheck, unit tests, builds and dry runs for a commit that had passed them. The change took the `main` run from about 30 s to about 3 s.
- **Where:** `.github/workflows/ci.yml`.

### `main` is only moved by fast-forward, after a green branch run

- **Decision:** `main` is updated only as a fast-forward of a commit whose branch CI passed. No force pushes, no merges, no pull requests unless asked.
- **Why:** it keeps `main` linear and means everything on `main` has already been tested as a branch.
- **Where:** `scripts/ship-main.sh` (`bun run ci:ship <sha>`).

### CI is watched by scripts kept in the repo

- **Date:** 2026-12-12, commit `246aae7`.
- **Decision:** `scripts/ci-watch.sh` and `scripts/ship-main.sh` are in the repo, with `bun run ci:watch` and `bun run ci:ship`, and they wait with `timeout N tail -f /dev/null` instead of `sleep`.
- **Why:** the scripts lived only in a temporary scratch folder, so nobody else could use them. `sleep` is not allowed in our shell workflow.
- **Where:** `docs/ci-scripts.md`.

### The dev D1 database id is committed

- **Date:** 2026-12-12.
- **Decision:** `apps/server/wrangler.jsonc` holds the real id of `rpg-global-db-dev` in the default (dev) environment. The prod id stays the placeholder `REPLACE_WITH_PROD_D1_ID` until the prod database is created.
- **Why:** a deploy cannot find the database while the id is a placeholder, and a database id is an identifier, not a secret. Committing it means every checkout deploys to the same dev database. The database is in Cloudflare's WNAM (Western North America) region, created with `wrangler d1 create rpg-global-db-dev --location wnam`. A D1 database cannot be moved afterwards.
- **Rejected:** keeping the id out of the repo with a local edit (every checkout has to repeat it and can drift), and substituting it from an environment variable at deploy time (extra code for an identifier that is not sensitive).
- **Where:** `apps/server/wrangler.jsonc`, `README.md` (Deployment, one-time setup).

### Every green push to `main` deploys to dev

- **Date:** 2026-12-13.
- **Decision:** CI has a third job, "Deploy to dev", that runs on every push to `main` after the two check jobs pass (on `main` they pass at once for a commit that already passed on its branch). It applies the dev D1 migrations, builds the client and deploys the Worker with the commit as the build id, without repeating the checks, then fails unless dev reports that build within a minute. Deploys run one at a time and a newer push does not cancel one that has started: on `main` a newer run waits instead of cancelling the older one (branches still cancel). It reads the `CLOUDFLARE_API_TOKEN` secret and the `CLOUDFLARE_ACCOUNT_ID` and `VITE_GOOGLE_CLIENT_ID` variables, and fails naming any that is missing. `ci-watch.sh` now waits for the workflow runs to complete as well as the checks, because the deploy job has no check until the jobs it needs finish, and `ship-main.sh` counts a skipped job as green (the deploy job is skipped on every branch) and finds the `main` run by its branch rather than by counting checks.
- **Why:** the owner asked for it: every green `main` was being deployed to dev by hand anyway, and the deploy belongs with the checks that clear it.
- **Rejected:** a deploy from `ci:ship` on the developer's machine (it depends on who shipped and on their credentials); repeating typecheck and tests in the deploy (`deploy:dev` does, but CI has just run them).
- **Where:** `.github/workflows/ci.yml` (`deploy-dev`), `scripts/ci-watch.sh`, README ("Deploy"), `docs/ci-scripts.md`, `docs/contributing.md`.

### CI checks the code review plan

- **Date:** 2026-12-19.
- **Decision:** the "Typecheck and unit tests" job runs `bun run check:review` after lint. It fails if a tracked file is in no chunk of `docs/code-review.md`, in more than one, or if a listed path matches nothing.
- **Why:** the second pass found a Durable Object test file (added with Nitro) that was in no chunk; nothing had noticed because the check ran only by hand. It reads the tracked files only, so it takes a second.
- **Rejected:** leaving it as a manual step, which is how the file went unlisted.
- **Where:** `.github/workflows/ci.yml`, `CLAUDE.md`, `README.md`, `docs/code-review.md`.

## Documentation

### The root README is the entry point; `docs/` holds the detail

- **Decision:** `README.md` at the root describes the system and how to run it, and links to `docs/` for the long guides: contributing, configuration, the client, troubleshooting, integration tests, bots, load tests, CI scripts and this log (the first four added on 2026-12-12). `apps/server/integration/README.md` only points to `docs/`.
- **Why:** there were two overlapping integration READMEs and a load-test paragraph in the root README that repeated the settings. One place per topic means one place to update.
- **Where:** `README.md`, `docs/`.

### Document for people who were not in the conversation

- **Decision:** update the docs with every decision and code change, and write them so a developer who has only the docs can follow them.
- **Why:** reasons that live only in a chat are lost. This log and the docs are where they are kept.

### Checks before a push match what changed

- **Date:** 2026-12-12.
- **Decision:** before pushing, run the checks that apply to the change (a docs-only change needs lint; server code needs lint, typecheck, unit and Durable Object tests and the dry runs; and so on) and say which were skipped and why. CI still runs everything. The table is in `docs/contributing.md`.
- **Why:** running every check for a change that cannot affect them costs time and tells nothing.
- **Where:** `docs/contributing.md`, and the working-rules file at the repo root.

### Working rules are in one file at the repo root

- **Date:** 2026-12-12.
- **Decision:** the rules for how changes are made (which checks run without asking, what needs approval, one commit per change with its docs, pushing the branch, fast-forwarding `main` after a green branch run, one pre-approved CI fix, asking before remote deploys and migrations) are kept in one working-rules file at the repo root.
- **Why:** they were being restated in conversation. One file is the single place to read and change them. Docs are updated in the same commit as the change so the repo never describes behaviour it no longer has.
- **Where:** the working-rules file at the repo root.

### The CI scripts stop when GitHub requests fail

- **Date:** 2026-12-12.
- **Decision:** `ci:watch` and `ci:ship` retry a failed GitHub request twice (three tries, five seconds apart), then print `gh`'s message and exit 1. `ci:ship` also exits 1 if its push to `main` is refused, and waits at most a minute for the `main` run to register.
- **Why:** after the repository was renamed, `origin` still held the old name and every request failed. The scripts took each failure for "not finished yet" and waited indefinitely, with no output.
- **Where:** `scripts/ci-watch.sh`, `scripts/ship-main.sh`, `docs/ci-scripts.md`, `docs/troubleshooting.md`.

### The CI scripts take the repository name from package.json

- **Date:** 2026-12-12.
- **Decision:** `ci:watch` and `ci:ship` read the repository from `repository` in `package.json` (`github:owner/name`), then fall back to the `origin` remote. `REPO=owner/name` still overrides both. Renaming the repository means updating that field.
- **Why:** a recreated checkout brought back the old `origin` URL after the rename, and every request through it failed. The name in `package.json` is committed with the code, so it cannot drift per checkout.
- **Where:** `package.json`, `scripts/ci-watch.sh`, `scripts/ship-main.sh`, `docs/ci-scripts.md`, `docs/troubleshooting.md`.

### Wrangler authenticates with CLOUDFLARE_API_TOKEN, not a proxy-injected header

- **Date:** 2026-12-12.
- **Decision:** deploys authenticate wrangler with `CLOUDFLARE_API_TOKEN` (and pick the account with `CLOUDFLARE_ACCOUNT_ID`). Do not deploy through a proxy that injects its own `Authorization` header for `api.cloudflare.com`.
- **Why:** the first dev deploy failed with 401 at the asset upload. The proxy's header replaced the short-lived upload token wrangler sends for that step. With the injection removed and the token in the environment, the same deploy succeeded.
- **Where:** `README.md` (Deployment), `docs/troubleshooting.md`.

### workers.dev on, preview URLs off, in both environments

- **Date:** 2026-12-12.
- **Decision:** `apps/server/wrangler.jsonc` sets `workers_dev: true` and `preview_urls: false` at the top level and again in `env.prod`.
- **Why:** wrangler warned that both were unset and defaulted to on. Neither environment has a custom domain, so `workers.dev` is the only URL and must stay on regardless of future defaults. Preview URLs would fail Google sign-in (unlisted origins) and write to the live D1 database. Prod switches `workers_dev` off once it has a custom domain.
- **Where:** `apps/server/wrangler.jsonc`, `docs/configuration.md`.

### The dev environment is live; deploys wait out Cloudflare throttling

- **Date:** 2026-12-12.
- **Decision:** the dev Worker is deployed at `bhvr-rpg-game.cwkummer.workers.dev` with its secrets set and its origin on the Google OAuth client; prod is not set up yet. After a deploy, run the smoke test in the README. When Cloudflare answers with error 971, wait out the full `Retry-After` time and rerun `deploy:dev`; do not skip its migration step to get around it.
- **Why:** a two-account sign-in and a full match confirmed the deployment end to end. A retry inside the `Retry-After` window failed with the same error, and skipping migrations would bypass the guarantee that the schema is current before code that needs it goes live.
- **Where:** `README.md` (Deployment), `docs/troubleshooting.md`.

### Durable Object locations come from Cloudflare's analytics

- **Date:** 2026-12-12.
- **Decision:** `bun run cf:do-locations` (`scripts/do-locations.sh`) reports where deployed Durable Objects ran by reading `coloCode` from Cloudflare's GraphQL analytics (`durableObjectsPeriodicGroups`). The Worker has no location endpoint of its own.
- **Why:** Cloudflare does not otherwise show which data center holds a Durable Object, and the analytics answer needs no code change or deploy. The first check confirmed the location hint in a real deployment: the North America `Lobby` ran in `DEN` and a match `GameRoom` in `SJC`.
- **Where:** `scripts/do-locations.sh`, `package.json`, `README.md` (Deployment: Where it runs).

### CI checks every commit's author and committer email

- **Date:** 2026-12-12.
- **Decision:** the "Typecheck and unit tests" job first runs `scripts/check-authors.sh` over the full history. It fails on any author or committer email not in the `ALLOWED_COMMIT_EMAILS` GitHub Actions repository variable. Contributors set their identity per repository (`git config user.name/user.email`) before their first commit. Three pushed commits made with a machine's default identity were rewritten with the owner's identity, and `bhvr-dev` and `main` were force-pushed once, with the owner's approval.
- **Why:** a machine-wide git config set a different identity, and commits were pushed with it unnoticed. A per-repository setting is lost when a checkout is recreated, so CI is the backstop: `main` only moves after a green branch CI, so a wrong identity cannot reach it.
- **Rejected:** a committed local git hook (not installed on clone, and it would have to name the allowed or banned addresses in the repository); committing the allowed list (it would publish the addresses).
- **Where:** `scripts/check-authors.sh`, `.github/workflows/ci.yml`, `package.json`, `docs/contributing.md`, `README.md`.

### ci:watch can watch one branch's run

- **Date:** 2026-12-12.
- **Decision:** `ci:watch <sha> [branch]` takes an optional branch and then watches only that branch's newest workflow run of the commit (matched by its check suite). `ci:ship` uses it with `main` after pushing `main`.
- **Why:** after a force-push put a commit already green on `bhvr-dev` onto `main`, `ci:watch` reported the finished branch jobs at once instead of waiting for the `main` run, because check runs for a commit span every branch.
- **Where:** `scripts/ci-watch.sh`, `scripts/ship-main.sh`, `docs/ci-scripts.md`, `package.json`.

### Unsigned commits are accepted for now

- **Date:** 2026-12-12.
- **Decision:** commits are not signed, and GitHub shows them as "Unverified". This is accepted for now. Identity is enforced by the `ALLOWED_COMMIT_EMAILS` check in CI instead.
- **Why:** signing needs a key set up on every machine that commits, including cloud checkouts. The label does not affect CI or fast-forwarding `main`.
- **Rejected for now:** commit signing (SSH or GPG) with "Require signed commits" on the branches. Revisit if the repository gains other contributors or needs verified provenance.
- **Where:** `docs/contributing.md` (Commit identity).

### Load tests can play against the deployed dev Worker

- **Date:** 2026-12-12.
- **Decision:** the full-match load test takes `LOAD_TARGET` (a deployed Worker's URL) and `LOAD_JWT_SECRET`, and plays at that Worker's production pace instead of starting a local one. `scripts/remote-bots.sh` (`bun run load:remote-bots`) prepares dev only: it replaces dev's `JWT_SECRET` with a generated value kept in a file outside the repository, and adds, counts or deletes the `loadbot` users in dev D1. Checks that need the local Worker's database, logs or CPU are left out of a remote run. The seed step writes `username_key` (the lowercase name) too. The column is `NOT NULL` and the insert is `INSERT OR IGNORE`, so a seed without it added no bots and gave no error; `status` shows the count.
- **Why:** to see matches on Cloudflare itself (latency, hibernation, billed time). The bots mint their own session tokens, and Cloudflare never reveals a secret, so dev's secret has to be replaced, which signs everyone out of dev.
- **Rejected:** a bot sign-in route enabled by a Worker variable (a server behaviour change that would be a security hole if the variable ever reached prod); signing the bots in through Google (each would need a Google account).
- **Where:** `apps/server/integration/load/full-match.load.test.ts`, `apps/server/integration/support/server.ts`, `scripts/remote-bots.sh`, `package.json`, `docs/load-tests.md`, `README.md`.

### Cloudflare analytics script

- **Date:** 2026-12-12.
- **Decision:** `bun run cf:analytics` (`scripts/cf-analytics.sh`) reads one window of Cloudflare's GraphQL analytics for the Worker, its Durable Objects (`durableObjectsPeriodicGroups` per object and per minute, `durableObjectsInvocationsAdaptiveGroups` by type), the Worker's own invocations (`workersInvocationsAdaptive`) and D1 (`d1QueriesAdaptiveGroups`), in one GraphQL request plus two lookups. `cf:do-locations` stays as the longer-range "where did objects run" view.
- **Why:** to see billed time, hibernation and load on Cloudflare itself after a load test against dev, without dashboards or code in the Worker. The fields were found by introspecting the GraphQL schema.
- **Where:** `scripts/cf-analytics.sh`, `package.json`, `README.md` (Deployment: Analytics), `docs/load-tests.md`.

### The room's tables have no indexes

- **Date:** 2026-12-12.
- **Decision:** the `GameRoom` SQLite tables keep only their primary keys. Room migration `0002` drops `idx_roster_trips`, `idx_roster_absent`, `idx_roster_waiting` and `idx_battles_status_ends`; a room created before it drops them when it next starts. A Durable Object test checks that no other index exists.
- **Why:** each index entry a write changes is a billed row written, and rows written are most of what a match costs (about $1 per million, against $0.001 per million rows read). A roster holds at most 20 rows and the battles table a handful, so scanning them is cheap. In the quick load test (5 matches of 20 players, fast pace) rows written per match fell from 3,833 to 2,168 (-43%); each trip start and arrival went from 2 rows to 1. Rows read rose from about 8,500 to 43,400, which costs about $0.00004 a match, and round and arrival timing did not change. On dev, one 20-player match at production pace wrote about 3,700 rows with the indexes, so a match costs about $0.0028 instead of $0.0045 at list price.
- **Rejected for now:** not writing arrivals (the arrival would be worked out from `arrives_at`). It would save about 784 more rows a match, but every reader of a player's position would have to agree on it, the alarm would need another way to know an arrival was handled, and a move arriving just after `arrives_at` could skip the duel that arrival should start. Revisit only at a volume where rows written cost real money.
- **Where:** `apps/server/src/db/do-schema.ts`, `apps/server/drizzle-do/migrations/0002_lying_elektra.sql`, `apps/server/do-tests/room-queries.do.test.ts`, `docs/load-tests.md`.

### The room answers roster questions from memory

- **Date:** 2026-12-12.
- **Decision:** who is travelling, who arrives next, who is away and how many are alive are answered from the room's roster cache (`room/roster-cache.ts`), filled with one read of the whole roster, instead of SQL. Every write still goes to SQLite first, through `room/queries.ts`, which keeps the cache in step; a restart or hibernation starts with an empty cache and reads the roster once. Three Durable Object tests that counted the SQL statement for absent players ("fewer statements") now check the outcome instead: no roster read once the roster is cached, the dropped player found and their forfeit scheduled, and a restarted room finding everyone absent again. They mark players connected through the room's own `connect` path, as raw SQL changes bypass the cache.
- **Why:** with no indexes (see above), each of these questions read all 20 roster rows, about 1,000 times a match. In the quick load test rows read per match fell from 45,270 to 4,310 (-90%) and statements from 6,330 to 3,988, with rows written unchanged and round and arrival timing as before. Rows read are cheap ($0.001 per million), so this is mostly about not doing pointless work.
- **Where:** `apps/server/src/room/queries.ts`, `apps/server/src/game-room.ts`, `apps/server/do-tests/game-room-writes.do.test.ts`, `apps/server/do-tests/room-queries.do.test.ts`.

### A player's duel is not stored on the roster

- **Date:** 2026-12-12.
- **Decision:** room migration `0003` drops `roster.battle_id`. A player's duel is the active row in `battles` that names them: `room/queries.ts` reads it with the roster rows (a subquery) and the room keeps it in its roster cache, marking both fighters there when it stores a duel. Ending a duel deletes its row and writes each fighter's hit points, as before. Restart recovery only deletes duels that lost a fighter; a roster can no longer point at a duel that is gone. The Durable Object tests that set or read `battle_id` with SQL now use the battles table; the recovery test for a dangling reference now deletes a real duel's row and checks nobody is left in it after a restart.
- **Why:** writing the duel id onto both fighters' rows cost 2 rows written per duel (about 73 a match in the quick load test, about 3.5%), and the battles table already held the same fact.
- **Where:** `apps/server/src/db/do-schema.ts`, `apps/server/drizzle-do/migrations/0003_sleepy_nova.sql`, `apps/server/src/room/queries.ts`, `apps/server/src/room/recovery.ts`, `apps/server/src/game-room.ts`, `apps/server/do-tests/`.

### The room's tables are WITHOUT ROWID

- **Date:** 2026-12-12.
- **Decision:** room migration `0004` (written by hand, as Drizzle's schema cannot express it) rebuilds `roster`, `battles` and `match_state` as `WITHOUT ROWID` tables, so each row is stored in its primary key instead of in a table plus a separate index for its text key. A generated migration that rebuilds one of these tables would drop `WITHOUT ROWID`, so such a migration must be written by hand or edited (noted in `db/do-schema.ts`). The Durable Object test of the player lookup now expects the plan to use the primary key rather than `sqlite_autoindex_roster_1`, which no longer exists.
- **Why:** each insert wrote 2 rows (row and key index). In the quick load test inserts now write 1: a roster join and a new duel each save a row, about 56 rows a match. Rows written per match across this round of changes: 2,168 (indexes dropped) to 1,944.
- **Where:** `apps/server/drizzle-do/migrations/0004_without_rowid.sql`, `apps/server/src/db/do-schema.ts`, `apps/server/do-tests/room-queries.do.test.ts`.

### No further cuts to room writes for now

- **Date:** 2026-12-12.
- **Decision:** after the changes above (about 1,950 rows written per 20-player match in the quick load test, three quarters of them trip starts and arrivals), the remaining ways to write less are declined: not writing arrivals (about -36%), keeping duel choices in memory (about -9%), and keeping movement in memory or in WebSocket attachments (about -70%).
- **Why:** each one trades game state that survives a restart, hibernation or a deploy for fractions of a cent per match. Not writing arrivals also risks a move skipping the duel its arrival should start; choices in memory turn a choice made just before a restart into Attack; movement in memory or attachments loses positions on every deploy and on hibernation. Revisit only at a volume where rows written cost real money (past the 50 million included each month, about 25,000 matches).
- **Update, 2026-12-14:** the same quick load test now writes about 2,600 rows per match (737 trip starts and 737 arrivals, so a little over half; the loot rows and the duel and roster updates make up the rest), after loot was added and trips began to follow the straight-line distance. The shares above move with it: not writing arrivals is now about -28%, and keeping movement in memory about -56%. The decision stands, since the cost per match is still a fraction of a cent.
- **Where:** `apps/server/src/room/`, `apps/server/src/db/do-schema.ts`.

### The winner stays on the duel screen to see the loot

- **Date:** 2026-12-13.
- **Decision:** when a player defeats another, their duel screen does not close. The consumable buttons give way to a result panel listing what they found in the building and what they took from the defeated player, with an Exit button; the player closes the screen when they choose. The loot comes in `BATTLE_ENDED.loot`, sent to the winner only (the loser and others get no loot, so it stays private), instead of a separate `ITEMS_GAINED` after a duel. `ITEMS_GAINED` is now only for pickups on arrival. The loser, a flee and a forfeit keep the old result screen. The hook test that checked the opponent's name on the result screen now uses a loss, and new tests cover the winner's screen.
- **Why:** the loot used to appear in the header for a moment while the duel screen closed, so the player could not see what the win gave them.
- **Where:** `shared/protocol.ts`, `apps/server/src/game-room.ts`, `apps/client/src/hooks/useGameRoom.ts`, `apps/client/src/components/BattleModal.tsx`, `apps/client/src/App.tsx`.

### Screens are checked with a committed screenshot script

- **Date:** 2026-12-13.
- **Decision:** `bun run screens` renders the client's screens with sample states and saves desktop and phone screenshots to `apps/client/.screens/` (git-ignored). Layout changes are reviewed from those pictures before they are built into the game.
- **Why:** looking at a screen used to mean playing a match on dev; the script shows any state (an 81-building map, a won duel) in seconds.
- **Where:** `apps/client/scripts/screens.tsx`, `package.json` (`screens`), `docs/client.md`.

### Client code review: shared pieces instead of copies

- **Date:** 2026-12-13.
- **Decision:** a quality pass on `apps/client` with no change to what the player sees or does. The focus-and-Escape code of three dialogs became `useDialogFocus`, the two ticking clocks `useNow`, the reconnect wait `scheduleReconnect` (inside `useGameRoom`), saving a session `saveSession`. Half-point text, the health bar colour and the duel hint line moved to `screen-text.ts` (`halfText`, `hpBarColor`, `duelHintText`) and are unit tested. Google sign-in code left `App.tsx` for `auth/google.ts`, the two error classes for `api/errors.ts`, and the match screen's frame became `MatchLayout`, used by `App` and the screenshot script. Unused exports (`GoogleAuthSuccess`, the `AppType` re-export) and stale comments were removed.
- **Why:** the same code was written two or three times, so a fix to one copy could miss the others, and `App.tsx` held more than the shell.
- **Where:** `apps/client/src/` (`hooks/`, `auth/`, `api/`, `components/`, `screen-text.ts`, `session-token.ts`, `App.tsx`), `apps/client/scripts/screens.tsx`, `docs/client.md`, `README.md`.

### Lobby polls report the server build

- **Date:** 2026-12-13.
- **Decision:** `/api/join` requests (including the lobby poll every second) are made with `apiFetch`, the same fetch the API client uses, so their `X-Build-Id` answers reach the build watch. A page left open in the lobby across a deploy now reloads at once instead of when its match socket connects.
- **Why:** the join request used plain `fetch`, so the page that waits longest without another API call (the lobby) was the last to notice a new build.
- **Where:** `apps/client/src/api/client.ts`, `apps/client/src/App.tsx`, `apps/client/src/__tests__/build.test.tsx`, `docs/client.md`.

### Server code review: shared pieces instead of copies

- **Date:** 2026-12-13.
- **Decision:** a quality pass on `apps/server` and `shared` with no change to what players see or to the wire format.
  - The signed-in routes share `authorize` (session, then rate limit), `getLobbyStub`, `assignedMatch` and `releaseMatch`. `authorize`'s return type is left to inference so the RPC client keeps its typed answers.
  - Types and checks written several times are now one each: `LootGain` and `isDuelAction` (`shared/protocol.ts`), `randomHex` (`shared/shard-config.ts`), `RosterPlayer` and `PlayerDuelStats` as an alias of `DuelStats`.
  - Pure logic left `game-room.ts` for tested helpers: `roundEffects`, `duelEndLog` and `fighterName` (`room/duels.ts`), and `rollHealHalf` (`room/items.ts`, which rolls the same dice in the same order).
  - `GameRoom` and `Lobby` read their settings once, in the constructor, instead of on every call.
  - `ITEMS_GAINED.source` is typed as `"building"` only, which is all the server has sent since duel loot moved to `BATTLE_ENDED.loot`.
  - Unused code (`PlayerIdentity`, `MatchRow`, `isGearKind`, `ItemStore.get`) and stale comments were removed.
- **Why:** the same code was written two to six times, so a fix to one copy could miss the others. `game-room.ts` mixed rules that can be unit tested with runtime code.
- **Where:** `apps/server/src/index.ts`, `game-room.ts`, `lobby.ts`, `auth.ts`, `user-provisioning.ts`, `player-identity.ts`, `room/` (`duels.ts`, `items.ts`, `item-store.ts`, `snapshots.ts`), `duel/rules.ts`, `db/d1-schema.ts`, `shared/` (`protocol.ts`, `shard-config.ts`, `username.ts`, `item-config.ts`), `apps/client/src/hooks/useGameRoom.ts`, `apps/server/src/__tests__/`, `docs/configuration.md`.

### Test support code review: one source for timers and duel updates

- **Date:** 2026-12-13.
- **Decision:** a quality pass on `apps/server/integration/support/` and the load tests, with no change to what the bots do or what the tests check.
  - `paceAt` reads every production timer from the server's defaults (`MATCH_CONFIG`, `DUEL_CONFIG`, `CLIENT_PING_MS`) instead of typing them again. A new unit test pins the fast and production paces.
  - The browser and the scripted test client update a duel from `ITEM_USED` and `ROUND_RESOLVED` with the same helpers (`withItemUsed`, `withRoundResolved` in `shared/duel-playback.ts`), which are unit tested.
  - The load tests share `load/load-env.ts` (`intEnv`, `percentile`). The full-match test's measurements moved to `support/load-report.ts`. The lobby load test reads its limits from `MATCH_CONFIG`.
  - Smaller cleanups:
    - `ChosenStats` became `CoreStats`, and `GameClient.gains` uses `LootGain`.
    - The CPU arithmetic in `usage-log.ts` and the players-left count in `bot-matches.ts` are written once each.
    - An unused `ROUND_MS` export and two wrong comments in `bot-moves.ts` were removed or fixed.
- **Why:** the test pace and the test client copied server and client code by hand, so a change to the real thing could leave the tests on the old behaviour without anyone noticing.
- **Where:** `apps/server/integration/support/` (`pace.ts`, `client.ts`, `bot.ts`, `bot-moves.ts`, `bot-matches.ts`, `battle-suite.ts`, `server.ts`, `usage-log.ts`, `load-report.ts`), `apps/server/integration/load/`, `shared/duel-playback.ts`, `apps/client/src/hooks/useGameRoom.ts`, `apps/server/src/__tests__/` (`duel.test.ts`, `bot-matches.test.ts`), `docs/`.

### Scripts and CI review: shared helpers, one deploy script, a bounded ship

- **Date:** 2026-12-13.
- **Decision:**
  - `ci-watch.sh` and `ship-main.sh` share `scripts/lib/github.sh` (repository name, retrying request, the lookup of a commit's branch run). `cf-analytics.sh` and `do-locations.sh` share `scripts/lib/cloudflare.sh` (credential checks, namespaces, GraphQL request, "seconds ago" in both `date` dialects).
  - The three CI jobs install Bun through one composite action, `.github/actions/setup-bun`.
  - `check-authors.sh` no longer uses `eval`.
  - Every load script in `package.json` has a note.
  - `ship-main.sh` now follows only the commit's branch run (`ci:ship <sha> [branch]`, any branch but `main` by default). It waits until that run completes, and gives up without pushing if no run appears within a minute. Before, it counted the check runs of every branch the commit was on, and waited with no limit for them to appear.
  - `deploy:dev`, `deploy:prod` and the CI "Deploy to dev" job share `scripts/deploy.sh <dev|prod> [--dry-run]`: migrations, client build and Worker deploy with one build id. The checks before it stay with each caller (the scripts run typecheck and tests; CI has just run them).
- **Why:** the watch scripts, the analytics scripts and the three deploy paths each kept their own copy of the same steps. A ship could hang forever on a push GitHub never registered.
- **Not done:** pinning the actions to commit SHAs. The actions stay on major-version tags for now; the pinning is item 3 in [planned.md](planned.md).
- **Where:** `scripts/` (`lib/github.sh`, `lib/cloudflare.sh`, `ci-watch.sh`, `ship-main.sh`, `cf-analytics.sh`, `do-locations.sh`, `check-authors.sh`, `deploy.sh`), `.github/actions/setup-bun/action.yml`, `.github/workflows/ci.yml`, `package.json`, `README.md`, `docs/ci-scripts.md`, `docs/client.md`, `docs/configuration.md`.

### The map has no borders between squares; buildings are drawn smaller and centred

- **Decision:** the grid's squares touch, with no gap and no border between them. On a phone (narrower than `sm`, 640 px) each whole square is the travel button (a bigger touch target); from `sm` up only the building itself is clickable, and the building is drawn inside it at about 55% of the square (38% from the `lg` breakpoint, where the squares are large), centred, and is the only thing with an outline (solid for your building, dashed for your destination).
- **Why:** the full-size bordered boxes read as a wall. Smaller buildings on open ground make the traveller dots, which are drawn at the centre of a square, read as moving between buildings.
- **Where:** `apps/client/src/components/BuildingMap.tsx`, `apps/client/src/__tests__/interactions-match.test.tsx`, `docs/client.md`.

### Trip time follows the straight-line distance, so diagonals take √2 times as long

- **Decision:** a trip takes `5 s × √(Δcol² + Δrow²)`, rounded to the millisecond (`distanceBetween` and `travelDurationMs` in `shared/building-map.ts`). A building next door in a row or column is 5 s away, one diagonally next door 7.07 s, and the far corner of a 9 × 9 map 56.57 s (it was 40 s). The client shows the time to a tenth of a second (7.1 s). `stepsBetween` stays the larger of the column and row distances and still counts neighbourhoods (bot moves, how far apart players start); it no longer sets travel time. The trip of a fighter who fled a duel is timed the same way, from the duel's building to the adjacent one it picked (5 s, or 7.07 s if that building is diagonal); the `FLEE_STEPS` constant is gone.
- **Why:** the client draws each trip as a straight line at constant speed, and a diagonal line is √2 times as long as a straight one but took the same time, so diagonals made the ship visibly faster and cutting corners always won. The exact distance, not √2 on each diagonal step, keeps the speed the same on every trip (a per-step rule would make a trip 2 across and 1 down about 8% slower than the line drawn).
- **Not done:** bot timers are untouched. Trips are on average about 20% longer, so a match's pace shifts a little; the next load run shows how much.
- **Where:** `shared/building-map.ts`, `apps/server/src/game-room.ts` (`requestTravel`), `apps/client/src/components/BuildingMap.tsx` (`tripSeconds`), the building-map, room, travel and map tests, `README.md`, `docs/configuration.md`, `docs/bots.md`, `docs/integration-tests.md`, `docs/load-tests.md`.

### Config review: config files are typechecked, and a test keeps `prod` in step with the top level

- **Decision:** `vite.config.ts`, `vitest.config.mts` and both drizzle configs are now in a test tsconfig `include`, so `bun run typecheck` covers them. A unit test (`config.test.ts`, "wrangler.jsonc") compares the `prod` environment in `wrangler.jsonc` with the top level for everything environments do not inherit (rules, observability, assets, Durable Object bindings and migrations, the D1 binding, rate limits), allowing only the names and ids to differ.
- **Why:** an environment repeats the top-level settings by hand, and a missed copy would only show up on the first prod deploy. The configs were in no tsconfig, so a type error in them was never reported.
- **Also:** fixed the table list in the Durable Object drizzle config header. Bun is pinned in CI and wrangler by the lockfile (a caret range in `package.json`).
- **Also:** a second test applies every Durable Object migration, in journal order, to an empty SQLite database and fails unless every table left behind is `WITHOUT ROWID` (Drizzle cannot express it, so a generated migration that rebuilds a table would otherwise drop it unnoticed).
- **Not done:** the CSP in `public/_headers` is unchanged (`img-src` is wider than the client needs, but Google sign-in images are untested); `database_id` stays a placeholder until prod exists.
- **Where:** `apps/server/src/__tests__/config.test.ts`, `apps/server/tsconfig.test.json`, `apps/client/tsconfig.test.json`, `apps/server/drizzle.do.config.ts`.

### Test code review: shared helpers, smaller files, and tests for the modules nothing imported

- **Decision:**
  - The biggest test files are split by topic, with the shared set-up in a support file: `game-room.do.test.ts` into four files plus `do-tests/room-support.ts`; `interactions.test.tsx` into four `interactions-*` files plus `dom-support.tsx` (`installDom()` registers the fake browser); `use-game-room.test.tsx` into two files plus `use-game-room-support.tsx`. No test was added, removed or changed in the split (the counts match: 82 Durable Object tests before, and the unit tests the same plus the new ones below).
  - `trackedClients` (`integration/support/tracked-clients.ts`) replaces the `track` and `joinTogether` lines that three integration files each wrote out.
  - `match.integration.test.ts` waits `LOBBY_STALE_MS + 500` ms for the lobby to forget two players, instead of a bare 3,500.
  - New tests for modules no test imported: `regions.test.ts`, `api-errors.test.ts` and `item-store.do.test.ts` (batched inserts, the in-memory copy against the table, rebuilding after `clear`).
- **Why:** the three files were over 750 lines each; the copied helpers would drift; a timeout change in the lobby would have broken the 3.5 s wait without a failure pointing at it; and `ItemStore`, `resolveContinent`, `locationHintFor` and the two error classes were only reached indirectly, if at all.
- **Not done:** the short fixed sleeps in the integration tests are left (most wait to show that nothing happens). `recovery.ts`, `ErrorBoundary`, `useDialogFocus`, `useNow` and `MatchLayout` have no test of their own; they are covered through the room tests and the component tests. The 18 integration files and the balance scripts were not read line by line.
- **Where:** `apps/server/do-tests/`, `apps/server/integration/support/tracked-clients.ts`, `apps/server/src/__tests__/regions.test.ts`, `apps/client/src/__tests__/` (`dom-support.tsx`, `interactions-*`, `use-game-room-*`, `api-errors.test.ts`), `README.md`, `docs/client.md`, `docs/integration-tests.md`.

### Documentation review: wording fixes

- **Decision:** the README, `docs/` and the code comments were checked against the code. Every path and script name they mention exists, and the documented settings, limits, routes and lifetimes match the code. Three wording errors were fixed: the `travelStepMs` comment now says a trip takes a given time per cell of straight-line distance, not per "step" (a step in `shared/building-map.ts` is a neighbourhood count); the rules file said the server settings are not in `wrangler.toml` when the file is `wrangler.jsonc`; and a README paragraph about the Durable Object tests had another paragraph pasted into the middle of its sentence.
- **Why:** a reader who only has the docs should not be misled about what a "step" is or which file holds the settings.
- **Where:** `README.md` (Testing), `apps/server/src/match-config.ts`.

### Lobby timing lives in its own file so integration tests can import it

- **Decision:** `LOBBY_STALE_MS` moved from `apps/server/src/lobby.ts` to `apps/server/src/lobby-config.ts`. The integration tests run under Bun, which cannot load `lobby.ts` (it imports `cloudflare:workers`), so `match.integration.test.ts` failed to start in CI when it imported the constant from there. Integration and load tests may import only server modules that do not touch the Workers runtime.
- **Why:** the test-review change made the lobby wait in `match.integration.test.ts` follow the constant, and that import was the one that broke. The three integration files it touched could not be run locally (they start servers), so CI found it.
- **Where:** `apps/server/src/lobby-config.ts`, `apps/server/src/lobby.ts`, `apps/server/do-tests/lobby.do.test.ts`, `apps/server/integration/match.integration.test.ts`.

### A Durable Object test that depended on dice now fixes them

- **Decision:** "a third player arriving at a building with a duel waits inside" (`game-room-trips.do.test.ts`) sets a seeded random source on the room, through `useRng` in `do-tests/room-support.ts` (the items tests use the same helper). It failed once in about ten full runs: the room's dice are real, so the first duel can, rarely, end inside the 5 seconds the test lets pass, and the arriver then fights its winner instead of waiting.
- **Why:** a test of where a player waits should not depend on how a duel's dice fall. The assertion is unchanged.
- **Not confirmed:** seeds 1 to 8 all passed, so the exact roll that fails was not reproduced; the cause above is the likeliest, not proved. A fixed source makes the run repeatable either way.
- **Where:** `apps/server/do-tests/game-room-trips.do.test.ts`, `apps/server/do-tests/game-room-items.do.test.ts`, `apps/server/do-tests/room-support.ts`.

### Migrations review: `db:generate` runs from the repository root

- **Decision:** the schemas, the D1 migration (0000) and the Durable Object migrations (0000 to 0005) agree: `drizzle-kit generate` reports no schema changes for either database, and the journal lists every file. One fault was fixed: `bun run db:generate` failed from the repository root ("No schema files found"), because the config files' paths are relative to `apps/server`. The script now changes into `apps/server` first, as the other `db:*` scripts do.
- **Why:** the README tells people to run it after changing a schema, and it could not run as written, so a schema change would have been hand-edited or skipped. The `WITHOUT ROWID` risk is still guarded by the migrations test in `config.test.ts`.
- **Where:** `package.json`.

### Scripts review: three small faults fixed

- **Decision:** the shell scripts in `scripts/` and `apps/server/scripts/`, and the balance scripts, were read and the balance scripts run. Three faults were fixed:
  - `check-authors.sh` printed "All commits ... use allowed author and committer emails" and exited 0 when the range could not be resolved (a mistyped branch, a missing remote ref), because the failing `git log` sat on the left of a pipe. It now reads the log first and exits 2 with a message. CI checks all of `HEAD`, so it was not affected, but the pre-push check in `docs/contributing.md` uses a range.
  - `remote-bots.sh seed` sent every bot in one `INSERT`. D1 refuses a statement over 100 KB, which 2000 bots (the script's own limit) would exceed (about 145 KB). It now sends one `INSERT` per 500 bots (about 35 KB each). Not run against the remote dev database; the generated statements were measured locally.
  - `duel-balance.ts --seed abc` was accepted and ran with a meaningless seed; it now fails like a bad `--duels`.
- **Not changed:** `balance:duel` takes about 14 s in the cloud container; the docs say "under 10 seconds", which holds on a faster machine. `scripts/cf-analytics.sh` does not notice a failed D1 lookup until the GraphQL request fails, with a less clear message. The integration runner's slowest-first list is a hand-kept guess. None of them gives a wrong result.
- **Where:** `scripts/check-authors.sh`, `scripts/remote-bots.sh`, `apps/server/scripts/duel-balance.ts`.

### Integration test review: stale sockets and the lobby wait

- **Decision:** the integration support code and tests were read (`support/server.ts`, `pace.ts`, `battle-suite.ts`, `client.ts`, and the sleeps in every test file). Two faults were fixed:
  - `GameClient.connect` let a socket it had replaced still act on the client: if `reconnect()` ran while the old socket was closing, the old socket's close event could stop the new socket's pings and give the client the old close code. Events of a replaced socket are now ignored. No test did this on purpose; bots and tests close first and wait.
  - `lobby.integration.test.ts` waited a bare 3,500 ms three times for the lobby to forget silent players; it now waits `LOBBY_STALE_MS + 500`, as `match.integration.test.ts` already did.
- **Not changed:** the forfeit test's 2 s and 9 s waits follow from the fast pace's 6 s absence limit but are written as numbers; the comment in `lobby.integration.test.ts` says the test server waits 4 seconds when the support code sets 1 (the one test it applies to overrides it).
- **Where:** `apps/server/integration/support/client.ts`, `apps/server/integration/lobby.integration.test.ts`.

### Integration test review: the rest of the files

- **Decision:** every remaining integration file was read line by line (`bot.ts`, `bot-matches.ts`, `usage-log.ts`, all test files, both load tests). No fault in what the tests check was found. Two wording fixes:
  - The trip-announcement test about a player who connects between a trip starting and its announcement was titled "hears of it once", but it only checks that the trip is heard and is one trip. The room lists it in the sync and may announce it again in the batch, so hearing it twice is allowed. The title and comment now say that.
  - A variable in `usage-log.ts` shadowed an outer `now`; it is renamed.
- **Not changed:** the forfeit test's user list skips `f7`; the load report's "lowest players left" prints "Infinity" if no game was ever running (it cannot happen after the checks before it pass).
- **Where:** `apps/server/integration/trip-announcements.integration.test.ts`, `apps/server/integration/support/usage-log.ts`.

### Lint rules review: the D1 rule recognises more query builders

- **Decision:** `biome/no-bare-d1-query.grit` only recognised a Drizzle D1 query by a last call of `where`, `from`, `values`, `returning` or `onConflict…`. A query ending in `orderBy`, `groupBy`, `having`, `offset`, a join, `limit` or `set` could be awaited bare or left as a statement without a lint error. It now recognises those too. `limit` only counts when the chain holds a Drizzle `from`, and `set` only with `update`, so a rate limiter's `limit()` and a `Map`'s `set()` are not flagged. `lint-rules.test.ts` covers the new endings and the two look-alikes.
- **Not covered:** a `delete(table)` or `insert(table)` with nothing after it, because `delete` is also a `Map` and `Set` method. No such query exists in the code; the README says so.
- **Also:** the README's list of storage helpers now includes `storageList` and `storageGetAlarm`.
- **Where:** `biome/no-bare-d1-query.grit`, `apps/server/src/__tests__/lint-rules.test.ts`, `README.md`.

### A code review plan that covers the whole repository

- **Decision:** reviews follow `docs/code-review.md`, which divides every tracked file of the product into 22 chunks, each reviewed in one sitting with the tests that cover it. A file belongs to exactly one chunk. A chunk does not need its own commit: fixes may be committed as they are made, and one commit may finish several small chunks. The commit that finishes a chunk records what was read, fixed and left alone here and updates the plan's status table. Earlier reviews of single areas are not counted, so every chunk starts as not started.
- **Where:** `docs/code-review.md`, `README.md`.
- **Kept in step by a script:** `bun run check:review` (`scripts/check-review-coverage.ts`) checks the plan against `git ls-files` and fails when a tracked file is in no chunk or in two, or a listed path matches nothing. Files kept outside the plan on purpose are passed with `--exclude`. It is not part of CI.

### Code review chunk 1: shared types and rules

- **Read:** every file in `shared/`, `building-map.test.ts` and `username.test.ts`, the shared-helper tests in `duel.test.ts`, `items.test.ts` and `shard-config.test.ts`, and the server code that uses the shared guards (`game-room.ts` message handling, `room/snapshots.ts`). The duel playback applies a round's item uses before its attacks, as the server resolves them.
- **Fixed (behaviour change, agreed):** the name rules accepted characters that are drawn as nothing and a name that ended in punctuation carrying a combining mark.
  - A name can no longer contain a character Unicode marks as default-ignorable (`\p{Default_Ignorable_Code_Point}`): Hangul fillers, variation selectors, the combining grapheme joiner, Mongolian selectors. Three Hangul fillers were a valid, blank name, and "Bob" plus a variation selector was a different, identical-looking name that the case-insensitive uniqueness check did not catch.
  - The last character must be a letter or digit, which may carry combining marks. Before, a mark on a dash ("Bob-" plus an accent) counted as a valid end. Scripts whose names end in a mark on a letter (Devanagari "नमस्ते") are still accepted.
  - `usernameFromGoogleName` drops the same characters, and strips punctuation with marks left at the end by the cut.
  - Names already saved are not changed or re-checked; the rules apply to new names and renames. `username.test.ts` covers each case.
- **Fixed on a second pass (behaviour change, agreed):**
  - Names are tidied with NFKC instead of NFC, so `𝐁𝐨𝐛` (bold) and `Ｂｏｂ` (fullwidth) become `Bob` and the case-insensitive uniqueness check sees them as the same name. Letters from another script that look alike (Cyrillic `А` for `A`) are not caught; normalisation cannot, and a confusables table is more than this game needs.
  - At most 3 combining marks in a row at first (`USERNAME_MAX_MARKS_IN_A_ROW`; raised to 4 below): a letter with 18 accents is 20 characters and drew over the text around it. The Google cleanup drops marks beyond the limit. Real scripts (Vietnamese, Hebrew points, Gurmukhi, Burmese) are tested and accepted.
  - The mark limit is 4, not 3: a Burmese name such as `ကြွေး` has four marks in a row and the first limit refused it. Hindi and Tibetan need three, Vietnamese two.
  - Names are unique by a folded key, not by SQLite's `lower()`. `lower()` folds only `A` to `Z`, so `Émile` and `émile`, or `Ωmega` and `ωmega`, could both be registered. `users.username_key` holds `usernameKey(username)`, written by `d1UserStore` on insert and rename, with a unique index `users_username_key_unique` in place of `users_username_lower_unique`. Migration `0001` (since squashed into `0000`, see "Database migrations squashed") added the column with a default, fills it with `lower(username)` for the rows that exist (they are unique under `lower()` already, so this cannot clash) and swaps the index. A saved name with letters outside `A` to `Z` keeps the `lower()` key until its player renames; there are only test players on dev and no production database yet. The column is `NOT NULL`, with a default only in the migration, so a missed write fails loudly. The test seeds that insert users directly now write the key.
  - A bug in the suffix for a taken Google name: `candidateUsername` cut the name with `slice`, which counts UTF-16 units, so a name of letters outside the Basic Multilingual Plane could be cut in half a character (`𝒜𝒷𝒸𝒹𝒺\ud835-a1b2c3d4`) and saved, though the rules reject it. The cut could also leave a dot or dash before the suffix. Both now use `cutUsername`, which the Google cleanup shares. A test checks that every candidate of every attempt passes the rules.
- **Fixed (no behaviour change):**
  - `BattleState.uses` said heals were "already in the fighters' hit points". The fighters keep the hit points they brought into the duel; each use carries its user's hit points after it, and `hpNow` puts the two together. The comment now says that.
  - `isConsumableKind` took a `string`, but the room calls it on a kind a client sent, which can be anything. It now takes `unknown`, like `isDuelAction`.
  - `parseMatchId` built its pattern on every call; the pattern is now a constant.
  - The username length comment claimed an accented letter always counts once. It counts code points after normalisation, so a letter with a mark that cannot be composed counts as two. The comment now says so.
  - The protocol header gave the round length and grace period without saying they are defaults (`DUEL_ROUND_MS` and `DUEL_ACTION_GRACE_MS` change them).
  - The comments in `shared/package.json` listed three of the seven exports.
  - `hpNow`, and an item use inside a resolved round, had no unit test; `duel.test.ts` now covers both.
- **Not changed:**
  - `buildingLabel` repeats row letters after 26 rows. The largest map the settings allow is 20 players × 8 buildings, 13 rows.
  - `buildingMapOfSize(0)` gives `NaN` rows. The client only calls it with a building count from the server, which is never below one player's buildings.
  - `cutUsername` cuts by code points, so a cut can separate a letter from a mark that follows it (the letter stays, plainer). The name is still valid; cutting by grapheme would need `Intl.Segmenter` for a rare, cosmetic case.
- **Where:** `shared/protocol.ts`, `shared/item-config.ts`, `shared/shard-config.ts`, `shared/username.ts`, `shared/package.json`, `apps/server/src/db/d1-schema.ts`, `apps/server/drizzle-d1/migrations/`, `apps/server/integration/support/server.ts`, `apps/server/do-tests/lobby.do.test.ts`, `apps/server/src/__tests__/duel.test.ts`, `apps/server/src/__tests__/username.test.ts`, `apps/server/src/user-provisioning.ts`, `apps/server/src/__tests__/user-provisioning.test.ts`, `README.md`, `docs/code-review.md`.

### Database migrations squashed

- **Decision:** the D1 migrations (0000 and 0001) and the Durable Object migrations (0000 to 0005) were each replaced by one generated `0000` migration that creates the final schema, and the dev database and dev Worker were deleted and redeployed so nothing on dev carries the old history. The room's single migration was edited by hand to make every table `WITHOUT ROWID` again (Drizzle cannot express it, and the old `0004` and `0005` did it), and `config.test.ts` still fails if a table is not. The two tests that depended on the old `0001` (the backfill of saved names, and the default on `username_key`) were removed or rewritten: the column is now `NOT NULL` with no default, so a write that forgets the key fails.
- **Why:** only test data existed and no production database was created, so the history was cost without value: seven files to read for two schemas, and a hand-written backfill that no database needs. Squashing is only safe while no database with data worth keeping has applied the old files; once prod exists, migrations are only added, never rewritten.
- **Consequence:** a database or room that applied the old files cannot take the new `0000` (it would create tables that exist). A local database needs `rm -rf apps/server/.wrangler/state` and `bun run db:migrate:local`.
- **Where:** `apps/server/drizzle-d1/migrations/`, `apps/server/drizzle-do/migrations/`, `apps/server/src/__tests__/user-provisioning.test.ts`, `apps/server/src/__tests__/config.test.ts`, `docs/troubleshooting.md`.

### Code review chunk 2: duel rules

- **Read:** `duel/config.ts`, `duel/random.ts`, `duel/rules.ts`, `room/duels.ts` and `duel.test.ts`, with `items.test.ts` and `room-logic.test.ts` for the room helpers and the consumables, `room/travel.ts` for where a fleer goes, and the README's duel rules. `bun run balance:duel:exact` agrees with the numbers the comments quote (5.78 rounds on average, 29.7 for the slowest gear).
- **Checked and fine:** hit points and damage stay in whole half-points (no rounding anywhere); every random draw comes from the given `RandomSource`; a fleer makes no attack and is still hit before leaving; haste and chicken change who attacks, never how many dice are drawn; the shipped config always ends a duel.
- **Fixed (behaviour change, agreed):** `seededRandom.nextInt` now refuses a range outside 1 to 2^32, as `cryptoRandom` does. Before, `nextInt(0)` returned 0, so a test using the seeded source could pass on a call that crashes in a real game. Real games use `cryptoRandom`.
- **Fixed (deleted code, agreed):** `damageReduction` and `hpForDisplay` were only called by `duel.test.ts` (the client shows hit points through `shared/duel-playback.ts`). They and their assertions are gone; the damage reduction test still checks `damageReductionHalf` and the fighter's `drHalf`.
- **Fixed (no behaviour change):**
  - The `MAX_ROUNDS` comment said the engine throws. Only `runDuel` (the balance tools) checks it; a live duel is played round by round until someone is defeated or flees, and a match past its time limit waits for its duels. The comment now says so.
  - The `RoundResult.attacks` comment left out the case where one fighter flees by chicken and the other has nobody to attack. The `resolveRound` comment referred to "before flee existed"; it now says what decides the dice drawn.
  - New tests: a fighter who flees and is defeated before leaving is defeated, not fled; both random sources refuse a range of 0, negative, fractional, NaN or above 2^32.
- **Not changed:** `fleeDestinations` (chunk 8's file) would fail for a building with no neighbours; the smallest map the settings allow (2 players × 4 buildings) gives every building one. `duelConfigFromEnv` accepts any number JavaScript reads as a whole number (`1e3`, `0x10`), which is harmless for a setting only the owner can change.
- **Where:** `apps/server/src/duel/random.ts`, `apps/server/src/duel/rules.ts`, `shared/duel-config.ts`, `apps/server/src/__tests__/duel.test.ts`, `docs/code-review.md`.

### Code review chunk 3: duel balance tools

- **Read:** `duel-balance.ts`, `duel-exact.ts` and `duel-targets.ts`, the README's "Duel balance" section and the two `package.json` scripts. Both scripts ran: the exact one in 0.1 s, the simulation in 11.9 s, and both within their targets.
- **Checked and fine:** the simulation plays the game's own `runDuel`; the exact script shares the game's formulas (`attackTotal`, `defenseTotal`, `damageReductionHalf`, `maxHp`) and not its round logic, so agreement between the two checks `resolveRound`; its handling of two fighters dropping in the same round matches the game (the coin decides who strikes first); the targets match the README; the simulation's bands leave about four standard errors of room.
- **Fixed (behaviour change, agreed):**
  - `duel-exact.ts` stops with an error after `MAX_ROUNDS` rounds, as `runDuel` does. Before, a config that could not deal damage left it looping forever, because a fighter's chance of still standing never fell below its stopping point.
  - `duel-exact.ts` rejects arguments other than `--verbose`, as `duel-balance.ts` rejects unknown ones. Before, a mistyped option ran with the defaults.
- **Fixed (no behaviour change):** the exact script now uses `damageHalf` from the rules instead of its own copy of the damage formula, so a change to the rule cannot leave it measuring something else. Its output is identical. The simulation's time was documented as "under 10 seconds" but takes 10 to 15 s (11.9 s here), so the README, `package.json` and the script header say that; the exact script's header said "seconds" and now says under a second; the longest pairing in the `duel-targets.ts` header is 8.39, not 8.40.
- **Not changed:** `--seed` takes numbers above 2^32 and wraps them (harmless). The exact script's stopping point of 1e-13 left cannot change any printed figure.
- **Where:** `apps/server/scripts/duel-exact.ts`, `apps/server/scripts/duel-targets.ts`, `apps/server/scripts/duel-balance.ts`, `README.md`, `package.json`, `docs/code-review.md`.

### Code review chunk 4: items

- **Read:** `room/items.ts`, `room/item-store.ts`, `shared/item-config.ts`, the item parts of `game-room.ts` (`pickUpLoot`, `shareOutItemsInTx`, `useItem`, the loot laid out at match creation) and the three test files. 26 unit tests and the 86 Durable Object tests passed.
- **Checked and fine:** the item copy is safe to hand out because every write replaces the item object; the one-use-per-round limit; a heal at full health is refused and the item kept; the copy is read again from the table after a restart; a drawn item the winner cannot carry is left in the building and not replaced.
- **Fixed (behaviour change, agreed):**
  - `shareOutItemsInTx` drew the loser's items twice when there was a winner and threw the first draw away. It now draws once. The odds are the same; the random source is used less. The seeded tests passed unchanged.
  - The item copy could keep a change that the table had rolled back, if a later statement in the same transaction threw. All room transactions now go through `GameRoom.transact`, which forgets the copy when a transaction fails, so the next read comes from the table.
- **Fixed (no behaviour change):** a comment above `shareOutItemsInTx` had two sentences run together on one long line.
- **Not changed:** the player list copy (`rosterCache`) works the same way and has the same rollback question; it belongs to the game-room chunk.
- **Where:** `apps/server/src/game-room.ts`, `docs/code-review.md`.

### Code review chunk 5: travel, meetings and alarms

- **Read:** `room/travel.ts`, `room/pairing.ts`, `room/alarm-schedule.ts`, how `game-room.ts` uses them (`requestTravel`, `completeArrivals`, `startDueDuels`, `syncNextAlarm`, `alarm`), `dueArrivals` and `nextArrival` in `room/queries.ts`, and the two test files. The pairing and room logic unit tests (51) and the trips Durable Object tests pass.
- **Checked and fine:** an arrival where an unengaged player stands starts a duel at once, and one where a duel is going waits; a new trip only moves an alarm earlier, and the full recomputation runs when an alarm goes off or its time is unknown (after a restart); a paused duel is resumed at the time limit, so it cannot hold a match open; starting spots and flee destinations are fixed by the seed.
- **Fixed (behaviour change, agreed):** players who arrived at the same moment were handled one at a time in player id order, and a duel was looked for after each, so with three arrivals the two lowest ids fought even when a third had set off first. `README.md` and `pairing.ts` say the one who set off first comes first. `dueArrivals` now orders by arrival time, then departure time, then id, as `pairWaitingPlayers` does. A Durable Object test covers it and fails without the change.
- **Fixed (no behaviour change):** the file comment of `alarm-schedule.ts` sat below its import and still said "helpers"; it is at the top now.
- **Not changed:** `fleeDestinations` on a one-building map has nothing to choose from; a match has two players at least, so the map never has fewer than 8 buildings. `setDuelPaused` does not wait for the alarm to be set (`void this.syncNextAlarm()`); that is for the game-room chunk.
- **Where:** `apps/server/src/room/queries.ts`, `apps/server/src/room/alarm-schedule.ts`, `apps/server/do-tests/game-room-trips.do.test.ts`, `docs/code-review.md`.

### Code review chunk 6: room storage and migrations

- **Read:** `db/do-schema.ts`, `room/queries.ts`, `room/roster-cache.ts`, `room/snapshots.ts`, `room/recovery.ts`, the two room migrations, and the four test files. The snapshot and roster cache unit tests (9) and the room-queries and room-writes Durable Object tests pass; `db:generate` reports no changes.
- **Checked and fine:** the schema and the migrations agree and every table is still `WITHOUT ROWID` (`0001` only adds a column); every lookup is by primary key and the room has no other indexes by decision; the roster copy starts empty after a restart and is filled from the table, and recovery removes duels whose fighters are no longer both in the match; a duel snapshot gives each player only their own choice and no fighter's gear; a public trip carries no hit points.
- **Fixed (behaviour change, agreed):** the answer to chunk 4's open question. The roster copy kept a change that a failed transaction had rolled back (a probe started a trip inside a transaction that then threw: the room read the trip from its copy, the table had none). So did the count of players alive and the match row. `GameRoom.transact` now forgets all of them, together with the item copy, when a transaction fails, so the next read comes from the tables. A Durable Object test covers it and fails without the change.
- **Fixed (no behaviour change):** `ROSTER_SQL` also held duel queries, and `WRITE_SQL` held two duel reads. The reads are in one object, now `READ_SQL`, and `WRITE_SQL` has only writes. A comment in `do-schema.ts` named room migration 0004, which was squashed into 0000. The header of `roster-cache.ts` now lists a failed transaction among the things that clear it.
- **Not changed:** saving an arrival and starting the duel it causes are separate transactions; a restart between them is repaired, because the room looks at every building for pairs when it comes back.
- **Where:** `apps/server/src/game-room.ts`, `apps/server/src/room/queries.ts`, `apps/server/src/room/roster-cache.ts`, `apps/server/src/db/do-schema.ts`, `apps/server/do-tests/game-room-writes.do.test.ts`, `apps/server/do-tests/room-queries.do.test.ts`, `docs/code-review.md`.

### Code review chunk 7: room connections

- **Read:** `room/socket-hub.ts`, `room/liveness.ts`, `room/rate-limit.ts`, `room/keyed-queue.ts`, `room/forfeit.ts`, their four unit test files, and how `GameRoom` uses them (the upgrade in `fetch`, `webSocketMessage`, `webSocketClose`, `webSocketError`, `dropSilentSockets`, the forfeit clock and the restart path). Also the `connection` and `forfeit` integration tests.
- **Checked and fine:**
  - **Hibernation:** a socket's attachment (player, connection time, pause permission) is all the hub needs; its socket lists are rebuilt from the runtime when next used.
  - **Restart:** a restart starts the clock only for players with no open socket, and keeps a clock that was already running.
  - **Second tab:** a second tab closes the first with 4001. The first one's close does not start the player's clock, because the new socket is open.
  - **Silent sockets:** a socket silent for more than 15 s is closed, and the clock starts unless the player has another open socket. It is looked for every 5 s while anyone is connected.
  - **Forfeits:** a no-show's clock runs from the start of the match. A dropped player's clock runs from the drop. A player who comes back before their deadline is not forfeited, even if the alarm is late, because connecting clears the clock. A duelist is never forfeited mid-duel.
  - **Message limits:**
    - Messages over 512 characters are dropped before they are parsed.
    - Each player has a bucket of 30 messages a second.
    - Pings are answered by the runtime and never reach the room.
  - **Queue:** a failed task in the per-duel queue does not block the next.
- **Added (tests only):** `do-tests/game-room-connections.do.test.ts`. Until now these rules were covered only by the integration tests, or not at all. It covers:
  - a no-show's clock, and connecting stopping it
  - a second tab not starting the clock
  - a silent socket starting it at 15 s plus 1 ms, and coming back stopping it
  - an oversized message costing nothing
  - a flood being cut off when the bucket is empty
- **Fixed (no behaviour change):** the comment on `webSocketError` said it closes with 1011. The socket is actually closed with 1000, since `webSocketClose` answers every code outside 1000 and 3000-4999 with 1000.
- **Not changed:**
  - Messages that are not valid JSON are parsed before the rate limit is checked, so they cost no token. A message is at most 512 characters, so parsing it is cheap.
  - A player's bucket is refilled when they reconnect. Reconnecting costs a ticket check in the Worker, so it is no cheaper way to flood.
- **Where:** `apps/server/src/game-room.ts`, `apps/server/do-tests/game-room-connections.do.test.ts`, `docs/code-review.md`.

### Code review chunk 8: the `GameRoom` Durable Object

- **Read:** all of `game-room.ts` and `match-stats.ts`, their two test files, and the `match`, `match-timeout` and `api-and-protocol` integration tests.
- **Checked and fine:**
  - **Ending once:** a match ends only through the last player standing or the time limit. The time limit waits until no duel is running. A forfeit loop stops as soon as the match is not active.
  - **Result:** the result goes to D1 with retries, and the room wipes itself only after that write succeeds.
  - **Concurrency:** resolving a round, recording a choice and using an item contain no `await`, so an alarm and a message cannot interleave inside one. The per-duel queue is a second guard.
  - **Validation:** every client message is checked before it changes anything: duel id, round, timing, item kind and ownership, building number, and the pause flag and permission.
  - **Bystanders:** other players learn only trips, kills (names), the number alive and the final results. Duel, item and self messages go to the fighters or the player alone.
- **Fixed (behaviour change on an error path, agreed):** a message already on its way when the room wiped itself read a table that no longer existed and threw ("no such table: roster"). `webSocketMessage` now ignores messages once the room is wiped, as `fetch` and `webSocketClose` already did.
- **Fixed (no behaviour change):**
  - A duel round that threw during an alarm was swallowed by `Promise.allSettled`. It is now logged with the duel's id (and still tried again at the next alarm), and the other duels and the rest of the alarm still run.
  - `setDuelPaused` started the alarm update without waiting for it. It now waits, so a failure is not an unhandled rejection and the alarm is set before the handler returns.
- **Tests:** `do-tests/game-room.do.test.ts` has two new tests, one for each of the first two fixes; both failed before the fix.
- **Not changed:**
  - A room that is woken after its wipe runs its migrations again and leaves empty tables. It has no match, so it answers "no such match" or "may leave", and nothing is stored.
  - A socket closing while the final D1 write is waiting can set an alarm for "now". The wipe deletes the alarm.
  - With `MATCH_STATS=1` the room keeps every statement's cursor for the whole match. That is for the load tests only, and memory grows with the match length.
- **Where:** `apps/server/src/game-room.ts`, `apps/server/do-tests/game-room.do.test.ts`, `docs/code-review.md`.

### Code review chunk 9: lobby, regions and match settings

- **Read:** `lobby.ts`, `match-config.ts`, `regions.ts`, `lobby-config.ts`, its DO and integration tests, and the `/api/join` and leave routes in `index.ts`.
- **Checked and fine:** the 14 `MATCH_*` defaults and ranges match `docs/configuration.md`; the countdown (starts at the minimum, cancelled below it, a full queue starts at once, extra players wait); stale players are dropped after `LOBBY_STALE_MS`, also after a restart; the alarm is written only when needed; region fallback and location hints.
- **Fixed (behaviour change, agreed):**
  - **Start being retried:** a start that fails (room or D1) keeps its roster as `pending` and retries every 2 s. While that happened a rostered player's poll got "not queued", the Worker answered `choose_stats`, the client stopped polling, and they could forfeit as a no-show. Now `poll` and `join` answer a pending player with the lobby status (no queueing, no retry per poll), so they keep polling and are sent to the match once it is recorded.
  - **Leaving:** `Lobby.leave` returns false for a pending player and `/api/lobby/leave` answers 409 ("Your match has already started"), as it already did once D1 held the assignment. Before, leave said OK and the retry put the player in the match anyway.
  - **Second match:** the name read when a match is made (`refreshNames`) also reads `match_id`. Players assigned to another match are dropped from the roster (no extra D1 read); if fewer than the minimum remain, they go back to the front of the queue.
- **Fixed (no behaviour change):** the `lobby.ts` header comment named `STALE_MS`; the constant is `LOBBY_STALE_MS`.
- **Tests:** two DO tests in `lobby.do.test.ts`, both failing before the fix.
- **Not changed:** a player who changes region mid-queue can for up to 3 s be in two regional queues; the `match_id` check at match start stops a second match.
- **Where:** `apps/server/src/lobby.ts`, `apps/server/src/index.ts`, `apps/server/do-tests/lobby.do.test.ts`, `README.md`, `docs/code-review.md`.

### Code review chunk 10: HTTP API, Worker plumbing, identity and accounts

- **Read:** `index.ts`, `http-rate-limit.ts`, `cf-async.ts`, `auth.ts`, `player-identity.ts`, `user-provisioning.ts`, `config.ts`, `d1-schema.ts`, the D1 migration and Drizzle config, `wrangler.jsonc` (limits, assets), their unit tests and the `api-and-protocol` integration test.
- **Checked and fine:** every signed-in route checks the session, then its rate limit, before reading anything; body limits (16 KiB for sign-in, 1 KiB elsewhere) also count streamed bodies; every `/api/*` response carries `no-store`, `nosniff` and the build id, errors included; a release from a match is guarded by `match_id`, so it cannot free a newer assignment; Google tokens are checked for signature, algorithm, issuer, audience, expiry, not-before, `sub`, e-mail and `email_verified`, with one rate-limited key refresh for an unknown `kid` and cached keys served through an outage; a session token and a socket ticket have separate scopes, and a ticket is bound to its match; accounts survive a sign-up race (insert, read back, retry with a new suffix) and names are unique ignoring case through `username_key`; both secrets are required and the JWT secret has a minimum length; all D1 access goes through `cf-async.ts`.
- **Fixed (behaviour change, agreed):**
  - **Sign-in with a JSON `null` body** answered 500 (`body.idToken` threw); it now answers 400, like every other body that is not a usable token. The integration test also covers `42` and `[]` (few cases, because sign-in allows 10 requests a minute per address and the file makes 9).
  - **Unknown `/api/*` routes** answered Hono's plain-text "404 Not Found"; they now answer `{ "error": "Not found" }` like every other API error.
- **Fixed (no behaviour change):** the `index.ts` header comment now lists `/api/username` and `/api/lobby/leave`; `user-provisioning.ts` no longer re-exports `USERNAME_MAX_LENGTH` for its test; `game-core.test.ts` became `player-identity.test.ts` (its session-and-ticket test duplicated one in `auth-google.test.ts`, and its cache-lifetime test moved there).
- **Not changed:**
  - Session tokens carry a `username` claim that nothing reads and that goes stale after a rename. Harmless; the token is only ever used for its `sub`.
  - The "no rename during a match" check is read before the write. A rename racing the roster being built is harmless: the room shows the names it started with.
  - `/ws/*` refusals are plain text: a browser cannot read the body of a failed upgrade.
- **Where:** `apps/server/src/index.ts`, `apps/server/src/user-provisioning.ts`, `apps/server/src/__tests__/` (`player-identity.test.ts`, `auth-google.test.ts`, `user-provisioning.test.ts`), `apps/server/integration/api-and-protocol.integration.test.ts`, `docs/code-review.md`.

### Code review chunk 11: client connection and session

- **Read:** `useGameRoom.ts`, `useLobbyPoll.ts`, `api/client.ts`, `api/errors.ts`, `auth/google.ts`, `session-token.ts`, `build.ts`, the session, join and ticket code in `App.tsx` that uses them, the server side of the socket closes, and their tests.
- **Checked and fine:** reconnecting backs off (1 s doubling to 15 s, plus jitter) and stops when the player is out, the match is over or the session expired; three closes before opening, or a room the server no longer knows, hand over to matchmaking; a missed pong gives up on the socket and ignores its late timers; the session token is saved on sign-in, removed on sign-out and on a 401 a silent sign-in cannot fix, and a silent renewal never switches account; the build watch stays out of date once it is, and reloads at most once per server build; the tests use fake timers and a fake socket.
- **Fixed (behaviour change, agreed):**
  - **Reconnect after "another tab took over"** tried the first ticket again, which had long expired; the upgrade was refused and the player waited 1 to 1.4 s for the retry. A ticket is now tried once per hook; the 4001 test checks the new connection's ticket.
  - **A replaced socket's late close** (the connection effect re-ran while the old socket was open) marked the new connection disconnected and cleared its duel until the next sync. The old socket's handlers are now detached before it is closed, as the pong path already did.
  - **`readApiError`** showed any non-JSON body, so a proxy's HTML error page reached the player as markup. It now uses a plain-text body only when it is at most 200 characters and does not start with `<`; otherwise the caller's message.
  - **Silent sign-in and a dismissed One Tap** waited out its 8 s timeout. A dismissal now ends it at once, unless Google's reason is `credential_returned` (that moment can come before or after the callback, so the credential is never lost). New `google-auth.test.ts` covers each answer.
  - **A connection that opens and drops at once** reconnected every 1 to 1.4 s for ever, because opening reset the backoff. The backoff now resets only after the connection stayed open for 10 s (`STABLE_CONNECTION_MS`).
- **Fixed (no behaviour change):** close code 4001 is `CLOSE_SUPERSEDED` in `shared/protocol.ts`, used by the room (`socket-hub.ts`) and the client; the hook names its jitter, latency step and the abnormal-close code.
- **Not changed:**
  - One failed lobby poll (network blip, 429, 5xx) ends polling and shows the error screen with "Try again", and the server drops a player silent for about 3 s. That is the screen's design, so it belongs to chunk 12.
  - The saved session is shared by all tabs but signing out is per tab: another tab keeps its in-memory token and a later silent renewal saves it again (chunk 12).
- **Where:** `apps/client/src/hooks/useGameRoom.ts`, `apps/client/src/api/client.ts`, `shared/protocol.ts`, `apps/server/src/room/socket-hub.ts`, `apps/client/src/__tests__/` (`use-game-room.test.tsx`, `use-game-room-edge.test.tsx`, `client.test.ts`, `google-auth.test.ts`), `apps/client/src/auth/google.ts`, `docs/client.md`, `docs/code-review.md`.

### Code review chunk 12: client shell and screens outside a match

- **Read:** `main.tsx`, `App.tsx`, `screen-text.ts`, `useNow.ts`, the error, lobby, build, name, end-of-match and update screens, and their four test files.
- **Checked and fine:** every `/api/join` answer and every end of a match has a screen, "Finding your game..." covers the wait, and stale answers are dropped by the epoch and in-flight checks; a render error shows a recovery panel (the whole page, and the map on its own); the name editor checks with the server's own `checkUsername` and still shows the server's refusal; the builds come from the same list the server accepts; every control is a real button or a labelled input, with busy buttons that ignore repeat clicks; the update prompt decides once per build, so a double render cannot reload twice.
- **Fixed (behaviour change, agreed):**
  - **Sign-in screen without its Google button:** the button was drawn by an effect in `App` that ran only when the session changed. After a session expired (or a sign-in failed) the error screen was shown at that moment, so there was nowhere to draw it, and "Back to sign-in" showed an empty box until a reload. The screen is now its own component (`SignInScreen`), which draws the button each time it is shown.
  - **A failed lobby poll** (a network blip, a 429 or a 5xx) ended the wait with the error screen, and the server forgot the player a moment later. A poll that fails is now tried again at the next interval, and the error shows after three failures in a row (`MAX_LOBBY_POLL_FAILURES`, the 3 s the server waits). An expired session is still shown at once.
  - **Lobby announcements:** the whole lobby card was a live region, so a screen reader could re-read it every second. Only a hidden line, with the queue size and whether the game is about to start, is announced now.
  - **Sign-out in another tab:** the session is shared by every tab but a sign-out was not. A tab now follows the `storage` event: a renewed session for the same player swaps its token, a sign-out or another account signs it out (without removing what the other tab saved).
- **Fixed (no behaviour change):** `requestSilentGoogleCredential` takes the client id as an argument (default: the build's), so its test no longer depends on which file loads the module first; `authedRequest` and `readApiError` ask for only the parts of a response they read (`ApiResponse`), which lets a test file import `App` without the compiler mixing up the browser's and Bun's `Response`; `App` is covered by its first test file (`app.test.tsx`, with fake timers and a fake server).
- **Not changed:**
  - The build picker's radio buttons are each a Tab stop and arrow keys do not move between them, as the ARIA radio pattern asks. They are reachable and labelled.
  - The end-of-match and build screens are `aria-modal` dialogs that do not move focus into themselves. They fill the page, so nothing behind them can take focus.
  - Signing out does not tell the server, so a queued player stays in the lobby for up to 3 s until the server stops hearing from them.
- **Where:** `apps/client/src/App.tsx`, `apps/client/src/components/` (`SignInScreen.tsx`, `LobbyScreen.tsx`), `apps/client/src/api/client.ts`, `apps/client/src/auth/google.ts`, `apps/client/src/__tests__/` (`app.test.tsx`, `sign-in-screen.test.tsx`, `interactions-screens.test.tsx`, `google-auth.test.ts`), `docs/client.md`, `docs/code-review.md`.

### Code review chunk 13: client match and duel screens

- **Read:** `MatchLayout`, `MatchHeader`, `MatchTimer`, `BuildingMap`, `BattleModal`, `BattleResultModal`, `FoundPopup`, `useDialogFocus` and their four test files, and how `App` and `useGameRoom` feed them.
- **Checked and fine:** the duel's round bar and the match timer both use the server's clock (`clockOffsetMs`, and the connection delay for the round); a late or repeated choice only sends a message the server ignores or accepts, and the buttons lock when it could no longer arrive; only public trips are drawn and the opponent's gear and dice are never shown; the map is never narrower than 16rem and a whole square can be tapped on a phone.
- **Fixed (behaviour change, agreed):**
  - **Duel hint:** it was a live region that read "you will attack in 2s", interrupting a screen reader every second. The visible line is unchanged; a hidden line without the seconds is announced.
  - **Focus in the duel:** focus stayed behind the duel screen. It moves to Attack when a duel opens and to Exit when the player has won.
  - **Dialog focus (`useDialogFocus`):** it now gives focus back to what had it, keeps Tab on the dialog's button, and no longer pulls focus back to Close each time the header renders (an inline `onClose` re-ran its effect).
  - **Find popup during a duel:** it could sit hidden under the duel, where Escape closed it unseen. It now waits until the duel and its result are closed (`foundPopupVisible`).
- **Fixed (no behaviour change):** the map's frame loop ran for the rest of the match after the first trip; it now stops once the last trip has arrived and restarts when a new one is announced.
- **Not changed:**
  - `BattleModal` uses the first two fighters; the protocol always sends two.
  - The duel's round bar is a progress bar redrawn every frame; it is not a live region, so nothing is announced.
  - The held find popup is tested through `foundPopupVisible`, not through `App` (which would need a fake socket).
- **Where:** `apps/client/src/` (`hooks/useDialogFocus.ts`, `components/BattleModal.tsx`, `components/BuildingMap.tsx`, `screen-text.ts`, `App.tsx`), the tests beside them, `docs/client.md`, `docs/code-review.md`.

### Code review chunk 14: client page, build and test setup

- **Read:** `index.html`, `index.css`, `vite-env.d.ts`, `public/_headers`, `vite.config.ts`, `package.json`, both tsconfigs, `scripts/screens.tsx`, `security-headers.test.ts`, `dom-preload.ts` and `dom-support.tsx`, with `bunfig.toml`, `build.ts`, `main.tsx`, the Google sign-in loader and the Worker's assets setup. I also ran a real client build.
- **Checked and fine:** the build id reaches the bundle (`VITE_BUILD_ID`, passed by `deploy.sh`); the script, connect, style and frame rules match Google's published sign-in list and there is no inline script or `eval`; the React chunk split works on this Vite; `_headers` is copied into the build; the test DOM setup restores every global it changes; the app and test tsconfigs load the right types.
- **Fixed (behaviour change, agreed):**
  - **Content-Security-Policy:** `img-src` allowed any https image, and `worker-src` and `font-src` allowed things the page never uses. Images are now limited to this site and `data:`; the other two rules are gone (they fall back to `default-src 'self'`). Google's button draws inside its own frame, so it is not under this rule, but sign-in can only be confirmed in a real browser after the next deploy.
  - **`index.html`:** an empty favicon (`data:,`) stops the browser asking for `/favicon.ico`, which the single-page fallback answered with the page itself. The long comments, which shipped to every player, are cut to one line.
- **Fixed (no behaviour change):**
  - **CSP test:** it pinned only some directives. It now compares the whole policy with the expected list, so a new or wider directive fails.
  - **Screenshot script:** it covered only the match screens. It now has samples for every screen: sign-in, build choice and change, lobby (with and without a start time), the three end screens, a lost duel and a flee, the join error, the update notice and the error screen.
- **Not changed:**
  - There is no `Strict-Transport-Security` header: `workers.dev` is on the browsers' HSTS list. Add one if the game moves to a custom domain.
  - `style-src` keeps `'unsafe-inline'`: React sets style attributes on the map's travellers, and Google's button needs it.
- **Where:** `apps/client/public/_headers`, `apps/client/index.html`, `apps/client/scripts/screens.tsx`, `apps/client/src/__tests__/security-headers.test.ts`, `README.md`, `docs/client.md`, `docs/code-review.md`.

### Code review chunk 15: test setup, load tests, workspace and CI

- **Read:** the Durable Object test setup (`vitest.config.mts`, tsconfigs, `setup.ts`, `clock.ts`, `room-support.ts`), both load tests and `load-env.ts`, `lint-rules.test.ts`, `package.json`, `bunfig.toml`, `biome.json` and both Grit rules, `.gitignore`, `wrangler.jsonc`, the CI workflow and setup action, and every script in `scripts/`.
- **Checked and fine:** the fake clock is installed and removed around each test, so it cannot leak; room helpers drive the room through the same entry points as sockets; tests that depend on dice seed them, and the rest assert outcomes that hold for any roll. The lint-rule test matches its 8 expected diagnostics line by line. Bun (1.4.4) and Biome (2.6.10) versions agree everywhere. Every `LOAD_*` setting is listed in `docs/load-tests.md`. Skipping a job on `main` needs a successful check run of the same name for the same commit. No script prints a secret. Dev and prod wrangler config differ only where they must.
- **Fixed (behaviour change, agreed):** a load-test setting that was set but invalid (`LOAD_PLAYERS=50`, a typo in `LOAD_PACE`, `LOAD_TICK_MS=abc`) was silently replaced by its default, so a run could report on settings nobody asked for. `intEnv` now throws, naming the setting and its range; the new `choiceEnv` does the same for `LOAD_LEAVE`, `LOAD_PACE` and `LOAD_TRACE`; `LOAD_TICK_MS` is checked against the Worker's own 0 to 5000. Unset or empty still means the default. `LOAD_PACE=fast` and `LOAD_TRACE=recent` are now accepted spellings of the defaults.
- **Fixed (no behaviour change):** a unit test (`load-env.test.ts`) covers both readers; the load-test headers and `docs/load-tests.md` say invalid values stop the run.
- **Not changed:** the CI actions stay on major-version tags. SHA pinning is already listed in `docs/planned.md` (item 3), best done with automated dependency updates so the pins do not go stale.
- **Where:** `apps/server/integration/load/load-env.ts`, `full-match.load.test.ts`, `lobby.load.test.ts`, `apps/server/src/__tests__/load-env.test.ts`, `docs/load-tests.md`, `docs/code-review.md`.

### Code review chunk 16: integration support and bots

- **Read:** everything in `integration/support/` (server start-up, test client, pace, bots, bot runner, trace, reports, usage log), the integration README, `run-integration.sh`, the three no-server test files and `bot-matches.test.ts`; also the bots the room plays for an admin (`room/bots.ts` and the bot driver in `game-room.ts`), which were in no chunk.
- **Checked and fine:** the client ignores events of a socket it replaced and its waits name what they waited for; the local server gets every timer of the pace and its state is removed on `stop()`; the runner starts the slowest files first and fails if any file fails; bots behave as `docs/bots.md` says, apart from the points below.
- **Fixed (behaviour change, agreed):**
  - **Failed reconnect:** a test bot whose reconnect failed (eliminated while away) kept looping until its 24-minute limit, which held up the end of a load test. It now stops, as `docs/bots.md` says.
  - **Match time limit:** `startServer` set every timer of the pace except `MATCH_MAX_MINUTES`, so integration matches ran with the 20-minute default. It now passes the pace's limit (2 minutes at the fast pace); tests can still override it.
- **Fixed (no behaviour change):**
  - **One copy of the bot rules:** the room's bots had their own copies of the dwell time, the 10% Flee, the item choice and the trip memory. These are now in `shared/bot-moves.ts` (`dwellMs`, `chooseAction`, `chooseItem`, `chooseDestination`, `TripMemory`, `botPace`), used by both. The test bots' `World` wraps `TripMemory`; `room/bots.ts` is gone. The random draws happen in the same order as before.
  - **`pickMove`:** on a map of one building it threw (`nextInt(0)`); it now stays put. Not reachable in a real match (at least four buildings), but the rule says it works.
  - **Start-up cleanup:** a failed `startServer` now kills `wrangler`, closes the database and removes its directory.
  - **`GameClient.close()`** stops the pinger even when the close times out.
  - **Wording:** the hunt comment said five and ten minutes (the constants are four and eight); two headers still called the shared rules the load test's.
  - **Tests:** `room-bots.test.ts` became `bot-rules.test.ts`, covers the shared rules and the chased building; a one-building map is tested.
- **Not changed:** the usage-log test expects a busy child to show more than 50% CPU, which a starved runner could miss (it has not failed); `travelTo` and the bot's 3-second wait after a trip request are fixed bounds on waits, not timings the tests depend on.
- **Where:** `shared/bot-moves.ts`, `apps/server/integration/support/{bot,bot-moves,client,server}.ts`, `apps/server/src/game-room.ts`, `apps/server/src/__tests__/bot-rules.test.ts`, `apps/server/integration/bot-moves.integration.test.ts`, `docs/bots.md`, `docs/admin.md`, `docs/integration-tests.md`, `docs/code-review.md`, `CLAUDE.md`.

### Code review chunk 17: integration test files

- **Read:** the 15 test files that drive a real local Worker, `support/battle-suite.ts` and the server settings they rely on, and the file table in `docs/integration-tests.md`. The full suite passed (18 files, the slowest 67 s).
- **Checked and fine:** each file has its own server and its own users; titles say what the test checks (apart from the points below); the cross-test sleeps of `LOBBY_STALE_MS + 500` in `lobby` and `match` are commented with their reason.
- **Fixed (tests and docs only; no test was skipped, loosened or deleted):**
  - **Isolation:** the "leaving a match has its own limit" test in `rate-limit` relied on the joins an earlier test had used up, so it failed on its own for the wrong reason. Each rate-limit test now has its own user and uses up what it needs.
  - **Weak assertions:** the "fleer can be fought again" test only checked that the hit points were at most the maximum, which is always true; it now checks that the second duel starts from the hit points the first one ended with. The "no separate ticket route" test accepted any status but 200 (a 500 would pass); it now expects 404.
  - **Titles:** `travel` said 0.3 s a step (it is 1 s); `forfeit` said 15 s of silence (the test pace uses 3 s); `connection` promised close code 4001, which the test deliberately does not assert (Bun reports it late).
  - **Bare numbers:** the lobby wait (`START_WAIT_S`), the forfeit limits (`NO_SHOW_S`, `ABSENT_S`) and the grace period (`GRACE`, shared by `battle-rounds`, `battle-pause` and the suite) are named once and the waits are derived from them. The time-limit test now compares with the `endsAt` the room announced, and the rematch test picks an empty building from the map instead of `11`.
  - **Docs:** the `battle-rematch` and `trip-announcements` rows in `docs/integration-tests.md` described other files; they and the times are corrected.
- **Not changed:** the two tests that wait for the lobby to forget earlier players (splitting the files would cost a server start each); default Attack for a disconnected player is tested in three files, each with a different focus.
- **Where:** `apps/server/integration/*.integration.test.ts` (ten files), `apps/server/integration/support/battle-suite.ts`, `docs/integration-tests.md`, `docs/code-review.md`.

### Code review chunk 18: documentation

- **Read:** `README.md` and every file in `docs/`, against the code and scripts reviewed in chunks 1 to 17. Every path, `bun run` script, `LOAD_*` and `MATCH_*` setting, default, rate limit, body limit, timer and route they name was checked against the code, `package.json` and `wrangler.jsonc`.
- **Checked and fine:** the settings, limits and numbers in `configuration.md`, `load-tests.md`, `bots.md`, `admin.md`, `ci-scripts.md`, `contributing.md` and `troubleshooting.md`; the setup, run, test, deploy and smoke-test steps in the README, which let a new developer get from a checkout to a running game and a shipped change with nothing but the docs.
- **Fixed (docs only):**
  - **Missing:** the README route table had no `POST /api/lobby/bots`; the layout tree lacked `shared/item-config.ts`, `shared/bot-moves.ts`, `deploy.sh`, `build-id.sh` and `check-review-coverage.ts`.
  - **Wrong:** the README and `client.md` said the `App` shell has no automated test, but `app.test.tsx` covers it; `client.md` did not list `google-auth.test.ts` or `build.ts`; the environment table said dev had migration `0000` only (it has both D1 migrations).
  - **Garbled:** a Testing paragraph in the README lost the start of a sentence about the fake clock, and a line of the scripts list missed a comma.
  - **Old entries:** `decisions.md` entries name files that were later renamed or squashed. They are history, so they stay as written, and "How to add an entry" now says so.
- **Not changed:** the "current" entries in this log were spot-checked against the code; none needed a "Replaced by" note.
- **Where:** `README.md`, `docs/client.md`, `docs/decisions.md`, `docs/code-review.md`.

### A smoke test on dev follows every green CI on `main`

- **Decision:** once CI on `main` is green and "Deploy to dev" has passed, the README's smoke test (the `/api/health` and `/api/auth/google` curl checks against the dev Worker) is run and its result reported with the CI result. A failure stops the work, as a failed CI on `main` does. The manual two-account Google sign-in check stays a human step.
- **Where:** `CLAUDE.md`, `README.md`, `docs/ci-scripts.md`.

### The code review plan has 18 chunks, not 22

- **Decision:** the small, low-logic chunks are merged so each sitting is worth its setup: HTTP API and identity/accounts are one chunk (10), and DO test setup, load tests, workspace/lint and CI/scripts are one chunk (15). The chunks after them are renumbered: the client is 11 to 14, integration support and tests are 16 and 17, documentation is 18. Chunks 1 to 9 and their commits are unchanged. Merged chunks are reviewed part by part, and their section lists what each part checks.
- **Where:** `docs/code-review.md`, `README.md`.

### CI watch scripts run directly as the background task

- **Decision:** `ci:watch` and `ci:ship` are started as the background task itself, never inside a subshell or with `&`. A detached watcher makes the task notification fire when the launcher exits, not when CI finishes, so the result is never reported. The result is reported in one line with timings as soon as the notification arrives.
- **Where:** `CLAUDE.md`, `docs/ci-scripts.md`.

### Admins can fill the queue with server-played bots

- **Decision:** `users.is_admin` (D1, default false) marks an admin, set by hand with `wrangler d1 execute` (commands in `docs/admin.md`; no email is committed). A queued admin gets a **Fill with bots** button (`canAddBots` in the lobby status) that queues bots up to the match size. The `GameRoom` plays the bots itself (roster column `is_bot`, no socket, never absent so never forfeited): wandering, then hunting from 4 and 8 minutes, Attack or Flee in duels with items, using the rules in `shared/bot-moves.ts`, shared with the test bots (see "Code review chunk 16").
- **Why server-side:** an admin's browser tab cannot play several bots, and the bots must keep playing if it closes.
- **Limits accepted:** bots know only announced trips; a match with only bots left runs on until hunting ends it (within about 8 minutes); humans take priority over bots in a full queue, and bots are dropped when no human is queued; bots are not in D1 and appear in results as `Bot-xxxx`.
- **Where:** `apps/server/src/lobby.ts`, `index.ts` (`POST /api/lobby/bots`), `game-room.ts`, `db/d1-schema.ts`, `db/do-schema.ts` (migrations `0001` D1, `0002` DO), `shared/bot-moves.ts`, `LobbyScreen.tsx`, `docs/admin.md`, `docs/bots.md`.
- **Update (2026-12-16): bots are never stale.** The lobby dropped any queued entry not seen for 3 s, and bots never poll, so all bots left about 3 s after "Fill with bots" and the countdown was cancelled. Bots now skip the stale check (they go only when no human is left), and the stale alarm is set from humans only. Where: `lobby.ts` (`advance`); test in `do-tests/lobby.do.test.ts`.
- **Update (2026-12-16): the default game size is 20.** `MATCH_SIZE` now defaults to 20 players (11 × 11 map, 121 buildings), so a server with no `MATCH_SIZE` (the dev and production Workers set none) fills and starts at 20 players, and an invalid `MATCH_SIZE` falls back to 20. Set `MATCH_SIZE=10` for 10-player games. `lobby.load.test.ts` takes its player count from the default, so it now queues 20.

### The Rocket: a consumable that hits everyone in a building up to two steps away

- **Date:** 2026-12-18.
- **Decision:** a sixth consumable, `rocket` (weight 10 of 100 in a consumable slot: heal 70, haste 10, chicken 10, rocket 10; at most 2 carried). It is not used in a duel (`USE_ITEM` refuses it, the duel screen omits it). A player in a building, not in a duel or on a trip, while the match runs, fires it with `FIRE_ROCKET { to }` at a different building up to `ROCKET.RANGE_STEPS` (2) steps away in any direction. It flies for the time a trip there takes divided by `ROCKET.SPEED_MULTIPLIER` (10), stored in a `rockets` table (DO migration 0004, WITHOUT ROWID) that the alarm reads, and lands in `alarm()` before due duels are resolved. On landing, every player inside the target building (not travellers) takes 2d6 hit points, **ignoring damage reduction** (it is not an attack). Flight is public, like a trip: `SYNC_STATE.rockets` and a batched `ROCKETS_LAUNCHED`; the victims get `ROCKET_HIT`, the shooter only `ROCKET_STRUCK`. A rocket can kill and the **shooter is credited** (`PLAYER_KILLED`, "Shooter killed Victim"); what the victim carried is drawn as for a forfeit and **left in the target building**. **Duelists are hit**: the damage is recorded in the duel as a use of kind `rocket` with a negative `healedHalf` (so both screens follow it with no new playback), and if a fighter dies the duel ends at once: the survivor neither wins nor loots (`BATTLE_ENDED`, outcome `rocket`, log "Shooter killed Victim with a rocket."). Rockets still in flight at the end of the match are dropped. Room bots that hunt fire a rocket at the building of the nearest player they have heard of when it is within range (`chooseRocketTarget`); the test bots do the same so the load tests exercise rockets.
- **Why:** a way to hurt players who sit in a building (which nobody can see) and to break up a duel from outside, in exchange for one item slot and the risk of showing a shooter's intent to everyone; public flight gives the target's neighbours something to react to.
- **Rejected:** rocket damage reduced by armor (it is not an attack, and armor already makes duels long); rockets only on the shooter's own building or on adjacent buildings; a rocket kill with no credit (kill feed would show nothing); the survivor of a rocket-ended duel winning (it did nothing to earn the loot); keeping rockets private (no counterplay).
- **Assumption to revisit:** damage ignores damage reduction; a bot fires whenever the rule allows (a rocket may be spent on a building where the player has already left).
- **Where:** `shared/item-config.ts` (`ITEM_CONFIG.ROCKET`, weights, `STACK_MAX`, label), `shared/protocol.ts` (`Rocket`, `FIRE_ROCKET`, `ROCKETS_LAUNCHED`, `ROCKET_HIT`, `ROCKET_STRUCK`, `BattleOutcome`), `shared/bot-moves.ts` (`chooseRocketTarget`), `apps/server/src/game-room.ts` (`fireRocket`, `strikeDueRockets`, `strikeRocket`, `syncNextAlarm`, `runBots`), `apps/server/src/room/{items,queries}.ts`, `apps/server/src/db/do-schema.ts`, `apps/server/drizzle-do/migrations/0004_*`, `apps/client` (`useGameRoom`, `MatchHeader`, `BuildingMap`, `BattleModal`, `BattleResultModal`, `App`), tests `items.test.ts`, `bot-rules.test.ts`, `game-room-rockets.do.test.ts`, the client tests, `README.md`, `docs/{configuration,client,bots}.md`.

### The Durable Object tests keep their own small map and name buildings by position

- **Date:** 2026-12-18.
- **Decision:** the DO tests stay on a 4 × 3 map (3 players, `MATCH_BUILDINGS_PER_PLAYER` 4 in `vitest.config.mts`), whatever the game's own buildings per player is. `do-tests/room-support.ts` builds `TEST_MAP` from that binding, and tests use `at(col, row)`, `PARKED` (the last three buildings) or `mapFor(players)` instead of building numbers. A guard test (`the test map`) checks that the room builds the same map and that the binding is in range and large enough.
- **Why:** the game's buildings per player is expected to change. Building numbers like 5 or 11 silently assumed four columns, and the number 4 was written in six places. Now the binding is the one place, and a test says what its geometry is.
- **Rejected:** following the game default in the DO tests (a bigger map slows the tests and moves the geometry under them); a separate fixture file of building ids.
- **Where:** `apps/server/do-tests/room-support.ts`, `game-room-trips`, `game-room-rockets`, `game-room-items` and `game-room` tests, `README.md` (Testing).

### Code review chunk 1, second pass: shared types and rules

- **Date:** 2026-12-18.
- **Why:** the first pass was before haste, the flee gate, rockets, duel buildings and the new loot and heal tables, all of which changed `shared/`.
- **Read:** every file in chunk 1 again, the protocol against what `game-room.ts` actually sends, and the playback and item-config parts of `duel.test.ts` and `items.test.ts`. 580 unit tests, the Durable Object tests and the typecheck pass.
- **Found:** no bug. The map, match-id, name and playback maths agree with the server.
- **Fixed (no behaviour change):**
  - Protocol comments still described the game without rockets, haste and the flee gate: what is public (trips, rockets in flight, duel buildings), how a duel can end (a rocket), how many attacks a round holds (none to four), which choices are refused or locked, that a rocket kill sends `PLAYER_KILLED`, `ELIMINATED` and `BATTLE_ENDED`, and what `loserId` holds for a rocket kill. The `item-config.ts` header said items cost no Attack or Flee choice; haste and chicken lock one, and the rocket is not used in a duel.
  - `ITEM_LABELS` repeated the heal dice and the rocket range and damage as typed text. They are now built from `HEAL_DICE`, `HEAL_DIE_SIDES` and `ROCKET`, so a changed constant cannot leave a wrong label. The strings are the same today, and a test pins them.
  - `hpAfterRounds` said "full health before any attack"; it starts from the hit points each fighter brought into the duel.
  - `HEAL_SIZE_WEIGHTS` is typed as the three heal kinds.
  - Two playback tests: a hasted round's two attacks in a row, and a rocket hit on a duelist (a use with a negative heal).
- **Left alone:** `buildingMapFor` does not validate `perPlayer` (the match config clamps it to 1 to 8 first); building labels wrap after 26 rows (the largest map has 13); `randomHex` needs an even length (its one caller passes 12).
- **Where:** `shared/protocol.ts`, `shared/item-config.ts`, `shared/duel-playback.ts`, `apps/server/src/__tests__/duel.test.ts`, `items.test.ts`, `docs/code-review.md`.

### Code review chunks 2 to 5, second pass: duel rules, balance tools, items, travel and alarms

- **Date:** 2026-12-18.
- **Why:** the first passes were before haste, chicken, the flee gate, rockets, the 75%/75% loot and the room bots' five attack dice, which touched all four chunks.
- **Read:** every file in chunks 2 to 5, the code in `game-room.ts` that drives them (`advanceDuelLocked`, `transact`, `shareOutItemsInTx`, `useItem`, `fireRocket`, `requestTravel`, `syncNextAlarm`), the test lists, `room-logic.test.ts` and the README's duel and item rules. `bun run balance:duel:exact` has every metric within target.
- **Found:** no bug. Every die comes from the `RandomSource`, half-points never round the wrong way, the defeated never strike back, a second flee always works, a defeat and a flee cannot share a round, the item copy is forgotten when a transaction rolls back, one use a round is enforced (rocket hits not counted), pairing order is fixed, and every deadline (rockets and bot moves too) feeds the alarm.
- **Fixed (wording only):**
  - The README said a duel ends when someone chose Flee (a failed first attempt keeps the fleer in) and that every consumable is free (haste locks Attack, chicken locks Flee; only a heal is free). The `useItem` comment had the same slip.
  - The `MAX_ROUNDS` comment gave duel lengths from the old hit-point formula (about 6 and 30 rounds); the real figures are about 11 and 58.
  - The `syncNextAlarm` comment left out rocket strikes and bot moves; the `RoundResult.attacks` comment left out an attack against a chicken user; a `layOutLoot` comment line was wrapped mid-sentence.
- **Left alone:** the balance scripts model plain duels only (no items, flee or room-bot dice; by design, and the config comments say so); two overlapping `AlarmScheduler.schedule` calls cannot interleave, because the Durable Object holds other events while storage is awaited; `spreadBuildings` returns fewer spots than players only if asked for more players than buildings, which the room never does; `startDuel` starts both fighters at full health, but only `runDuel` and the balance tools use it.
- **Where:** `README.md`, `shared/duel-config.ts`, `apps/server/src/game-room.ts`, `apps/server/src/duel/rules.ts`, `apps/server/src/room/items.ts`, `docs/code-review.md`.

### A rocket that would strike after the time limit never strikes

- **Date:** 2026-12-18. Superseded on 2026-12-19 by "The Rocket hits when it is fired": a rocket now hits at once, so it can no longer land after the limit.
- **Decision:** when a rocket's strike time is at or after the match's time limit, the room removes it without striking: nobody is hurt and the shooter is not told it struck. A rocket due before the limit but handled late by the alarm still strikes.
- **Why:** a match waits for its running duels before it ends, so a rocket fired just before the limit could land after it and knock a player out when time was up. The room already starts no new duel after the limit, for the same reason.
- **Rejected:** letting it strike (a kill after time is up); cancelling the rockets at the limit instead of at their strike time (a rocket due earlier would be lost for a late alarm).
- **Where:** `strikeDueRockets` in `apps/server/src/game-room.ts`, `game-room-rockets.do.test.ts`, `README.md` (Items and the storage table).

### Code review chunks 6 to 9, second pass: room storage, connections, the game room and the lobby

- **Date:** 2026-12-18.
- **Why:** the first passes were before the room bots and the admin "Fill with bots" button, the 10 and 20 player games and the 10 second countdown, six buildings per player, haste, chicken and the flee gate, the duel-avoid delay and duel buildings, and rockets (DO migrations 0002 to 0004). About 2,800 lines changed in 21 files of these chunks.
- **Read:** the schema, the three new migrations and `migrations.js` (the rockets table keeps `WITHOUT ROWID`), the `queries.ts`, `socket-hub.ts`, `lobby.ts` and `match-config.ts` changes, all of `game-room.ts`, the rocket, bot, lobby and room test lists, and `docs/configuration.md`.
- **Found:**
  - One rule gap, agreed with Chris and fixed: a rocket fired before the time limit could strike after it while a running duel held the match open (see "A rocket that would strike after the time limit never strikes").
  - Otherwise correct: a strike treats both duelists in one transaction (a hit on one, then the death of the other, reads fresh hit points; a double kill ends the duel once), a strike that ends the match stops the loop, bots are never absent so never forfeit, bots never reach D1 or the name lookup, a rostered player cannot be queued again or leave, and every deadline (rockets and bot moves too) feeds the alarm.
- **Fixed:**
  - Comments in `game-room.ts` still described duels without the flee gate and the haste and chicken locks, said four buildings per player, listed only two client messages, and left rockets and bots out of the header and the alarm doc; the `spreadBuildings` comment in `travel.ts` (chunk 5) presented the 4-per-player map as the game's.
  - The README's storage table had no `rockets` row.
  - New tests: a human who joins after the bots filled the queue gets a place and the extra bot is dropped; a room bot's choice for a round is stored as the duel starts; a rocket due after the limit is removed, and one due before it still strikes when handled late.
- **Left alone:** an admin put back in the queue (when a rostered player already had a match) loses the Fill with bots button until their next join, and the race is rare; the bots' trip memory and early-hunter half are in memory and drawn again after a restart (documented); `duelStartedIn`, `duelBuildings` and `dueRockets` have no index, since their tables hold a few rows; bot names are unique only within the queue, and bots never reach D1.
- **Where:** `apps/server/src/game-room.ts`, `apps/server/src/room/travel.ts`, `README.md`, `apps/server/do-tests/lobby.do.test.ts`, `game-room.do.test.ts`, `game-room-rockets.do.test.ts`, `docs/code-review.md`.

### Code review chunk 10, second pass: HTTP API, Worker plumbing, identity and accounts

- **Date:** 2026-12-18.
- **Why:** the first pass was before the admin "Fill with bots" route and rockets. Only two commits touched this chunk since: `POST /api/lobby/bots`, the `users.is_admin` column (D1 migration `0001`) and the roster's `bot` flag; and the `rockets` table in the migration check. `auth.ts`, `user-provisioning.ts`, `cf-async.ts`, `http-rate-limit.ts` and `config.ts` had not changed.
- **Read:** the changes above, all of `index.ts`, `lobby.ts` (`addBots`, `advance`, `reply`), `docs/admin.md`, the README route table, the limiter settings in `wrangler.jsonc`, and the `api-and-protocol` integration test with its server support.
- **Found:** no bug. The bots route checks the session, then its per-user rate limit, then reads `is_admin` from D1 on every call (404, 403), and the lobby refuses a caller who is not queued or is on a roster being made (409). Errors keep the `{ error }` shape and the shared headers. Nobody can set the flag through the API. The migration only adds a column with a default.
- **Fixed (no behaviour change):**
  - The route had no test over HTTP. `api-and-protocol.integration.test.ts` now covers 401, 403 for a non-admin (who is never offered the button), 409 for an admin who is not queued, `canAddBots` for a queued admin, a full queue after the call, the match starting after the countdown, and that only the admin has a D1 assignment. The route is also in the "unknown player answers 404" test.
  - Text said a full queue starts a match at once; since the single 10 second countdown it waits it out (`docs/admin.md`, `docs/configuration.md`, the `maxPlayers` comment in `match-config.ts`). The DO test that does start at once is named for the zero-wait setting it uses.
  - The `TICKET_LIMITER` comment named three routes; it limits every signed-in route.
- **Left alone:** a poll keeps the admin flag from the last full join, so the button can show for a few seconds after `is_admin` is cleared, and the route then answers 403; bot names are unique only within the queue (see chunks 6 to 9); session tokens still carry a `username` claim nothing reads.
- **Where:** `apps/server/integration/api-and-protocol.integration.test.ts`, `apps/server/do-tests/lobby.do.test.ts`, `apps/server/src/index.ts`, `apps/server/src/match-config.ts`, `docs/admin.md`, `docs/configuration.md`, `docs/code-review.md`.

### Code review chunks 11 to 14, second pass: the client

- **Date:** 2026-12-18.
- **Why:** the first passes (`b989666`, `c784fd1`, `010ee16`, `83fcaea`) were before heals as dice, Fill with bots, haste and chicken locks, the flee rules, duel buildings with the delay, rockets and the help text. About 700 lines of these chunks changed since.
- **Read:** every change since each first pass (`useGameRoom.ts`, `api/client.ts`, `auth/google.ts`, `App.tsx`, `LobbyScreen.tsx`, `screen-text.ts`, `BuildingMap.tsx`, `BattleModal.tsx`, `BattleResultModal.tsx`, `MatchHeader.tsx`, `TravelDelayNotice.tsx`, `screens.tsx`, `index.css`, and their tests), against the room's `fireRocket`, `useItem` and `TRAVEL_DELAYED` order, `ITEM_CONFIG`, `DUEL_CONFIG`, the README rules and `docs/client.md`.
- **Found:** the client follows the server. Aiming is allowed in exactly the cases `fireRocket` accepts; the duel screen never offers the rocket and ignores rocket hits when counting a player's one use per round; a rocket ending a duel gives the survivor no win screen or loot; a reconnect clears duel buildings, rockets and the delay notice; `TRAVEL_DELAYED` arrives before the `SELF_UPDATE` that carries the trip, so the notice is not cleared at once; nothing private is shown. Small faults:
  - `App.tsx` gave the map a new `onFireRocket` function on every render, which defeated the `memo` on the map's grid (added in chunk 13 so 42 to 81 buttons are not redrawn on every ping).
  - The help text wrote the flee round, the flee chance, the heal dice and the rocket's range and damage by hand.
  - A comment said the client drops a rocket after its strike; only the map stops drawing it. The rocket-hit message could show "4.5 HP" for damage that is always whole.
  - The help button in the panel's corner could sit over a long last line of the kill feed on a phone.
  - No screenshot sample showed the admin lobby, a late duel (a failed flee, Haste used) or the rocket result.
- **Fixed (no gameplay change):** `onFireRocket` is a `useCallback`; the help text is built from `DUEL_CONFIG` and `ITEM_CONFIG` (and a test checks it), so the flee chance now reads "50% of the time"; the comment is right; rocket damage goes through `halfText` (the example in the test and `docs/client.md` is now 7 HP); the kill feed leaves room for the "?" button; `bun run screens` has `lobby-admin`, `duel-late` and `duel-rocket`, and `docs/client.md` lists every sample.
- **Left alone:** "Fill with bots" can show for a stale admin flag and then gets a 403 (chunk 10); struck rockets stay in the hook's state until the next sync (a few per match, and they are not drawn).
- **Where:** `apps/client/src/App.tsx`, `apps/client/src/hooks/useGameRoom.ts`, `apps/client/src/components/MatchHeader.tsx`, `apps/client/scripts/screens.tsx`, `apps/client/src/__tests__/interactions-match.test.tsx`, `apps/client/src/__tests__/use-game-room.test.tsx`, `docs/client.md`, `docs/code-review.md`.

### Code review chunks 15 to 17, second pass: tests and tooling

- **Date:** 2026-12-18.
- **Why:** the first passes (`89027ef`, `5cf53a4`, `2cc599f`) were before the new flee rules, bot item and rocket choices, the 6-buildings default, the small DO test map and Fill with bots. About 300 lines of these chunks changed since.
- **Read:** every change since each first pass (`do-tests/room-support.ts`, `vitest.config.mts`, the load-test header, `check:review`, `shared/bot-moves.ts`, `integration/support/{bot,bot-moves,battle-suite,pace,server}.ts` and the `battle-*`, `api-and-protocol` and `travel` integration tests), against `docs/bots.md`, `docs/integration-tests.md` and `docs/load-tests.md`. CI, the actions, `bun.lock`, Biome and the operations scripts did not change.
- **Found:** the bots do what `docs/bots.md` says (flee from round 3 below a quarter or half of their hit points or after a failed try, a chicken whenever they want to flee, no haste while fleeing, a hunter's rocket at the nearest player it has heard of within range, never its own building); the pace scales `duelAvoidDelayMs` and passes it to the server; the Fill with bots test covers 401, 403, 409 and a full queue starting the match. Small faults:
  - The pause test sent Attack, which is also the default, so it passed whether or not the choice was refused while paused.
  - Integration tests wrote the first flee round (3) and its consequences (3 or 4 rounds) by hand.
  - The load-test header still said one choice in ten is Flee and that 20 players play on 80 buildings (121 now), and did not mention items or rockets.
  - The DO test config gave a 15 s countdown and a minimum of 2 players with no comment, `lobby.do.test.ts` copied the 15 s and called it a default (the game's is 10 s), and `room-support.ts` hard-coded the 3 players its comment says live only in the config.
  - The integration test for two fighters who flee no longer checked where they go (the unit tests cover the choice of buildings, not the room), and one DO test named a building by number.
  - `docs/integration-tests.md` said a duel has a Defend choice, and its rows for `api-and-protocol`, `battle-fleeing` and `battle-pause` were out of date.
- **Fixed (no gameplay change):** the pause test now pauses in the first round where Flee is open and sends Flee while paused, so a refused choice shows; the integration tests name the round with `DUEL_CONFIG.FLEE_FROM_ROUND`; the load-test header and the test config say what the numbers are; the DO tests read the player count and the countdown from the config; the DO test for two fighters fleeing checks they set off for different buildings next to the duel's; building numbers in `game-room-trips.do.test.ts` became `at(col, row)`; `docs/integration-tests.md` is right.
- **Left alone:** `api-and-protocol` expects 20 queued after Fill with bots (the maximum `startServer` sets); a bot's rocket aims where a player it heard of is heading, who may have moved on by then (like a person's guess); the integration test for two fighters who flee does not check where they go, as the DO test does.
- **Where:** `apps/server/integration/{battle-pause,battle-fleeing,battle-rounds}.integration.test.ts`, `apps/server/integration/support/battle-suite.ts`, `apps/server/integration/load/full-match.load.test.ts`, `apps/server/vitest.config.mts`, `apps/server/do-tests/{room-support,lobby.do.test,game-room-trips.do.test}.ts`, `docs/integration-tests.md`, `docs/code-review.md`.

### Code review chunk 18, second pass: documentation

- **Date:** 2026-12-18.
- **Why:** the first pass (`1a08234`) was before the haste, chicken, flee, rocket, loot, Fill with bots, duel-avoid and 6-buildings changes, and the second passes of chunks 1 to 17 had just re-read the code.
- **Read:** `README.md` and every file in `docs/`, against the code: every path and `bun run` script they name, every `MATCH_*`, `DUEL_*` and `LOAD_*` default and range, `ITEM_CONFIG` and `DUEL_CONFIG`, the README's limits (session and ticket lifetimes, request body caps, rate limits and their ids, the message limit, ping times, the Bun version, the hunt times), the CI action versions, and that every test file and client file is listed.
- **Found:** no wrong number or missing script. Gaps in wording and lists:
  - Four older entries of `decisions.md` ("Four buildings per player", "A server runs 10 or 20 players", "Items", "The map is always a full grid") still carry numbers that later entries changed (4 buildings, default size 10, loot 100%, heals 2d6, weights 60/20/20, 80 buildings) with no note saying so.
  - The README's list of Durable Object tests lacked `game-room-rockets` and `room-queries`, its integration summary predated items, rockets, pause and Fill with bots, and it said hit points never regenerate (a heal restores them) and that gear bonuses are "all 0" (true of accounts, not of a match).
  - `docs/client.md` did not list `MatchLayout` or `ErrorPanel`; `docs/configuration.md` said "Test setting" twice in one row and lost a full stop.
  - The `ci:ship` usage in `package.json` omitted the optional branch.
  - The review plan's status table named no commits ("(this commit)" on every row) and its line counts were from before the changes.
- **Fixed (documentation only):** a **Changed by** line on each of the four entries; the README, `client.md` and `configuration.md` lines above; the `ci:ship` usage; the status table now has First pass and Second pass commits and current line counts, and says how "(this commit)" is filled in.
- **Left alone:** old **Where** lists naming files that have moved (the log's header allows it); the "Update" notes inside entries; the `&` example in `ci-scripts.md` (labelled for tools without background tasks); "a few seconds" for the Durable Object tests (8.6 s measured).
- **Where:** `README.md`, `docs/{decisions,code-review,client,configuration}.md`, `package.json`.

### Second review passes are four sittings

- **Date:** 2026-12-18.
- **Decision:** a second pass of the code review is four sittings (chunks 1 to 9, 10, 11 to 14, and 15 to 18), with one plan and one approval for each sitting (including the integration files it needs to run), one commit per sitting, and the status table filled in once at the end. The first pass stays one chunk at a time.
- **Why:** the second pass of chunks 1 to 18 took seven sittings and eight commits, and most of the effort went into the per-sitting steps (plan, approval, checks, decision entry, table), not into reading. A second pass reads only what changed, so larger sittings are manageable.
- **Rejected:** three sittings (shared and server in one): the first would be too large to keep the cross-chunk checks sharp. Keeping seven: the most overhead for the same reading.
- **Where:** `docs/code-review.md` ("Second passes").

### Base hit points are 25 + 3 × Stamina

- **Date:** 2026-12-18.
- **Decision:** `HP_BASE` is 25 (was 30), so a Stamina 3, 4 or 5 fighter has 34, 37 or 40 hit points (was 39, 42, 45). Duels are shorter: 9.67 rounds on average (was 10.99), shortest pairing 6.88 (7.85), longest 13.69 (15.60). Field win rates run from 48.84% (A3/D4/S5) to 51.08% (A4/D5/S3) (were 47.98% to 51.91%). One less weapon wins 35.69% (was 34.82%), one less armor 36.60% (35.77%).
- **Why:** shorter duels. The balance targets in `apps/server/scripts/duel-targets.ts` (bands, gear tables) were re-baselined to the new exact values, and `balance:duel:exact` and `balance:duel` both pass.
- **Where:** `shared/duel-config.ts`, `apps/server/scripts/duel-targets.ts`, `apps/client/scripts/screens.tsx`, the duel, room, DO and integration tests (hit points in half-points: 68, 74, 80).

### Bots hunt from 3 and 6 minutes, and a hunter never flees

- **Date:** 2026-12-18.
- **Decision:** half of the bots start hunting 3 minutes into a match and all of them 6 minutes in (18 s and 36 s at the fast pace), instead of 4 and 8 minutes. A hunting bot never flees (`wantsToFlee` is false while it hunts, even after a failed flee), so it never uses a chicken either. A bot that does not hunt still flees below half of its hit points or after a failed flee.
- **Why:** shorter matches, and hunters that fight to the end end duels (and the match) sooner. This replaces the 4 and 8 minute times and the hunter's flee threshold of 25% (`HUNTER_FLEE_BELOW`, removed). Older entries keep the numbers they were written with.
- **Where:** `shared/bot-moves.ts`, `apps/server/src/__tests__/bot-rules.test.ts`, `apps/server/do-tests/game-room.do.test.ts`, `apps/server/integration/bot-moves.integration.test.ts`, the comments in `integration/support/bot.ts` and `integration/load/full-match.load.test.ts`, `docs/bots.md`, `docs/admin.md`.

### Trips, duel buildings and rockets are announced at once

- **Date:** 2026-12-19.
- **Decision:** `MATCH_TRIP_ANNOUNCE_MS` defaults to 0 (was 1000): the room announces each trip, duel-building change and rocket to everyone as it happens, instead of in one batch a second. Setting it above 0 still batches them, as before. The fast pace scales the default, so integration tests and the load test run unbatched too; `trip-announcements` sets its own batch time.
- **Why:** (1) A rocket flies 0.5 to 1.4 s, so a batch up to 1 s late could hide most or all of its flight. (2) Billed time. The batch timer (`setTimeout`) keeps the room from hibernating. Measured on the dev Worker with the same 20 socket bots, one production-pace match each, from Cloudflare's analytics: 1 s batching was active 236.7 s and billed 30.3 GB-s (1,554 ms CPU, 6,906 messages out); 0 ms was active 17.4 s and billed 2.22 GB-s (1,268 ms CPU, 11,688 messages out). Sending 70% more messages cost no extra CPU, and outgoing WebSocket messages are not billed. Trip arrival lateness (p50 46 to 48 ms) and match length (526 to 527 s) did not change. At the published rates ($12.50 per million GB-s after 400,000 GB-s a month) that is about $0.0004 against $0.00003 of duration per match, so it only matters at tens of thousands of matches a month; requests (about 840 per match, mostly alarms) cost the same either way.
- **Rejected:** announcing only rockets at once (keeps the timer, so keeps the billed time); a shorter batch such as 250 ms (still a timer).
- **Caveats:** one match per setting. A first comparison against a match played by room bots (no sockets, so the room never hibernated) looked far better for 0 ms and was misleading; the numbers above are the two matches with the same socket bots.
- **Where:** `apps/server/src/match-config.ts`, `apps/server/src/game-room.ts` (comment), `shared/protocol.ts` (comment), `apps/server/src/__tests__/{shard-config,bot-matches}.test.ts`, `apps/server/integration/load/lobby.load.test.ts` (comment), `README.md`, `CLAUDE.md`, `docs/{configuration,integration-tests,client,decisions}.md`.

### A duel choice that changes nothing is not written

- **Date:** 2026-12-19.
- **Decision:** the room does not write a fighter's choice when it would not change the outcome. A round with no choice is played as Attack, so Attack over an empty choice (the bots' usual choice, and most players') is not stored. A change back to Attack over a stored Flee is stored, and so is Flee. Haste and chicken go through the same check; they are also in `uses_json`, so their lock is not lost. A reconnecting player whose Attack was not stored is sent no choice for the round, and the client shows its "nothing chosen yet, you will attack" text.
- **Why:** rows written are the largest Durable Object cost (see `docs/cloudflare-costs.md`). In a measured local match (5 matches of 20 players at the fast pace), choices were 414 of 2,443 rows written per game (17%), and nearly all of them were Attack.
- **Rejected:** keeping choices in memory and writing them only when the round resolves. The room hibernates between messages (it was active 17 s of a 527 s match), and hibernation wipes memory, so a choice made before it hibernated would be lost.
- **Where:** `recordAction` in `apps/server/src/room/queries.ts`, used by `apps/server/src/game-room.ts`; `battleForAction` now also returns the stored choices. Tests in `apps/server/do-tests/{game-room,game-room-items,room-queries}.do.test.ts`.

### Gear is the sum of the items a player carries, and is stored nowhere else

- **Date:** 2026-12-19.
- **Decision:** a player's weapon and armor bonuses are worked out from the items they own (`gearOf` in `apps/server/src/room/items.ts`) every time they are needed: the player's own state, the cap check on a pickup and the duel's fighters. Picking up or winning gear writes the item row only. The `weapon_bonus` and `armor_bonus` columns are left out of the room's `roster` table (edited out of the room's first migration, not dropped by a new one: a drop is 14 rows written in every new room) and dropped from the D1 `users` table (D1 migration 0002), and `setGear` is gone. A player starts a match with no gear. `parseChosenStats` and `PlayerDuelStats` carry only Attack, Defense and Stamina.
- **Why:** every pickup or win that changed gear wrote the roster row as well as the item (98 rows per game in a local run, 4% of the room's SQL rows written). The two could never disagree before, since nothing but items changes gear, so the stored copy only cost writes. The D1 columns were always 0 and nothing could earn account gear, so they were removed with it.
- **Effect on a deploy:** the D1 migration runs before the Worker is deployed, so for a few seconds the old Worker's join query names the dropped columns and a join fails. That is fine on dev. For a production deploy, either accept the short window or ship it in two steps (stop reading the columns, then drop them). A room that is mid-match when the new code arrives has already run its migrations, so its table keeps the two unused columns (they default to 0 and nothing reads or writes them) until the room is wiped at the end of the match. Editing a migration that has already run is safe here only because a room lives at most 20 minutes and its migrations are skipped once applied; never do it for D1.
- **Rejected:** keeping the roster columns but not writing them (a second source of truth that would go stale).
- **Where:** `gearOf` in `room/items.ts`, `carryOf`, `selfState` and `duelist` in `game-room.ts`, `toSelfState` in `room/snapshots.ts`, `parseChosenStats` in `player-identity.ts`. Tests in `apps/server/do-tests/game-room-items.do.test.ts` and the unit tests next to the code.

### Database migrations squashed again

- **Date:** 2026-12-19.
- **Decision:** the room's five migrations (0000 to 0004) and D1's three (0000 to 0002) were each replaced by one generated `0000` that creates the final schema. The room's was edited by hand to add `WITHOUT ROWID` and its header again (Drizzle cannot express it), and `config.test.ts` still checks every table has it. `drizzle-kit generate` reports no schema changes for either database.
- **Why:** every new room ran five migrations, which wrote about 12 rows (each migration also records itself in `__drizzle_migrations`, and the gear columns were first added and then dropped). One migration writes about 2. D1 carried history for a database that was only ever test data, as in the earlier squash ("Database migrations squashed"). No production database exists yet, which is the only time this is safe; once it does, migrations are only added, never rewritten.
- **Consequences:** a database or room that applied the old files cannot take the new `0000` (it would create tables that exist). A local database needs `rm -rf apps/server/.wrangler/state` and `bun run db:migrate:local`. The remote dev D1 database must have its tables and its `d1_migrations` record dropped before the next deploy applies the new file (the deploy runs the D1 migrations first, and would fail on "table already exists"). A dev room that is mid-match at the deploy would fail to start its new migration; rooms live at most 20 minutes and dev has no players.
- **Where:** `apps/server/drizzle-d1/migrations/`, `apps/server/drizzle-do/migrations/`.

### A roster row is written once when a fighter leaves a duel

- **Date:** 2026-12-19.
- **Decision:** a fighter who is defeated, killed by a rocket, or flees gets one roster write for leaving the duel, not two. `eliminate` also sets `hp_half`, and `startTrip` takes the hit points when a fleer leaves. `leaveDuel` is used only for a fighter who stays in the match and stays in place (the winner). A socket that connects again while its player is already connected and not absent writes nothing.
- **Why:** each statement is a row written, and the two writes hit the same row in the same transaction. This saves about 30 rows a match and changes no behaviour, since the rows end with the same values.
- **Where:** `room/queries.ts` (`eliminate`, `startTrip`), `game-room.ts` (`advanceDuelLocked`, the rocket strike, `eliminateInTx`, the connect path).

### An arrival into a building with nothing in it is not written

- **Date:** 2026-12-19.
- **Decision:** when a trip ends in a building that holds no items, the room updates its own copy of the roster and writes nothing. The row keeps saying the player is on the trip (`travel_to` set) until the player's next write: a trip start and an elimination now also write `building_id` (a trip start also writes `arrived_at` and `hp_half`), in the same single statement, so they cost no extra row. An arrival into a building that holds items is written as before. Items get a `dropped_at` column (set by the drop write that already happens; 0 for the starting loot), and an arrival only picks up items put down at or before the arrival.
- **Why:** an arrival write was 503 of the 2,692 rows a match writes. Where the building is empty there is nothing the write protects.
- **After a restart:** the row still says "on the trip", so the room handles the arrival again when it wakes, before any message (`completeArrivals` in the constructor, which also repairs a row an alarm had not reached yet). That is safe: pairing re-checks every building after a restart anyway, the player is sent their arrival again (same state), and the second pick-up finds nothing, because a building that was empty at arrival holds only what was put down since, and `dropped_at` excludes that.
- **Behaviour change:** loot put down between a trip's arrival time and the moment the room handles that arrival (a late alarm) is no longer picked up by the arriver. It used to be, by accident of timing.
- **Not done:** skipping the write for arrivals into buildings that hold items. The row would need a marker to tell a handled arrival from a pending one after a restart, and the marker is a write.
- **Where:** `game-room.ts` (`completeArrivals`, `pickUpLoot`, the constructor), `room/queries.ts` (`completeArrivalInMemory`, `startTrip`, `eliminate`), `room/item-store.ts`, `db/do-schema.ts` and the room's migration `0001`.

### The Rocket hits when it is fired, flies for twice as long on the screens, and does 5d4

- **Date:** 2026-12-19.
- **Decision:** `fireRocket` uses up the rocket and hits everyone inside the target building in one transaction, at the moment of firing. The flight is only for show: `ROCKETS_LAUNCHED` still goes out (the shooter and the room see it fly), `ROCKET_HIT` and `ROCKET_STRUCK` are sent at once, and the flight lasts the time a trip there takes divided by `ROCKET.SPEED_MULTIPLIER`, now 5 (was 10, so it lasts twice as long). Damage is 5d4 whole hit points (was 2d6).
- **No table:** nothing waits on a rocket any more, so the `rockets` table is dropped (DO migration `0002`) and so are the alarm for the next strike, `strikeDueRockets` and the rule that a rocket landing after the time limit does nothing. The room keeps the rockets whose flight is still showing in memory (`rocketsInAir`) only so that a player who connects during a flight sees it; a restart forgets them, which does no harm. A rocket now costs one row written (the item) where it cost three, and sets no alarm.
- **Bots:** a rocket fired in `runBots` can now kill other bots (or end the match) while the loop runs, so the loop reads each bot's row again and stops when the match is over.
- **Behaviour change:** players can no longer run from a rocket. They could see it coming and leave in the 0.5 s to a few seconds of flight; now the damage lands at once. The Rocket help text says so.
- **Where:** `shared/item-config.ts`, `shared/protocol.ts` (comments), `game-room.ts` (`fireRocket`, `strikeRocket`, `runBots`, `syncNextAlarm`), `room/queries.ts`, `db/do-schema.ts`, `drizzle-do/migrations/0002_*`, `MatchHeader.tsx`, `README.md`, `docs/configuration.md`, tests `items.test.ts`, `config.test.ts`, `game-room-rockets.do.test.ts`.

### A Stealth / Rapid movement choice

- **Date:** 2026-12-19.
- **Decision:** a player chooses Rapid (today's movement) or Stealth with a slider in the match panel, and the choice goes with each `TRAVEL`. A stealth trip lasts `MOVEMENT.STEALTH_FACTOR` (1.5) times as long, via `tripDurationMs` in `shared/building-map.ts`. It is told only to the traveller: never in `TRIPS_STARTED`, never in another player's `SYNC_STATE`, never passed to the bots' memory. The traveller sees it in `SELF_UPDATE` (`trip.stealth`).
- **Storage:** a roster column `trip_hidden`, written in the same UPDATE that starts the trip (DO migration `0003`), so it costs no extra row and survives a restart.
- **Unchanged:** arrivals, duels and loot. A stealthy arrival where someone stands still starts a duel. Bots never use Stealth. The duel-avoid delay is added after the scaling.
- **Where:** `shared/building-map.ts`, `shared/protocol.ts`, `game-room.ts` (`beginTrip`, `startTripInTx`, `currentTrips`), `room/queries.ts`, `room/snapshots.ts`, `db/do-schema.ts`, `drizzle-do/migrations/0003_*`, `MatchHeader.tsx`, `BuildingMap.tsx`, `App.tsx`, tests `building-map.test.ts`, `game-room-trips.do.test.ts`, `interactions-match.test.tsx`.

### Nitro: a consumable that makes trips take two thirds of the time for 30 seconds

- **Date:** 2026-12-19.
- **Decision:** `nitro` is a seventh consumable (loot: 10% of consumable slots, heals drop to 60%; carry at most 2). `USE_NITRO` (never in a duel; refused without one, or while one runs) sets `roster.nitro_until` to now plus `MATCH_NITRO_MS` (default 30 s, scaled in `paceAt`). Trips that start before then take `NITRO.TRAVEL_FACTOR` (2/3) of the time (`tripDurationMs`), so Stealth with Nitro is exactly normal speed.
- **The trip under way** also speeds up: both the time gone and the time left shrink to 2/3 around now, so the marker does not jump. The trip is announced again (to the traveller alone if stealth), the bots hear of it, and the alarm moves earlier. When Nitro runs out, trips already under way keep their arrival time, so nothing is written or scheduled at expiry.
- **Cost:** two rows written per use (the item and the roster row), plus an alarm set when the trip is under way and the alarm was later.
- **Fleeing:** a fighter who flees a duel with Nitro running leaves on a Nitro trip (`resolveRound`); flee trips stay visible and never stealth. Added in the second pass, sitting 1.
- **Bots:** a hunting bot with a nitro uses it before it sets off, in the room's `runBots` and in the integration bot. Bots never use Stealth. `MATCH_STATS` counts uses (`nitros`).
- **Where:** `shared/item-config.ts`, `shared/building-map.ts`, `shared/protocol.ts`, `game-room.ts` (`useNitro`, `activateNitro`, `beginTrip`, `runBots`), `room/queries.ts`, `room/snapshots.ts`, `db/do-schema.ts`, `drizzle-do/migrations/0004_*`, `match-config.ts`, `MatchHeader.tsx`, `BuildingMap.tsx`, `App.tsx`, tests `game-room-nitro.do.test.ts`, `building-map.test.ts`, `items.test.ts`, `interactions-match.test.tsx`.

### Second pass of the code review, sitting 1 (chunks 1 to 9)

- **Date:** 2026-12-19.
- **Why:** the second pass re-reads what changed since each chunk's last review (chunk 1 since `c70beca`, chunks 2 to 5 since `3eece4d`, chunks 6 to 9 since `3f44bcf`): room bots, announcing at once, alarm counts, gear derived from items, the squashed migrations, the roster-write cuts and the skipped arrival write, and the Rocket, Stealth and Nitro work.
- **Read:** the diffs of the shared types and constants, the game rules, the room's queries, roster cache, item store, recovery, duels, alarms and travel, the lobby, the match config, the DO migrations and the tests of those chunks.
- **Found and fixed:**
  - After firing, the shooter's `SELF_UPDATE` was sent before the rocket was removed, so their screen still offered it. It is now sent after the strike.
  - A hunting bot that used a Nitro then set off with its old row, so its first trip was not sped up. The row is read again after `activateNitro`.
  - Flee trips ignored Nitro (a behaviour change you approved). They now use `tripDurationMs` with the fleer's Nitro; still visible, never stealth.
  - Each fix has a DO test.
- **Left alone:** a Nitro used mid-trip also shrinks the duel-avoid delay part of the trip (harmless). `beginTrip` sends the traveller's `SELF_UPDATE` from the caller's row, which is right for players, and bots now pass a fresh row.
- **Where:** `game-room.ts` (`fireRocket`, `runBots`, `resolveRound`), `README.md`, tests `game-room-rockets.do.test.ts`, `game-room.do.test.ts`, `game-room-trips.do.test.ts`.

### Second pass of the code review, sitting 2 (chunk 10)

- **Date:** 2026-12-19.
- **Why:** the second pass re-reads what changed since chunk 10's last review (`5cd516b`): gear derived from items, the squashed D1 migration and the rocket rework touched the HTTP edge, identity and accounts.
- **Read:** the diffs of `index.ts`, `player-identity.ts`, `user-provisioning.ts`, `db/d1-schema.ts`, the D1 migration, snapshot and journal, and the tests `config.test.ts`, `player-identity.test.ts` and `user-provisioning.test.ts`. Also checked that nothing in the client or `shared` still reads gear from an account.
- **Found and fixed:** nothing. `parseChosenStats` takes only the chosen stats, the public profile is `id` and `username`, the join query no longer selects gear, and the account tests build `users` from the real D1 migration.
- **Left alone:** the remaining `weaponBonus` and `armorBonus` in `shared/protocol.ts` are the match's `SelfState` (gear from the room's items), which is correct. The gear entry above names "D1 migration 0002", which was squashed later; old entries stay as written.
- **Where:** `apps/server/src/index.ts`, `player-identity.ts`, `user-provisioning.ts`, `db/d1-schema.ts`, `apps/server/drizzle-d1/migrations/`.

### Room migrations squashed a third time

- **Date:** 2026-12-19.
- **Decision:** the room's five migrations (`0000` to `0004`, which had grown back: item `dropped_at`, dropping `rockets`, `trip_hidden`, `nitro_until`) were replaced by one generated `0000` that creates the final schema. As before, `WITHOUT ROWID` and the header are added by hand (Drizzle cannot express it), and `config.test.ts` still checks every table has it. `drizzle-kit generate` reports no schema changes for either database. D1 is untouched.
- **Why:** every new room ran five migrations, and each one is a row or more written (the migration itself and its record in `__drizzle_migrations`), about 8 more than one migration. No production database exists yet, which is the only time this is safe; once it does, migrations are only added, never rewritten.
- **Consequences:** a room that applied the old files cannot take the new `0000` (it would create tables that exist). A dev room that is mid-match at the deploy fails to start; rooms live at most 20 minutes and dev has no players. A local room state needs `rm -rf apps/server/.wrangler/state`.
- **Where:** `apps/server/drizzle-do/migrations/`, a comment in `apps/server/do-tests/room-queries.do.test.ts`.

### Second pass of the code review, sitting 3 (chunks 11 to 14)

- **Date:** 2026-12-19.
- **Why:** the second pass re-reads what changed since the client's last review (`ed27836`): the rocket rework, the Stealth / Rapid choice and Nitro touched `App.tsx`, `MatchHeader.tsx`, `BuildingMap.tsx`, `BattleModal.tsx`, `useGameRoom.ts`, the screenshot script and two test files.
- **Read:** the whole client diff since `ed27836` (8 files, +164 −16), then those files in full against the chunks' checklists. Chunks 11, 12 and 14 changed by a few lines each; chunk 13 holds most of the change.
- **Found and fixed (none changes behaviour):**
  - In `useGameRoom.ts` the rocket's doc comment sat above `sendUseNitro`, leaving two doc comments stacked and none on `sendFireRocket`. Moved back.
  - `MatchHeader` re-rendered four times a second for the whole match because the Nitro countdown's `useNow(250)` lived in it, along with the kill feed and every badge. The countdown is now its own `NitroCountdown` component, as `MatchTimer` is, and the header takes a `nitroActive` prop that `App` sets from `nitroOn`.
  - `MatchHeader`'s file header and one comment still said five consumables and left out the Move switch; `BuildingMap`'s header ran past the line width and its `nitro` prop had no doc comment.
  - Tests added: `sendTravel(to, true)` sends `stealth: true` and `sendUseNitro` sends `USE_NITRO`; the map's trip times under Stealth (7.5), Nitro (3.3) and both (5); the player's own stealth trip is drawn marked; the Nitro countdown shows only when `nitroActive`; the rules text gives the Stealth factor.
- **Left alone:** the rules say "30 seconds" and "two thirds" for Nitro; the length is a server variable (`MATCH_NITRO_MS`) with no shared constant, and `item-config.ts` words it the same way. `scripts/screens.tsx` has no Nitro-running or Stealth variant: they are states of the match screen, not new screens. Running `bun test` from inside `apps/client` fails 7 tests that pass from the root (the root bunfig setup is not loaded there); the documented command is the root `bun run test`.
- **Where:** `apps/client/src/components/MatchHeader.tsx`, `BuildingMap.tsx`, `App.tsx`, `hooks/useGameRoom.ts`, and the tests `interactions-match.test.tsx` and `use-game-room.test.tsx`.

### Second pass of the code review, sitting 4 (chunks 15 to 18)

- **Date:** 2026-12-19.
- **Why:** the last sitting of the second pass re-reads the tooling and tests since their last review (`20bdc0f`: 16 files) and the documentation since `0d31c58` (10 files), after the bot, rocket, Stealth / Rapid and Nitro changes. The documentation is read last, against the code sittings 1 to 3 reviewed.
- **Read:** the diffs of the Durable Object test support, the integration support (`bot.ts`, `pace.ts`, `server.ts`, `load-report.ts`), the bot rules and their tests, the load tests, `package.json` and the five integration files that changed; then the README and `docs/` for Nitro, Stealth, the bot rules, the hunt times, the alarm rows in the load report and `ci:ship`.
- **Found and fixed:**
  - `bun run check:review` failed: `game-room-nitro.do.test.ts` was in no chunk. It is now in chunk 8.
  - The trip-announcement test's comment said production announces after 1 s, and `integration-tests.md` said the test sets 1 s batches; production announces at once and the test uses 0.6 s.
  - `docs/bots.md` did not say that a hunting bot uses a Nitro before it sets off; `docs/client.md` did not name the countdown component or that `App` tells the header when Nitro runs.
  - The test pace's Nitro floor was a bare `100`; it is now `MIN_NITRO_MS`, like the other floors.
  - The status table's Lines and Second pass columns are filled in for this pass.
- **Left alone:** integration waits written as `5_000` are timeout caps on `waitFor`, not assumed timings. No integration test drives Stealth or Nitro end to end; the Durable Object tests (`game-room-trips`, `game-room-nitro`) and the load bots cover them. CI does not run `check:review`, which is how the unlisted file went unnoticed; adding it to CI would change how we work, so it is suggested, not done. Older entries that describe rockets players could run from keep their wording: entries are history.
- **Where:** `docs/code-review.md`, `docs/bots.md`, `docs/client.md`, `docs/integration-tests.md`, `apps/server/integration/support/pace.ts`, `apps/server/integration/trip-announcements.integration.test.ts`.

### Room bots and test bots share one brain

- **Date:** 2026-12-19.
- **Decision:** the bots the room plays for an admin ("Fill with bots") and the integration and load test bots run the same code for everything they choose. The only difference in rules is that a room bot rolls 5d6 instead of 6d6 when it attacks or defends against a non-bot. Anything a bot decides is added to `shared/bot-moves.ts` and used by both, never copied.
- **Why:** hunters in dev went back and forth between buildings and passed each other. The room's loop had no "wait for an incoming player" hold, which only the test bots had (in `integration/support/bot.ts`), so two hunters that chased each other swapped places mid-trip. The room also used a Nitro before a rocket, and the test bots the other way round.
- **Changed:**
  - `BuildingStay` (the regular wait, the hold for a player heading to the building, and when the bot is due) and `planDeparture` (rocket, then Nitro, then destination) are in `shared/bot-moves.ts`. `incomingWaitMs(pace)` (11 s at the real pace) is defined there too, and `pace.ts` uses it.
  - `playBot` and `GameRoom.runBots` both call them. `GameRoom.botNextMoveAt` is now `botStays`.
  - A room bot hears a trip when players do (`announceTrip`, `flushTrips`), no longer when the trip starts, so with a trip announcement delay its hold starts at the same moment a test bot's does.
  - A hunter idle in a building starts its hold the moment a trip for that building is heard (`GameRoom.botsHear`), so it is not first noticed at the end of its regular wait.
- **Tests:** unit tests for `BuildingStay` and `planDeparture` (`bot-rules.test.ts`); a Durable Object test that a hunter holds for 11 seconds while a wanderer sets off at once (`game-room.do.test.ts`, "hunting").
- **Where:** `shared/bot-moves.ts`, `apps/server/src/game-room.ts`, `apps/server/integration/support/{bot,bot-moves,pace}.ts`, `apps/server/src/__tests__/bot-rules.test.ts`, `apps/server/do-tests/game-room.do.test.ts`, `docs/bots.md`, `docs/admin.md`.
