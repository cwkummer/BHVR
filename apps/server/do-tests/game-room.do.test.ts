/**
 * GameRoom tests that run inside the Workers runtime (see `vitest.config.mts`), with a controlled clock and no
 * sockets. They cover what a client cannot reach: the room starting from the lobby's request, recovering after the
 * runtime evicts it, its alarm ending the match by forfeit or by time, and the result reaching D1 even when D1 is
 * down at first. The duel rounds and the socket traffic are covered by the integration tests.
 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { buildingMapFor, distanceBetween, travelDurationMs } from "shared/building-map";
import { describe, expect, test, vi } from "vitest";
import { d1Run, storageDeleteAlarm, storageGetAlarm, storageList } from "../src/cf-async";
import { seededRandom } from "../src/duel/random";
import type { GameRoom, MatchSpec } from "../src/game-room";
import { connect } from "../src/room/queries";
import type { RosterCache } from "../src/room/roster-cache";
import { useFakeClock } from "./clock";

const clock = useFakeClock();
const NO_SHOW_MS = 3_600_000;
const FINALIZE_RETRY_MS = 5_000;
let roomNumber = 0;

const player = (id: string): MatchSpec["players"][number] => ({
  id,
  username: `Name-${id}`,
  attack: 5,
  defense: 4,
  stamina: 3,
  weaponBonus: 0,
  armorBonus: 0,
});

/** A room for a match of three players, with its match recorded in D1 as the lobby would have. */
async function newMatch(maxMinutes: number) {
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
const inspect = (stub: DurableObjectStub<GameRoom>) =>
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

const recordedMatch = async (matchId: string) =>
  (await d1Run(env.DB, { sql: "SELECT status, results_json FROM matches WHERE id = ?", params: [matchId] }))
    .results[0] as { status: string; results_json: string | null };

/** Makes D1 fail (or work again) for the room, as if the database were down. The test's own D1 is not affected. */
const breakD1 = (stub: DurableObjectStub<GameRoom>, broken: boolean) =>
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

describe("starting a match", () => {
  test("creates the match and its roster, and sets the alarm for the first thing that is due", async () => {
    const { stub } = await newMatch(120);
    const room = await inspect(stub);
    expect(room.match).toMatchObject({ status: "ACTIVE", started_at: clock.start() });
    expect(room.match?.ends_at).toBe(clock.start() + 120 * 60_000);
    expect(room.roster).toEqual([
      { id: "a", place: null },
      { id: "b", place: null },
      { id: "c", place: null },
    ]);
    expect(room.alarm).toBe(clock.start() + NO_SHOW_MS); // nobody connected: the no-show deadline comes first
  });

  test("the alarm is set for the time limit when that comes before any forfeit", async () => {
    const { stub } = await newMatch(1);
    expect((await inspect(stub)).alarm).toBe(clock.start() + 60_000);
  });

  test("a repeated request changes nothing, so the lobby can retry safely", async () => {
    const { stub, spec } = await newMatch(120);
    const before = await inspect(stub);
    clock.advance(10_000);
    await stub.initMatch({ ...spec, players: [player("x")], maxMinutes: 1 });
    expect(await inspect(stub)).toEqual(before);
  });
});

describe("recovery", () => {
  test("a room the runtime evicted comes back with its match, roster and alarm", async () => {
    const { stub } = await newMatch(120);
    const before = await inspect(stub);
    await evictDurableObject(stub);
    expect(await inspect(stub)).toEqual(before);
  });

  test("a room whose alarm was lost sets it again when it starts, so the match cannot be left without one", async () => {
    const { stub } = await newMatch(120);
    const before = await inspect(stub);
    await runInDurableObject(stub, (_room, state) => storageDeleteAlarm(state.storage));
    expect((await inspect(stub)).alarm).toBeNull();
    await evictDurableObject(stub);
    expect((await inspect(stub)).alarm).toBe(before.alarm);
  });

  test("a room that was evicted and then reached its deadline still ends the match", async () => {
    const { stub, matchId } = await newMatch(1);
    await evictDurableObject(stub);
    clock.advance(61_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await recordedMatch(matchId)).status).toBe("FINISHED");
  });
});

describe("the alarm", () => {
  test("before anything is due it changes nothing and keeps the alarm", async () => {
    const { stub } = await newMatch(120);
    const before = await inspect(stub);
    clock.advance(10_000);
    await runDurableObjectAlarm(stub);
    expect(await inspect(stub)).toEqual(before);
  });

  test("players who never connected forfeit, the last one standing wins, and the room wipes itself", async () => {
    const { stub, matchId } = await newMatch(120);
    clock.advance(NO_SHOW_MS + 1_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);

    const recorded = await recordedMatch(matchId);
    expect(recorded.status).toBe("FINISHED");
    const results = JSON.parse(recorded.results_json as string);
    expect(results).toMatchObject({ matchId, endedBy: "last_standing" });
    expect(results.placements.map((p: { place: number }) => p.place)).toEqual([1, 2, 3]);
    expect(results.winnerId).toBe(results.placements[0].playerId);

    const room = await inspect(stub);
    expect(room.tables).toEqual([]);
    expect(room.alarm).toBeNull();
  });

  test("when the match finishes the cached rows show the places it gave the survivors", async () => {
    const { stub } = await newMatch(120);
    const places = await runInDurableObject(stub, (room, state) => {
      const r = room as unknown as Spied & { finishMatchInTx(endedBy: string, now: number): unknown };
      for (const id of ["a", "b", "c"]) r.rosterRow(id); // cached, nobody has a place yet
      state.storage.transactionSync(() => r.finishMatchInTx("time_limit", Date.now()));
      return ["a", "b", "c"].map((id) => (r.rosterRow(id) as { place: number | null }).place);
    });
    expect(places).toEqual([1, 1, 1]);
  });

  test("a socket that closes after the room has wiped itself is ignored (the close frames arrive after the wipe)", async () => {
    const { stub } = await newMatch(120);
    clock.advance(NO_SHOW_MS + 1_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await inspect(stub)).tables).toEqual([]);
    const closed = { deserializeAttachment: () => ({ playerId: "a" }), close: () => {}, readyState: 3 };
    await runInDurableObject(stub, async (room) => {
      await room.webSocketClose(closed as unknown as WebSocket, 1000);
    });
    expect((await inspect(stub)).tables).toEqual([]); // still wiped: nothing was written or scheduled
  });

  test("when the time limit passes the survivors share first place", async () => {
    const { stub, matchId } = await newMatch(1);
    clock.advance(61_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);

    const recorded = await recordedMatch(matchId);
    expect(recorded.status).toBe("FINISHED");
    const results = JSON.parse(recorded.results_json as string);
    expect(results).toMatchObject({ matchId, endedBy: "time_limit", winnerId: null });
    expect(results.placements.map((p: { place: number }) => p.place)).toEqual([1, 1, 1]);
    expect((await inspect(stub)).tables).toEqual([]);
  });
});

describe("recording the result", () => {
  test("if D1 is down the room keeps the result and retries, then wipes itself once it is recorded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { stub, matchId } = await newMatch(1);
    await breakD1(stub, true);
    clock.advance(61_000);
    await runDurableObjectAlarm(stub);

    const waiting = await inspect(stub);
    expect(waiting.match?.status).toBe("FINISHED"); // the result is safe in the room ...
    expect(waiting.match?.results_json).toContain('"time_limit"');
    expect((await recordedMatch(matchId)).status).toBe("ACTIVE"); // ... but not in D1 yet
    expect(waiting.alarm).toBe(Date.now() + FINALIZE_RETRY_MS);

    // While the room waits for D1, a player's row is read again (a message, or a reconnecting player).
    await runInDurableObject(stub, (room) => (room as unknown as Spied).rosterRow("a"));

    await breakD1(stub, false);
    clock.advance(FINALIZE_RETRY_MS);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await recordedMatch(matchId)).status).toBe("FINISHED");
    expect((await inspect(stub)).tables).toEqual([]);
    // The wiped room keeps no roster rows in memory.
    const cached = await runInDurableObject(stub, (room) =>
      (room as unknown as { rosterCache: { get(id: string): unknown } }).rosterCache.get("a"),
    );
    expect(cached).toBeUndefined();
  });
});

type Internals = {
  rosterRow(id: string): object | undefined;
  requestTravel(entry: object, to: unknown, now: number): Promise<void>;
  startDueDuels(now: number): void;
  checkAllBuildings: boolean;
  dirtyBuildings: Set<number>;
};

/** Makes the room trust only the buildings it has been told about, as it does after its first look. */
const onlyWhereChanged = (stub: DurableObjectStub<GameRoom>) =>
  runInDurableObject(stub, (room) => {
    const internals = room as unknown as Internals;
    internals.checkAllBuildings = false;
    internals.dirtyBuildings.clear();
  });

/**
 * Asks the room to look for duels in every building, as it does once after it starts. The tests move players with SQL,
 * which the room cannot see, so it has no reason to look anywhere in particular.
 */
const startDuels = (room: unknown) => {
  const internals = room as Internals;
  internals.checkAllBuildings = true;
  internals.startDueDuels(Date.now());
};

type Placed = {
  id: string;
  building: number;
  travelTo: number | null;
  arrivesAt: number;
  arrivedAt: number;
  battleId: string | null;
  hp: number;
};

/** Where every player is, and how many duels exist. */
const whereabouts = (stub: DurableObjectStub<GameRoom>) =>
  runInDurableObject(stub, (_room, state) => ({
    players: (
      state.storage.sql
        .exec(
          // A player's duel is not stored on the roster: it is the active duel in the battles table that names them.
          "SELECT player_id AS id, building_id AS building, travel_to AS travelTo, arrives_at AS arrivesAt, arrived_at AS arrivedAt, (SELECT b.id FROM battles b WHERE b.status = 'ACTIVE' AND (b.player1_id = roster.player_id OR b.player2_id = roster.player_id)) AS battleId, hp_half AS hp FROM roster ORDER BY player_id",
        )
        .toArray() as Placed[]
    ).map((p) => ({ ...p })),
    battles: state.storage.sql.exec("SELECT COUNT(*) AS n FROM battles").toArray()[0].n as number,
  }));

/** The room keeps the roster rows it has read: a test that changes them with SQL makes it read them again. */
const forgetRosterRows = (room: unknown) => (room as { rosterCache: { clear(): void } }).rosterCache.clear();

/** Puts a player in a building, as if they had been there since `arrivedAt`. */
const putIn = (stub: DurableObjectStub<GameRoom>, id: string, building: number, arrivedAt = Date.now()) =>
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
const travel = (stub: DurableObjectStub<GameRoom>, id: string, to: unknown) =>
  runInDurableObject(stub, async (room) => {
    const internals = room as unknown as Internals;
    await internals.requestTravel(internals.rosterRow(id)!, to, Date.now());
  });

describe("where players start", () => {
  test("each player starts in a building of their own, at full hit points", async () => {
    const { stub } = await newMatch(120);
    const { players } = await whereabouts(stub);
    const map = buildingMapFor(3);
    expect(map.count).toBe(12);
    expect(new Set(players.map((p) => p.building)).size).toBe(3);
    for (const p of players) {
      expect(p.building).toBeGreaterThanOrEqual(0);
      expect(p.building).toBeLessThan(map.count);
      expect(p.travelTo).toBeNull();
      expect(p.battleId).toBeNull();
      expect(p.hp).toBe(38); // attack 5, defense 4, stamina 3: 19 hit points
      expect(p.arrivedAt).toBe(clock.start());
    }
  });
});

describe("recovery of duel references", () => {
  test("a room that comes back leaves nobody in a duel whose row is gone", async () => {
    const { stub } = await newMatch(120);
    await putIn(stub, "a", 5);
    await putIn(stub, "b", 5);
    await runInDurableObject(stub, (room) => startDuels(room));
    await runInDurableObject(stub, (_room, state) => {
      state.storage.sql.exec("DELETE FROM battles");
    });
    await evictDurableObject(stub);
    expect((await whereabouts(stub)).players.map((p) => p.battleId)).toEqual([null, null, null]);
    // And the room itself, reading its roster afresh, agrees: a is free to travel again.
    const a = await runInDurableObject(stub, (room) => (room as unknown as Internals).rosterRow("a"));
    expect(a).toMatchObject({ battleId: null });
  });

  test("a duel whose fighter is no longer in the match is dropped, and the other fighter freed", async () => {
    const { stub } = await newMatch(120);
    await putIn(stub, "a", 5);
    await putIn(stub, "b", 5);
    await runInDurableObject(stub, (room) => startDuels(room));
    expect((await whereabouts(stub)).battles).toBe(1);
    await runInDurableObject(stub, (_room, state) => {
      state.storage.sql.exec("UPDATE roster SET place = 3 WHERE player_id = 'a'");
    });
    await evictDurableObject(stub);
    const after = await whereabouts(stub);
    expect(after.battles).toBe(0);
    expect(after.players.map((p) => p.battleId)).toEqual([null, null, null]);
  });

  test("a duel with both fighters still in the match survives a restart", async () => {
    const { stub } = await newMatch(120);
    await putIn(stub, "a", 5);
    await putIn(stub, "b", 5);
    await runInDurableObject(stub, (room) => startDuels(room));
    await evictDurableObject(stub);
    const after = await whereabouts(stub);
    expect(after.battles).toBe(1);
    expect(after.players.filter((p) => p.battleId !== null).map((p) => p.id)).toEqual(["a", "b"]);
  });
});

/**
 * A match whose three players are parked in buildings 9, 10 and 11, so a test that moves some of them does not
 * depend on the random buildings they start in (one of them could otherwise land in the building being tested).
 */
async function parkedMatch(maxMinutes: number) {
  const match = await newMatch(maxMinutes);
  for (const [id, building] of [
    ["a", 9],
    ["b", 10],
    ["c", 11],
  ] as const)
    await putIn(match.stub, id, building);
  return match;
}

describe("trips", () => {
  const map = buildingMapFor(3);
  const stepMs = 5_000;

  test("a trip takes 5 seconds a step, and the alarm is set for the arrival", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 0);
    await travel(stub, "a", 2); // two steps along the top row
    const a = (await whereabouts(stub)).players.find((p) => p.id === "a")!;
    expect(a).toMatchObject({ building: 0, travelTo: 2, arrivesAt: Date.now() + 2 * stepMs });
    expect((await inspect(stub)).alarm).toBe(Date.now() + 2 * stepMs);
  });

  test("a trip that arrives later than the alarm already set leaves the alarm alone", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 0);
    await putIn(stub, "b", 0);
    await travel(stub, "a", 1); // one step: the alarm is now 5 seconds away
    await travel(stub, "b", 2); // two steps: later than that
    expect((await inspect(stub)).alarm).toBe(Date.now() + stepMs);
  });

  test("a trip that arrives sooner than the alarm already set moves the alarm earlier", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 0);
    await putIn(stub, "b", 0);
    await travel(stub, "b", 2); // two steps
    await travel(stub, "a", 1); // one step: sooner
    expect((await inspect(stub)).alarm).toBe(Date.now() + stepMs);
    clock.advance(stepMs);
    await runDurableObjectAlarm(stub); // both arrivals still complete, in order
    clock.advance(stepMs);
    await runDurableObjectAlarm(stub);
    const after = (await whereabouts(stub)).players;
    expect(after.find((p) => p.id === "a")).toMatchObject({ building: 1, travelTo: null });
    expect(after.find((p) => p.id === "b")).toMatchObject({ building: 2, travelTo: null });
  });

  test("when the alarm is not known, a trip recomputes it from every deadline, not just the arrival", async () => {
    const { stub } = await parkedMatch(0.1); // the match ends after 6 seconds
    await putIn(stub, "a", 0);
    await runInDurableObject(stub, async (room, state) => {
      (room as unknown as { alarms: { reset(): void } }).alarms.reset(); // as after a restart
      await storageDeleteAlarm(state.storage);
    });
    await travel(stub, "a", 11); // arrives later than the match ends
    const a = (await whereabouts(stub)).players.find((p) => p.id === "a")!;
    expect(a.arrivesAt - Date.now()).toBeGreaterThan(6_000);
    expect((await inspect(stub)).alarm).toBe(Date.now() + 6_000);
  });

  test("the alarm completes a trip at its arrival time and not before", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 0);
    await travel(stub, "a", 1);
    clock.advance(stepMs - 1);
    await runDurableObjectAlarm(stub);
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")).toMatchObject({ building: 0, travelTo: 1 });
    clock.advance(1);
    await runDurableObjectAlarm(stub);
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")).toMatchObject({
      building: 1,
      travelTo: null,
      arrivedAt: Date.now(),
    });
  });

  test("a diagonal trip takes √2 times a straight one, to the millisecond", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 0);
    await travel(stub, "a", 5); // one across and one down in a 4 × 3 grid
    const a = (await whereabouts(stub)).players.find((p) => p.id === "a")!;
    expect(a.arrivesAt - Date.now()).toBe(7_071);
    expect((await inspect(stub)).alarm).toBe(Date.now() + 7_071);
    clock.advance(7_070);
    await runDurableObjectAlarm(stub);
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")).toMatchObject({ building: 0, travelTo: 5 });
    clock.advance(1);
    await runDurableObjectAlarm(stub);
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")).toMatchObject({ building: 5, travelTo: null });
  });

  test("a trip to the far corner takes the longest time", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 0);
    await travel(stub, "a", 11); // the last of 12 buildings in a 4 × 3 grid
    const a = (await whereabouts(stub)).players.find((p) => p.id === "a")!;
    expect(a.arrivesAt - Date.now()).toBe(travelDurationMs(distanceBetween(map, 0, 11), stepMs)); // 3 across, 2 down: 3.6 cells
  });

  test("a request to a building that does not exist, to the same building, or of the wrong type is ignored", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 3);
    for (const bad of [12, -1, 3, 1.5, "4", null, undefined, Number.NaN, { x: 1 }]) await travel(stub, "a", bad);
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")).toMatchObject({ building: 3, travelTo: null });
  });

  test("a trip cannot be redirected while it is under way", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 0);
    await travel(stub, "a", 2);
    await travel(stub, "a", 7);
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")).toMatchObject({ building: 0, travelTo: 2 });
  });

  test("nobody can set off from a duel", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 5);
    await putIn(stub, "b", 5);
    await runInDurableObject(stub, (room) => startDuels(room));
    await travel(stub, "a", 6);
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")).toMatchObject({ building: 5, travelTo: null });
  });

  test("nobody can set off once the match is over", async () => {
    const { stub } = await parkedMatch(1);
    await breakD1(stub, true); // keeps the finished room from wiping itself, so it can still be asked
    clock.advance(61_000);
    await runDurableObjectAlarm(stub); // time limit: the match finishes
    expect((await inspect(stub)).match?.status).toBe("FINISHED");
    await putIn(stub, "a", 0);
    await travel(stub, "a", 1);
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")?.travelTo).toBeNull();
  });
});

describe("starting duels", () => {
  test("two players in the same building fight at once", async () => {
    const { stub } = await parkedMatch(1);
    clock.advance(30_000);
    await putIn(stub, "a", 5, Date.now() - 100);
    await putIn(stub, "b", 5);
    await runInDurableObject(stub, (room) => startDuels(room));
    const after = await whereabouts(stub);
    expect(after.battles).toBe(1);
    expect(after.players.map((p) => p.battleId !== null)).toEqual([true, true, false]);
  });

  test("a player who arrives where someone is waiting fights them at the moment of arrival", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 5);
    await putIn(stub, "b", 4);
    await travel(stub, "b", 5);
    await onlyWhereChanged(stub);
    expect((await whereabouts(stub)).battles).toBe(0); // on the way: no fight in transit
    clock.advance(5_000);
    await runDurableObjectAlarm(stub);
    const after = await whereabouts(stub);
    expect(after.battles).toBe(1);
    expect(after.players.filter((p) => p.battleId !== null).map((p) => p.id)).toEqual(["a", "b"]);
  });

  test("when a duel ends, someone waiting in that building fights the player who stayed", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 5);
    await putIn(stub, "b", 5);
    await putIn(stub, "c", 5, Date.now() + 1);
    await runInDurableObject(stub, (room) => startDuels(room));
    await runInDurableObject(stub, (_room, state) => {
      state.storage.sql.exec("UPDATE battles SET action1 = 'FLEE', action2 = NULL");
    });
    await onlyWhereChanged(stub);
    clock.advance(120_000);
    await runDurableObjectAlarm(stub);
    const after = await whereabouts(stub);
    const fighting = after.players.filter((p) => p.battleId !== null).map((p) => p.id);
    expect(after.battles).toBe(1);
    expect(fighting).toHaveLength(2);
    expect(fighting).toContain("c");
  });

  test("a third player arriving at a building with a duel waits inside", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 5);
    await putIn(stub, "b", 5);
    await putIn(stub, "c", 4);
    await runInDurableObject(stub, (room) => startDuels(room));
    await travel(stub, "c", 5);
    clock.advance(5_000);
    await runDurableObjectAlarm(stub);
    const after = await whereabouts(stub);
    expect(after.battles).toBe(1);
    expect(after.players.find((p) => p.id === "c")).toMatchObject({ building: 5, travelTo: null, battleId: null });
  });

  test("players in different buildings do not fight", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 5);
    await putIn(stub, "b", 6);
    await putIn(stub, "c", 7);
    await runInDurableObject(stub, (room) => startDuels(room));
    expect((await whereabouts(stub)).battles).toBe(0);
  });

  test("no duel starts once the time limit has passed, so a match cannot be held open past it", async () => {
    const { stub } = await parkedMatch(1);
    clock.advance(61_000);
    await putIn(stub, "a", 5);
    await putIn(stub, "b", 5);
    await runInDurableObject(stub, (room) => startDuels(room));
    expect((await whereabouts(stub)).battles).toBe(0);
  });

  test("a player who is not connected can be fought, and nothing removes them from the map", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 5);
    await putIn(stub, "b", 5);
    // Nobody is connected to this room, as in a real match where both have lost their connection.
    await runInDurableObject(stub, (room) => startDuels(room));
    expect((await whereabouts(stub)).battles).toBe(1);
    expect((await whereabouts(stub)).players.map((p) => p.building)).toContain(5);
  });
});

type Spied = {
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
async function startRecording(stub: DurableObjectStub<GameRoom>) {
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

type Recorded = {
  statements: string[];
  messages: { ids: string[]; type: string; self?: unknown }[];
  restore(): void;
};

/** Runs `body` inside the room and returns what the room ran and sent meanwhile. */
async function recording(stub: DurableObjectStub<GameRoom>, body: (room: Spied) => unknown) {
  const rec = await startRecording(stub);
  await runInDurableObject(stub, async (room) => {
    await body(room as unknown as Spied);
  });
  return rec.stop();
}

/** Same, for `body` that runs from outside the room (the alarm). */
async function recordingFromOutside(stub: DurableObjectStub<GameRoom>, body: () => Promise<unknown>) {
  const rec = await startRecording(stub);
  await body();
  return rec.stop();
}

describe("looking for silent sockets", () => {
  test("it happens at most every 5 seconds, however many alarms fire in between", async () => {
    const { stub } = await parkedMatch(120);
    await runInDurableObject(stub, (room) => {
      const r = room as unknown as { dropSilentSockets(now: number): void; lookedAt: number[] };
      const real = r.dropSilentSockets.bind(room);
      r.lookedAt = [];
      r.dropSilentSockets = (now) => {
        r.lookedAt.push(now);
        real(now);
      };
    });
    const fire = async (advanceMs: number) => {
      clock.advance(advanceMs);
      await runDurableObjectAlarm(stub);
    };
    await fire(0); // the first alarm looks
    await fire(1_000);
    await fire(1_000);
    await fire(2_900); // 4.9 s since the look
    const early = await runInDurableObject(stub, (room) => (room as unknown as { lookedAt: number[] }).lookedAt.length);
    expect(early).toBe(1);
    await fire(100); // 5 s
    await fire(1_000);
    const later = await runInDurableObject(stub, (room) => (room as unknown as { lookedAt: number[] }).lookedAt.length);
    expect(later).toBe(2);
  });
});

describe("fewer statements", () => {
  const readsPlayerRow = (q: string) => /FROM roster WHERE player_id = \?/.test(q);
  // Any read of roster rows (the room answers questions about the roster from its cache once it has read it).
  const readsRoster = (q: string) => /^\s*select\b[\s\S]*\bfrom "?roster"?/i.test(q);
  /** Every player connects, through the same code the room runs when a socket connects. */
  const connectAll = (stub: DurableObjectStub<GameRoom>) =>
    runInDurableObject(stub, (room) => {
      const r = room as unknown as { sql: SqlStorage; rosterCache: RosterCache };
      for (const id of ["a", "b", "c"]) connect(r.sql, r.rosterCache, id);
    });
  const rowOf = (stub: DurableObjectStub<GameRoom>, id: string) =>
    runInDurableObject(stub, (room) => (room as unknown as Spied).rosterRow(id) as object);
  /** What a player would be told about themselves if the room read their row now. */
  const selfOf = (stub: DurableObjectStub<GameRoom>, id: string) =>
    runInDurableObject(stub, (room) => {
      const r = room as unknown as Spied;
      return r.selfState(r.rosterRow(id));
    });

  test("a player is told about a trip they start without their row being read again", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 0);
    const entry = await rowOf(stub, "a");
    const { statements, messages } = await recording(stub, (room) =>
      (room as unknown as Internals).requestTravel(entry, 2, Date.now()),
    );
    const told = messages.filter((m) => m.type === "SELF_UPDATE" && m.ids[0] === "a");
    expect(told).toHaveLength(1);
    expect(told[0].self).toEqual(await selfOf(stub, "a")); // what the player was told is what the database says
    expect((told[0].self as { trip: unknown }).trip).not.toBeNull();
    expect(statements.filter(readsPlayerRow)).toEqual([]);
  });

  test("a player is told about their arrival without their row being read again", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 0);
    await travel(stub, "a", 1);
    clock.advance(5_000);
    const { statements, messages } = await recordingFromOutside(stub, () => runDurableObjectAlarm(stub));
    const told = messages.filter((m) => m.type === "SELF_UPDATE" && m.ids[0] === "a");
    expect(told).toHaveLength(1);
    expect(told[0].self).toEqual(await selfOf(stub, "a"));
    expect((told[0].self as { buildingId: number; trip: unknown }).buildingId).toBe(1);
    expect((told[0].self as { trip: unknown }).trip).toBeNull();
    expect(statements.filter(readsPlayerRow)).toEqual([]);
  });

  test("once everyone has connected, nobody is absent and the roster is not read again", async () => {
    const { stub } = await parkedMatch(120);
    await connectAll(stub);
    await recording(stub, (room) => room.syncNextAlarm());
    const second = await recording(stub, async (room) => {
      expect(room.absentPlayers()).toEqual([]);
      await room.syncNextAlarm();
    });
    expect(second.statements.filter(readsRoster)).toEqual([]);
    await travel(stub, "a", 1);
    clock.advance(5_000);
    const third = await recordingFromOutside(stub, () => runDurableObjectAlarm(stub));
    expect(third.statements.filter(readsRoster)).toEqual([]);
  });

  test("a player who drops is found as absent, and their forfeit is scheduled", async () => {
    const { stub } = await parkedMatch(120);
    await connectAll(stub);
    await recording(stub, (room) => room.syncNextAlarm()); // finds nobody away
    const droppedAt = Date.now();
    await recording(stub, async (room) => {
      room.markAbsent("b", droppedAt);
      await room.syncNextAlarm();
    });
    const away = await runInDurableObject(stub, (room) =>
      (room as unknown as Spied).absentPlayers().map((r) => (r as { playerId: string }).playerId),
    );
    expect(away).toEqual(["b"]);
    expect((await inspect(stub)).alarm).toBe(droppedAt + 60_000); // the absence limit (60 s), not the match end
  });

  test("a room that comes back from a restart finds its absent players again", async () => {
    const { stub } = await parkedMatch(120);
    await connectAll(stub);
    await recording(stub, (room) => room.syncNextAlarm());
    const restartedAt = Date.now();
    await evictDurableObject(stub); // nobody has a socket, so everyone is away again
    const away = await runInDurableObject(
      stub,
      (_room, state) =>
        state.storage.sql.exec("SELECT COUNT(*) AS n FROM roster WHERE absent_since IS NOT NULL").toArray()[0].n,
    );
    expect(away).toBe(3);
    await recording(stub, (room) => room.syncNextAlarm());
    // The restarted room read the roster afresh and scheduled their forfeit, not just the end of the match.
    expect((await inspect(stub)).alarm).toBe(restartedAt + 60_000);
  });
});

describe("alarm ticks", () => {
  const stepMs = 5_000;
  const TICK = 100;
  const settings = env as unknown as { MATCH_ALARM_TICK_MS: string };

  /** A room made while the alarm tick is on (a room reads the setting when it starts). */
  async function tickingMatch() {
    settings.MATCH_ALARM_TICK_MS = String(TICK);
    try {
      return await parkedMatch(120);
    } finally {
      settings.MATCH_ALARM_TICK_MS = "0";
    }
  }

  test("an alarm is set for the end of the tick the arrival falls in", async () => {
    const { stub } = await tickingMatch();
    await putIn(stub, "a", 0);
    vi.setSystemTime(Math.floor(Date.now() / TICK) * TICK + 10); // 10 ms into a tick
    await travel(stub, "a", 1);
    const arrival = Date.now() + stepMs;
    const alarm = (await inspect(stub)).alarm!;
    expect(alarm % TICK).toBe(0);
    expect(alarm).toBeGreaterThanOrEqual(arrival);
    expect(alarm - arrival).toBeLessThan(TICK);
  });

  test("arrivals that fall in the same tick are completed by one alarm", async () => {
    const { stub } = await tickingMatch();
    await putIn(stub, "a", 0);
    await putIn(stub, "b", 0);
    vi.setSystemTime(Math.floor(Date.now() / TICK) * TICK + 10);
    await travel(stub, "a", 1);
    vi.setSystemTime(Date.now() + 30); // 30 ms later, still in the same tick
    await travel(stub, "b", 1);
    const alarm = (await inspect(stub)).alarm!;
    // Both arrivals are due by the time of that one alarm.
    vi.setSystemTime(alarm);
    await runDurableObjectAlarm(stub);
    const after = (await whereabouts(stub)).players;
    expect(after.find((p) => p.id === "a")).toMatchObject({ building: 1, travelTo: null });
    expect(after.find((p) => p.id === "b")).toMatchObject({ building: 1, travelTo: null });
  });

  test("with no tick the alarm is set for the arrival itself", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 0);
    vi.setSystemTime(Math.floor(Date.now() / TICK) * TICK + 10);
    await travel(stub, "a", 1);
    expect((await inspect(stub)).alarm).toBe(Date.now() + stepMs);
  });
});

describe("items", () => {
  type ItemRowSql = { id: number; kind: string; value: number; owner: string | null; building: number | null };
  type ItemSeed = [id: number, kind: string, value: number, owner: string | null, building: number | null];
  type ItemInternals = {
    rng: { nextInt(n: number): number };
    rosterRow(id: string): object;
    useItem(entry: object, msg: object): void;
    shareOutItemsInTx(loser: string, building: number, winner: string | null, arriver: string | null): unknown;
    eliminateInTx(id: string, now: number): unknown;
  };
  /** Dice and coin that always answer 0: the first fighter in the duel goes first and every roll is a 1, so each hit does the least (1 half-point). */
  const noDamage = { nextInt: () => 0 };

  /** Replaces the match's loot with exactly these items (the room keeps a copy, which is dropped). */
  const seedItems = (stub: DurableObjectStub<GameRoom>, rows: ItemSeed[]) =>
    runInDurableObject(stub, (room, state) => {
      state.storage.sql.exec("DELETE FROM items");
      for (const r of rows) {
        state.storage.sql.exec(
          "INSERT INTO items (id, kind, value, owner_id, building_id) VALUES (?, ?, ?, ?, ?)",
          ...r,
        );
      }
      (room as unknown as { items: { clear(): void } }).items.clear();
    });
  const itemRows = (stub: DurableObjectStub<GameRoom>) =>
    runInDurableObject(
      stub,
      (_room, state) =>
        state.storage.sql
          .exec("SELECT id, kind, value, owner_id AS owner, building_id AS building FROM items ORDER BY id")
          .toArray() as ItemRowSql[],
    );
  const ownedBy = async (stub: DurableObjectStub<GameRoom>, owner: string) =>
    (await itemRows(stub)).filter((i) => i.owner === owner).map((i) => i.id);
  const inBuilding = async (stub: DurableObjectStub<GameRoom>, building: number) =>
    (await itemRows(stub)).filter((i) => i.building === building).map((i) => i.id);
  const setBonuses = (stub: DurableObjectStub<GameRoom>, id: string, weapon: number, armor: number) =>
    runInDurableObject(stub, (room, state) => {
      forgetRosterRows(room);
      state.storage.sql.exec(
        "UPDATE roster SET weapon_bonus = ?, armor_bonus = ? WHERE player_id = ?",
        weapon,
        armor,
        id,
      );
    });
  const bonusesOf = (stub: DurableObjectStub<GameRoom>, id: string) =>
    runInDurableObject(
      stub,
      (_room, state) =>
        state.storage.sql
          .exec("SELECT weapon_bonus AS weapon, armor_bonus AS armor FROM roster WHERE player_id = ?", id)
          .toArray()[0] as { weapon: number; armor: number },
    );
  const useRng = (stub: DurableObjectStub<GameRoom>, rng: { nextInt(n: number): number }) =>
    runInDurableObject(stub, (room) => {
      (room as unknown as ItemInternals).rng = rng;
    });
  const battleRow = (stub: DurableObjectStub<GameRoom>) =>
    runInDurableObject(
      stub,
      (_room, state) =>
        state.storage.sql.exec("SELECT * FROM battles").toArray()[0] as
          | Record<string, string | number | null>
          | undefined,
    );

  /** `id` leaves for building `to` and the alarm completes the trip. */
  async function arrive(stub: DurableObjectStub<GameRoom>, id: string, to: number) {
    await travel(stub, id, to);
    const { arrivesAt } = (await whereabouts(stub)).players.find((p) => p.id === id)!;
    vi.setSystemTime(arrivesAt);
    await runDurableObjectAlarm(stub);
  }

  test("every building starts with one piece of gear and one consumable, in a table that is WITHOUT ROWID and has no index", async () => {
    const { stub } = await newMatch(120);
    const rows = await itemRows(stub);
    const map = buildingMapFor(3);
    expect(rows).toHaveLength(2 * map.count);
    expect(rows.map((r) => r.id)).toEqual(Array.from({ length: rows.length }, (_, i) => i + 1));
    for (let b = 0; b < map.count; b++) {
      const here = rows.filter((r) => r.building === b);
      expect(here.map((r) => r.kind === "weapon" || r.kind === "armor")).toEqual([true, false]);
      expect(here.every((r) => r.owner === null)).toBe(true);
    }
    for (const r of rows) {
      if (r.kind === "weapon") expect([1, 2, 3]).toContain(r.value);
      else if (r.kind === "armor") expect([1, 2]).toContain(r.value);
      else expect(r.value).toBe(0);
    }
    const { definition, indexes } = await runInDurableObject(stub, (_room, state) => ({
      definition: (
        state.storage.sql.exec("SELECT sql FROM sqlite_master WHERE name = 'items'").toArray()[0] as { sql: string }
      ).sql,
      indexes: state.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'items' AND name NOT LIKE 'sqlite_%'")
        .toArray(),
    }));
    expect(definition).toMatch(/WITHOUT ROWID/i);
    expect(indexes).toEqual([]);
  });

  test("nobody is given the loot of the building they start in; arriving later takes it", async () => {
    const { stub } = await parkedMatch(120);
    await seedItems(stub, [
      [1, "armor", 2, null, 9], // where a stands
      [2, "armor", 1, null, 5],
      [3, "haste", 0, null, 5],
    ]);
    await arrive(stub, "a", 5);
    expect(await ownedBy(stub, "a")).toEqual([2, 3]);
    expect(await inBuilding(stub, 9)).toEqual([1]);
    expect(await bonusesOf(stub, "a")).toEqual({ weapon: 0, armor: 1 });
    // Going back to the first building now takes what was left there.
    await arrive(stub, "a", 9);
    expect(await ownedBy(stub, "a")).toEqual([1, 2, 3]);
    expect(await bonusesOf(stub, "a")).toEqual({ weapon: 0, armor: 3 });
  });

  test("what would pass a bonus or a stack stays in the building", async () => {
    const { stub } = await parkedMatch(120);
    await setBonuses(stub, "a", 6, 0);
    await seedItems(stub, [
      [1, "weapon", 3, null, 5],
      [2, "weapon", 1, null, 5],
      [3, "chicken", 0, "a", null],
      [4, "chicken", 0, "a", null],
      [5, "chicken", 0, "a", null],
      [6, "chicken", 0, null, 5],
    ]);
    await arrive(stub, "a", 5);
    expect(await inBuilding(stub, 5)).toEqual([1, 6]); // +3 would make 9; a fourth chicken does not fit
    expect(await ownedBy(stub, "a")).toEqual([2, 3, 4, 5]);
    expect(await bonusesOf(stub, "a")).toEqual({ weapon: 7, armor: 0 });
  });

  test("an arrival that starts a duel does not take the loot: a duel comes first", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "b", 5, Date.now() - 1_000); // b is waiting there
    await seedItems(stub, [
      [1, "weapon", 2, null, 5],
      [2, "haste", 0, null, 5],
    ]);
    await arrive(stub, "a", 5);
    const battle = await battleRow(stub);
    expect(battle).toMatchObject({ building_id: 5, arriver_id: "a", uses_json: "[]" });
    expect(await inBuilding(stub, 5)).toEqual([1, 2]);
    expect(await bonusesOf(stub, "a")).toEqual({ weapon: 0, armor: 0 });
  });

  test("the winner who arrived takes the building's loot first, then what is drawn from the loser; a drawn item that does not fit is left behind and the rest is lost", async () => {
    const { stub } = await parkedMatch(120);
    await setBonuses(stub, "a", 6, 0);
    await seedItems(stub, [
      [1, "armor", 2, null, 5], // lying in the building
      [2, "weapon", 3, "b", null], // the loser's weapon: a would pass +7
      [3, "armor", 1, "b", null],
      [4, "haste", 0, "b", null],
      [5, "chicken", 0, "b", null],
      [6, "heal_minor", 0, "b", null],
    ]);
    await runInDurableObject(stub, (room, state) => {
      const r = room as unknown as ItemInternals;
      r.rng = seededRandom(1);
      state.storage.transactionSync(() => r.shareOutItemsInTx("b", 5, "a", "a"));
    });
    const mine = await ownedBy(stub, "a");
    expect(mine).toContain(1); // the loot that was in the building
    expect(mine).toContain(3); // the loser's only armor
    expect(mine).not.toContain(2); // the weapon would overcap, so it stays in the building
    expect(mine.filter((id) => id >= 4)).toHaveLength(2); // two of the three consumables
    // The consumable that was not drawn is lost: not taken, not left in the building, and out of reach on b's row.
    const lost = (await ownedBy(stub, "b"))[0];
    expect(await ownedBy(stub, "b")).toHaveLength(1);
    expect(lost).toBeGreaterThanOrEqual(4);
    expect(mine).not.toContain(lost);
    expect(await inBuilding(stub, 5)).toEqual([2]); // only the drawn weapon that did not fit
    expect(await bonusesOf(stub, "a")).toEqual({ weapon: 6, armor: 3 });
  });

  test("a winner who did not arrive leaves the building's own loot alone", async () => {
    const { stub } = await parkedMatch(120);
    await seedItems(stub, [
      [1, "armor", 2, null, 5],
      [2, "haste", 0, "b", null],
    ]);
    await runInDurableObject(stub, (room, state) => {
      const r = room as unknown as ItemInternals;
      r.rng = seededRandom(1);
      state.storage.transactionSync(() => r.shareOutItemsInTx("b", 5, "a", null));
    });
    expect(await ownedBy(stub, "a")).toEqual([2]);
    expect(await inBuilding(stub, 5)).toEqual([1]);
  });

  test("a player who forfeits leaves what is drawn from their items in the building, the rest is lost; the last elimination moves nothing", async () => {
    const { stub } = await parkedMatch(120);
    await seedItems(stub, [
      [1, "weapon", 2, "a", null],
      [2, "haste", 0, "a", null],
      [3, "chicken", 0, "b", null],
    ]);
    await runInDurableObject(stub, (room, state) => {
      state.storage.transactionSync(() => (room as unknown as ItemInternals).eliminateInTx("a", Date.now()));
    });
    expect(await inBuilding(stub, 9)).toEqual([1, 2]); // a was in building 9
    expect(await ownedBy(stub, "b")).toEqual([3]);
    // Two are left: b going out now ends the match, and nobody can use what b held, so it is not moved.
    await runInDurableObject(stub, (room, state) => {
      state.storage.transactionSync(() => (room as unknown as ItemInternals).eliminateInTx("b", Date.now()));
    });
    expect(await ownedBy(stub, "b")).toEqual([3]);
  });

  test("using items in a duel: a heal works at once, one item a round, haste decides who strikes first, chicken leaves the duel", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "b", 5, Date.now() - 1_000);
    await runInDurableObject(stub, (room, state) => {
      forgetRosterRows(room);
      state.storage.sql.exec("UPDATE roster SET hp_half = 20 WHERE player_id = 'a'"); // a is hurt: 10 of 19 hit points
    });
    await seedItems(stub, [
      [1, "heal_minor", 0, "a", null],
      [2, "haste", 0, "a", null],
      [3, "chicken", 0, "a", null],
      [4, "haste", 0, "b", null],
    ]);
    await arrive(stub, "a", 5);
    await useRng(stub, noDamage);
    const use = async (kind: string, round = 1) => {
      const battle = (await battleRow(stub))!;
      await runInDurableObject(stub, (room) => {
        const r = room as unknown as ItemInternals;
        r.useItem(r.rosterRow("a"), { type: "USE_ITEM", battleId: battle.id, round, kind });
      });
    };

    // Round 1: a heals. Dice of 1 and 6 hit points make 12 half-points: 20 + 12 = 32.
    await useRng(stub, { nextInt: () => 5 });
    await use("heal_minor", 2); // a round that is not the current one is ignored
    expect(await ownedBy(stub, "a")).toEqual([1, 2, 3]);
    await use("heal_minor");
    expect((await battleRow(stub))!.hp2_half).toBe(32); // a arrived last, so a is the second fighter
    expect(JSON.parse((await battleRow(stub))!.uses_json as string)).toEqual([
      { playerId: "a", kind: "heal_minor", healedHalf: 12, hpHalf: 32 },
    ]);
    expect(await ownedBy(stub, "a")).toEqual([2, 3]);
    await use("haste"); // a second item in the same round is refused and kept
    expect(await ownedBy(stub, "a")).toEqual([2, 3]);
    await useRng(stub, noDamage);
    vi.setSystemTime(Date.now() + 3_100);
    await runDurableObjectAlarm(stub);
    let battle = (await battleRow(stub))!;
    expect(battle).toMatchObject({ round: 2, uses_json: "[]", hp2_half: 31 }); // the heal, then one half-point of damage
    const rounds = JSON.parse(battle.rounds_json as string);
    expect(rounds[0].uses).toEqual([{ playerId: "a", kind: "heal_minor", healedHalf: 12, hpHalf: 32 }]);
    expect(rounds[0].attacks.every((x: object) => !("attackRoll" in x))).toBe(true);

    // Round 2: haste makes a strike first (b is the first fighter, so the coin would have given b the first attack).
    await use("haste", 2);
    vi.setSystemTime(Date.now() + 3_100);
    await runDurableObjectAlarm(stub);
    battle = (await battleRow(stub))!;
    expect(JSON.parse(battle.rounds_json as string)[1]).toMatchObject({
      firstAttackerId: "a",
      uses: [{ kind: "haste" }],
    });

    // Round 3: chicken. a is out of the duel without being hit, on a trip to a neighbouring building.
    await use("chicken", 3);
    vi.setSystemTime(Date.now() + 3_100);
    await runDurableObjectAlarm(stub);
    expect(await battleRow(stub)).toBeUndefined();
    const a = (await whereabouts(stub)).players.find((p) => p.id === "a")!;
    expect(a.travelTo).not.toBeNull();
    expect(a.hp).toBe(30); // 32 after the heal, 1 lost in each of rounds 1 and 2, nothing in the chicken round
    expect(await ownedBy(stub, "a")).toEqual([]);
  });

  test("a heal at full health is refused and the item is kept; an item the player does not have does nothing", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "b", 5, Date.now() - 1_000);
    await seedItems(stub, [[1, "heal_large", 0, "a", null]]);
    await arrive(stub, "a", 5);
    const battle = (await battleRow(stub))!;
    await runInDurableObject(stub, (room) => {
      const r = room as unknown as ItemInternals;
      r.useItem(r.rosterRow("a"), { type: "USE_ITEM", battleId: battle.id, round: 1, kind: "heal_large" });
      r.useItem(r.rosterRow("a"), { type: "USE_ITEM", battleId: battle.id, round: 1, kind: "chicken" });
      r.useItem(r.rosterRow("a"), { type: "USE_ITEM", battleId: battle.id, round: 1, kind: "not-an-item" });
    });
    expect(await ownedBy(stub, "a")).toEqual([1]);
    expect((await battleRow(stub))!.uses_json).toBe("[]");
  });

  test("a room that was evicted keeps its items", async () => {
    const { stub } = await newMatch(120);
    const before = await itemRows(stub);
    await evictDurableObject(stub);
    expect(await itemRows(stub)).toEqual(before);
  });
});
