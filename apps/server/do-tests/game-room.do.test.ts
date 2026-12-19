/**
 * GameRoom tests that run inside the Workers runtime (see `vitest.config.mts`), with a controlled clock and no
 * sockets. They cover what a client cannot reach: the room starting from the lobby's request, recovering after the
 * runtime evicts it, its alarm ending the match by forfeit or by time, and the result reaching D1 even when D1 is
 * down at first. The duel rounds and the socket traffic are covered by the integration tests.
 */

import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { BuildingStay, HUNT_ALL_AFTER_MS, HUNT_HALF_AFTER_MS } from "shared/bot-moves";
import { distanceBetween, tripDurationMs } from "shared/building-map";
import { describe, expect, test, vi } from "vitest";
import { d1Run, storageDeleteAlarm } from "../src/cf-async";
import type { GameRoom } from "../src/game-room";
import { createDuelFighters, type Duelist } from "../src/room/duels";
import { useFakeClock } from "./clock";
import {
  at,
  breakD1,
  FINALIZE_RETRY_MS,
  inspect,
  mapFor,
  NO_SHOW_MS,
  newMatch,
  PARKED,
  parkedMatch,
  player,
  putIn,
  recordedMatch,
  type Spied,
  startDuels,
  travel,
} from "./room-support";

const clock = useFakeClock();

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

  test("a message that arrives after the room has wiped itself is ignored", async () => {
    const { stub } = await newMatch(120);
    clock.advance(NO_SHOW_MS + 1_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const socket = { deserializeAttachment: () => ({ playerId: "a" }), close: () => {}, readyState: 1 };
    await runInDurableObject(stub, async (room) => {
      // Without the check the room reads a table it has dropped and the call throws.
      await room.webSocketMessage(socket as unknown as WebSocket, JSON.stringify({ type: "TRAVEL", to: 1 }));
    });
    expect((await inspect(stub)).tables).toEqual([]);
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

describe("a duel round that cannot be resolved", () => {
  test("is logged with its duel's id, not swallowed, and does not stop the rest of the alarm", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "b", PARKED[0]);
    await runInDurableObject(stub, (room) => startDuels(room));
    const battleId = await runInDurableObject(
      stub,
      (_room, state) => state.storage.sql.exec("SELECT id FROM battles").one().id as string,
    );
    await runInDurableObject(stub, (room) => {
      (room as unknown as { advanceDuelLocked(id: string): Promise<void> }).advanceDuelLocked = async () => {
        throw new Error("the round failed");
      };
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    clock.advance(60_000);
    await runDurableObjectAlarm(stub);
    const lines = logged.mock.calls.map((c) => c.map(String).join(" "));
    logged.mockRestore();
    expect(lines.some((l) => l.includes(battleId) && l.includes("the round failed"))).toBe(true);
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
    await putIn(stub, "a", at(0, 0));
    vi.setSystemTime(Math.floor(Date.now() / TICK) * TICK + 10); // 10 ms into a tick
    await travel(stub, "a", at(1, 0));
    const arrival = Date.now() + stepMs;
    const alarm = (await inspect(stub)).alarm!;
    expect(alarm % TICK).toBe(0);
    expect(alarm).toBeGreaterThanOrEqual(arrival);
    expect(alarm - arrival).toBeLessThan(TICK);
  });

  test("arrivals that fall in the same tick are completed by one alarm", async () => {
    const { stub } = await tickingMatch();
    await putIn(stub, "a", at(0, 0));
    await putIn(stub, "b", at(0, 0));
    vi.setSystemTime(Math.floor(Date.now() / TICK) * TICK + 10);
    await travel(stub, "a", at(1, 0));
    vi.setSystemTime(Date.now() + 30); // 30 ms later, still in the same tick
    await travel(stub, "b", at(1, 0));
    const alarm = (await inspect(stub)).alarm!;
    // Both arrivals are due by the time of that one alarm.
    vi.setSystemTime(alarm);
    await runDurableObjectAlarm(stub);
    // An arrival into an empty building is not written, so ask the room, not the table.
    const placed = (id: string) => runInDurableObject(stub, (room) => (room as unknown as Spied).rosterRow(id));
    expect(await placed("a")).toMatchObject({ buildingId: 1, travelTo: null });
    expect(await placed("b")).toMatchObject({ buildingId: 1, travelTo: null });
  });

  test("with no tick the alarm is set for the arrival itself", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(0, 0));
    vi.setSystemTime(Math.floor(Date.now() / TICK) * TICK + 10);
    await travel(stub, "a", at(1, 0));
    expect((await inspect(stub)).alarm).toBe(Date.now() + stepMs);
  });
});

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

describe("bots an admin added", () => {
  let botMatches = 0;
  const botMatch = async (bots = 2) => {
    const matchId = `na-0000000b0b${String(++botMatches).padStart(2, "0")}`;
    await d1Run(env.DB, {
      sql: "INSERT INTO matches (id, region, status, created_at) VALUES (?, 'na', 'ACTIVE', ?)",
      params: [matchId, Date.now()],
    });
    const stub = env.GAME_ROOM.get(env.GAME_ROOM.idFromName(matchId));
    await stub.initMatch({
      matchId,
      region: "na",
      players: [
        player("a"),
        ...Array.from({ length: bots }, (_, i) => ({ ...player(`bot-${i + 1}`), bot: true as const })),
      ],
      maxMinutes: 120,
    });
    return stub;
  };
  const rows = (stub: DurableObjectStub<GameRoom>) =>
    runInDurableObject(
      stub,
      (_room, state) =>
        state.storage.sql
          .exec("SELECT player_id AS id, is_bot AS bot, absent_since AS absent FROM roster ORDER BY player_id")
          .toArray() as { id: string; bot: number; absent: number | null }[],
    );

  test("are marked in the roster, are never absent, and the room wakes for their first move", async () => {
    const stub = await botMatch();
    const roster = await rows(stub);
    expect(roster.map((r) => [r.id, r.bot])).toEqual([
      ["a", 0],
      ["bot-1", 1],
      ["bot-2", 1],
    ]);
    expect(roster.filter((r) => r.bot).every((r) => r.absent === null)).toBe(true);
    expect(roster.find((r) => r.id === "a")?.absent).not.toBeNull();
    expect((await inspect(stub)).alarm).toBeLessThan(clock.start() + NO_SHOW_MS);
  });

  test("room bots duel with 5 attack and 5 defense dice, which the stored fighter carries and only the room knows", async () => {
    const stub = await botMatch();
    const fighters = await runInDurableObject(stub, (room) => {
      const duelist = (room as unknown as { duelist(id: string): Duelist | null }).duelist.bind(room);
      return createDuelFighters(duelist("bot-1")!, duelist("a")!);
    });
    expect(fighters.map((f) => f.attackDice)).toEqual([5, undefined]);
    expect(fighters.map((f) => f.defenseDice)).toEqual([5, undefined]);
  });

  test("a room bot's Attack in round 1 is not stored (no choice means Attack), and neither is the human's", async () => {
    const stub = await botMatch();
    await putIn(stub, "a", PARKED[0]);
    await putIn(stub, "bot-1", PARKED[0]);
    await runInDurableObject(stub, (room) => startDuels(room));
    const battle = await runInDurableObject(
      stub,
      (_room, state) =>
        state.storage.sql.exec("SELECT player1_id AS p1, action1, action2 FROM battles").one() as {
          p1: string;
          action1: string | null;
          action2: string | null;
        },
    );
    const [bot, human] = battle.p1 === "bot-1" ? [battle.action1, battle.action2] : [battle.action2, battle.action1];
    expect(bot).toBeNull(); // round 1: flee is not open yet, so the bot attacks, which needs no write
    expect(human).toBeNull();
  });

  test("are not forfeited when the human no-show deadline passes", async () => {
    const stub = await botMatch();
    clock.advance(NO_SHOW_MS + 1_000);
    await runDurableObjectAlarm(stub);
    const placed = (await inspect(stub)).roster;
    expect(placed.find((r) => r.id === "a")?.place).not.toBeNull();
    expect(placed.filter((r) => r.id.startsWith("bot-")).every((r) => r.place === null)).toBe(true);
  });

  describe("hunting", () => {
    // The human is known to be heading for the building next to the one the two bots stand in (two neighbours in the
    // middle of the map of the six-player room, and in the second row of the three-player map). A hunter goes straight
    // there. A wanderer keeps out of a building somebody is heading for, so it never does.
    const BIG = mapFor(6);
    const FROM = at(1, 2, BIG);
    const TARGET = at(2, 2, BIG);
    const SMALL = { from: at(1, 1), to: at(2, 1) };
    type BotInternals = {
      runBots(now: number): void;
      botHunterHalf: Map<string, boolean>;
      botStays: Map<string, BuildingStay>;
      botMemory: { observe(trip: object): void; lastTrip: Map<string, unknown> };
    };

    /** A stay whose regular wait ended a minute ago, so the bot sets off at its next look unless it is holding. */
    const dueStay = (now: number) => {
      const stay = new BuildingStay();
      stay.look(now - 60_000, { nextInt: () => 0 }, 1, null);
      return stay;
    };

    /** Where bot-1 (drew the hunting half) and bot-2 (did not) set off for, `elapsedMs` into the match. */
    const setOff = async (stub: DurableObjectStub<GameRoom>, elapsedMs: number, at = { from: FROM, to: TARGET }) => {
      vi.setSystemTime(clock.start() + elapsedMs);
      const now = Date.now();
      for (const id of ["bot-1", "bot-2"]) await putIn(stub, id, at.from, now - 60_000);
      return runInDurableObject(stub, (room, state) => {
        const r = room as unknown as BotInternals;
        r.botHunterHalf.set("bot-1", true);
        r.botHunterHalf.set("bot-2", false);
        for (const id of ["bot-1", "bot-2"]) r.botStays.set(id, dueStay(now));
        r.botMemory.lastTrip.clear(); // the bots' own earlier trips are heard of too, and would draw a hunter elsewhere
        r.botMemory.observe({
          playerId: "a",
          username: "Name-a",
          from: 0,
          to: at.to,
          departedAt: now,
          arrivesAt: now + 5_000,
        });
        r.runBots(now);
        const to = (id: string) =>
          (
            state.storage.sql.exec("SELECT travel_to AS t FROM roster WHERE player_id = ?", id).toArray()[0] as {
              t: number | null;
            }
          ).t;
        return { half: to("bot-1"), rest: to("bot-2") };
      });
    };

    test("none hunt before 3 minutes, half from 3 minutes, all from 6 minutes", async () => {
      const stub = await botMatch(5);
      const before3 = await setOff(stub, HUNT_HALF_AFTER_MS - 1_000);
      expect(before3.half).not.toBeNull();
      expect(before3.half).not.toBe(TARGET);
      expect(before3.rest).not.toBeNull();
      expect(before3.rest).not.toBe(TARGET);

      expect(await setOff(stub, HUNT_HALF_AFTER_MS)).toMatchObject({ half: TARGET });
      expect((await setOff(stub, HUNT_HALF_AFTER_MS)).rest).not.toBe(TARGET);

      expect((await setOff(stub, HUNT_ALL_AFTER_MS - 1_000)).rest).not.toBe(TARGET);
      expect(await setOff(stub, HUNT_ALL_AFTER_MS)).toEqual({ half: TARGET, rest: TARGET });
    });

    test("a hunting bot with a nitro uses it and sets off on a trip of two thirds of the time", async () => {
      const stub = await botMatch(5);
      await runInDurableObject(stub, (room, state) => {
        state.storage.sql.exec(
          "INSERT INTO items (id, kind, value, owner_id, building_id) VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM items), 'nitro', 0, 'bot-1', NULL)",
        );
        (room as unknown as { items: { clear(): void } }).items.clear();
      });
      expect(await setOff(stub, HUNT_ALL_AFTER_MS)).toEqual({ half: TARGET, rest: TARGET });
      const trips = await runInDurableObject(stub, (_room, state) =>
        state.storage.sql
          .exec("SELECT player_id AS id, arrives_at - departed_at AS ms FROM roster WHERE player_id LIKE 'bot-%'")
          .toArray(),
      );
      const normal = tripDurationMs(distanceBetween(BIG, FROM, TARGET), 5_000);
      expect(trips.find((t) => t.id === "bot-1")?.ms).toBe(Math.round((normal * 2) / 3));
      expect(trips.find((t) => t.id === "bot-2")?.ms).toBe(normal);
    });

    test("a hunter waits for a player heading its way, for 11 seconds, while a wanderer sets off at once", async () => {
      const stub = await botMatch(5);
      vi.setSystemTime(clock.start() + HUNT_HALF_AFTER_MS);
      const now = Date.now();
      for (const id of ["bot-1", "bot-2"]) await putIn(stub, id, FROM, now - 60_000);
      const run = (at: number) =>
        runInDurableObject(stub, (room, state) => {
          const r = room as unknown as BotInternals;
          r.runBots(at);
          const to = (id: string) =>
            (
              state.storage.sql.exec("SELECT travel_to AS t FROM roster WHERE player_id = ?", id).toArray()[0] as {
                t: number | null;
              }
            ).t;
          return { half: to("bot-1"), rest: to("bot-2") };
        });
      await runInDurableObject(stub, (room) => {
        const r = room as unknown as BotInternals;
        r.botHunterHalf.set("bot-1", true);
        r.botHunterHalf.set("bot-2", false);
        for (const id of ["bot-1", "bot-2"]) r.botStays.set(id, dueStay(now));
        r.botMemory.lastTrip.clear();
        // Somebody is heading for the building the two bots stand in.
        r.botMemory.observe({
          playerId: "a",
          username: "Name-a",
          from: 0,
          to: FROM,
          departedAt: now,
          arrivesAt: now + 5_000,
        });
      });
      const first = await run(now);
      expect(first.half).toBeNull(); // the hunter waits
      expect(first.rest).not.toBeNull(); // the wanderer does not
      // The hold lasts 11 s from the first look, and does not end when the arrival is due (5 s).
      expect((await run(now + 10_999)).half).toBeNull();
      expect((await run(now + 11_000)).half).not.toBeNull();
    });

    test("all hunt at any time once three players or fewer are left", async () => {
      const stub = await botMatch(2); // a, bot-1 and bot-2: three alive
      expect(await setOff(stub, 1_000, SMALL)).toEqual({ half: SMALL.to, rest: SMALL.to });
    });
  });
});
