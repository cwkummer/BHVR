# Code review plan

A plan for reviewing the whole repository, split into chunks that can each be reviewed in one sitting. Every tracked file of the product belongs to exactly one chunk, so working through the chunks covers the repository once with nothing left out and nothing reviewed twice.

Each chunk holds production code together with the tests that cover it. That way, a finding can be checked against what the tests promise, and a gap in the tests shows up as part of the same review. Where a test file covers several chunks, it belongs to the chunk it tests most. The other chunks list it under **Also read**.

## How to review a chunk

1. **Read every file in the chunk**, then the files under **Also read** as far as they concern it. Run the chunk's tests.
2. **Report findings as a ranked list.** Mark each finding as verified (reproduced, or shown by a test or a probe) or suspected (from reading alone), and give the file and line.
3. **Fix what does not change behaviour** (wording, dead code, naming, comments, missing tests, type tightening) in the same commit as the review's record (see step 4).
   - Agree first on any fix that changes behaviour, or that skips, loosens or deletes a test.
4. **Record the review** in [decisions.md](decisions.md), in the same commit as the fixes it describes. Say what was read, what was fixed, and what was found and deliberately left alone, with the reason.
5. **Update the status table below** in the commit that finishes the chunk. Name that commit in the table (a commit cannot name itself, so write "(this commit)" and let a later commit put the sha in).

A chunk does not need a commit of its own. Fixes may be committed as they are made, and one commit may finish several small chunks. Each commit still carries the documentation for what it changes.

### What every chunk is checked for

- **Correctness:**
  - edge cases: empty, one, the maximum, zero time and negative numbers
  - races and the order of async work
  - error paths
  - behaviour after a restart of the Worker or the Durable Object
- **Security:**
  - input from a client is validated before use
  - nothing private reaches another player
  - errors do not leak internals
  - limits exist on sizes and rates
- **Cloudflare rules:**
  - async storage and D1 go through `cf-async.ts`
  - synchronous storage work stays inside `transactionSync`
  - nothing assumes memory survives hibernation unless it is rebuilt
- **Clarity:**
  - names and comments say what the code does now, not what it used to do
  - no dead code, no duplicated logic, no magic numbers that have a named constant
- **Tests:**
  - the behaviour the chunk promises is tested
  - tests check results, not only that nothing threw
  - no test depends on timing or on dice it does not fix
- **Docs:** what the chunk's files say about themselves agrees with `README.md` and `docs/`.

## Keeping the plan complete

`bun run check:review` checks this file against `git ls-files`. It fails if a tracked file is in no chunk, in more than one, or if a listed path matches nothing. CI runs it on every push, so a file missing from the plan fails the build. Run it whenever a file is added, moved or deleted, and fix the plan in the same commit. It also prints the lines per chunk for the status table. Files kept outside the plan on purpose are passed to it with `--exclude <glob>`; the `check:review` script in `package.json` already excludes the project instructions (`CLAUDE.md`) and the `.claude/` settings and skill files, which are tooling rather than product code.

## Status

The line counts include the tests that belong to the chunk. Chunk 6 is mostly generated migration snapshots, and chunk 15 includes `bun.lock`; both read much faster than their size.

| #   | Chunk                                            | Lines | Status | First pass | Second pass   |
| --- | ------------------------------------------------ | ----- | ------ | ---------- | ------------- |
| 1   | Shared types and rules                           | 1,393 | Done   | `9f6e584`  | `e23d34c`     |
| 2   | Duel rules                                       | 1,383 | Done   | `e7e471f`  | `e23d34c`     |
| 3   | Duel balance tools                               | 527   | Done   | `a3cf273`  | `e23d34c`     |
| 4   | Items                                            | 1,280 | Done   | `3f0699a`  | `e23d34c`     |
| 5   | Travel, meetings and alarms                      | 963   | Done   | `8eaf49b`  | `e23d34c`     |
| 6   | Room storage and migrations                      | 2,029 | Done   | `dd9f561`  | `c6078d2`     |
| 7   | Room connections                                 | 1,092 | Done   | `fb019d4`  | `e23d34c`     |
| 8   | The `GameRoom` Durable Object                    | 2,770 | Done   | `e97ef68`  | `e23d34c`     |
| 9   | Lobby, regions and match settings                | 1,308 | Done   | `44ea06e`  | `e23d34c`     |
| 10  | HTTP API, Worker plumbing, identity and accounts | 2,347 | Done   | `cd7a69b`  | `aaf63d4`     |
| 11  | Client connection and session                    | 2,315 | Done   | `b989666`  | `e028d09`     |
| 12  | Client shell and screens outside a match         | 2,725 | Done   | `c784fd1`  | `e028d09`     |
| 13  | Client match and duel screens                    | 2,473 | Done   | `010ee16`  | `e028d09`     |
| 14  | Client page, build and test setup                | 885   | Done   | `83fcaea`  | `e028d09`     |
| 15  | Test setup, load tests, workspace and CI         | 2,990 | Done   | `89027ef`  | (this commit) |
| 16  | Integration support and bots                     | 2,664 | Done   | `5cf53a4`  | (this commit) |
| 17  | Integration test files                           | 1,936 | Done   | `2cc599f`  | (this commit) |
| 18  | Documentation                                    | 3,922 | Done   | `1a08234`  | (this commit) |

All 18 chunks are done twice: the first pass covers the whole repository, and a second pass followed the bot, rocket, Stealth / Rapid and Nitro changes (see [decisions.md](decisions.md)). The commits are the ones that finished each chunk; a commit cannot name itself, so "(this commit)" is replaced by its sha in a later one.

## Second passes

After a stretch of changes, the repository is reviewed again. A second pass reads only what changed since each chunk's last review (`git log` and `git diff` from its commit in the status table), plus the documentation, so it is grouped into **four sittings** instead of one per chunk:

| Sitting | Chunks   | What                                                 |
| ------- | -------- | ---------------------------------------------------- |
| 1       | 1 to 9   | Shared types, the game rules and the Durable Objects |
| 2       | 10       | The HTTP edge, identity and accounts                 |
| 3       | 11 to 14 | The client                                           |
| 4       | 15 to 18 | Tests, tooling and the documentation                 |

- **Plan:** one plan and one approval for each sitting, including the integration test files it needs to run. The sitting's summary names what was found and fixed.
- **Commits:** one commit per sitting, each with its fixes and its entry in [decisions.md](decisions.md) (Date, Why, Read, Found, Fixed, Left alone, Where). A fix that changes behaviour, or skips, loosens or deletes a test, is still agreed first.
- **Status table:** the Second pass column is filled in once, in the last commit of the pass.
- **Order:** the documentation (chunk 18) is read last, against the code the earlier sittings just reviewed.

## The order

The chunks are numbered in review order, so a chunk can rely on the ones before it:

- **Chunk 1:** the shared types and rules that both apps import.
- **Chunks 2 to 5:** the game rules, which need no Cloudflare.
- **Chunks 6 to 9:** the Durable Objects built on those rules, with `GameRoom` itself (chunk 8) once its parts are known.
- **Chunk 10:** the Worker's HTTP edge (routes, identity and D1).
- **Chunks 11 to 14:** the client.
- **Chunks 15 to 17:** the tests and tooling. Chunk 15 groups the small, low-logic parts (test setup, load tests, workspace and CI); chunks 16 and 17 are the integration bots and the integration tests.
- **Chunk 18:** the documentation. It comes last so it can be checked against code that has just been reviewed.

Chunks 8, 11, 12 and 13 are the largest. Each can be split into two sittings at the point given in its section.

## The chunks

Paths are relative to the repository root. A path ending in `/**` means every file under that folder.

### 1. Shared types and rules

The types and rules both apps import: the message protocol, the map and travel time, duel and item settings, match ids and names.

**Files**

- `shared/protocol.ts`
- `shared/building-map.ts`
- `shared/duel-config.ts`
- `shared/duel-playback.ts`
- `shared/item-config.ts`
- `shared/shard-config.ts`
- `shared/username.ts`
- `shared/package.json`
- `shared/tsconfig.json`
- `apps/server/src/__tests__/building-map.test.ts`
- `apps/server/src/__tests__/username.test.ts`

**Look for**

- **Protocol:** every message type has exactly one shape, and the guards accept nothing else.
- **Map and travel:**
  - the grid for every player count
  - Chebyshev steps for neighbourhoods
  - straight-line distance for trip time
  - rounding
- **Duel playback:** it computes hit points the same way the server does.
- **Names:** the rules match the server's errors and the client's hints.

**Also read:** `shard-config.test.ts` (chunk 9), `items.test.ts` (chunk 4), `duel.test.ts` (chunk 2).

### 2. Duel rules

How a duel round is resolved: attacks, damage reduction, flee, consumables, and the dice.

**Files**

- `apps/server/src/duel/config.ts`
- `apps/server/src/duel/random.ts`
- `apps/server/src/duel/rules.ts`
- `apps/server/src/room/duels.ts`
- `apps/server/src/__tests__/duel.test.ts`

**Look for**

- **Rules:** round resolution follows the rules in the README.
- **Half points:** they never round the wrong way.
- **Fleeing:**
  - a fleer makes no attack
  - a flee to a neighbouring building is drawn fairly
- **Dice:** every random choice comes from the given `RandomSource`.
- **Duration:** a duel always ends.

**Also read:** `battle-rounds`, `battle-fleeing` and `battle-rematch` integration tests (chunk 17).

### 3. Duel balance tools

The scripts that measure whether the duel numbers are balanced.

**Files**

- `apps/server/scripts/duel-balance.ts`
- `apps/server/scripts/duel-exact.ts`
- `apps/server/scripts/duel-targets.ts`

**Look for**

- **Same rules as the game:** the scripts call the game's own rules, not a copy that could drift.
- **Exact calculation:** it really is exact.
- **Targets:** they match the ones the README states.
- **Arguments:** they are validated.

### 4. Items

Weapons, armour and consumables: where they lie, who holds them, and when they can be used.

**Files**

- `apps/server/src/room/items.ts`
- `apps/server/src/room/item-store.ts`
- `apps/server/src/__tests__/items.test.ts`
- `apps/server/do-tests/item-store.do.test.ts`
- `apps/server/do-tests/game-room-items.do.test.ts`

**Look for**

- **Ownership:** an item always has exactly one place, a building or a player. This holds after every move and after a restart.
- **Use limit:** one consumable a round.
- **Loot:** loot on a win is private to the winner.
- **Cache:** the in-memory cache cannot drift from SQL.

**Also read:** `shared/item-config.ts` (chunk 1).

### 5. Travel, meetings and alarms

Trips between buildings, who fights whom when they meet, and when the room wakes up next.

**Files**

- `apps/server/src/room/travel.ts`
- `apps/server/src/room/pairing.ts`
- `apps/server/src/room/alarm-schedule.ts`
- `apps/server/src/__tests__/pairing.test.ts`
- `apps/server/do-tests/game-room-trips.do.test.ts`

**Look for**

- **Meetings:** an arrival where an unengaged player stands starts a duel at once.
- **Waiting turns:** an arrival where a duel is going waits its turn.
- **Arrival order:** arrivals at the same moment are ordered the same way every time.
- **Alarms:** an alarm is never set later than the earliest deadline, and a missed one cannot stall the match.

**Also read:** `room-logic.test.ts` (chunk 7), the `travel` and `trip-announcements` integration tests (chunk 17).

### 6. Room storage and migrations

The room's SQLite schema, its migrations, its queries and the caches in front of them.

**Files**

- `apps/server/src/db/do-schema.ts`
- `apps/server/src/drizzle-do.d.ts`
- `apps/server/src/room/queries.ts`
- `apps/server/src/room/roster-cache.ts`
- `apps/server/src/room/snapshots.ts`
- `apps/server/src/room/recovery.ts`
- `apps/server/drizzle.do.config.ts`
- `apps/server/drizzle-do/**` (the migrations, their snapshots and journal, and `migrations.js`)
- `apps/server/do-tests/room-queries.do.test.ts`
- `apps/server/do-tests/game-room-writes.do.test.ts`
- `apps/server/src/__tests__/snapshots.test.ts`
- `apps/server/src/__tests__/roster-cache.test.ts`

**Look for**

- **Schema and migrations:**
  - the schema and the migrations agree (`bun run db:generate` reports no changes)
  - the hand-written migrations keep `WITHOUT ROWID`
- **Writes:** writes that must land together share one transaction.
- **Indexes:** every query has the index it needs.
- **Restart:** the cache is rebuilt after a restart.
- **Privacy:** snapshots never carry another player's private state.

**Also read:** `config.test.ts` (chunk 10), whose migration checks guard this chunk.

### 7. Room connections

Sockets, liveness, message rate limits, forfeits and the per-player queue.

**Files**

- `apps/server/src/room/socket-hub.ts`
- `apps/server/src/room/liveness.ts`
- `apps/server/src/room/rate-limit.ts`
- `apps/server/src/room/keyed-queue.ts`
- `apps/server/src/room/forfeit.ts`
- `apps/server/src/__tests__/socket-hub.test.ts`
- `apps/server/src/__tests__/liveness.test.ts`
- `apps/server/src/__tests__/forfeit.test.ts`
- `apps/server/src/__tests__/room-logic.test.ts`
- `apps/server/do-tests/game-room-connections.do.test.ts`

**Look for**

- **Hibernation:** the socket attachments hold everything needed to rebuild the hub after hibernation.
- **Second tab:** it supersedes the first cleanly.
- **Silent sockets:** a silent socket is dropped.
- **Forfeits:**
  - no-show and absence forfeits count from the right moment
  - a returning player is not forfeited
- **Message limits:** oversized or flooding messages are refused cheaply.

**Also read:** the `connection` and `forfeit` integration tests (chunk 17).

### 8. The `GameRoom` Durable Object

The match itself. It ties chunks 2 to 7 together: the match lifecycle, message handling, alarms, the end of the match, recording the result and wiping the room.

**Files**

- `apps/server/src/game-room.ts`
- `apps/server/src/match-stats.ts`
- `apps/server/do-tests/game-room.do.test.ts`
- `apps/server/do-tests/game-room-rockets.do.test.ts`
- `apps/server/do-tests/game-room-nitro.do.test.ts`
- `apps/server/src/__tests__/match-stats.test.ts`

**Splitting into two sittings:**

1. The lifecycle: setup, alarms, eliminations, the time limit, finishing, recording the result with retries, and the wipe.
2. Socket and message handling: connecting, every client message, and what is sent to whom.

**Look for**

- **Concurrency:** what happens when an alarm and a message arrive together.
- **Restart:** every state can be recovered from storage.
- **Ending:** the match ends exactly once, and its result reaches D1 even when the first try fails.
- **Message handling:** every client message is validated before it changes anything.
- **Bystanders:** they learn only what the rules allow.

**Also read:** the `match`, `match-timeout` and `api-and-protocol` integration tests (chunk 17).

### 9. Lobby, regions and match settings

Queueing for a match, the countdown, the roster, regions, and the Worker variables that set match timings.

**Files**

- `apps/server/src/lobby.ts`
- `apps/server/src/lobby-config.ts`
- `apps/server/src/regions.ts`
- `apps/server/src/match-config.ts`
- `apps/server/do-tests/lobby.do.test.ts`
- `apps/server/src/__tests__/regions.test.ts`
- `apps/server/src/__tests__/shard-config.test.ts`

**Look for**

- **Roster:** a player is put in at most one match, and the roster is fixed once made.
- **Countdown:** it starts and stops at the right counts.
- **Stale players:** silent players leave the queue.
- **Settings:** every Worker variable has a default and a checked range, and both match `docs/configuration.md`.

**Also read:** the `lobby` integration test (chunk 17), the lobby load test (chunk 15).

### 10. HTTP API, Worker plumbing, identity and accounts

The Worker's whole HTTP edge, in two parts: the routes, body limits, response headers, rate limits and async Cloudflare helpers; then Google sign-in, session tokens and socket tickets, player identity, creating accounts and names, the D1 schema and its migrations, and required secrets.

**Files**

- `apps/server/src/index.ts`
- `apps/server/src/http-rate-limit.ts`
- `apps/server/src/cf-async.ts`
- `apps/server/src/__tests__/http-rate-limit.test.ts`
- `apps/server/src/__tests__/cf-async.test.ts`
- `apps/server/src/auth.ts`
- `apps/server/src/player-identity.ts`
- `apps/server/src/user-provisioning.ts`
- `apps/server/src/config.ts`
- `apps/server/src/db/d1-schema.ts`
- `apps/server/drizzle.d1.config.ts`
- `apps/server/drizzle-d1/**` (the migration, its snapshot and journal)
- `apps/server/src/__tests__/auth-google.test.ts`
- `apps/server/src/__tests__/player-identity.test.ts`
- `apps/server/src/__tests__/user-provisioning.test.ts`
- `apps/server/src/__tests__/config.test.ts`

**Look for**

- **HTTP API and Worker plumbing:**
  - **Routes:**
    - every route checks the session before it reads anything
    - body limits apply to streamed bodies too
  - **Errors:** they have one shape and leak nothing.
  - **Headers:** every response carries the build id and the no-cache headers.
  - **D1 assignment:** joins and leaves cannot leave a user assigned to two matches.
- **Identity, accounts and D1:**
  - **Google tokens:** issuer, audience, expiry and key rotation are all checked.
  - **Tokens and tickets:**
    - a session token and a socket ticket cannot stand in for each other
    - a ticket is bound to one match
  - **Accounts:** account creation is safe when two requests race.
  - **Names:** uniqueness ignores capitals.
  - **Secrets:** they are required and checked for length.

**Also read:** the `api-and-protocol`, `rate-limit`, `build-version` and `connection` integration tests (chunk 17).

### 11. Client connection and session

How the client signs in, keeps its session, polls the lobby, holds the match socket, and notices a new build.

**Files**

- `apps/client/src/hooks/useGameRoom.ts`
- `apps/client/src/hooks/useLobbyPoll.ts`
- `apps/client/src/api/client.ts`
- `apps/client/src/api/errors.ts`
- `apps/client/src/auth/google.ts`
- `apps/client/src/session-token.ts`
- `apps/client/src/build.ts`
- `apps/client/src/__tests__/use-game-room.test.tsx`
- `apps/client/src/__tests__/use-game-room-edge.test.tsx`
- `apps/client/src/__tests__/use-game-room-support.tsx`
- `apps/client/src/__tests__/client.test.ts`
- `apps/client/src/__tests__/api-errors.test.ts`
- `apps/client/src/__tests__/session-token.test.ts`
- `apps/client/src/__tests__/google-auth.test.ts`
- `apps/client/src/__tests__/build.test.tsx`

**Splitting into two sittings:**

1. `useGameRoom.ts` and its tests.
2. Everything else.

**Look for**

- **Reconnecting:**
  - it backs off
  - it stops when the player is out or the match is over
- **Stale messages:** state from an old socket never overwrites a new one.
- **Session token:** it is stored and cleared at the right moments.
- **Server errors:** every error the server can send has a message for the player.

### 12. Client shell and screens outside a match

The app shell and every screen a player sees outside a match: sign-in, choosing a build and a name, the lobby, errors, the end of a match and the update prompt.

**Files**

- `apps/client/src/main.tsx`
- `apps/client/src/App.tsx`
- `apps/client/src/screen-text.ts`
- `apps/client/src/hooks/useNow.ts`
- `apps/client/src/components/ErrorBoundary.tsx`
- `apps/client/src/components/ErrorPanel.tsx`
- `apps/client/src/components/JoinErrorScreen.tsx`
- `apps/client/src/components/SignInScreen.tsx`
- `apps/client/src/components/LobbyScreen.tsx`
- `apps/client/src/components/StatChoiceScreen.tsx`
- `apps/client/src/components/NameEditor.tsx`
- `apps/client/src/components/MatchEndScreen.tsx`
- `apps/client/src/components/UpdateRequired.tsx`
- `apps/client/src/__tests__/app.test.tsx`
- `apps/client/src/__tests__/sign-in-screen.test.tsx`
- `apps/client/src/__tests__/screens.test.tsx`
- `apps/client/src/__tests__/screen-text.test.ts`
- `apps/client/src/__tests__/interactions-screens.test.tsx`
- `apps/client/src/__tests__/interactions-build.test.tsx`

**Splitting into two sittings:**

1. `App.tsx` and `main.tsx`.
2. The screens.

**Look for**

- **Screen choice:**
  - which screen shows for every server answer and error
  - no state leads to a blank page
- **Forms:** they validate the way the server does.
- **Keyboard and labels:** every control can be reached by keyboard and has a label.
- **Text:** it comes from `screen-text.ts` where shared.

### 13. Client match and duel screens

Everything a player sees during a match: the map, the header and timer, trips, the duel window and its result, and found items.

**Files**

- `apps/client/src/components/MatchLayout.tsx`
- `apps/client/src/components/MatchHeader.tsx`
- `apps/client/src/components/MatchTimer.tsx`
- `apps/client/src/components/BuildingMap.tsx`
- `apps/client/src/components/BattleModal.tsx`
- `apps/client/src/components/BattleResultModal.tsx`
- `apps/client/src/components/FoundPopup.tsx`
- `apps/client/src/components/TravelDelayNotice.tsx`
- `apps/client/src/hooks/useDialogFocus.ts`
- `apps/client/src/__tests__/battle-modal.test.tsx`
- `apps/client/src/__tests__/interactions-battle.test.tsx`
- `apps/client/src/__tests__/interactions-match.test.tsx`
- `apps/client/src/__tests__/match-timer.test.tsx`

**Splitting into two sittings:**

1. The map, the header and the timer.
2. The duel windows.

**Look for**

- **Round timer:** the duel window shows the round timer from the server's clock, not the browser's.
- **Late or repeated choices:** they are harmless.
- **Dialogs:** focus is trapped while open and restored on close.
- **Map:** it works on a phone-sized screen.
- **Information:** nothing shows that the player is not supposed to know.

### 14. Client page, build and test setup

The HTML page, styles, security headers, the Vite build, the screenshot script and the client test setup.

**Files**

- `apps/client/index.html`
- `apps/client/src/index.css`
- `apps/client/src/vite-env.d.ts`
- `apps/client/public/_headers`
- `apps/client/vite.config.ts`
- `apps/client/package.json`
- `apps/client/tsconfig.json`
- `apps/client/tsconfig.test.json`
- `apps/client/scripts/screens.tsx`
- `apps/client/src/__tests__/security-headers.test.ts`
- `apps/client/src/__tests__/dom-preload.ts`
- `apps/client/src/__tests__/dom-support.tsx`

**Look for**

- **CSP:** it allows only what the page loads (Google sign-in) and nothing wider.
- **Headers:** they agree between `_headers` and the test.
- **Build:** it embeds the build id.
- **Screenshot script:** it covers every screen.

### 15. Test setup, load tests, workspace and CI

The tooling around the product, in four parts: the Durable Object test harness, the two load tests, the workspace, lint and dependency setup, and the CI workflow with the operations scripts.

**Files**

- `apps/server/vitest.config.mts`
- `apps/server/tsconfig.do-tests.json`
- `apps/server/do-tests/setup.ts`
- `apps/server/do-tests/env.d.ts`
- `apps/server/do-tests/clock.ts`
- `apps/server/do-tests/room-support.ts`
- `apps/server/integration/load/full-match.load.test.ts`
- `apps/server/integration/load/lobby.load.test.ts`
- `apps/server/integration/load/load-env.ts`
- `package.json`
- `bun.lock`
- `bunfig.toml`
- `biome.json`
- `biome/**`
- `.gitignore`
- `apps/server/package.json`
- `apps/server/tsconfig.json`
- `apps/server/tsconfig.test.json`
- `apps/server/wrangler.jsonc`
- `apps/server/src/__tests__/lint-rules.test.ts`
- `apps/server/src/__tests__/load-env.test.ts`
- `.github/workflows/ci.yml`
- `.github/actions/setup-bun/action.yml`
- `scripts/**`

**Look for**

- **Durable Object test setup:**
  - **Fake clock:** it cannot leak between tests.
  - **Room helpers:** they drive the room the way real sockets do.
  - **Dice:** tests that depend on dice fix them.
- **Load tests:**
  - **Settings:** every `LOAD_*` setting is validated and listed in `docs/load-tests.md`.
  - **Report:** each number measures what its label says.
  - **Checks:** they would fail on a real regression.
- **Workspace, lint and dependencies:**
  - **Scripts:** every script in `package.json` works from where the docs say to run it.
  - **Versions:** pinned versions agree everywhere they appear.
  - **Lint rules:**
    - they catch what they claim to catch
    - they flag nothing that is correct
  - **Wrangler config:** dev and prod environments differ only where they must.
  - **Ignored files:** generated and local files are ignored.
- **CI and operations scripts:**
  - **CI jobs:** each runs what the README and `docs/ci-scripts.md` say.
  - **Job skipping:** skipping on `main` cannot skip a check that never passed.
  - **Scripts:** each one fails loudly and never prints a secret.
  - **Actions:** actions are pinned.

### 16. Integration support and bots

The code the integration and load tests share: starting a local Worker, the test client, the pace, and the scripted bots. Also the tests of that code that need no server.

**Files**

- `apps/server/integration/support/**`
- `apps/server/integration/README.md`
- `apps/server/scripts/run-integration.sh`
- `apps/server/integration/bot-moves.integration.test.ts`
- `apps/server/integration/bot-trace.integration.test.ts`
- `apps/server/integration/usage-log.integration.test.ts`
- `apps/server/src/__tests__/bot-matches.test.ts`
- `shared/bot-moves.ts`
- `apps/server/src/__tests__/bot-rules.test.ts`

**Also read:** `game-room.ts` (`runBots`, `botsPlayRound`, chunk 8): the bots the room plays for an admin use `shared/bot-moves.ts`.

**Look for**

- **Server start-up:**
  - the local server is started with every timer of the pace
  - it is always stopped
- **Test client:**
  - it cannot be confused by a replaced socket
  - its waits time out with a clear message
- **Bots:** they behave as `docs/bots.md` says.

### 17. Integration test files

The tests that drive a real local Worker end to end.

**Files**

- `apps/server/integration/api-and-protocol.integration.test.ts`
- `apps/server/integration/battle-fleeing.integration.test.ts`
- `apps/server/integration/battle-rematch.integration.test.ts`
- `apps/server/integration/battle-pause.integration.test.ts`
- `apps/server/integration/battle-rounds.integration.test.ts`
- `apps/server/integration/bots-match.integration.test.ts`
- `apps/server/integration/build-version.integration.test.ts`
- `apps/server/integration/connection.integration.test.ts`
- `apps/server/integration/forfeit.integration.test.ts`
- `apps/server/integration/lobby.integration.test.ts`
- `apps/server/integration/match-timeout.integration.test.ts`
- `apps/server/integration/match.integration.test.ts`
- `apps/server/integration/rate-limit.integration.test.ts`
- `apps/server/integration/travel.integration.test.ts`
- `apps/server/integration/trip-announcements.integration.test.ts`

**Look for**

- **Assertions:**
  - each test's title says what it checks
  - the assertions prove it
- **Waits:** they are tied to a named setting, not a bare number.
- **Test isolation:** a test does not depend on what an earlier test left behind.
- **File list:** `docs/integration-tests.md` lists every file.

### 18. Documentation

The README and everything in `docs/`, checked against the code reviewed in chunks 1 to 17.

**Files**

- `README.md`
- `docs/**`

**Look for**

- **Accuracy:** every path, script, setting, default, route and limit named in the docs exists and has the value stated.
- **Coverage:** a new developer could set up, run, test and ship from the docs alone.
- **Decision log:** `decisions.md` still describes the current code where it says it does.
