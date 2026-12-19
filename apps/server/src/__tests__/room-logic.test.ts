/**
 * Unit tests for the logic extracted from GameRoom into `src/room/*`: movement, turn resolution,
 * rate limiting, per-battle queueing, alarm scheduling and live duel rounds.
 */
import { describe, expect, test } from "bun:test";
import { isDuelAction } from "shared/protocol";
import { DUEL_CONFIG } from "../duel/config";
import { seededRandom } from "../duel/random";
import { AlarmScheduler, earliestTime } from "../room/alarm-schedule";
import {
  createDuelFighters,
  duelConfigFromEnv,
  duelEndLog,
  fighterName,
  isActionOnTime,
  maxHpHalfFor,
  publicFighter,
  resolveDuelRound,
  roundEffects,
  roundResolveAt,
} from "../room/duels";
import { KeyedSerialQueue } from "../room/keyed-queue";
import { MAX_MESSAGE_CHARS, MAX_MSGS_PER_SEC, tryConsumeMessageToken } from "../room/rate-limit";
import { toBattleState } from "../room/snapshots";

describe("duels for the room", () => {
  const first = {
    id: "a",
    username: "Alice",
    stats: { attack: 5, defense: 4, stamina: 3, weaponBonus: 0, armorBonus: 0 },
    hpHalf: 68,
  };
  const second = {
    id: "b",
    username: "Bob",
    stats: { attack: 3, defense: 4, stamina: 5, weaponBonus: 7, armorBonus: 5 },
    hpHalf: 80,
  };
  const fighters = createDuelFighters(first, second);
  const full: [number, number] = [fighters[0].maxHpHalf, fighters[1].maxHpHalf];

  test("fighters start at full health with their derived values", () => {
    expect(fighters.map((f) => f.id)).toEqual(["a", "b"]);
    expect(fighters[0]).toMatchObject({ maxHpHalf: 68, drHalf: 1 });
    expect(fighters[1]).toMatchObject({ maxHpHalf: 80, drHalf: 3, weaponBonus: 7, armorBonus: 5 });
  });

  test("only a room bot fighting a non-bot gets fewer attack and defense dice, and the players are never told", () => {
    expect(fighters[0].attackDice).toBeUndefined();
    const withBot = createDuelFighters({ ...first, isBot: true }, second);
    expect(withBot[0].attackDice).toBe(5);
    expect(withBot[0].defenseDice).toBe(5);
    expect(withBot[1].attackDice).toBeUndefined();
    expect(withBot[1].defenseDice).toBeUndefined();
    expect(Object.keys(publicFighter(withBot[0]))).not.toContain("attackDice");
    expect(Object.keys(publicFighter(withBot[0]))).not.toContain("defenseDice");
    const botVsBot = createDuelFighters({ ...first, isBot: true }, { ...second, isBot: true });
    expect(botVsBot.map((f) => f.attackDice)).toEqual([undefined, undefined]);
    expect(botVsBot.map((f) => f.defenseDice)).toEqual([undefined, undefined]);
  });

  test("a fighter brings the hit points they have left, not their maximum", () => {
    const hurt = createDuelFighters({ ...first, hpHalf: 11 }, second);
    expect(hurt[0]).toMatchObject({ maxHpHalf: 68, startHpHalf: 11 });
    expect(hurt[1]).toMatchObject({ maxHpHalf: 80, startHpHalf: 80 });
    expect(fighters.map((f) => f.startHpHalf)).toEqual([68, 80]);
  });

  test("a resolved round tells the players the damage only: no dice, totals or gear", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const { round } = resolveDuelRound(fighters, full, 1, {}, seededRandom(seed));
      for (const atk of round.attacks) {
        expect(Object.keys(atk).sort()).toEqual(["attackerId", "damageHalf", "defenderHpHalf", "defenderId"]);
      }
    }
  });

  test("the consumables used in the round are recorded with it, and haste and chicken change how it resolves", () => {
    const use = { playerId: "b", kind: "haste" as const, healedHalf: 0, hpHalf: 80 };
    for (let seed = 1; seed <= 20; seed++) {
      const hasted = resolveDuelRound(fighters, full, 1, {}, seededRandom(seed), undefined, { b: { haste: true } }, [
        use,
      ]);
      expect(hasted.round.uses).toEqual([use]);
      expect(hasted.round.firstAttackerId).toBe("b");
      const chicken = resolveDuelRound(fighters, full, 1, {}, seededRandom(seed), undefined, { a: { chicken: true } });
      expect(chicken.round.actions.a).toBe("FLEE");
      expect(chicken.fledIds).toEqual(["a"]);
      expect(chicken.hpHalf[0]).toBe(full[0]); // nothing could hit the one who used chicken
    }
  });

  test("maxHpHalfFor is the starting hit points for the chosen stats", () => {
    expect(maxHpHalfFor(first.stats)).toBe(68);
    expect(maxHpHalfFor(second.stats)).toBe(80);
  });

  test("with no choices both attack, and the same seed gives the same round", () => {
    const run = (seed: number) => resolveDuelRound(fighters, full, 1, {}, seededRandom(seed));
    expect(run(5)).toEqual(run(5));
    expect(run(5).round.fledIds).toEqual([]);
    expect(run(5).round.round).toBe(1);
  });

  test("a duel played all-attack always ends with exactly one loser at 0 HP or below", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const rng = seededRandom(seed);
      let hp = full;
      for (let round = 1; round < 500; round++) {
        const r = resolveDuelRound(fighters, hp, round, {}, rng);
        hp = r.hpHalf;
        if (r.over) {
          expect(r.defeatedId).not.toBeNull();
          expect(hp[r.defeatedId === "a" ? 0 : 1]).toBeLessThanOrEqual(0);
          break;
        }
      }
    }
  });

  const failedBefore = [{ failedFleeIds: ["a"] }, { failedFleeIds: ["b"] }];

  test("a fighter whose earlier attempt failed always gets away, makes no attack and is not defeated by an unharmed exit", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const r = resolveDuelRound(
        fighters,
        full,
        3,
        { a: "FLEE", b: "ATTACK" },
        seededRandom(seed),
        undefined,
        {},
        [],
        [failedBefore[0]],
      );
      expect(r.over).toBe(true);
      expect(r.round.attacks.every((x) => x.attackerId === "b")).toBe(true);
      if (r.defeatedId === null) expect(r.fledIds).toEqual(["a"]);
    }
  });

  test("a first attempt to flee works about half the time; a failure is recorded, ends nothing and costs the fleer's attack", () => {
    let fled = 0;
    let failed = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const r = resolveDuelRound(fighters, full, 3, { a: "FLEE", b: "ATTACK" }, seededRandom(seed));
      expect(r.round.attacks.every((x) => x.attackerId === "b")).toBe(true);
      if (r.defeatedId !== null) continue;
      if (r.over) {
        fled++;
        expect(r.fledIds).toEqual(["a"]);
        expect(r.round.failedFleeIds).toBeUndefined();
      } else {
        failed++;
        expect(r.round.failedFleeIds).toEqual(["a"]);
        expect(r.round.fledIds).toEqual([]);
      }
    }
    expect(fled).toBeGreaterThan(70);
    expect(failed).toBeGreaterThan(70);
  });

  test("both fleeing after failed attempts ends the duel with no attacks and no loser", () => {
    const r = resolveDuelRound(
      fighters,
      full,
      4,
      { a: "FLEE", b: "FLEE" },
      seededRandom(1),
      undefined,
      {},
      [],
      failedBefore,
    );
    expect(r.over).toBe(true);
    expect(r.round.attacks).toHaveLength(0);
    expect(r.defeatedId).toBeNull();
    expect(r.fledIds.sort()).toEqual(["a", "b"]);
  });

  test("a choice counts until the grace period after the round's end, and the round is resolved then", () => {
    const config = DUEL_CONFIG;
    expect(DUEL_CONFIG.ROUND_MS + DUEL_CONFIG.ACTION_GRACE_MS).toBe(3000); // one round every 3 seconds
    expect(roundResolveAt(10_000, config)).toBe(10_000 + config.ACTION_GRACE_MS);
    expect(isActionOnTime(9_999, 10_000, config)).toBe(true);
    expect(isActionOnTime(10_000, 10_000, config)).toBe(true); // just after the end, within the grace
    expect(isActionOnTime(10_000 + config.ACTION_GRACE_MS - 1, 10_000, config)).toBe(true);
    expect(isActionOnTime(10_000 + config.ACTION_GRACE_MS, 10_000, config)).toBe(false);
  });

  test("round length can be changed with DUEL_ROUND_MS and bad values are ignored", () => {
    expect(duelConfigFromEnv("300").ROUND_MS).toBe(300);
    expect(DUEL_CONFIG.ROUND_MS).toBe(2750);
    for (const bad of [undefined, "", "abc", "10", "100000", "1.5", "-300"]) {
      expect(duelConfigFromEnv(bad).ROUND_MS).toBe(DUEL_CONFIG.ROUND_MS);
    }
  });

  test("the grace period can be changed with DUEL_ACTION_GRACE_MS, alone or with the round length; bad values are ignored", () => {
    expect(duelConfigFromEnv(undefined, "25").ACTION_GRACE_MS).toBe(25);
    expect(duelConfigFromEnv(undefined, "25").ROUND_MS).toBe(DUEL_CONFIG.ROUND_MS);
    expect(duelConfigFromEnv(undefined, "0").ACTION_GRACE_MS).toBe(0);
    expect(duelConfigFromEnv("275", "25")).toMatchObject({ ROUND_MS: 275, ACTION_GRACE_MS: 25 });
    expect(duelConfigFromEnv("bad", "25")).toMatchObject({ ROUND_MS: DUEL_CONFIG.ROUND_MS, ACTION_GRACE_MS: 25 });
    expect(DUEL_CONFIG.ACTION_GRACE_MS).toBe(250);
    for (const bad of [undefined, "", "abc", "-1", "5001", "1.5"]) {
      expect(duelConfigFromEnv(undefined, bad).ACTION_GRACE_MS).toBe(DUEL_CONFIG.ACTION_GRACE_MS);
    }
  });

  test("toBattleState sends the stored duel and only the viewer's own choice", () => {
    const row = {
      id: "battle-1",
      buildingId: 7,
      player1Id: "a",
      player2Id: "b",
      fightersJson: JSON.stringify(fighters),
      roundsJson: "[]",
      round: 1,
      roundStartedAt: 1_000,
      roundEndsAt: 1_400,
      action1: "FLEE",
      action2: null,
      status: "ACTIVE" as const,
      usesJson: "[]",
    };
    const forA = toBattleState(row, "a");
    expect(forA).toMatchObject({ id: "battle-1", buildingId: 7, roundMs: 400, round: 1, myAction: "FLEE" });
    // The stored fighters carry their gear; the players are sent them without it.
    expect(forA.fighters).toEqual([publicFighter(fighters[0]), publicFighter(fighters[1])]);
    for (const f of forA.fighters) expect(Object.keys(f)).not.toContain("weaponBonus");
    expect(forA.uses).toEqual([]);
    expect(toBattleState(row, "b").myAction).toBeNull();
  });
});

describe("rate limiting", () => {
  test("allows a full bucket of messages, then blocks until time passes", () => {
    const b = { msgTokens: MAX_MSGS_PER_SEC, lastTokenRefill: 0 };
    for (let i = 0; i < MAX_MSGS_PER_SEC; i++) expect(tryConsumeMessageToken(b, 0)).toBe(true);
    expect(tryConsumeMessageToken(b, 0)).toBe(false);
    expect(tryConsumeMessageToken(b, 100)).toBe(true); // 0.1s refills 3 tokens
  });

  test("the largest real message is far below the size cap", () => {
    const duelAction = JSON.stringify({
      type: "DUEL_ACTION",
      battleId: crypto.randomUUID(),
      round: 99,
      action: "FLEE",
    });
    expect(duelAction.length).toBeLessThan(MAX_MESSAGE_CHARS / 3);
  });

  test("the bucket never refills past its maximum (one token is then spent)", () => {
    const b = { msgTokens: 0, lastTokenRefill: 0 };
    tryConsumeMessageToken(b, 3_600_000);
    expect(b.msgTokens).toBe(MAX_MSGS_PER_SEC - 1);
  });
});

describe("per-key serial queue", () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));

  test("tasks for one key run strictly in order, even when later ones are faster", async () => {
    const q = new KeyedSerialQueue();
    const order: string[] = [];
    const slow = q.run("k", async () => {
      await new Promise((r) => setTimeout(r, 20));
      order.push("slow");
    });
    const fast = q.run("k", async () => {
      order.push("fast");
    });
    await Promise.all([slow, fast]);
    expect(order).toEqual(["slow", "fast"]);
  });

  test("different keys do not block each other", async () => {
    const q = new KeyedSerialQueue();
    const order: string[] = [];
    const a = q.run("a", async () => {
      await new Promise((r) => setTimeout(r, 20));
      order.push("a");
    });
    const b = q.run("b", async () => {
      order.push("b");
    });
    await Promise.all([a, b]);
    expect(order).toEqual(["b", "a"]);
  });

  test("a failed task rejects its caller but does not block later tasks", async () => {
    const q = new KeyedSerialQueue();
    const failing = q.run("k", async () => {
      throw new Error("boom");
    });
    const next = q.run("k", async () => {});
    await expect(failing).rejects.toThrow("boom");
    await expect(next).resolves.toBeUndefined();
    await tick();
  });
});

describe("alarm scheduling", () => {
  test("earliestTime ignores null and undefined", () => {
    expect(earliestTime([])).toBeNull();
    expect(earliestTime([undefined, null])).toBeNull();
    expect(earliestTime([50, undefined, 20, null, 30])).toBe(20);
  });

  test("AlarmScheduler skips redundant storage calls and clears only when set", async () => {
    const calls: string[] = [];
    const storage = {
      setAlarm: async (t: number) => {
        calls.push(`set:${t}`);
      },
      deleteAlarm: async () => {
        calls.push("delete");
      },
    } as unknown as DurableObjectStorage;
    const s = new AlarmScheduler(storage);
    await s.schedule(100);
    await s.schedule(100);
    await s.schedule(200);
    await s.schedule(null);
    await s.schedule(null);
    expect(calls).toEqual(["set:100", "set:200", "delete"]);
    s.reset();
    await s.schedule(null); // unknown state after reset: must clear again
    expect(calls.at(-1)).toBe("delete");
    // Only the calls that reached storage are counted (each is a row written).
    expect(s.setCount).toBe(2);
    expect(s.deleteCount).toBe(2);
  });

  test("AlarmScheduler knows whether an alarm is set for a time still to come", async () => {
    const storage = { setAlarm: async () => {}, deleteAlarm: async () => {} } as unknown as DurableObjectStorage;
    const s = new AlarmScheduler(storage);
    expect(s.hasFutureAlarm(0)).toBe(false); // nothing known yet
    await s.schedule(1_000, 0);
    expect(s.hasFutureAlarm(999)).toBe(true);
    expect(s.hasFutureAlarm(1_000)).toBe(false); // due now: not still to come
    s.reset();
    expect(s.hasFutureAlarm(0)).toBe(false); // after a restart the real alarm is unknown
    await s.schedule(null, 0);
    expect(s.hasFutureAlarm(0)).toBe(false); // cleared
  });

  test("AlarmScheduler keeps an alarm that is still to come and no later than the one wanted, since an early alarm just sets the next", async () => {
    const calls: string[] = [];
    const storage = {
      setAlarm: async (t: number) => {
        calls.push(`set:${t}`);
      },
      deleteAlarm: async () => {
        calls.push("delete");
      },
    } as unknown as DurableObjectStorage;
    const s = new AlarmScheduler(storage);
    await s.schedule(1_000, 0);
    await s.schedule(5_000, 100); // 1000 is still ahead and earlier: nothing to write
    expect(calls).toEqual(["set:1000"]);
    await s.schedule(500, 100); // wanted earlier than what is set: write
    expect(calls).toEqual(["set:1000", "set:500"]);
    await s.schedule(5_000, 600); // the armed time (500) has passed: write
    expect(calls).toEqual(["set:1000", "set:500", "set:5000"]);
    await s.schedule(null, 600);
    expect(calls.at(-1)).toBe("delete");
    await s.schedule(2_000, 600); // after a clear nothing is armed: write
    expect(calls.at(-1)).toBe("set:2000");
  });

  test("AlarmScheduler with a tick rounds a time still to come up to the next tick and never delays one that has passed", async () => {
    const calls: string[] = [];
    const storage = {
      setAlarm: async (t: number) => {
        calls.push(`set:${t}`);
      },
      deleteAlarm: async () => {
        calls.push("delete");
      },
    } as unknown as DurableObjectStorage;
    const s = new AlarmScheduler(storage, 100);
    await s.schedule(1_001, 0);
    expect(calls).toEqual(["set:1100"]);
    await s.schedule(1_100, 0); // exactly on a tick stays there (and is already armed)
    await s.schedule(1_150, 0); // the same alarm still comes first: nothing to write
    expect(calls).toEqual(["set:1100"]);
    await s.schedule(1_099, 0); // the same tick as the armed alarm: nothing to write either
    expect(calls).toEqual(["set:1100"]);
    await s.schedule(950, 0); // an earlier tick
    expect(calls.at(-1)).toBe("set:1000");
    await s.schedule(750, 800); // already past: not delayed to a tick
    expect(calls.at(-1)).toBe("set:750");
    expect(s.hasFutureAlarm(749)).toBe(true);
  });
});

describe("roundEffects", () => {
  test("marks haste and chicken per user, and ignores heals", () => {
    expect(roundEffects([])).toEqual({});
    expect(
      roundEffects([
        { playerId: "a", kind: "haste" },
        { playerId: "b", kind: "chicken" },
        { playerId: "b", kind: "heal_minor" },
      ]),
    ).toEqual({ a: { haste: true }, b: { chicken: true } });
    expect(
      roundEffects([
        { playerId: "a", kind: "haste" },
        { playerId: "a", kind: "chicken" },
      ]),
    ).toEqual({ a: { haste: true, chicken: true } });
  });
});

describe("duelEndLog", () => {
  const fighters = [
    { id: "a", username: "Ann" },
    { id: "b", username: "Bob" },
  ];
  test("says who defeated whom and in how many rounds", () => {
    expect(duelEndLog(fighters, { winnerId: "a", defeatedId: "b", fledIds: [], rounds: 3 })).toBe(
      "Ann defeated Bob in 3 rounds!",
    );
    expect(duelEndLog(fighters, { winnerId: "b", defeatedId: "a", fledIds: [], rounds: 1 })).toBe(
      "Bob defeated Ann in 1 round!",
    );
  });
  test("says who fled", () => {
    expect(duelEndLog(fighters, { winnerId: null, defeatedId: null, fledIds: ["b"], rounds: 2 })).toBe(
      "Bob fled the duel.",
    );
    expect(duelEndLog(fighters, { winnerId: null, defeatedId: null, fledIds: ["a", "b"], rounds: 2 })).toBe(
      "Both fighters fled the duel.",
    );
  });
  test("a fighter not in the duel is named generically", () => {
    expect(fighterName(fighters, "zed")).toBe("A fighter");
  });
});

describe("isDuelAction", () => {
  test("accepts only Attack and Flee", () => {
    expect(isDuelAction("ATTACK")).toBe(true);
    expect(isDuelAction("FLEE")).toBe(true);
    for (const bad of [null, undefined, "", "attack", "DEFEND", 1]) expect(isDuelAction(bad)).toBe(false);
  });
});
