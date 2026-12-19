# Admins and bots in the queue

A user can be marked as an admin. An admin who is waiting in the queue sees a **Fill with bots** button that adds bots until the queue holds a full match (10 or 20 players, the lobby's `maxPlayers`). It is for trying the game, and the rooms, with fewer people than a real match needs.

## Marking a user as an admin

Admin status is the `users.is_admin` column in D1 (default `0`). There is no screen or API for it, so nobody can make themselves an admin. A person with D1 access sets it by hand, once. Nothing in the repository names any admin, so no email address is committed.

Apply the migrations first (`bun run db:migrate:local`, `db:migrate:dev`, `db:migrate:prod`; remote ones change a shared system, so agree first). Then run one of these, with the person's sign-in email:

```sh
cd apps/server
# local (the database `bun run dev` uses)
bunx wrangler d1 execute rpg-global-db-dev --local  --command "UPDATE users SET is_admin = 1 WHERE email = '<email>'"
# dev
bunx wrangler d1 execute rpg-global-db-dev --remote --command "UPDATE users SET is_admin = 1 WHERE email = '<email>'"
# prod
bunx wrangler d1 execute rpg-global-db-prod --env prod --remote --command "UPDATE users SET is_admin = 1 WHERE email = '<email>'"
```

The user must have signed in at least once (the row is created at first sign-in). Check with `SELECT email, is_admin FROM users WHERE is_admin = 1`. Set `is_admin = 0` to remove the right. The change counts from the admin's next `/api/join` poll.

## How it works

- `/api/join` reads `users.is_admin` and passes it to the `Lobby`. The Lobby answers an admin's own polls with `canAddBots: true` (`shared/protocol.ts`), and no one else's.
- `POST /api/lobby/bots` (admin only: 403 otherwise, 409 if the caller is not queued) calls `Lobby.addBots`, which queues bots up to `maxPlayers` and then lets the normal start rules run. A full queue then waits out the normal countdown (10 seconds in the game) before the match starts.
- Bots have ids `bot-<hex>` and names `Bot-<hex>`, and random stats from the allowed spreads. They are never written to D1: no `users` row, no `match_id`.
- When a match is made, humans take priority over bots if the queue is over full, and bots are dropped when no human is left in the queue. Bots never poll, so the lobby's 3-second stale rule does not apply to them: they stay queued until the match starts or the last human leaves.
- In the match, bots are roster entries marked `is_bot` (DO SQLite). They have no socket and are never "absent", so they never forfeit. The `GameRoom` plays them itself (driven from `game-room.ts`): they wait in a building, travel, hunt after 3 and 6 minutes, and hold for a player heading their way, all with the same code as the test bots (`docs/bots.md`), and in a duel choose Attack or Flee (they flee when hurt, from round 3) and use items each round. Their choices (how long to stay, where to go, Attack or Flee, which item) come from `shared/bot-moves.ts`, shared with the test bots (`docs/bots.md`).

## Limits

- A bot knows only announced trips, as a player's browser does.
- A match goes on if every human is eliminated; hunting ends it within about 6 minutes (3 at the fast pace: scaled by `MATCH_TRAVEL_STEP_MS / 5000`).
- Bots appear in the results with their `Bot-xxxx` names.
