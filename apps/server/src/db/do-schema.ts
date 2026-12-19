/**
 * Drizzle SQLite schema for each `GameRoom` Durable Object instance.
 * Holds the match's runtime state so a room can survive hibernation or restarts:
 *  - `match_state` and `roster`: the one match this room hosts and its fixed list of players, each with where they are
 *    (a building, or a trip between two), their hit points and their duel.
 *  - `battles`: active duels, played round by round: each row holds the fighters, the rounds resolved so far, the
 *    current round's deadline and what each player has chosen for it.
 *  - `items`: the match's loot, one row per item, lying in a building or carried by a player.
 *  - `rockets`: the rockets in flight, until they strike.
 */
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { BATTLE_STATUSES } from "shared/protocol";
import { MATCH_STATUSES } from "./d1-schema";

/**
 * The single match this room hosts (one row, written by `initMatch`). The room is the match: it is created
 * for a fixed roster and wiped when the match is over and its result is safe in D1.
 */
export const matchState = sqliteTable("match_state", {
  id: text("id").primaryKey(),
  region: text("region").notNull(),
  startedAt: integer("started_at").notNull(),
  // Time limit (epoch ms): if the match is still running then, it ends with the survivors sharing first place.
  endsAt: integer("ends_at").notNull(),
  status: text("status", { enum: MATCH_STATUSES }).notNull().default("ACTIVE"),
  // `MatchResults` as JSON once the match has finished.
  resultsJson: text("results_json"),
});

/**
 * The fixed roster. `place` is null while the player is alive; a duel loser is given the number of players
 * who were alive when they lost, and the last one standing is given 1.
 */
// The room's tables have no indexes beyond their primary keys: every index entry a write changes is a billed row
// written, and these tables hold a few dozen rows at most, so reading them whole is cheaper (see docs/decisions.md).
// They are also WITHOUT ROWID tables (added by hand to room migration 0000: Drizzle cannot express it), so a row is
// stored in its primary key and an insert writes one row, not two. A generated migration that rebuilds one of these
// tables would lose that: write it by hand, or add WITHOUT ROWID to it.
export const roster = sqliteTable("roster", {
  playerId: text("player_id").primaryKey(),
  username: text("username").notNull(),
  // The stats this player chose for this game. Their gear is not stored: it is the sum of the weapons and armor they
  // carry (`gearOf` in `room/items.ts`), so picking something up writes only the item.
  attack: integer("attack").notNull().default(0),
  defense: integer("defense").notNull().default(0),
  stamina: integer("stamina").notNull().default(0),
  place: integer("place"),
  eliminatedAt: integer("eliminated_at"),
  // When the player went away (epoch ms): from the start of the match until they first connect, and from the moment
  // their last connection ends; null while they are connected. A player away too long forfeits (see `room/forfeit.ts`).
  absentSince: integer("absent_since"),
  // Whether the player has ever connected to this match (a no-show forfeits sooner than a player who dropped).
  hasConnected: integer("has_connected", { mode: "boolean" }).notNull().default(false),
  // Where the player is: the building they are in (or the one their current trip left from), and when they entered it
  // (epoch ms; the start of the match for a starting building), which orders the players waiting there.
  buildingId: integer("building_id").notNull().default(0),
  arrivedAt: integer("arrived_at").notNull().default(0),
  // The current trip: its destination (null while the player is inside a building). The departure and arrival times
  // stay as the last trip's, which breaks ties between players who arrive together.
  travelTo: integer("travel_to"),
  departedAt: integer("departed_at").notNull().default(0),
  arrivesAt: integer("arrives_at").notNull().default(0),
  // Hit points in half-points: they start at the maximum and carry from duel to duel (they never regenerate).
  hpHalf: integer("hp_half").notNull().default(0),
  // Whether the room plays this player itself (a bot an admin added to the queue): it has no connection, never counts as
  // away and never forfeits.
  isBot: integer("is_bot", { mode: "boolean" }).notNull().default(false),
});

export const battles = sqliteTable("battles", {
  id: text("id").primaryKey(),
  buildingId: integer("building_id").notNull(),
  player1Id: text("player1_id").notNull(),
  player2Id: text("player2_id").notNull(),
  // The duel's two fighters (`DuelFighter[]` in shared/protocol.ts) and the rounds resolved so far (`DuelRound[]`).
  fightersJson: text("fighters_json").notNull(),
  roundsJson: text("rounds_json").notNull().default("[]"),
  // When the duel started (epoch ms). A player who arrived in the building before this and is still there is not "avoiding" it.
  startedAt: integer("started_at").notNull().default(0),
  // The round being played (1-based), when it started and when the alarm resolves it (epoch ms).
  round: integer("round").notNull().default(1),
  roundStartedAt: integer("round_started_at").notNull(),
  roundEndsAt: integer("round_ends_at").notNull(),
  // Each fighter's hit points in half-points.
  hp1Half: integer("hp1_half").notNull(),
  hp2Half: integer("hp2_half").notNull(),
  // What each fighter has chosen for the current round ("ATTACK" or "FLEE"); null means not chosen, which attacks.
  action1: text("action1"),
  action2: text("action2"),
  status: text("status", { enum: BATTLE_STATUSES }).notNull().default("ACTIVE"),
  // The consumables used so far in the current round (`DuelItemUse[]`), cleared when the next round starts.
  usesJson: text("uses_json").notNull().default("[]"),
  // The fighter whose arrival started this duel, or null when it started another way (a duel ended and the waiting
  // players paired up). They pick up the building's loot only if they win: a duel comes before the loot.
  arriverId: text("arriver_id"),
  // When a player paused the duel (epoch ms), or null while it runs. Dev only (`DUEL_PAUSE_ENABLED`). A paused duel has no
  // round deadline: the alarm leaves it alone until it is resumed, which moves the round's times later by the pause.
  pausedAt: integer("paused_at"),
});

/**
 * The match's loot. An item is in a building (`buildingId`) or carried by a player (`ownerId`), never both. A weapon's or
 * armor's `value` is its bonus; the item stays on the table once picked up, because a winner can take it from a loser.
 * A used consumable is deleted. No indexes and WITHOUT ROWID, like the other tables here (see the note above `roster`):
 * the migration is hand-written, and the room keeps the table in memory (`room/item-store.ts`).
 */
export const items = sqliteTable("items", {
  id: integer("id").primaryKey(),
  kind: text("kind").notNull(),
  value: integer("value").notNull().default(0),
  ownerId: text("owner_id"),
  buildingId: integer("building_id"),
  /** When it was last put down in a building (epoch ms); 0 for loot laid out at the start. */
  droppedAt: integer("dropped_at").notNull().default(0),
});

/** A rocket in flight: fired from a building at another, striking at `strikesAt` (epoch ms). Deleted when it strikes. WITHOUT ROWID like the others (hand-edited migration). */
export const rockets = sqliteTable("rockets", {
  id: text("id").primaryKey(),
  shooterId: text("shooter_id").notNull(),
  shooterName: text("shooter_name").notNull(),
  fromBuilding: integer("from_building").notNull(),
  toBuilding: integer("to_building").notNull(),
  firedAt: integer("fired_at").notNull(),
  strikesAt: integer("strikes_at").notNull(),
});

export type MatchStateRow = typeof matchState.$inferSelect;
/**
 * A roster row as the room uses it: the stored columns, and the duel the player is in, if any. The duel is not stored
 * on the roster (that would be one more row written for each fighter at the start of every duel): the battles table
 * already names both fighters, and `room/queries.ts` reads it from there.
 */
export type RosterRow = typeof roster.$inferSelect & { battleId: string | null };
export type BattleRow = typeof battles.$inferSelect;
export type RocketRow = typeof rockets.$inferSelect;
