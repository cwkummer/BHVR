/** The screens' wording and the small decisions behind it. */
import { describe, expect, test } from "bun:test";
import {
  clockText,
  connectionStatusText,
  duelHintText,
  foundPopupVisible,
  halfText,
  hpBarColor,
  isLowOnTime,
  itemText,
  itemUseText,
  QUEUE_DROPPED_NOTICE,
  timeOfDayText,
  wasDroppedFromQueue,
  wholeHp,
} from "../screen-text";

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

describe("items", () => {
  test("what the player picked up is named", () => {
    expect(itemText({ kind: "weapon", bonus: 2 })).toBe("Weapon +2");
    expect(itemText({ kind: "armor", bonus: 1 })).toBe("Armor +1");
    expect(itemText({ kind: "heal_medium", bonus: 0 })).toBe("6D4 Heal");
  });

  test("a use is worded with what it restored, in whole and half hit points", () => {
    expect(itemUseText("Ann", { kind: "heal_minor", healedHalf: 5 })).toBe("Ann used 3D4 Heal (+2.5 HP)");
    expect(itemUseText("Ann", { kind: "heal_large", healedHalf: 12 })).toBe("Ann used 9D4 Heal (+6 HP)");
    expect(itemUseText("Bob", { kind: "haste", healedHalf: 0 })).toBe("Bob used Haste");
    expect(itemUseText("Bob", { kind: "rocket", healedHalf: -9 })).toBe("Bob was hit by a rocket (−4.5 HP)");
    expect(itemUseText("Bob", { kind: "heal_minor", healedHalf: 0 })).toBe("Bob used 3D4 Heal");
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

describe("timeOfDayText", () => {
  test("is the local time of day, 24-hour, with two digits each", () => {
    expect(timeOfDayText(new Date(2026, 0, 1, 9, 5, 7).getTime())).toBe("09:05:07");
    expect(timeOfDayText(new Date(2026, 0, 1, 23, 59, 59).getTime())).toBe("23:59:59");
    expect(timeOfDayText(new Date(2026, 0, 1, 0, 0, 0).getTime())).toBe("00:00:00");
  });
});

describe("halfText", () => {
  test("shows a decimal only for an odd number of half-points", () => {
    expect(halfText(6)).toBe("3");
    expect(halfText(5)).toBe("2.5");
    expect(halfText(0)).toBe("0");
  });
});

describe("hpBarColor", () => {
  test("is green above half, amber above a quarter, then red", () => {
    expect(hpBarColor(100)).toBe("bg-emerald-500");
    expect(hpBarColor(51)).toBe("bg-emerald-500");
    expect(hpBarColor(50)).toBe("bg-amber-400");
    expect(hpBarColor(26)).toBe("bg-amber-400");
    expect(hpBarColor(25)).toBe("bg-rose-500");
    expect(hpBarColor(0)).toBe("bg-rose-500");
  });
});

describe("foundPopupVisible", () => {
  test("shows what was found, except while a duel or its result covers the match screen", () => {
    expect(foundPopupVisible(null, false)).toBe(false);
    expect(foundPopupVisible([{ kind: "haste", bonus: 0 }], false)).toBe(true);
    expect(foundPopupVisible([{ kind: "haste", bonus: 0 }], true)).toBe(false);
  });
});

describe("duelHintText", () => {
  const base = { over: false, usedItem: null, locked: false, myAction: null, secondsLeft: 2 } as const;
  test("the line for a screen reader has no seconds, which would be read out every second", () => {
    expect(duelHintText({ ...base, announce: true })).toBe("No choice yet: you will attack when the round ends.");
    expect(duelHintText({ ...base, announce: true, myAction: "ATTACK" })).toBe("You will attack this round.");
  });
  test("says how the round will go in each state", () => {
    expect(duelHintText({ ...base, over: true })).toBe("The duel is over. Exit when you are ready.");
    expect(duelHintText({ ...base, usedItem: "chicken" })).toContain("flee at the end of this round and nothing");
    expect(duelHintText({ ...base, usedItem: "haste" })).toBe("You will strike first, twice, this round.");
    expect(duelHintText({ ...base, locked: true })).toBe("Locked in: you will attack this round.");
    expect(duelHintText({ ...base, locked: true, myAction: "FLEE" })).toBe("Locked in: you will flee this round.");
    expect(duelHintText(base)).toBe("No choice yet: you will attack in 2s.");
    expect(duelHintText({ ...base, myAction: "ATTACK" })).toBe("You will attack this round.");
    expect(duelHintText({ ...base, myAction: "FLEE" })).toContain("the enemy may still hit you");
  });
  test("a consumable that is neither haste nor chicken leaves the choice as it was", () => {
    expect(duelHintText({ ...base, usedItem: "other", myAction: "ATTACK" })).toBe("You will attack this round.");
  });
});
