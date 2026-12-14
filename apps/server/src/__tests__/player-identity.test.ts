/**
 * Unit tests for the player-identity helpers: the forwarded player id, bot accounts and the stats a player chooses.
 */

import { describe, expect, test } from "bun:test";
import { isBotEmail, parseChosenStats, parsePlayerIdHeader } from "../player-identity";

describe("player id header validation", () => {
  test("accepts a normal id", () => {
    expect(parsePlayerIdHeader("3f2c1b7a-9d4e-4f6a-8c1d-2b5e7a9c0d1e")).toBe("3f2c1b7a-9d4e-4f6a-8c1d-2b5e7a9c0d1e");
  });

  test("rejects a missing, empty or oversized id", () => {
    expect(parsePlayerIdHeader(null)).toBeNull();
    expect(parsePlayerIdHeader("")).toBeNull();
    expect(parsePlayerIdHeader("x".repeat(65))).toBeNull();
    expect(parsePlayerIdHeader("x".repeat(64))).toBe("x".repeat(64));
  });
});

describe("bot accounts (isBotEmail)", () => {
  test("the seeded bots' addresses are bots, whatever their case", () => {
    expect(isBotEmail("loadbot7@example.test")).toBe(true);
    expect(isBotEmail(" Bot@Example.TEST ")).toBe(true);
  });

  test("a real address is not, nor is one that merely mentions the test domain", () => {
    expect(isBotEmail("someone@gmail.com")).toBe(false);
    expect(isBotEmail("example.test@gmail.com")).toBe(false);
    expect(isBotEmail("a@notexample.test")).toBe(false);
  });
});

describe("stats chosen for a game", () => {
  const gear = { weaponBonus: 7, armorBonus: 5 };

  test("accepts every build, adds the gear and drops unknown fields", () => {
    for (const [attack, defense, stamina] of [
      [5, 4, 3],
      [5, 3, 4],
      [4, 5, 3],
      [4, 3, 5],
      [3, 5, 4],
      [3, 4, 5],
      [4, 4, 4],
    ]) {
      expect(parseChosenStats({ attack, defense, stamina, extra: 1 }, gear)).toEqual({
        attack,
        defense,
        stamina,
        ...gear,
      });
    }
  });

  test("rejects 0/0/0, other arrays, impossible values and non-objects", () => {
    expect(parseChosenStats(null, gear)).toBeNull();
    expect(parseChosenStats("5/4/3", gear)).toBeNull();
    expect(parseChosenStats({ attack: 0, defense: 0, stamina: 0 }, gear)).toBeNull();
    expect(parseChosenStats({ attack: 5, defense: 5, stamina: 3 }, gear)).toBeNull();
    expect(parseChosenStats({ attack: 4.5, defense: 4, stamina: 3.5 }, gear)).toBeNull();
    expect(parseChosenStats({ attack: "4", defense: 4, stamina: 4 }, gear)).toBeNull();
    expect(parseChosenStats({ attack: 5, defense: 4 }, gear)).toBeNull();
  });

  test("rejects gear outside 0–7 weapon and 0–5 armor", () => {
    const ok = { attack: 5, defense: 4, stamina: 3 };
    expect(parseChosenStats(ok, { weaponBonus: 8, armorBonus: 0 })).toBeNull();
    expect(parseChosenStats(ok, { weaponBonus: 0, armorBonus: 6 })).toBeNull();
    expect(parseChosenStats(ok, { weaponBonus: -1, armorBonus: 0 })).toBeNull();
  });
});
