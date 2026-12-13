/** The screens' wording and the small decisions behind it. */
import { describe, expect, test } from "bun:test";
import { buildingMapFor } from "shared/building-map";
import {
  clockText,
  connectionStatusText,
  gainedText,
  gearText,
  hpText,
  inventoryText,
  isLowOnTime,
  itemText,
  itemUseText,
  matchStatusText,
  placeText,
  QUEUE_DROPPED_NOTICE,
  wasDroppedFromQueue,
  wholeHp,
} from "../screen-text";

describe("matchStatusText", () => {
  test("shows who is left, and never an internal match id", () => {
    expect(matchStatusText({ playersAlive: 5, playersTotal: 8 })).toBe("In a match · 5 of 8 players left");
    expect(matchStatusText(null)).toBe("In a match");
    expect(matchStatusText(undefined)).toBe("In a match");
    expect(matchStatusText(null)).not.toMatch(/overworld|na-/);
  });
});

describe("connectionStatusText", () => {
  test("says what the player needs to know in each state", () => {
    expect(connectionStatusText(true, false)).toBe("🟢 Connected");
    expect(connectionStatusText(false, false)).toBe("🔴 Reconnecting...");
    expect(connectionStatusText(false, true)).toBe("🟡 This match is open in another tab");
    expect(connectionStatusText(true, true)).toBe("🟢 Connected");
  });
});

describe("wasDroppedFromQueue", () => {
  test("only a queued player who is asked to choose again was dropped", () => {
    expect(wasDroppedFromQueue("lobby", "choose_stats")).toBe(true);
    expect(wasDroppedFromQueue("lobby", "lobby")).toBe(false);
    expect(wasDroppedFromQueue("lobby", "match")).toBe(false);
    expect(wasDroppedFromQueue(undefined, "choose_stats")).toBe(false); // first sign-in, or after leaving on purpose
    expect(wasDroppedFromQueue("choose_stats", "choose_stats")).toBe(false);
    expect(wasDroppedFromQueue("results", "choose_stats")).toBe(false);
  });

  test("the notice explains why and what to do", () => {
    expect(QUEUE_DROPPED_NOTICE).toContain("removed from the queue");
    expect(QUEUE_DROPPED_NOTICE).toContain("rejoin");
  });
});

describe("placeText", () => {
  const map = buildingMapFor(2);
  test("names the building, or the trip and its seconds left (never negative, rounded up)", () => {
    expect(placeText({ buildingId: 4, trip: null }, map, 0)).toBe("You are in building B2");
    const trip = { to: 7, arrivesAt: 10_000 };
    expect(placeText({ buildingId: null, trip }, map, 1_500)).toBe("On the road to C2 · arrives in 9 s");
    expect(placeText({ buildingId: null, trip }, map, 9_999)).toBe("On the road to C2 · arrives in 1 s");
    expect(placeText({ buildingId: null, trip }, map, 50_000)).toBe("On the road to C2 · arrives in 0 s");
  });

  test("before the first sync, or with no building yet, it says so", () => {
    expect(placeText(null, map, 0)).toBe("Finding your building…");
    expect(placeText({ buildingId: 1, trip: null }, null, 0)).toBe("Finding your building…");
    expect(placeText({ buildingId: null, trip: null }, map, 0)).toBe("Finding your building…");
  });
});

describe("hpText", () => {
  test("shows hit points from half-points, with a half when there is one, never below 0", () => {
    expect(hpText({ hpHalf: 38, maxHpHalf: 38 })).toBe("HP 19 / 19");
    expect(hpText({ hpHalf: 19, maxHpHalf: 38 })).toBe("HP 9.5 / 19");
    expect(hpText({ hpHalf: -3, maxHpHalf: 38 })).toBe("HP 0 / 19");
    expect(hpText(null)).toBe("");
  });
});

describe("items", () => {
  test("gear is shown as the bonuses the player has", () => {
    expect(gearText({ weaponBonus: 2, armorBonus: 0 })).toBe("Weapon +2 · Armor +0");
    expect(gearText(null)).toBe("");
  });

  test("the inventory lists what is carried in a fixed order, and says none when empty", () => {
    expect(inventoryText({ haste: 1, heal_minor: 2 })).toBe("Minor heal ×2, Haste ×1");
    expect(inventoryText({ chicken: 3, heal_large: 1 })).toBe("Large heal ×1, Chicken ×3");
    expect(inventoryText({})).toBe("none");
    expect(inventoryText({ haste: 0 })).toBe("none");
    expect(inventoryText(undefined)).toBe("none");
  });

  test("what the player picked up is named, and a duel's loot is told apart from a building's", () => {
    expect(itemText({ kind: "weapon", bonus: 2 })).toBe("Weapon +2");
    expect(itemText({ kind: "armor", bonus: 1 })).toBe("Armor +1");
    expect(itemText({ kind: "heal_medium", bonus: 0 })).toBe("Medium heal");
    const items = [
      { kind: "weapon", bonus: 3 },
      { kind: "chicken", bonus: 0 },
    ] as const;
    expect(gainedText("building", items)).toBe("Found Weapon +3, Chicken");
    expect(gainedText("defeated", items)).toBe("Looted Weapon +3, Chicken");
  });

  test("a use is worded with what it restored, in whole and half hit points", () => {
    expect(itemUseText("Ann", { kind: "heal_minor", healedHalf: 5 })).toBe("Ann used Minor heal (+2.5 HP)");
    expect(itemUseText("Ann", { kind: "heal_large", healedHalf: 12 })).toBe("Ann used Large heal (+6 HP)");
    expect(itemUseText("Bob", { kind: "haste", healedHalf: 0 })).toBe("Bob used Haste");
    expect(itemUseText("Bob", { kind: "heal_minor", healedHalf: 0 })).toBe("Bob used Minor heal");
  });
});

describe("the match clock", () => {
  test("minutes and seconds, counting a started second as not yet gone, and never below zero", () => {
    expect(clockText(20 * 60_000)).toBe("20:00");
    expect(clockText(872_000)).toBe("14:32");
    expect(clockText(871_001)).toBe("14:32");
    expect(clockText(61_000)).toBe("1:01");
    expect(clockText(5_000)).toBe("0:05");
    expect(clockText(1)).toBe("0:01");
    expect(clockText(0)).toBe("0:00");
    expect(clockText(-4_000)).toBe("0:00");
  });

  test("the last two minutes are the warning", () => {
    expect(isLowOnTime(2 * 60_000 + 1)).toBe(false);
    expect(isLowOnTime(2 * 60_000)).toBe(true);
    expect(isLowOnTime(0)).toBe(true);
    expect(isLowOnTime(-1_000)).toBe(true);
  });
});

describe("wholeHp", () => {
  test("hit points beside a health bar are whole numbers, rounded down, and never negative", () => {
    expect(wholeHp(38)).toBe(19);
    expect(wholeHp(17)).toBe(8); // 8.5
    expect(wholeHp(1)).toBe(0); // 0.5: alive, but shown as 0
    expect(wholeHp(0)).toBe(0);
    expect(wholeHp(-6)).toBe(0);
  });
});
