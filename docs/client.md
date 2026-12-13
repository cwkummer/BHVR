# The client

`apps/client` is a single-page React 19 app, styled with Tailwind CSS 4 and bundled by Vite. The Worker serves the built files from `apps/client/dist`, so one deploy ships both. In development, `bun run dev` runs Vite on `http://localhost:5173` and proxies `/api` and `/ws` to Wrangler on port 8787 (`vite.config.ts`).

There is no canvas and no game loop on the client: the map and the duel are ordinary React components that redraw when the server sends something.

## Files

| File                        | What it does                                                                                                                                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/main.tsx`              | Mounts `App`.                                                                                                                                                                                    |
| `src/App.tsx`               | The shell: Google sign-in, the saved session, `/api/join` and lobby polling, and which screen to show.                                                                                           |
| `src/api/client.ts`         | The typed Hono RPC client (`createApiClient`, `publicApiClient`) and `readApiError`. It is typed from the server's `AppType`, so an API change that breaks the client fails `bun run typecheck`. |
| `src/session-token.ts`      | Loads the saved session from `localStorage` and reads a token's subject.                                                                                                                         |
| `src/screen-text.ts`        | The wording decisions the screens share (match status, connection status, HP, the "dropped from the queue" notice), kept apart so they are unit tested.                                          |
| `src/hooks/useGameRoom.ts`  | The match's WebSocket: tickets, reconnecting, ping, and the state the screens show.                                                                                                              |
| `src/hooks/useLobbyPoll.ts` | Repeats the lobby poll, and polls at once when a hidden tab becomes visible.                                                                                                                     |
| `src/components/`           | The screens (below).                                                                                                                                                                             |
| `public/_headers`           | Security headers for the static files, including the Content-Security-Policy.                                                                                                                    |

## Which screen is shown

`App` decides from the session and the latest `/api/join` answer, checking in this order:

1. **An error from `/api/join`**: `JoinErrorScreen`, with Retry, and Sign out when there is a session.
2. **No session**: the sign-in screen with Google's button. Without `VITE_GOOGLE_CLIENT_ID` it says so instead.
3. **`choose_stats`**: `StatChoiceScreen`. The player picks a build for this game (5/4/3 in any order, or 4/4/4) and can rename themselves (`NameEditor`). Picking a build joins the lobby.
4. **The player's game is over** (eliminated, or the match ended, from the socket or from `/api/join` after a reload): `MatchEndScreen`. "Back to lobby" calls `/api/match/leave`.
5. **In the lobby queue**: `LobbyScreen`, with the countdown, "Change build" (which opens `StatChoiceScreen` while staying queued) and "Leave queue".
6. **In a match**: the match view. A header with the player's name, where they are (`PlaceLine`), HP, connection status, the match timer (`MatchTimer`: the time left to the match's limit, on the server's clock, red for the last two minutes) and the kill feed; the map (`BuildingMap`); and, while a duel runs, `BattleModal`: a wide dialog with the round bar, a tall health bar on each side (the player's on the left, the other fighter's on the right; across the top on a narrow screen), large Attack and Flee buttons, a large button for each of the five consumables (always listed, greyed out when the player has none, has used one this round or, for a heal, is at full health) and a plain log, one line a hit ("R1: Bob hits Chris for 1.5 damage."). The match timer stays visible over it. The number beside a health bar is a whole number rounded down (`wholeHp`); the log, the heal lines and the header show the real values, halves included. The header also shows the player's own gear and inventory, and what they just found or looted (`finds` from `useGameRoom`). When the player **defeats** the other fighter, the duel screen stays open (`useGameRoom` keeps `battle` and sets `duelOver`): the item buttons are replaced by a result panel ("Victory!", what was found in the building and what was taken from the defeated player, from `BATTLE_ENDED.loot`) and a large Exit button, and Attack and Flee are locked. The player leaves when they choose (`dismissDuelOver`); a new duel starting replaces the panel. Any other ending (the player lost, or someone fled) still shows `BattleResultModal` until the player closes it.

The lobby and build screens fill most of the window: their panels grow to `max-w-3xl` (lobby) and `max-w-5xl` (build, three columns from the `lg` breakpoint) with larger text. The build panel scrolls on short windows.

`ErrorBoundary` keeps a failure in the map from taking down the page. `SignOutConfirm` asks before signing out of a running match.

## Sessions

- Sign-in sends Google's ID token to `/api/auth/google` and stores the returned 2-hour session JWT in `localStorage`, so every tab shares it.
- A request that gets a 401 first tries a silent Google sign-in. It only shows the sign-in screen if that fails. A renewed session for a different Google account is not accepted.
- Because the server remembers the player's match, signing back in leads straight back to it.

## `/api/join` and the lobby

- `/api/join` says where the player belongs. `App` guards each call with an epoch, so an answer that arrives after the player has moved on is ignored, and it does not send a second call while one is in flight.
- In the lobby, `useLobbyPoll` asks again one second after each answer (`LOBBY_POLL_MS`). The server forgets a player who is silent for 3 seconds. Browsers slow timers in hidden tabs, so the hook also polls as soon as the tab becomes visible, and the lobby screen warns about background tabs.

## The match connection: `useGameRoom`

- **Tickets.** The first connection uses the ticket from `/api/join`. Every reconnect asks `/api/join` for a fresh one, since a ticket lasts 20 seconds and is bound to the match.
- **Reconnecting.** Exponential backoff from 1 s up to 15 s, with jitter. When three attempts in a row fail before the socket opens, or when `/api/join` no longer leads to this match, it hands back to `App` (`onShardUnavailable`), which shows wherever `/api/join` now sends the player.
- **Liveness.** It pings every 5 s and reconnects if no `pong` comes back within 5 s. The room closes a socket that has been silent for 15 s.
- **Clock and latency.** It estimates the server's clock offset (`clockOffsetMs`) and the one-way delay (`latencyMs`) from the ping round trip. The duel bar uses them, and ends early and locks the buttons only on a connection slower than the server's grace period covers.
- **State it exposes.** The player's own place, trip and HP (`self`); the trips in progress, which is all a player can know about the others (`trips`); the running `battle`; the last few kill announcements; `eliminated` and `gameOver`.
- **Endings.** When the player is eliminated or the match ends, the server closes the socket (`CLOSE_ELIMINATED`, `CLOSE_MATCH_OVER`) and the hook does not reopen it. Another tab taking over the session closes this one with code 4001, and the match view says so.

## Build version check

The game is a single-page app, so a tab opened before a deploy keeps running its old code, which cannot play against a newer server (the messages and screens change; before this check a player on an old tab could still join a match and see a broken duel). Each deploy therefore gives the client bundle and the Worker the same build id: `scripts/build-id.sh` prints the short commit (with `-dirty-<time>` when the working tree has uncommitted changes), and `deploy:dev` and `deploy:prod` pass it to the client build (`VITE_BUILD_ID`) and to the Worker (`--var BUILD_ID:…`).

- The server sends its id in an `X-Build-Id` header on every `/api/*` answer and in `SYNC_STATE.buildId` when a socket connects.
- `build.ts` compares it with the bundle's id (`buildWatch`). The API client reports every answer and `useGameRoom` reports each `SYNC_STATE`. A difference shows `UpdateRequired` over everything, with a Reload button. Reloading is safe in a match: the room keeps the player's place and duel.
- A bundle with no id (`bun run dev`), or a server that sends none (a local Worker), is never out of date.
- The check only tells the player. The server does not refuse an old client, so a deploy never throws players out of a match.

## The map

`BuildingMap` draws the grid from `shared/building-map.ts`: buildings are labelled by row letter and column number (A1, B3, …). It shows the player's own building and every trip in progress, moving each traveller along its route by the departure and arrival times (corrected by the clock offset). Players standing in buildings are invisible, as on the server. Clicking a building sends `TRAVEL`.

## Tests

The client's tests are in `src/__tests__` and run with `bun run test` from the repository root. `bunfig.toml` there preloads a fake DOM (`dom-preload.ts`) before React loads, which the component tests need.

| File                       | Covers                                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `interactions.test.tsx`    | Using the screens: choosing stats, renaming, the lobby, the end screen, the duel countdown and buttons, the duel result.                         |
| `screens.test.tsx`         | What each screen renders.                                                                                                                        |
| `match-timer.test.tsx`     | The match timer: its time, the server's clock and the red warning.                                                                               |
| `build.test.tsx`           | The build version check: when a page counts as out of date, what feeds it, and the reload prompt.                                                |
| `battle-modal.test.tsx`    | The duel screen: the round bar, the buttons, HP, the item buttons, what the log shows (damage only, no totals) and the result panel after a win. |
| `use-game-room.test.tsx`   | The WebSocket hook: messages, reconnecting, tickets, endings.                                                                                    |
| `client.test.ts`           | The API client, its error reading, and the text describing a duel's result.                                                                      |
| `screen-text.test.ts`      | The shared wording.                                                                                                                              |
| `session-token.test.ts`    | Reading the saved session.                                                                                                                       |
| `security-headers.test.ts` | The `_headers` file and its Content-Security-Policy.                                                                                             |

`App` itself has no automated test; its decisions live in the tested pieces above, and the whole is checked by hand and by browser smoke runs.

## Adding things

- **A new external script, image or connection** must be added to the Content-Security-Policy in `public/_headers`, or the browser blocks it. `security-headers.test.ts` checks the policy.
- **A new message type** goes in `shared/protocol.ts`, which both sides import, so the compiler catches a side that does not handle it.
- **A new API route** is typed through the server's `AppType`; call it through `createApiClient` rather than `fetch`.
