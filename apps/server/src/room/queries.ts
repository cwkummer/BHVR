/**
 * The questions the room asks all the time, and its writes, as plain SQL with `?` parameters: building the same
 * statements with the query builder made up a large part of the room's processor time, more than running them.
 * Questions about the roster as a whole (who is travelling, who arrives next, who is away, who is inside a building)
 * are answered from the roster cache (`roster-cache.ts`), filled with one read of the whole roster: the tables have no
 * indexes (see `db/do-schema.ts`), so asking SQLite would read every roster row each time, and rows read are billed.
 * Every write still goes to SQLite, which stays the source of truth. The statements are exported so that a test can
 * compare the rows with what the query builder returns.
 */
import type { BattleRow, RocketRow, RosterRow } from "../db/do-schema";
import type { RosterCache } from "./roster-cache";

type Row = Record<string, SqlStorageValue>;

// The roster's columns, and the active duel each player is in, taken from the battles table (the roster does not store it).
const ROSTER_COLUMNS =
  "player_id, username, attack, defense, stamina, place, eliminated_at, absent_since, has_connected, building_id, arrived_at, travel_to, departed_at, arrives_at, hp_half, is_bot, (SELECT b.id FROM battles b WHERE b.status = 'ACTIVE' AND (b.player1_id = roster.player_id OR b.player2_id = roster.player_id) LIMIT 1) AS battle_id";

/** The room's reads: the roster's rows, and the duels it looks up. */
export const READ_SQL = {
  allRows: `SELECT ${ROSTER_COLUMNS} FROM roster`,
  playerRow: `SELECT ${ROSTER_COLUMNS} FROM roster WHERE player_id = ?`,
  nextRoundEnd: "SELECT MIN(round_ends_at) AS next FROM battles WHERE status = 'ACTIVE' AND paused_at IS NULL",
  dueBattleIds: "SELECT id FROM battles WHERE status = 'ACTIVE' AND paused_at IS NULL AND round_ends_at <= ?",
  pausedBattleIds: "SELECT id FROM battles WHERE status = 'ACTIVE' AND paused_at IS NOT NULL",
  battleById: "SELECT * FROM battles WHERE id = ?",
  duelStartedIn: "SELECT started_at FROM battles WHERE status = 'ACTIVE' AND building_id = ? LIMIT 1",
  duelBuildings: "SELECT DISTINCT building_id FROM battles WHERE status = 'ACTIVE' ORDER BY building_id",
  allRockets: "SELECT * FROM rockets ORDER BY strikes_at, id",
  dueRockets: "SELECT * FROM rockets WHERE strikes_at <= ? ORDER BY strikes_at, id",
  nextRocketStrike: "SELECT MIN(strikes_at) AS next FROM rockets",
  battleForAction:
    "SELECT id, status, round, round_ends_at, player1_id, paused_at, uses_json, action1, action2 FROM battles WHERE id = ?",
} as const;

/** The room's writes, as plain SQL too (see the top of the file). */
export const WRITE_SQL = {
  connect: "UPDATE roster SET absent_since = NULL, has_connected = 1 WHERE player_id = ?",
  startTrip:
    "UPDATE roster SET building_id = ?, arrived_at = ?, hp_half = ?, travel_to = ?, departed_at = ?, arrives_at = ? WHERE player_id = ?",
  completeArrival: "UPDATE roster SET building_id = ?, travel_to = NULL, arrived_at = ? WHERE player_id = ?",
  markAbsent: "UPDATE roster SET absent_since = ? WHERE player_id = ? AND absent_since IS NULL AND place IS NULL",
  leaveDuel: "UPDATE roster SET hp_half = ? WHERE player_id = ?",
  eliminate:
    "UPDATE roster SET place = ?, eliminated_at = ?, travel_to = NULL, hp_half = ?, building_id = ? WHERE player_id = ?",
  insertBattle:
    "INSERT INTO battles (id, building_id, player1_id, player2_id, fighters_json, rounds_json, round, round_started_at, round_ends_at, hp1_half, hp2_half, action1, action2, status, uses_json, arriver_id, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  setAction1: "UPDATE battles SET action1 = ? WHERE id = ?",
  setAction2: "UPDATE battles SET action2 = ? WHERE id = ?",
  nextRound:
    "UPDATE battles SET rounds_json = ?, round = ?, round_started_at = ?, round_ends_at = ?, hp1_half = ?, hp2_half = ?, action1 = NULL, action2 = NULL, uses_json = '[]' WHERE id = ?",
  setUses: "UPDATE battles SET hp1_half = ?, hp2_half = ?, uses_json = ? WHERE id = ?",
  deleteBattle: "DELETE FROM battles WHERE id = ?",
  insertRocket:
    "INSERT INTO rockets (id, shooter_id, shooter_name, from_building, to_building, fired_at, strikes_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  deleteRocket: "DELETE FROM rockets WHERE id = ?",
  setPaused: "UPDATE battles SET paused_at = ?, round_started_at = ?, round_ends_at = ? WHERE id = ?",
} as const;

/** A roster row as the query builder returns it (camel-case names, a boolean for `has_connected`). */
const toRoster = (r: Row): RosterRow => ({
  playerId: r.player_id as string,
  username: r.username as string,
  attack: r.attack as number,
  defense: r.defense as number,
  stamina: r.stamina as number,
  place: r.place as number | null,
  eliminatedAt: r.eliminated_at as number | null,
  absentSince: r.absent_since as number | null,
  hasConnected: r.has_connected === 1,
  buildingId: r.building_id as number,
  arrivedAt: r.arrived_at as number,
  travelTo: r.travel_to as number | null,
  departedAt: r.departed_at as number,
  arrivesAt: r.arrives_at as number,
  hpHalf: r.hp_half as number,
  isBot: r.is_bot === 1,
  battleId: r.battle_id as string | null,
});

const rows = (sql: SqlStorage, query: string, ...params: SqlStorageValue[]): RosterRow[] =>
  sql
    .exec(query, ...params)
    .toArray()
    .map(toRoster);

const single = (sql: SqlStorage, query: string, ...params: SqlStorageValue[]): number | null =>
  (sql.exec(query, ...params).toArray()[0]?.next as number | null | undefined) ?? null;

/** Every roster row, read once and then kept in the cache (see `roster-cache.ts`). */
const allRows = (sql: SqlStorage, cache: RosterCache): RosterRow[] => {
  const cached = cache.all();
  if (cached) return cached;
  const read = rows(sql, READ_SQL.allRows);
  cache.fill(read);
  return read;
};

/** Players who are alive and on a trip. */
export const travellers = (sql: SqlStorage, cache: RosterCache) =>
  allRows(sql, cache).filter((r) => r.place === null && r.travelTo !== null);

/** Compares player ids as SQLite does (by code unit), so ties sort as they did when SQL ordered them. */
const byId = (a: RosterRow, b: RosterRow) => (a.playerId < b.playerId ? -1 : a.playerId > b.playerId ? 1 : 0);

/**
 * Trips that have reached their destination by `now`, in the order they arrived. Players who arrive together are ordered
 * as `pairWaitingPlayers` orders them: the one who set off first, then by player id.
 */
export const dueArrivals = (sql: SqlStorage, cache: RosterCache, now: number) =>
  travellers(sql, cache)
    .filter((r) => r.arrivesAt <= now)
    .sort((a, b) => a.arrivesAt - b.arrivesAt || a.departedAt - b.departedAt || byId(a, b));

/** When the next trip ends (null when nobody is travelling). */
export const nextArrival = (sql: SqlStorage, cache: RosterCache): number | null => {
  let next: number | null = null;
  for (const r of travellers(sql, cache)) if (next === null || r.arrivesAt < next) next = r.arrivesAt;
  return next;
};

/** How many players the roster has, and how many of them are still alive. */
export const rosterSize = (sql: SqlStorage, cache: RosterCache) => {
  const all = allRows(sql, cache);
  return { alive: all.filter((r) => r.place === null).length, total: all.length };
};

/** Alive players who are away from the match: the only ones who can forfeit. */
export const absentPlayers = (sql: SqlStorage, cache: RosterCache) =>
  allRows(sql, cache).filter((r) => r.place === null && r.absentSince !== null);

/** Alive players inside the given buildings (not on a trip), in a duel or not: the ones who may be paired there. */
export const insideBuildings = (sql: SqlStorage, cache: RosterCache, buildingIds: number[]) =>
  allRows(sql, cache).filter((r) => r.place === null && r.travelTo === null && buildingIds.includes(r.buildingId));

/** Every alive player inside a building. */
export const insideAnyBuilding = (sql: SqlStorage, cache: RosterCache) =>
  allRows(sql, cache).filter((r) => r.place === null && r.travelTo === null);

/** One player, from the cache when the room has read them before (see `roster-cache.ts`). */
export const playerRow = (sql: SqlStorage, cache: RosterCache, playerId: string): RosterRow | undefined => {
  const cached = cache.get(playerId);
  if (cached) return cached;
  const row = rows(sql, READ_SQL.playerRow, playerId)[0];
  if (row) cache.set(row);
  return row;
};

/** When the current round of the next duel to end is due (null when no duel is being played). */
export const nextRoundEnd = (sql: SqlStorage) => single(sql, READ_SQL.nextRoundEnd);

/** The duels whose round deadline has passed by `dueBy`. */
export const dueBattleIds = (sql: SqlStorage, dueBy: number): string[] =>
  sql
    .exec(READ_SQL.dueBattleIds, dueBy)
    .toArray()
    .map((r) => r.id as string);

const run = (sql: SqlStorage, query: string, ...params: SqlStorageValue[]) => void sql.exec(query, ...params);

/** A player connects: they are no longer away, and have now connected at least once. */
export const connect = (sql: SqlStorage, cache: RosterCache, playerId: string) => {
  run(sql, WRITE_SQL.connect, playerId);
  cache.patch(playerId, { absentSince: null, hasConnected: true });
};

/**
 * Starts a player's trip. The row also gets the building the player is leaving (and when they arrived there) and their
 * hit points, so a row whose arrival was never written (see `completeArrivalInMemory`) is right from here on, and a
 * fighter who flees a duel is written once instead of by `leaveDuel` and again here.
 */
export const startTrip = (
  sql: SqlStorage,
  cache: RosterCache,
  from: Pick<RosterRow, "playerId" | "buildingId" | "arrivedAt" | "hpHalf">,
  to: number,
  departedAt: number,
  arrivesAt: number,
  hpHalf: number = from.hpHalf,
) => {
  run(sql, WRITE_SQL.startTrip, from.buildingId, from.arrivedAt, hpHalf, to, departedAt, arrivesAt, from.playerId);
  cache.patch(from.playerId, { travelTo: to, departedAt, arrivesAt, hpHalf });
};

/** Puts a player into the building their trip ended at. */
export const completeArrival = (
  sql: SqlStorage,
  cache: RosterCache,
  playerId: string,
  buildingId: number,
  arrivedAt: number,
) => {
  run(sql, WRITE_SQL.completeArrival, buildingId, arrivedAt, playerId);
  cache.patch(playerId, { buildingId, travelTo: null, arrivedAt });
};

/**
 * Puts a player into the building their trip ended at, in the room's copy only. The row keeps saying they are still on
 * the trip until their next write (a trip, an elimination) records the building; `completeArrivals` does this only
 * for an empty building, and handles the arrival again if the room restarts first.
 */
export const completeArrivalInMemory = (cache: RosterCache, playerId: string, buildingId: number, arrivedAt: number) =>
  cache.patch(playerId, { buildingId, travelTo: null, arrivedAt });

/** Starts a player's absence clock (keeps the earlier time when it is running; never for a player who is out). */
export const markAbsent = (sql: SqlStorage, cache: RosterCache, playerId: string, now: number) => {
  run(sql, WRITE_SQL.markAbsent, now, playerId);
  const row = cache.get(playerId);
  if (row && row.absentSince === null && row.place === null) cache.patch(playerId, { absentSince: now });
};

/**
 * Marks a player as being in a duel, in the cache only: the duel's row (`insertBattle`) is what stores it, and a
 * roster row read later takes its duel from there.
 */
export const setBattle = (cache: RosterCache, playerId: string, battleId: string) => {
  cache.patch(playerId, { battleId });
};

/** Takes a player out of their duel and keeps the hit points they have left (delete the duel's row too). */
export const leaveDuel = (sql: SqlStorage, cache: RosterCache, playerId: string, hpHalf: number) => {
  run(sql, WRITE_SQL.leaveDuel, hpHalf, playerId);
  cache.patch(playerId, { battleId: null, hpHalf });
};

/**
 * Puts a player out of the match in the given place, keeping the hit points they end with (one write, so a defeated
 * fighter need not also be sent through `leaveDuel`).
 */
export const eliminate = (
  sql: SqlStorage,
  cache: RosterCache,
  playerId: string,
  place: number,
  at: number,
  hpHalf: number,
  buildingId: number,
) => {
  run(sql, WRITE_SQL.eliminate, place, at, hpHalf, buildingId, playerId);
  cache.patch(playerId, { place, eliminatedAt: at, battleId: null, travelTo: null, hpHalf, buildingId });
};

/** Stores a new duel. */
export const insertBattle = (sql: SqlStorage, b: BattleRow) =>
  run(
    sql,
    WRITE_SQL.insertBattle,
    b.id,
    b.buildingId,
    b.player1Id,
    b.player2Id,
    b.fightersJson,
    b.roundsJson,
    b.round,
    b.roundStartedAt,
    b.roundEndsAt,
    b.hp1Half,
    b.hp2Half,
    b.action1,
    b.action2,
    b.status,
    b.usesJson,
    b.arriverId,
    b.startedAt,
  );

/** Records what one fighter chose for the current round. */
export const setAction = (sql: SqlStorage, battleId: string, isFirstFighter: boolean, action: string) =>
  run(sql, isFirstFighter ? WRITE_SQL.setAction1 : WRITE_SQL.setAction2, action, battleId);

/**
 * Records a fighter's choice, unless it changes nothing: a round with no choice is played as Attack, so Attack over an
 * empty choice (or the same choice again) is not written. `current` is what is stored for that fighter now. Rows written
 * are billed, and nearly every choice is the default Attack.
 */
export const recordAction = (
  sql: SqlStorage,
  battleId: string,
  isFirstFighter: boolean,
  action: string,
  current: string | null,
) => {
  if ((current ?? "ATTACK") === action) return;
  setAction(sql, battleId, isFirstFighter, action);
};

/** Records a consumable used in the current round: both fighters' hit points (a heal changed one) and the round's uses so far. */
export const setUses = (sql: SqlStorage, battleId: string, hp1Half: number, hp2Half: number, usesJson: string) =>
  run(sql, WRITE_SQL.setUses, hp1Half, hp2Half, usesJson, battleId);

/** Moves a duel on to its next round. */
export const nextRound = (
  sql: SqlStorage,
  battleId: string,
  next: { roundsJson: string; round: number; startedAt: number; endsAt: number; hp1Half: number; hp2Half: number },
) =>
  run(
    sql,
    WRITE_SQL.nextRound,
    next.roundsJson,
    next.round,
    next.startedAt,
    next.endsAt,
    next.hp1Half,
    next.hp2Half,
    battleId,
  );

export const deleteBattle = (sql: SqlStorage, battleId: string) => run(sql, WRITE_SQL.deleteBattle, battleId);

const toBattle = (r: Row): BattleRow => ({
  id: r.id as string,
  buildingId: r.building_id as number,
  player1Id: r.player1_id as string,
  player2Id: r.player2_id as string,
  fightersJson: r.fighters_json as string,
  roundsJson: r.rounds_json as string,
  round: r.round as number,
  roundStartedAt: r.round_started_at as number,
  roundEndsAt: r.round_ends_at as number,
  hp1Half: r.hp1_half as number,
  hp2Half: r.hp2_half as number,
  action1: r.action1 as string | null,
  action2: r.action2 as string | null,
  status: r.status as BattleRow["status"],
  usesJson: r.uses_json as string,
  arriverId: r.arriver_id as string | null,
  startedAt: r.started_at as number,
  pausedAt: r.paused_at as number | null,
});

/** When the duel running in a building started (epoch ms), or undefined when none is running there. */
export const duelStartedIn = (sql: SqlStorage, buildingId: number): number | undefined => {
  const row = sql.exec(READ_SQL.duelStartedIn, buildingId).toArray()[0];
  return row ? (row.started_at as number) : undefined;
};

/** The buildings where a duel is running, in order. */
export const duelBuildingIds = (sql: SqlStorage): number[] =>
  sql
    .exec(READ_SQL.duelBuildings)
    .toArray()
    .map((r) => r.building_id as number);

const toRocket = (r: Row): RocketRow => ({
  id: r.id as string,
  shooterId: r.shooter_id as string,
  shooterName: r.shooter_name as string,
  fromBuilding: r.from_building as number,
  toBuilding: r.to_building as number,
  firedAt: r.fired_at as number,
  strikesAt: r.strikes_at as number,
});

/** The rockets in flight, soonest strike first. */
export const rocketsInFlight = (sql: SqlStorage): RocketRow[] => sql.exec(READ_SQL.allRockets).toArray().map(toRocket);

/** The rockets whose strike time has come by `now`, in the order they strike. */
export const dueRockets = (sql: SqlStorage, now: number): RocketRow[] =>
  sql.exec(READ_SQL.dueRockets, now).toArray().map(toRocket);

/** When the next rocket strikes (null when none is in flight). */
export const nextRocketStrike = (sql: SqlStorage): number | null => single(sql, READ_SQL.nextRocketStrike);

/** Stores a rocket that has just been fired. */
export const insertRocket = (sql: SqlStorage, r: RocketRow): void => {
  run(
    sql,
    WRITE_SQL.insertRocket,
    r.id,
    r.shooterId,
    r.shooterName,
    r.fromBuilding,
    r.toBuilding,
    r.firedAt,
    r.strikesAt,
  );
};

/** Removes a rocket (it has struck). */
export const deleteRocket = (sql: SqlStorage, id: string): void => {
  run(sql, WRITE_SQL.deleteRocket, id);
};

/** A duel by id. */
export const battleById = (sql: SqlStorage, battleId: string): BattleRow | undefined => {
  const row = sql.exec(READ_SQL.battleById, battleId).toArray()[0];
  return row ? toBattle(row) : undefined;
};

/** Only what a choice for the current round needs of a duel. */
export const battleForAction = (sql: SqlStorage, battleId: string) => {
  const r = sql.exec(READ_SQL.battleForAction, battleId).toArray()[0];
  return r
    ? {
        id: r.id as string,
        status: r.status as BattleRow["status"],
        round: r.round as number,
        roundEndsAt: r.round_ends_at as number,
        player1Id: r.player1_id as string,
        pausedAt: r.paused_at as number | null,
        usesJson: r.uses_json as string,
        action1: r.action1 as string | null,
        action2: r.action2 as string | null,
      }
    : undefined;
};

/** The duels that are paused. */
export const pausedBattleIds = (sql: SqlStorage): string[] =>
  sql
    .exec(READ_SQL.pausedBattleIds)
    .toArray()
    .map((r) => r.id as string);

/** Pauses a duel (`pausedAt` set) or resumes it (null, with the round's times moved later by the pause). */
export const setPaused = (
  sql: SqlStorage,
  battleId: string,
  pausedAt: number | null,
  roundStartedAt: number,
  roundEndsAt: number,
) => run(sql, WRITE_SQL.setPaused, pausedAt, roundStartedAt, roundEndsAt, battleId);

/** Every alive player: on a trip, inside a building or in a duel. The room's bots look at them to choose where to go. */
export const aliveRows = (sql: SqlStorage, cache: RosterCache) => allRows(sql, cache).filter((r) => r.place === null);
