/**
 * Helpers shared by the GameRoom Durable Object tests (`game-room*.do.test.ts`): a room for a three-player match,
 * a look inside it, D1 made to fail, and recording what a room runs and sends.
 */
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { buildingMapFor } from "shared/building-map";
import { d1Run, storageGetAlarm, storageList } from "../src/cf-async";
import type { RosterRow } from "../src/db/do-schema";
import type { RandomSource } from "../src/duel/random";
import type { GameRoom, MatchSpec } from "../src/game-room";

export const NO_SHOW_MS = 3_600_000;

/**
 * The map every test room is built on: `MATCH_MAX_PLAYERS` players and `MATCH_BUILDINGS_PER_PLAYER` buildings each, both
 * set in `vitest.config.mts` (the only place the numbers live; 4 × 3 players gives a 4-column, 3-row map of 12). The game
 * is free to change its own default; the tests keep this small map. Name a building by where it is, `at(col, row)`, never
 * by number, so a test says what its geometry is and a different test map moves the buildings with it.
 */
export const TEST_PLAYERS = Number(env.MATCH_MAX_PLAYERS);
export const TEST_BUILDINGS_PER_PLAYER = Number(env.MATCH_BUILDINGS_PER_PLAYER);
/** The map of a room with `players` players (the test map for the usual three). */
export const mapFor = (players: number) => buildingMapFor(players, TEST_BUILDINGS_PER_PLAYER);
export const TEST_MAP = mapFor(TEST_PLAYERS);

/** The building at column `col`, row `row` of the test map (both from 0). Throws for a cell off the map, so a test never aims at nothing. */
export function at(col: number, row: number, map = TEST_MAP): number {
  const id = row * map.cols + col;
  if (col < 0 || row < 0 || col >= map.cols || id >= map.count)
    throw new Error(`no building at column ${col}, row ${row}`);
  return id;
}

/** The last three buildings, side by side in the bottom row: where `parkedMatch` puts the three players. */
export const PARKED = [TEST_MAP.count - 3, TEST_MAP.count - 2, TEST_MAP.count - 1] as const;
export const FINALIZE_RETRY_MS = 5_000;
let roomNumber = 0;

export const player = (id: string): MatchSpec["players"][number] => ({
  id,
  username: `Name-${id}`,
  attack: 5,
  defense: 4,
  stamina: 3,
});

/** A room for a match of three players, with its match recorded in D1 as the lobby would have. */
export async function newMatch(maxMinutes: number) {
  const matchId = `na-${String(++roomNumber).padStart(12, "0")}`;
  const spec: MatchSpec = { matchId, region: "na", players: [player("a"), player("b"), player("c")], maxMinutes };
  await d1Run(env.DB, {
    sql: "INSERT INTO matches (id, region, status, created_at) VALUES (?, 'na', 'ACTIVE', ?)",
    params: [matchId, Date.now()],
  });
  const stub = env.GAME_ROOM.get(env.GAME_ROOM.idFromName(matchId));
  await stub.initMatch(spec);
  return { matchId, spec, stub };
}

/**
 * What the room holds: the match, the roster, the tables that exist, and when its alarm is set. A room that
 * has wiped itself has no tables left, so its match is undefined and its roster empty.
 */
export const inspect = (stub: DurableObjectStub<GameRoom>) =>
  runInDurableObject(stub, async (_room, state) => {
    // A room keeps its data in SQL tables (the key-value list shows none of it), so a wipe means no tables are left.
    const tables = (
      state.storage.sql
        .exec(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
        )
        .toArray() as { name: string }[]
    ).map((t) => t.name);
    const wiped = tables.length === 0;
    return {
      match: wiped
        ? undefined
        : (state.storage.sql.exec("SELECT status, started_at, ends_at, results_json FROM match_state").toArray()[0] as
            | { status: string; started_at: number; ends_at: number; results_json: string | null }
            | undefined),
      roster: wiped
        ? []
        : (state.storage.sql.exec("SELECT player_id AS id, place FROM roster ORDER BY player_id").toArray() as {
            id: string;
            place: number | null;
          }[]),
      tables,
      storedKeys: [...(await storageList(state.storage)).keys()],
      alarm: await storageGetAlarm(state.storage),
    };
  });

export const recordedMatch = async (matchId: string) =>
  (await d1Run(env.DB, { sql: "SELECT status, results_json FROM matches WHERE id = ?", params: [matchId] }))
    .results[0] as { status: string; results_json: string | null };

/** Makes D1 fail (or work again) for the room, as if the database were down. The test's own D1 is not affected. */
export const breakD1 = (stub: DurableObjectStub<GameRoom>, broken: boolean) =>
  runInDurableObject(stub, (room) => {
    const holder = room as unknown as { env: { __real?: object; DB?: object } };
    if (broken) {
      holder.env = {
        ...holder.env,
        __real: holder.env,
        DB: {
          prepare() {
            throw new Error("D1 unavailable");
          },
        },
      };
    } else {
      holder.env = holder.env.__real as { __real?: object; DB?: object };
    }
  });

export type Internals = {
  rosterRow(id: string): object | undefined;
  requestTravel(entry: object, to: unknown, now: number, stealth?: boolean): Promise<void>;
  startDueDuels(now: number): void;
  checkAllBuildings: boolean;
  dirtyBuildings: Set<number>;
};

/** Makes the room trust only the buildings it has been told about, as it does after its first look. */
export const onlyWhereChanged = (stub: DurableObjectStub<GameRoom>) =>
  runInDurableObject(stub, (room) => {
    const internals = room as unknown as Internals;
    internals.checkAllBuildings = false;
    internals.dirtyBuildings.clear();
  });

/**
 * Asks the room to look for duels in every building, as it does once after it starts. The tests move players with SQL,
 * which the room cannot see, so it has no reason to look anywhere in particular.
 */
export const startDuels = (room: unknown) => {
  const internals = room as Internals;
  internals.checkAllBuildings = true;
  internals.startDueDuels(Date.now());
};

export type Placed = {
  id: string;
  building: number;
  travelTo: number | null;
  arrivesAt: number;
  arrivedAt: number;
  battleId: string | null;
  hp: number;
};

/**
 * Where every player is, and how many duels exist. The room does not write an arrival into a building that holds no
 * items (see `completeArrivalInMemory`), so where a player is comes from the room's copy of the row when it has one,
 * and from the stored row otherwise (after a restart the room has handled the arrival again).
 */
export const whereabouts = (stub: DurableObjectStub<GameRoom>) =>
  runInDurableObject(stub, (room, state) => ({
    players: (
      state.storage.sql
        .exec(
          // A player's duel is not stored on the roster: it is the active duel in the battles table that names them.
          "SELECT player_id AS id, building_id AS building, travel_to AS travelTo, arrives_at AS arrivesAt, arrived_at AS arrivedAt, (SELECT b.id FROM battles b WHERE b.status = 'ACTIVE' AND (b.player1_id = roster.player_id OR b.player2_id = roster.player_id)) AS battleId, hp_half AS hp FROM roster ORDER BY player_id",
        )
        .toArray() as Placed[]
    ).map((p) => {
      const cached = (room as unknown as { rosterCache: { get(id: string): RosterRow | undefined } }).rosterCache.get(
        p.id,
      );
      return cached
        ? { ...p, building: cached.buildingId, travelTo: cached.travelTo, arrivedAt: cached.arrivedAt }
        : { ...p };
    }),
    battles: state.storage.sql.exec("SELECT COUNT(*) AS n FROM battles").toArray()[0].n as number,
  }));

/** The room keeps the roster rows it has read: a test that changes them with SQL makes it read them again. */
export const forgetRosterRows = (room: unknown) => (room as { rosterCache: { clear(): void } }).rosterCache.clear();

/** Puts a player in a building, as if they had been there since `arrivedAt`. */
export const putIn = (stub: DurableObjectStub<GameRoom>, id: string, building: number, arrivedAt = Date.now()) =>
  runInDurableObject(stub, (room, state) => {
    forgetRosterRows(room); // the room cannot see a change made with SQL
    state.storage.sql.exec(
      "UPDATE roster SET building_id = ?, arrived_at = ?, travel_to = NULL WHERE player_id = ?",
      building,
      arrivedAt,
      id,
    );
  });

/** Asks the room to start a trip for `id`, as the player's message would. */
export const travel = (stub: DurableObjectStub<GameRoom>, id: string, to: unknown, stealth = false) =>
  runInDurableObject(stub, async (room) => {
    const internals = room as unknown as Internals;
    await internals.requestTravel(internals.rosterRow(id)!, to, Date.now(), stealth);
  });

/**
 * Replaces the room's random source (duel dice, initiative, flee destinations), so a test does not depend on chance.
 * A real room always uses `cryptoRandom`.
 */
export const useRng = (stub: DurableObjectStub<GameRoom>, rng: RandomSource) =>
  runInDurableObject(stub, (room) => {
    (room as unknown as { rng: RandomSource }).rng = rng;
  });

/**
 * A match whose three players are parked in the last three buildings (`PARKED`), so a test that moves some of them does not
 * depend on the random buildings they start in (one of them could otherwise land in the building being tested).
 */
export async function parkedMatch(maxMinutes: number) {
  const match = await newMatch(maxMinutes);
  for (const [id, building] of [
    ["a", PARKED[0]],
    ["b", PARKED[1]],
    ["c", PARKED[2]],
  ] as const)
    await putIn(match.stub, id, building);
  return match;
}

export type Spied = {
  sql: { exec: (query: string, ...params: unknown[]) => unknown };
  hub: { sendToPlayers: (ids: string[], message: { type: string; self?: unknown }) => void };
  absentPlayers(): unknown[];
  mayHaveAbsent: boolean;
  syncNextAlarm(): Promise<void>;
  markAbsent(id: string, now: number): void;
  selfState(entry: unknown): unknown;
  rosterRow(id: string): unknown;
};

/**
 * Records the statements the room runs and the messages it sends to players until `stop` is called. The recording
 * lives in the room, so the alarm can run (from outside the room) while it is on.
 */
export async function startRecording(stub: DurableObjectStub<GameRoom>) {
  await runInDurableObject(stub, (instance) => {
    const room = instance as unknown as Spied & { recorded?: Recorded };
    const recorded: Recorded = { statements: [], messages: [], restore: () => undefined };
    const { exec } = room.sql;
    const { sendToPlayers } = room.hub;
    room.sql.exec = (query, ...params) => {
      recorded.statements.push(query);
      return exec.call(room.sql, query, ...params);
    };
    room.hub.sendToPlayers = (ids, message) => {
      recorded.messages.push({ ids, ...message });
      return sendToPlayers.call(room.hub, ids, message as never);
    };
    recorded.restore = () => {
      room.sql.exec = exec;
      room.hub.sendToPlayers = sendToPlayers;
    };
    room.recorded = recorded;
  });
  return {
    stop: () =>
      runInDurableObject(stub, (instance) => {
        const room = instance as unknown as { recorded: Recorded };
        room.recorded.restore();
        return { statements: room.recorded.statements, messages: room.recorded.messages };
      }),
  };
}

export type Recorded = {
  statements: string[];
  messages: { ids: string[]; type: string; self?: unknown }[];
  restore(): void;
};

/** Runs `body` inside the room and returns what the room ran and sent meanwhile. */
export async function recording(stub: DurableObjectStub<GameRoom>, body: (room: Spied) => unknown) {
  const rec = await startRecording(stub);
  await runInDurableObject(stub, async (room) => {
    await body(room as unknown as Spied);
  });
  return rec.stop();
}

/** Same, for `body` that runs from outside the room (the alarm). */
export async function recordingFromOutside(stub: DurableObjectStub<GameRoom>, body: () => Promise<unknown>) {
  const rec = await startRecording(stub);
  await body();
  return rec.stop();
}
