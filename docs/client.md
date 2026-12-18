# The client

`apps/client` is a single-page React 19 app, styled with Tailwind CSS 4 and bundled by Vite. The Worker serves the built files from `apps/client/dist`, so one deploy ships both. In development, `bun run dev` runs Vite on `http://localhost:5173` and proxies `/api` and `/ws` to Wrangler on port 8787 (`vite.config.ts`).

There is no canvas and no game loop on the client: the map and the duel are ordinary React components that redraw when the server sends something.

## Files

| File                              | What it does                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main.tsx`                    | Mounts `App` inside an `ErrorBoundary`.                                                                                                                                                                                                                                                                                                                          |
| `src/App.tsx`                     | The shell: the saved session, `/api/join` and lobby polling, and which screen to show.                                                                                                                                                                                                                                                                           |
| `src/auth/google.ts`              | Google Identity Services: loads its script and asks for a credential without a sign-in screen (used to renew an expired session).                                                                                                                                                                                                                                |
| `src/api/errors.ts`               | `AuthExpiredError` and `RoomUnavailableError`, which tell `useGameRoom` to stop reconnecting; the hook matches them by `name`.                                                                                                                                                                                                                                   |
| `src/api/client.ts`               | The typed Hono RPC client (`createApiClient`, `publicApiClient`), `apiFetch` (every request to the API goes through it) and `readApiError` (a JSON `error`, or a short plain-text body; an empty, long or HTML body gives the caller's own message). It is typed from the server's `AppType`, so an API change that breaks the client fails `bun run typecheck`. |
| `src/build.ts`                    | The build version check: compares the server's build id with the bundle's (`buildWatch`, `shouldAutoReload`; see "Build version check").                                                                                                                                                                                                                         |
| `src/session-token.ts`            | Loads and saves the session in `localStorage` and reads a token's subject.                                                                                                                                                                                                                                                                                       |
| `src/screen-text.ts`              | The wording decisions the screens share (connection status, HP and its bar colour, half-points, the duel hint, item names, the kill feed's times, the "dropped from the queue" notice), kept apart so they are unit tested.                                                                                                                                      |
| `src/hooks/useGameRoom.ts`        | The match's WebSocket: tickets, reconnecting, ping, and the state the screens show.                                                                                                                                                                                                                                                                              |
| `src/hooks/useLobbyPoll.ts`       | Repeats the lobby poll, and polls at once when a hidden tab becomes visible.                                                                                                                                                                                                                                                                                     |
| `src/components/SignInScreen.tsx` | The sign-in screen: loads Google's script and draws its button into itself.                                                                                                                                                                                                                                                                                      |
| `src/hooks/useDialogFocus.ts`     | Focuses a dialog's button when it opens, keeps Tab on it, closes on Escape and gives focus back to what had it before (the rules, finds and duel result dialogs).                                                                                                                                                                                                |
| `src/hooks/useNow.ts`             | The current time, refreshed on an interval, for countdowns (the lobby and the match timer).                                                                                                                                                                                                                                                                      |
| `src/components/`                 | The screens (below).                                                                                                                                                                                                                                                                                                                                             |
| `scripts/screens.tsx`             | Renders the screens with sample states and saves screenshots (`bun run screens`; see "Looking at a screen" below).                                                                                                                                                                                                                                               |
| `public/_headers`                 | Security headers for the static files, including the Content-Security-Policy.                                                                                                                                                                                                                                                                                    |

## Which screen is shown

`App` decides from the session and the latest `/api/join` answer, checking in this order:

1. **An error from `/api/join`**: `JoinErrorScreen`, with Retry, and Sign out when there is a session.
2. **No session**: `SignInScreen`, with Google's button (drawn by the screen itself each time it is shown, so it is there after an error screen too). Without `VITE_GOOGLE_CLIENT_ID` it says so instead.
3. **`choose_stats`**: `StatChoiceScreen`. The player picks a build for this game (5/4/3 in any order, or 4/4/4) and can rename themselves (`NameEditor`). Picking a build joins the lobby.
4. **The player's game is over** (eliminated, or the match ended, from the socket or from `/api/join` after a reload): `MatchEndScreen`. "Back to lobby" calls `/api/match/leave`.
5. **In the lobby queue**: `LobbyScreen`, with the countdown (a screen reader hears only the queue size and that the game is about to start, not each second), "Change build" (which opens `StatChoiceScreen` while staying queued) and "Leave queue", and for an admin (`lobby.canAddBots`) a "Fill with bots" button that calls `POST /api/lobby/bots` (see [`admin.md`](admin.md)). A second row holds that button and "Sign out", both as buttons of the same shape.
6. **In a match**: the match view: the match panel (`MatchHeader`, described below), the map (`BuildingMap`) and, while a duel runs, `BattleModal`: a wide dialog with the round bar, a tall health bar on each side (the player's on the left, the other fighter's on the right; across the top on a narrow screen), large Attack and Flee buttons (Flee is disabled and labelled "Flee (from round 3)" until round 3, then "Flee (50%)", and "Flee (100%)" after a failed attempt; the log adds "X tried to flee but failed."), a large button for each of the five consumables (always listed, greyed out when the player has none, has used one this round or, for a heal, is at full health) and a plain log, one line a hit ("R1: Bob hits Chris for 1.5 damage."). The match timer stays visible over it. The number beside a health bar is a whole number rounded down (`wholeHp`); the log and the heal lines show the real values, halves included. What the player finds on arriving in a building opens `FoundPopup` (`found` from `useGameRoom`), which stays until they press Exit; finds made while it is open are added to it, and while a duel or its result is on screen the popup waits and shows when they are closed (`foundPopupVisible`). Focus moves to Attack when a duel opens and to Exit after a win. The hint under the buttons is read out without its seconds. When the player **defeats** the other fighter, the duel screen stays open (`useGameRoom` keeps `battle` and sets `duelOver`): the item buttons are replaced by a result panel ("Victory!", what was found in the building and what was taken from the defeated player, from `BATTLE_ENDED.loot`) and a large Exit button, and Attack and Flee are locked. The player leaves when they choose (`dismissDuelOver`); a new duel starting replaces the panel. Any other ending (the player lost, or someone fled) still shows `BattleResultModal` until the player closes it.

The lobby and build screens fill most of the window: their panels grow to `max-w-3xl` (lobby) and `max-w-5xl` (build, three columns from the `lg` breakpoint) with larger text. The build panel scrolls on short windows.

`ErrorBoundary` keeps a failure in the map from taking down the page. There is no sign-out button during a match.

## The match panel

`MatchHeader` sits to the left of the map on a desktop (from Tailwind's `lg` breakpoint, a column 20.5 rem wide the height of the window) and above it on a narrower screen. It uses container queries (`@container`, `@lg:`) for the parts that depend on its own width. From the top:

- **The player.** Their name centred over a large health bar (green, amber below half, red below a quarter). Under the bar, the hit points as whole numbers rounded down ("18 / 22", `wholeHp`) and the weapon and armor bonuses ("Weapon +2" over "Armor +1").
- **The clock.** `MatchTimer` (the time left to the match's limit, on the server's clock, red for the last two minutes) with how many players are left in the same box ("6 of 10"). It has no label.
- **The items.** A button-like badge for each of the five consumables, always listed and greyed out at 0: the name in the left two thirds and the count in the right third. The badges are display only; items are used from the duel screen. A "?" button opens the rules (`RulesDialog`, closed by its button or Escape). In the desktop column the heals are the left column and haste, chicken and "?" the right; on a narrow screen they are two rows of three.
- **The kill feed.** "HH:MM:SS Ann killed Bob." lines (local time when the message arrived), oldest at the top. It never scrolls: it shows as many of the latest kills as fit (two lines on a phone, the rest of the column on a desktop). The hook keeps the last 30 and none expires. CSS alone keeps whole lines: the list is laid out bottom-up, newest first, and a line that does not fit wraps into a clipped second column.
- **The connection.** Nothing is shown while connected. A problem shows a line ("Reconnecting...", or "This match is open in another tab" with a "Play in this tab" button).

The map fills the rest of the window (`main` is `h-dvh`, and the map is a size container so the grid is as large as fits without overflowing).

## Looking at a screen

`bun run screens` (`apps/client/scripts/screens.tsx`) renders the real components with sample states (every screen: sign-in, build choice and change, the lobby, the end screens, a match on 42 and 81 buildings, low health, travelling, another tab, the find popup, the rules, a duel, a won and a lost duel, a flee, the join error, the update notice and the error screen) and saves a desktop (1280 × 900) and a phone (390 × 844) screenshot of each to `apps/client/.screens/`, which git ignores. `bun run screens --list` lists the samples; `bun run screens match duel` renders only those. It builds the client's CSS first and needs Playwright with Chromium. Rendering is static (React's server renderer), so nothing moves and dialogs show as they first open. Add a sample when a screen gains a state worth looking at.

## Sessions

- Sign-in sends Google's ID token to `/api/auth/google` and stores the returned 2-hour session JWT in `localStorage`, so every tab shares it.
- A request that gets a 401 first tries a silent Google sign-in. It only shows the sign-in screen if that fails. A renewed session for a different Google account is not accepted.
- Because the server remembers the player's match, signing back in leads straight back to it.
- Every tab shares the saved session, so a tab follows what another does (the `storage` event): a renewed session for the same player only swaps the token this tab uses; a sign-out in another tab, or a different account signing in there, signs this tab out too (without touching what the other tab saved).

## `/api/join` and the lobby

- `/api/join` says where the player belongs. `App` guards each call with an epoch, so an answer that arrives after the player has moved on is ignored, and it does not send a second call while one is in flight.
- In the lobby, `useLobbyPoll` asks again one second after each answer (`LOBBY_POLL_MS`). A poll that fails (a network blip, a 429, a 5xx) is tried again at the next interval; only the third failure in a row shows the error screen, since the server has forgotten the player by then. An expired session is shown at once. The server forgets a player who is silent for 3 seconds. Browsers slow timers in hidden tabs, so the hook also polls as soon as the tab becomes visible, and the lobby screen warns about background tabs.

## The match connection: `useGameRoom`

- **Tickets.** The first connection uses the ticket from `/api/join`, once: a manual reconnect does not try it again. Every reconnect asks `/api/join` for a fresh one, since a ticket lasts 20 seconds and is bound to the match.
- **Reconnecting.** Exponential backoff from 1 s up to 15 s, with jitter; the wait starts over only after a connection has stayed open for 10 s, so one that opens and drops at once keeps backing off. When three attempts in a row fail before the socket opens, or when `/api/join` no longer leads to this match, it hands back to `App` (`onShardUnavailable`), which shows wherever `/api/join` now sends the player.
- **Liveness.** It pings every 5 s and reconnects if no `pong` comes back within 5 s. The room closes a socket that has been silent for 15 s.
- **Clock and latency.** It estimates the server's clock offset (`clockOffsetMs`) and the one-way delay (`latencyMs`) from the ping round trip. The duel bar uses them, and ends early and locks the buttons only on a connection slower than the server's grace period covers.
- **State it exposes.** The player's own place, trip and HP (`self`); the trips in progress, which is all a player can know about the others (`trips`); the running `battle`; the last 30 kill announcements (`announcements`, each with the time it arrived); what the player just found (`found`, until `dismissFound`); `eliminated` and `gameOver`.
- **Endings.** When the player is eliminated or the match ends, the server closes the socket (`CLOSE_ELIMINATED`, `CLOSE_MATCH_OVER`) and the hook does not reopen it. Another tab taking over the session closes this one with `CLOSE_SUPERSEDED` (4001), and the match view says so.

## Build version check

The game is a single-page app, so a tab opened before a deploy keeps running its old code, which cannot play against a newer server (the messages and screens change; before this check a player on an old tab could still join a match and see a broken duel). Each deploy therefore gives the client bundle and the Worker the same build id: `scripts/build-id.sh` prints the short commit (with `-dirty-<time>` when the working tree has uncommitted changes), and `scripts/deploy.sh` (run by `deploy:dev`, `deploy:prod` and CI) passes it to the client build (`VITE_BUILD_ID`) and to the Worker (`--var BUILD_ID:…`).

- The server sends its id in an `X-Build-Id` header on every `/api/*` answer and in `SYNC_STATE.buildId` when a socket connects.
- `build.ts` compares it with the bundle's id (`buildWatch`). The API client reports every answer (`apiFetch`, which also carries the lobby polls, so a player waiting in the lobby finds out too) and `useGameRoom` reports each `SYNC_STATE`. A difference shows `UpdateRequired` over everything, which reloads the page at once ("Updating to the new version…"). Reloading is safe in a match: the room keeps the player's place and duel.
- **Once per deploy.** Before reloading, the page notes the server's build in `sessionStorage` (`bhvr:reloadedFor`, `shouldAutoReload`). If the reloaded page is still out of date for the same build (an old bundle from a cache, say), it shows "A new version is available" with a Reload button instead of reloading again, so it cannot loop. Without working storage it shows the button straight away.
- A bundle with no id (`bun run dev`), or a server that sends none (a local Worker), is never out of date.
- The check only tells the player. The server does not refuse an old client, so a deploy never throws players out of a match.

## The map

`BuildingMap` draws the grid from `shared/building-map.ts`: buildings are labelled by row letter and column number (A1, B3, …), and every building shows its label on any size of map. It shows the player's own building and every trip in progress, moving each traveller along its route by the departure and arrival times (corrected by the clock offset). Players standing in buildings are invisible, as on the server. Clicking a building sends `TRAVEL`; there is no other way to choose a destination. The squares of the grid have no borders or gaps between them and each whole square is the button on a phone (narrower than Tailwind's `sm`, 640 px), and from `sm` up only the building itself takes clicks (`pointer-events` on the button and the building); the building is drawn at about 55% of the square (38% from the `lg` breakpoint, where the squares are large), centred in it, and only the building carries an outline (solid for your own, dashed for your destination).

The player's own dot is drawn from their own trip (`self.trip`, sent the moment they leave), not from the room's public announcement, which is batched and can come up to a second later. It stays at the destination until the server says they are inside, and is drawn on top of other travellers, so a travelling player always sees where they are.

## Tests

The client's tests are in `src/__tests__` and run with `bun run test` from the repository root. `bunfig.toml` there preloads a fake DOM (`dom-preload.ts`) before React loads, which the component tests need.

| File                            | Covers                                                                                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `interactions-build.test.tsx`   | The name editor and the stat choice screen: choosing a build, renaming, errors from the parent's callbacks.                                      |
| `interactions-screens.test.tsx` | The lobby, the end screen, the duel result, the error screens, the build notice and the lobby poll.                                              |
| `app.test.tsx`                  | The shell (`App`) against a fake server and fake timers: the screens a player passes through, a failed lobby poll and a sign-out in another tab. |
| `sign-in-screen.test.tsx`       | The sign-in screen: Google's button drawn each time it is shown, and its failures.                                                               |
| `interactions-battle.test.tsx`  | The duel window: its countdown, its buttons and where focus goes.                                                                                |
| `interactions-match.test.tsx`   | The match screen: the map and its travellers (and when their frames stop), the match panel, its rules dialog's focus and the find popup.         |
| `dom-support.tsx`               | Not a test: the shared set-up for the `interactions-*` files (the fake browser, `mount`, `click`, and the like).                                 |
| `screens.test.tsx`              | What each screen renders.                                                                                                                        |
| `match-timer.test.tsx`          | The match timer: its time, the server's clock and the red warning.                                                                               |
| `build.test.tsx`                | The build version check: when a page counts as out of date, what feeds it, the automatic reload and its once-per-build guard.                    |
| `battle-modal.test.tsx`         | The duel screen: the round bar, the buttons, HP, the item buttons, what the log shows (damage only, no totals) and the result panel after a win. |
| `use-game-room.test.tsx`        | The WebSocket hook: messages, reconnecting, tickets, endings, the kill feed and the find popup.                                                  |
| `use-game-room-edge.test.tsx`   | More hook cases: a tab becoming visible again, stale heartbeats. `use-game-room-support.tsx` holds the shared fake socket and timers.            |
| `google-auth.test.ts`           | Loading Google's script and asking for a credential without a sign-in screen.                                                                    |
| `api-errors.test.ts`            | The names of the two errors the hook tells apart.                                                                                                |
| `client.test.ts`                | The API client, its error reading, and the text describing a duel's result.                                                                      |
| `screen-text.test.ts`           | The shared wording.                                                                                                                              |
| `session-token.test.ts`         | Reading and saving the session.                                                                                                                  |
| `security-headers.test.ts`      | The `_headers` file and its Content-Security-Policy.                                                                                             |

`App` is tested against a fake server (`app.test.tsx`), and most of its decisions live in the tested pieces above. The real Google sign-in is checked by hand and by browser smoke runs.

## Adding things

- **A new external script, image or connection** must be added to the Content-Security-Policy in `public/_headers`, or the browser blocks it. Images may come only from this site and `data:` URLs, and there are no `worker-src` or `font-src` rules (the page has none). `security-headers.test.ts` compares the whole policy with the expected list, so a new or wider directive fails it until the test is updated too.
- **A new message type** goes in `shared/protocol.ts`, which both sides import, so the compiler catches a side that does not handle it.
- **A new API route** is typed through the server's `AppType`; call it through `createApiClient` rather than `fetch`.

## Duel buildings and the delay notice

`useGameRoom` keeps `duelBuildings` (from `SYNC_STATE.duelBuildings` and `DUEL_BUILDINGS`) and `travelDelayMs` (from `TRAVEL_DELAYED`; cleared when the player closes the notice or a `SELF_UPDATE` shows no trip). `BuildingMap` draws a building with a running duel red (`border-red-500`) with the `duel-flash` animation from `index.css`, a brightness flash every 5 seconds that reduced-motion settings turn off, and adds ", a duel is on" to its label. `TravelDelayNotice` is a small status notice at the bottom of the screen, not a dialog: the map stays usable. `bun run screens match-duels` shows both.
