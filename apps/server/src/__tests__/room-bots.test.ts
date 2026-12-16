/** Unit tests for the choices the room makes for the bots an admin adds (`room/bots.ts`). */
import { describe, expect, test } from "bun:test";
import { buildingMapFor } from "shared/building-map";
import type { Trip } from "shared/protocol";
import { seededRandom } from "../duel/random";
import { BotMemory, botPace, chooseAction, chooseDestination, chooseItem, dwellMs } from "../room/bots";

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

describe("chooseAction", () => {
  test("flees about one time in ten and attacks otherwise", () => {
    const rng = seededRandom(7);
    const picks = Array.from({ length: 2_000 }, () => chooseAction(rng));
    const flees = picks.filter((a) => a === "FLEE").length;
    expect(flees).toBeGreaterThan(120);
    expect(flees).toBeLessThan(280);
    expect(picks.every((a) => a === "FLEE" || a === "ATTACK")).toBe(true);
  });
});

describe("chooseItem", () => {
  const healthy = { mine: 40, theirs: 40, max: 80 };
  test("uses chicken when fleeing, and only then", () => {
    expect(chooseItem({ chicken: 1 }, "FLEE", healthy)).toBe("chicken");
    expect(chooseItem({ chicken: 1 }, "ATTACK", healthy)).toBeNull();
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
});

describe("BotMemory and chooseDestination", () => {
  const map = buildingMapFor(10, 6);
  const alive = new Set(["bot", "a", "b"]);

  test("remembers only each player's newest trip, and headedTo lists trips still under way", () => {
    const m = new BotMemory();
    m.observe(trip("a", 3, 100, 900));
    m.observe(trip("a", 5, 50, 800)); // older: ignored
    m.observe(trip("b", 7, 0, 100)); // already arrived by now = 500
    m.observe(trip("bot", 9, 0, 9_000)); // itself: ignored
    expect(m.headedTo("bot", alive, 500)).toEqual(new Set([3]));
  });

  test("the nearest opponent is somebody not already in the building it leaves", () => {
    const m = new BotMemory();
    m.observe(trip("a", 0));
    expect(m.nearestOpponent(map, "bot", 0, alive, seededRandom(1))).toBeNull();
    m.observe(trip("b", 4));
    expect(m.nearestOpponent(map, "bot", 0, alive, seededRandom(1))).toBe(4);
  });

  test("a bot never stays where it is, whether wandering or hunting", () => {
    const m = new BotMemory();
    m.observe(trip("a", 10));
    for (let seed = 1; seed < 100; seed++) {
      for (const hunting of [false, true]) {
        expect(chooseDestination(map, m, "bot", 0, alive, hunting, 0, seededRandom(seed))).not.toBe(0);
      }
    }
  });
});
