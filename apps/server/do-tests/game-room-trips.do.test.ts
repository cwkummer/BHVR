/**
 * GameRoom tests (Workers runtime, controlled clock, no sockets) for where players are and how they move: where they
 * start, the duel references recovery repairs, trips, and the duels that start when players meet.
 */

import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { distanceBetween, neighbours, travelDurationMs, tripDurationMs } from "shared/building-map";
import { describe, expect, test } from "vitest";
import { storageDeleteAlarm } from "../src/cf-async";
import { seededRandom } from "../src/duel/random";
import { useFakeClock } from "./clock";
import {
  at,
  breakD1,
  type Internals,
  inspect,
  newMatch,
  onlyWhereChanged,
  parkedMatch,
  putIn,
  recording,
  startDuels,
  TEST_BUILDINGS_PER_PLAYER,
  TEST_MAP,
  TEST_PLAYERS,
  travel,
  useRng,
  whereabouts,
} from "./room-support";

const clock = useFakeClock();

describe("the test map", () => {
  test("is the map the room builds, and is big enough for what the tests assume", async () => {
    const { stub } = await newMatch(120);
    // The room validates the binding (outside 1 to 8 it falls back to the game default), so a bad value shows here first.
    const roomMap = await runInDurableObject(stub, (r) => (r as unknown as { map(): typeof TEST_MAP }).map());
    expect(roomMap).toEqual(TEST_MAP);
    expect(TEST_MAP.count).toBe(TEST_MAP.cols * TEST_MAP.rows);
    expect(Number.isInteger(TEST_MAP.count) && TEST_MAP.count >= 2 * TEST_PLAYERS).toBe(true);
    expect(TEST_BUILDINGS_PER_PLAYER).toBeGreaterThanOrEqual(1);
    expect(TEST_BUILDINGS_PER_PLAYER).toBeLessThanOrEqual(8);
    expect(TEST_MAP.cols).toBeGreaterThanOrEqual(4); // the tests use a row of four buildings and the parked three side by side
    expect(TEST_MAP.rows).toBeGreaterThanOrEqual(3);
    const { players } = await whereabouts(stub);
    for (const p of players) expect(p.building).toBeLessThan(TEST_MAP.count);
  });
});

describe("where players start", () => {
  test("each player starts in a building of their own, at full hit points", async () => {
    const { stub } = await newMatch(120);
    const { players } = await whereabouts(stub);
    const map = TEST_MAP;
    expect(new Set(players.map((p) => p.building)).size).toBe(TEST_PLAYERS);
    for (const p of players) {
      expect(p.building).toBeGreaterThanOrEqual(0);
      expect(p.building).toBeLessThan(map.count);
      expect(p.travelTo).toBeNull();
      expect(p.battleId).toBeNull();
      expect(p.hp).toBe(68); // attack 5, defense 4, stamina 3: 34 hit points
      expect(p.arrivedAt).toBe(clock.start());
    }
  });
});

describe("recovery of duel references", () => {
  test("a room that comes back leaves nobody in a duel whose row is gone", async () => {
    const { stub } = await newMatch(120);
    await putIn(stub, "a", at(1, 1));
    await putIn(stub, "b", at(1, 1));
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
    await putIn(stub, "a", at(1, 1));
    await putIn(stub, "b", at(1, 1));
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
    await putIn(stub, "a", at(1, 1));
    await putIn(stub, "b", at(1, 1));
    await runInDurableObject(stub, (room) => startDuels(room));
    await evictDurableObject(stub);
    const after = await whereabouts(stub);
    expect(after.battles).toBe(1);
    expect(after.players.filter((p) => p.battleId !== null).map((p) => p.id)).toEqual(["a", "b"]);
  });
});

describe("trips", () => {
  const map = TEST_MAP;
  const stepMs = 5_000;

  test("a trip takes 5 seconds a step, and the alarm is set for the arrival", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(0, 0));
    await travel(stub, "a", at(2, 0)); // two steps along the top row
    const a = (await whereabouts(stub)).players.find((p) => p.id === "a")!;
    expect(a).toMatchObject({ building: 0, travelTo: 2, arrivesAt: Date.now() + 2 * stepMs });
    expect((await inspect(stub)).alarm).toBe(Date.now() + 2 * stepMs);
  });

  test("a trip that arrives later than the alarm already set leaves the alarm alone", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(0, 0));
    await putIn(stub, "b", at(0, 0));
    await travel(stub, "a", at(1, 0)); // one step: the alarm is now 5 seconds away
    await travel(stub, "b", at(2, 0)); // two steps: later than that
    expect((await inspect(stub)).alarm).toBe(Date.now() + stepMs);
  });

  test("a trip that arrives sooner than the alarm already set moves the alarm earlier", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(0, 0));
    await putIn(stub, "b", at(0, 0));
    await travel(stub, "b", at(2, 0)); // two steps
    await travel(stub, "a", at(1, 0)); // one step: sooner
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
    await putIn(stub, "a", at(0, 0));
    await runInDurableObject(stub, async (room, state) => {
      (room as unknown as { alarms: { reset(): void } }).alarms.reset(); // as after a restart
      await storageDeleteAlarm(state.storage);
    });
    await travel(stub, "a", at(map.cols - 1, map.rows - 1)); // the far corner: arrives later than the match ends
    const a = (await whereabouts(stub)).players.find((p) => p.id === "a")!;
    expect(a.arrivesAt - Date.now()).toBeGreaterThan(6_000);
    expect((await inspect(stub)).alarm).toBe(Date.now() + 6_000);
  });

  test("the alarm completes a trip at its arrival time and not before", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(0, 0));
    await travel(stub, "a", at(1, 0));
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
    await putIn(stub, "a", at(0, 0));
    await travel(stub, "a", at(1, 1)); // one across and one down in a 4 × 3 grid
    const a = (await whereabouts(stub)).players.find((p) => p.id === "a")!;
    expect(a.arrivesAt - Date.now()).toBe(7_071);
    expect((await inspect(stub)).alarm).toBe(Date.now() + 7_071);
    clock.advance(7_070);
    await runDurableObjectAlarm(stub);
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")).toMatchObject({
      building: at(0, 0),
      travelTo: at(1, 1),
    });
    clock.advance(1);
    await runDurableObjectAlarm(stub);
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")).toMatchObject({
      building: at(1, 1),
      travelTo: null,
    });
  });

  test("a trip to the far corner takes the longest time", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(0, 0));
    await travel(stub, "a", at(map.cols - 1, map.rows - 1)); // the last building, in the far corner
    const a = (await whereabouts(stub)).players.find((p) => p.id === "a")!;
    expect(a.arrivesAt - Date.now()).toBe(travelDurationMs(distanceBetween(map, 0, map.count - 1), stepMs)); // across and down the whole grid
  });

  test("a stealth trip takes 1.5 times as long, is told only to the traveller, and is not in anyone's sync", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(0, 0));
    const broadcast: string[] = [];
    await runInDurableObject(stub, (room) => {
      const hub = (room as unknown as { hub: { broadcast(m: { type: string }): void } }).hub;
      const real = hub.broadcast.bind(hub);
      hub.broadcast = (m) => {
        broadcast.push(m.type);
        real(m);
      };
    });
    const { messages } = await recording(stub, async (room) => {
      const internals = room as unknown as Internals;
      await internals.requestTravel(internals.rosterRow("a")!, at(1, 0), Date.now(), true);
    });
    const a = (await whereabouts(stub)).players.find((p) => p.id === "a")!;
    expect(a.arrivesAt - Date.now()).toBe(stepMs * 1.5);
    expect(broadcast).not.toContain("TRIPS_STARTED");
    const own = messages.find((m) => m.type === "SELF_UPDATE" && m.ids[0] === "a")!;
    expect((own.self as { trip?: { stealth?: boolean } }).trip?.stealth).toBe(true);
    const synced = await runInDurableObject(stub, (room) =>
      (room as unknown as { currentTrips(): unknown[] }).currentTrips(),
    );
    expect(synced).toEqual([]);
    // It stays hidden after the room restarts, and still arrives on time.
    await evictDurableObject(stub);
    const again = await runInDurableObject(stub, (room) =>
      (room as unknown as { currentTrips(): unknown[] }).currentTrips(),
    );
    expect(again).toEqual([]);
    clock.advance(stepMs * 1.5);
    await runDurableObjectAlarm(stub);
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")).toMatchObject({
      building: at(1, 0),
      travelTo: null,
    });
  });

  test("a request to a building that does not exist, to the same building, or of the wrong type is ignored", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(3, 0));
    for (const bad of [map.count, -1, 3, 1.5, "4", null, undefined, Number.NaN, { x: 1 }]) await travel(stub, "a", bad);
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")).toMatchObject({ building: 3, travelTo: null });
  });

  test("a trip cannot be redirected while it is under way", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(0, 0));
    await travel(stub, "a", at(2, 0));
    await travel(stub, "a", at(3, 1));
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")).toMatchObject({ building: 0, travelTo: 2 });
  });

  test("nobody can set off from a duel", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(1, 1));
    await putIn(stub, "b", at(1, 1));
    await runInDurableObject(stub, (room) => startDuels(room));
    await travel(stub, "a", at(2, 1));
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")).toMatchObject({
      building: at(1, 1),
      travelTo: null,
    });
  });

  test("nobody can set off once the match is over", async () => {
    const { stub } = await parkedMatch(1);
    await breakD1(stub, true); // keeps the finished room from wiping itself, so it can still be asked
    clock.advance(61_000);
    await runDurableObjectAlarm(stub); // time limit: the match finishes
    expect((await inspect(stub)).match?.status).toBe("FINISHED");
    await putIn(stub, "a", at(0, 0));
    await travel(stub, "a", at(1, 0));
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")?.travelTo).toBeNull();
  });
});

describe("starting duels", () => {
  test("two players in the same building fight at once", async () => {
    const { stub } = await parkedMatch(1);
    clock.advance(30_000);
    await putIn(stub, "a", at(1, 1), Date.now() - 100);
    await putIn(stub, "b", at(1, 1));
    await runInDurableObject(stub, (room) => startDuels(room));
    const after = await whereabouts(stub);
    expect(after.battles).toBe(1);
    expect(after.players.map((p) => p.battleId !== null)).toEqual([true, true, false]);
  });

  test("a player who arrives where someone is waiting fights them at the moment of arrival", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(1, 1));
    await putIn(stub, "b", at(0, 1));
    await travel(stub, "b", at(1, 1));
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
    await putIn(stub, "a", at(1, 1));
    await putIn(stub, "b", at(1, 1));
    await putIn(stub, "c", at(1, 1), Date.now() + 1);
    await runInDurableObject(stub, (room) => startDuels(room));
    await runInDurableObject(stub, (_room, state) => {
      // Round 3 (Flee opens then), after a failed attempt by the first fighter, whose next attempt always works.
      state.storage.sql.exec(
        "UPDATE battles SET action1 = 'FLEE', action2 = NULL, round = 3, rounds_json = json_array(json_object('round', 2, 'failedFleeIds', json_array(player1_id)))",
      );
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

  test("two fighters who both flee in the same round leave without attacking and nobody loses", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(1, 1));
    await putIn(stub, "b", at(1, 1));
    await runInDurableObject(stub, (room) => startDuels(room));
    await runInDurableObject(stub, (_room, state) => {
      // Round 3, both have already failed once, so their next attempt always works.
      state.storage.sql.exec(
        "UPDATE battles SET action1 = 'FLEE', action2 = 'FLEE', round = 3, rounds_json = json_array(json_object('round', 2, 'failedFleeIds', json_array(player1_id, player2_id)))",
      );
    });
    await onlyWhereChanged(stub);
    clock.advance(120_000);
    await runDurableObjectAlarm(stub);
    const after = await whereabouts(stub);
    expect(after.battles).toBe(0);
    expect(after.players.filter((p) => p.id === "a" || p.id === "b").every((p) => p.battleId === null)).toBe(true);
    // Both set off at once, to different buildings next to the duel's.
    const [fleerA, fleerB] = ["a", "b"].map((id) => after.players.find((p) => p.id === id)!);
    expect(neighbours(TEST_MAP, at(1, 1))).toContain(fleerA.travelTo);
    expect(neighbours(TEST_MAP, at(1, 1))).toContain(fleerB.travelTo);
    expect(fleerA.travelTo).not.toBe(fleerB.travelTo);
  });

  test("a fighter with an active Nitro flees on a trip of two thirds of the time, a fighter without one at the normal time", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(1, 1));
    await putIn(stub, "b", at(1, 1));
    await runInDurableObject(stub, (room) => startDuels(room));
    await runInDurableObject(stub, (room, state) => {
      (room as unknown as { rosterCache: { clear(): void } }).rosterCache.clear();
      state.storage.sql.exec("UPDATE roster SET nitro_until = ? WHERE player_id = 'a'", Date.now() + 600_000);
      state.storage.sql.exec(
        "UPDATE battles SET action1 = 'FLEE', action2 = 'FLEE', round = 3, rounds_json = json_array(json_object('round', 2, 'failedFleeIds', json_array(player1_id, player2_id)))",
      );
    });
    await onlyWhereChanged(stub);
    clock.advance(120_000);
    await runDurableObjectAlarm(stub);
    const after = await whereabouts(stub);
    const [fleerA, fleerB] = ["a", "b"].map((id) => after.players.find((p) => p.id === id)!);
    const expected = (to: number, nitro: boolean) =>
      tripDurationMs(distanceBetween(TEST_MAP, at(1, 1), to), 5_000, { nitro });
    expect(fleerA.arrivesAt - Date.now()).toBe(expected(fleerA.travelTo!, true));
    expect(fleerB.arrivesAt - Date.now()).toBe(expected(fleerB.travelTo!, false));
  });

  test("a third player arriving at a building with a duel waits inside", async () => {
    const { stub } = await parkedMatch(120);
    // A fixed random source: with real dice the first duel could end inside the 5 seconds, and the arriver would then
    // fight its winner instead of waiting.
    await useRng(stub, seededRandom(1));
    await putIn(stub, "a", at(1, 1));
    await putIn(stub, "b", at(1, 1));
    await putIn(stub, "c", at(0, 1));
    await runInDurableObject(stub, (room) => startDuels(room));
    await travel(stub, "c", at(1, 1));
    clock.advance(5_000);
    await runDurableObjectAlarm(stub);
    const after = await whereabouts(stub);
    expect(after.battles).toBe(1);
    expect(after.players.find((p) => p.id === "c")).toMatchObject({
      building: at(1, 1),
      travelTo: null,
      battleId: null,
    });
  });

  describe("avoiding a duel that is running", () => {
    const DELAY_MS = 3_000;
    const oneStep = 5_000;

    test("a player who walked into a building with a duel and leaves before it ends takes 3 seconds longer", async () => {
      const { stub } = await parkedMatch(120);
      await useRng(stub, seededRandom(1));
      await putIn(stub, "a", at(1, 1));
      await putIn(stub, "b", at(1, 1));
      await putIn(stub, "c", at(0, 1));
      await runInDurableObject(stub, (room) => startDuels(room));
      await travel(stub, "c", at(1, 1));
      clock.advance(oneStep);
      await runDurableObjectAlarm(stub);
      const left = Date.now();
      await travel(stub, "c", at(0, 1));
      const c = (await whereabouts(stub)).players.find((p) => p.id === "c")!;
      expect(c.arrivesAt).toBe(left + oneStep + DELAY_MS);
    });

    test("nobody is delayed once the duel is over", async () => {
      const { stub } = await parkedMatch(120);
      await putIn(stub, "a", at(1, 1));
      await putIn(stub, "b", at(1, 1));
      await runInDurableObject(stub, (room) => startDuels(room));
      await putIn(stub, "c", at(1, 1)); // walked in while the duel ran
      await runInDurableObject(stub, (_room, state) => {
        state.storage.sql.exec("DELETE FROM battles"); // the duel is over
      });
      await travel(stub, "c", at(0, 1));
      const c = (await whereabouts(stub)).players.find((p) => p.id === "c")!;
      expect(c.arrivesAt).toBe(Date.now() + oneStep);
    });

    test("the delayed player is told, and nobody else is", async () => {
      const { stub } = await parkedMatch(120);
      await useRng(stub, seededRandom(1));
      await putIn(stub, "a", at(1, 1));
      await putIn(stub, "b", at(1, 1));
      await runInDurableObject(stub, (room) => startDuels(room));
      await putIn(stub, "c", at(1, 1));
      const sent = await recording(stub, async (room) => {
        const r = room as unknown as Internals;
        await r.requestTravel(r.rosterRow("c") as object, 4, Date.now());
      });
      expect(sent.messages.filter((m) => m.type === "TRAVEL_DELAYED")).toEqual([
        { ids: ["c"], type: "TRAVEL_DELAYED", ms: 3_000 },
      ]);
    });

    test("everyone is told, in the next batch, which buildings have a duel as it starts and ends", async () => {
      const { stub } = await parkedMatch(120);
      await putIn(stub, "a", at(1, 1));
      await putIn(stub, "b", at(1, 1));
      const told = await runInDurableObject(stub, (room, state) => {
        type Hub = { broadcast(m: { type: string; buildingIds?: number[] }): void };
        const r = room as unknown as { hub: Hub; flushTrips(): void; config: { tripAnnounceMs: number } };
        r.config = { ...r.config, tripAnnounceMs: 1_000 }; // batching is off by default; this test is about the batch
        const seen: (number[] | undefined)[] = [];
        const { broadcast } = r.hub;
        r.hub.broadcast = (m) => {
          if (m.type === "DUEL_BUILDINGS") seen.push(m.buildingIds);
          broadcast.call(r.hub, m as never);
        };
        startDuels(room);
        expect(seen).toEqual([]); // batched, not sent at once
        r.flushTrips();
        state.storage.sql.exec("DELETE FROM battles");
        (room as unknown as { announceDuelBuildings(): void }).announceDuelBuildings();
        r.flushTrips();
        r.hub.broadcast = broadcast;
        return seen;
      });
      expect(told).toEqual([[5], []]);
    });
  });

  test("players who arrive together are paired in the order they set off, not by id", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "c", at(3, 1));
    await travel(stub, "c", at(1, 1)); // two steps: c sets off first and arrives with a and b
    clock.advance(5_000);
    await putIn(stub, "a", at(0, 1));
    await putIn(stub, "b", at(2, 1));
    await travel(stub, "a", at(1, 1));
    await travel(stub, "b", at(1, 1));
    clock.advance(5_000);
    await runDurableObjectAlarm(stub);
    const after = await whereabouts(stub);
    expect(after.battles).toBe(1);
    // c, who set off first, fights a (the lower id of the other two); b waits. By id alone, a and b would fight.
    expect(after.players.filter((p) => p.battleId !== null).map((p) => p.id)).toEqual(["a", "c"]);
  });

  test("players in different buildings do not fight", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(1, 1));
    await putIn(stub, "b", at(2, 1));
    await putIn(stub, "c", at(3, 1));
    await runInDurableObject(stub, (room) => startDuels(room));
    expect((await whereabouts(stub)).battles).toBe(0);
  });

  test("no duel starts once the time limit has passed, so a match cannot be held open past it", async () => {
    const { stub } = await parkedMatch(1);
    clock.advance(61_000);
    await putIn(stub, "a", at(1, 1));
    await putIn(stub, "b", at(1, 1));
    await runInDurableObject(stub, (room) => startDuels(room));
    expect((await whereabouts(stub)).battles).toBe(0);
  });

  test("a player who is not connected can be fought, and nothing removes them from the map", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(1, 1));
    await putIn(stub, "b", at(1, 1));
    // Nobody is connected to this room, as in a real match where both have lost their connection.
    await runInDurableObject(stub, (room) => startDuels(room));
    expect((await whereabouts(stub)).battles).toBe(1);
    expect((await whereabouts(stub)).players.map((p) => p.building)).toContain(5);
  });
});
