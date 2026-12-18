/** Unit tests for the choices every bot makes, the test bots and the ones the room plays for an admin (`shared/bot-moves.ts`). */
import { describe, expect, test } from "bun:test";
import {
  botPace,
  chooseAction,
  chooseDestination,
  chooseItem,
  chooseRocketTarget,
  dwellMs,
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

  test("a hunter wants to flee only below 25% of its hit points, any other bot below 50%", () => {
    expect(wantsToFlee(sit(19, true))).toBe(true);
    expect(wantsToFlee(sit(20, true))).toBe(false); // exactly 25% is not below
    expect(wantsToFlee(sit(39, false))).toBe(true);
    expect(wantsToFlee(sit(40, false))).toBe(false);
    expect(wantsToFlee(sit(30, true))).toBe(false); // a hunter at 37% keeps fighting, a non-hunter would flee
    expect(wantsToFlee(sit(30, false))).toBe(true);
  });

  test("a bot only flees from round 3, and attacks before it however hurt it is", () => {
    expect(chooseAction(1, sit(1, false))).toBe("ATTACK");
    expect(chooseAction(2, sit(1, false))).toBe("ATTACK");
    expect(chooseAction(3, sit(1, false))).toBe("FLEE");
    expect(chooseAction(9, sit(70, false))).toBe("ATTACK");
  });

  test("a bot whose flee failed last round flees again, at any health, and uses no random numbers", () => {
    expect(chooseAction(4, sit(80, true, true))).toBe("FLEE");
    expect(chooseAction(2, sit(80, true, true))).toBe("ATTACK"); // (a failure cannot happen before round 3)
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
