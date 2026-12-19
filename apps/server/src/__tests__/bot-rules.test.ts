/** Unit tests for the choices every bot makes, the test bots and the ones the room plays for an admin (`shared/bot-moves.ts`). */
import { describe, expect, test } from "bun:test";
import {
  BuildingStay,
  botPace,
  chooseAction,
  chooseDestination,
  chooseItem,
  chooseRocketTarget,
  dwellMs,
  incomingWaitMs,
  planDeparture,
  TripMemory,
  wantsToFlee,
} from "shared/bot-moves";
import { buildingMapFor, stepsBetween } from "shared/building-map";
import type { Trip } from "shared/protocol";
import { seededRandom } from "../duel/random";

const trip = (playerId: string, to: number, departedAt = 0, arrivesAt = 5_000): Trip =>
  ({ playerId, from: 0, to, departedAt, arrivesAt }) as Trip;

describe("botPace and dwellMs", () => {
  test("the pace is 1 in production and 0.1 at the fast pace", () => {
    expect(botPace(5_000)).toBe(1);
    expect(botPace(500)).toBeCloseTo(0.1);
  });

  test("a stay is 1 to 2 s or 3 to 8 s, scaled by the pace", () => {
    const rng = seededRandom(1);
    for (let i = 0; i < 300; i++) {
      const ms = dwellMs(rng, 1);
      expect((ms >= 1_000 && ms <= 2_000) || (ms >= 3_000 && ms <= 8_000)).toBe(true);
      expect(dwellMs(seededRandom(i), 0.1)).toBeCloseTo(dwellMs(seededRandom(i), 1) * 0.1);
    }
  });
});

describe("chooseAction and wantsToFlee", () => {
  const sit = (mineHalf: number, hunting: boolean, failedFleeLastRound = false) => ({
    mineHalf,
    maxHalf: 80,
    hunting,
    failedFleeLastRound,
  });

  test("a hunter never wants to flee, any other bot only below 50% of its hit points", () => {
    expect(wantsToFlee(sit(1, true))).toBe(false);
    expect(wantsToFlee(sit(1, true, true))).toBe(false); // not even after a failed flee
    expect(wantsToFlee(sit(39, false))).toBe(true);
    expect(wantsToFlee(sit(40, false))).toBe(false);
    expect(wantsToFlee(sit(30, false))).toBe(true);
  });

  test("a bot only flees from round 3, and attacks before it however hurt it is", () => {
    expect(chooseAction(1, sit(1, false))).toBe("ATTACK");
    expect(chooseAction(2, sit(1, false))).toBe("ATTACK");
    expect(chooseAction(3, sit(1, false))).toBe("FLEE");
    expect(chooseAction(9, sit(70, false))).toBe("ATTACK");
    expect(chooseAction(9, sit(1, true))).toBe("ATTACK"); // a hunter never flees
  });

  test("a bot whose flee failed last round flees again, at any health, and uses no random numbers", () => {
    expect(chooseAction(4, sit(80, false, true))).toBe("FLEE");
    expect(chooseAction(2, sit(80, false, true))).toBe("ATTACK"); // (a failure cannot happen before round 3)
  });
});

describe("chooseItem", () => {
  const healthy = { mine: 40, theirs: 40, max: 80 };
  test("uses chicken when fleeing, and only then", () => {
    expect(chooseItem({ chicken: 1 }, "FLEE", healthy)).toBe("chicken");
    expect(chooseItem({ chicken: 1 }, "ATTACK", healthy)).toBeNull();
  });
  test("uses chicken whenever it wants to flee, even in a round it cannot choose Flee yet", () => {
    expect(chooseItem({ chicken: 1 }, "ATTACK", healthy, true)).toBe("chicken");
    expect(chooseItem({ chicken: 1, heal_large: 1 }, "ATTACK", { mine: 10, theirs: 40, max: 80 }, true)).toBe(
      "chicken",
    );
    expect(chooseItem({ chicken: 1 }, "ATTACK", healthy, false)).toBeNull();
  });
  test("uses the biggest heal it has when below half its hit points", () => {
    const hurt = { mine: 20, theirs: 40, max: 80 };
    expect(chooseItem({ heal_minor: 1, heal_large: 1 }, "ATTACK", hurt)).toBe("heal_large");
    expect(chooseItem({ heal_minor: 1 }, "ATTACK", hurt)).toBe("heal_minor");
    expect(chooseItem({ heal_large: 1 }, "ATTACK", healthy)).toBeNull();
  });
  test("uses haste when behind, and nothing when it has no items", () => {
    expect(chooseItem({ haste: 1 }, "ATTACK", { mine: 30, theirs: 40, max: 80 })).toBe("haste");
    expect(chooseItem({ haste: 1 }, "ATTACK", { mine: 40, theirs: 30, max: 80 })).toBeNull();
    expect(chooseItem({}, "FLEE", healthy)).toBeNull();
  });
  test("never uses haste in a round it flees, because haste would force an Attack", () => {
    expect(chooseItem({ haste: 1 }, "FLEE", { mine: 30, theirs: 40, max: 80 })).toBeNull();
  });
});

describe("TripMemory and chooseDestination", () => {
  const map = buildingMapFor(10, 6);
  const alive = new Set(["bot", "a", "b"]);
  const isIn = (t: { playerId: string }) => alive.has(t.playerId);

  test("remembers only each player's newest trip, and headedTo lists trips still under way", () => {
    const m = new TripMemory();
    m.observe(trip("a", 3, 100, 900));
    m.observe(trip("a", 5, 50, 800)); // older: ignored
    m.observe(trip("b", 7, 0, 100)); // already arrived by now = 500
    m.observe(trip("bot", 9, 0, 9_000)); // itself: ignored
    expect(m.headedTo("bot", isIn, 500)).toEqual(new Set([3]));
  });

  test("the nearest opponent is somebody not already in the building it leaves", () => {
    const m = new TripMemory();
    m.observe(trip("a", 0));
    expect(m.nearestOpponent(map, "bot", 0, isIn, seededRandom(1))).toBeNull();
    m.observe(trip("b", 4));
    expect(m.nearestOpponent(map, "bot", 0, isIn, seededRandom(1))).toBe(4);
  });

  test("a bot fires a rocket only at the building of the nearest known player, and only within range", () => {
    const m = new TripMemory();
    expect(chooseRocketTarget(map, m, "bot", 0, isIn, seededRandom(1))).toBeNull(); // nobody known
    m.observe(trip("a", 4)); // building 4 is three steps from 0 on this map? use the map to decide
    const steps = stepsBetween(map, 0, 4);
    expect(chooseRocketTarget(map, m, "bot", 0, isIn, seededRandom(1))).toBe(steps <= 2 ? 4 : null);
    m.observe(trip("b", 1));
    expect(chooseRocketTarget(map, m, "bot", 0, isIn, seededRandom(1))).toBe(1); // one step away: the nearest
  });

  test("a bot never stays where it is, whether wandering or hunting", () => {
    const m = new TripMemory();
    m.observe(trip("a", 10));
    for (let seed = 1; seed < 100; seed++) {
      for (const hunting of [false, true]) {
        expect(chooseDestination(map, m, "bot", 0, isIn, hunting, 0, seededRandom(seed)).to).not.toBe(0);
      }
    }
  });

  test("a hunter reports the building it chases, and players who are out are not chased", () => {
    const m = new TripMemory();
    m.observe(trip("a", 4));
    m.observe(trip("out", 2));
    const chase = chooseDestination(map, m, "bot", 0, isIn, true, 0, seededRandom(1));
    expect(chase.target).toBe(4);
    expect(chooseDestination(map, m, "bot", 0, isIn, false, 0, seededRandom(1)).target).toBeNull();
  });
});

describe("BuildingStay", () => {
  /** Always draws the shortest regular wait: 1 s. */
  const shortest = { nextInt: () => 0 };

  test("the regular wait is drawn at the first look only, and the bot is due when it ends", () => {
    const stay = new BuildingStay();
    expect(stay.dueAt).toBeNull();
    expect(stay.isDue(10_000)).toBe(false);
    expect(stay.look(1_000, shortest, 1, null)).toEqual({ arrivedStayMs: 1_000 });
    expect(stay.look(1_500, shortest, 1, null)).toEqual({}); // no second draw
    expect(stay.dueAt).toBe(2_000);
    expect(stay.isDue(1_999)).toBe(false);
    expect(stay.isDue(2_000)).toBe(true);
  });

  test("the wait is scaled by the pace, and so is the hold", () => {
    const stay = new BuildingStay();
    stay.look(0, shortest, 0.1, 5_000);
    expect(incomingWaitMs(1)).toBe(11_000);
    expect(incomingWaitMs(0.1)).toBe(1_100);
    expect(stay.dueAt).toBe(1_100);
  });

  test("a hold replaces the regular wait and is not added to it", () => {
    const stay = new BuildingStay();
    stay.look(0, shortest, 1, null); // regular wait ends at 1 s
    expect(stay.look(500, shortest, 1, 5_000)).toEqual({ heldMs: 11_000 });
    expect(stay.dueAt).toBe(11_500); // 11 s from when it heard, not 1 s plus 11 s
    expect(stay.isDue(5_000)).toBe(false); // the announced arrival is no reason to leave
  });

  test("the hold is set once: later arrivals do not extend it", () => {
    const stay = new BuildingStay();
    stay.look(0, shortest, 1, 3_000);
    expect(stay.look(4_000, shortest, 1, 9_000)).toEqual({});
    expect(stay.dueAt).toBe(11_000);
  });

  test("forget starts the next building afresh", () => {
    const stay = new BuildingStay();
    stay.look(0, shortest, 1, 3_000);
    stay.forget();
    expect(stay.dueAt).toBeNull();
    expect(stay.look(20_000, shortest, 1, null)).toEqual({ arrivedStayMs: 1_000 });
    expect(stay.dueAt).toBe(21_000);
  });
});

describe("planDeparture", () => {
  const map = buildingMapFor(20, 6);
  const isIn = () => true;

  test("a hunter with a rocket and a nitro fires at a player in range and uses the nitro; a wanderer does neither", () => {
    const m = new TripMemory();
    m.observe(trip("a", 1)); // one step from building 0, which is within the rocket's range
    const carries = { hasRocket: true, hasNitro: true };
    const hunter = planDeparture(map, m, "bot", 0, isIn, true, 0, seededRandom(1), carries);
    expect(hunter).toMatchObject({ rocketAt: 1, useNitro: true, to: 1, target: 1 });
    const wanderer = planDeparture(map, m, "bot", 0, isIn, false, 0, seededRandom(1), carries);
    expect(wanderer).toMatchObject({ rocketAt: null, useNitro: false, target: null });
  });

  test("without a rocket or a nitro a hunter just travels", () => {
    const m = new TripMemory();
    m.observe(trip("a", 1));
    expect(
      planDeparture(map, m, "bot", 0, isIn, true, 0, seededRandom(1), { hasRocket: false, hasNitro: false }),
    ).toMatchObject({ rocketAt: null, useNitro: false, to: 1 });
  });
});
