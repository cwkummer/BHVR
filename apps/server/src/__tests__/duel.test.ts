/**
 * Unit tests for the one-on-one duel rules (`duel/rules.ts`, combat rules revision 4): derived values,
 * half-point damage, the worked example from the spec, round order, the armor-threshold attack bonus and
 * gear clamping. Randomness is scripted or seeded, so every test is deterministic.
 */

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  effectiveRoundEnd,
  hpAfterRounds,
  hpNow,
  roundTimeLeft,
  smoothRtt,
  withItemUsed,
  withPauseChanged,
  withRoundResolved,
} from "shared/duel-playback";
import type { BattleState, DuelFighter, DuelRound } from "shared/protocol";
import { DUEL_CONFIG } from "../duel/config";
import { cryptoRandom, type RandomSource, seededRandom } from "../duel/random";
import {
  applyAttack,
  attackBonus,
  attackTotal,
  clampGearBonus,
  createFighter,
  type DuelStats,
  damageHalf,
  damageReductionHalf,
  defenseTotal,
  type Fighter,
  isValidStatArray,
  maxHp,
  resolveRound,
  runDuel,
  startDuel,
  statArrays,
} from "../duel/rules";

/** A random source that returns the given values in order and fails the test if it runs out or a value is out of range. */
function scripted(values: number[]): RandomSource & { remaining(): number } {
  let i = 0;
  return {
    nextInt(n) {
      if (i >= values.length) throw new Error(`random source exhausted after ${values.length} draws`);
      const v = values[i++];
      if (v < 0 || v >= n) throw new Error(`scripted value ${v} is out of range for nextInt(${n})`);
      return v;
    },
    remaining: () => values.length - i,
  };
}

/** The six `nextInt(6)` draws that make 6d6 sum to `total` (6 to 36). */
function diceFor(total: number): number[] {
  if (total < 6 || total > 36) throw new Error(`6d6 cannot total ${total}`);
  const faces = Array(6).fill(1);
  let left = total - 6;
  for (let i = 0; i < 6 && left > 0; i++) {
    const add = Math.min(5, left);
    faces[i] += add;
    left -= add;
  }
  return faces.map((f) => f - 1);
}

const COIN_FIRST = 0; // fighters[0] wins the coin
const COIN_SECOND = 1; // fighters[1] wins the coin

const stats = (attack: number, defense: number, stamina: number, extra: Partial<DuelStats> = {}): DuelStats => ({
  attack,
  defense,
  stamina,
  weaponBonus: 0,
  armorBonus: 0,
  ...extra,
});

describe("duel config", () => {
  test("has the balance-tested values", () => {
    expect(DUEL_CONFIG).toMatchObject({
      DICE_COUNT: 6,
      DICE_SIDES: 6,
      STAT_ARRAYS: [
        [5, 4, 3],
        [4, 4, 4],
      ],
      HP_BASE: 25,
      HP_PER_STAMINA: 3,
      DR_STAMINA_DIVISOR: 2,
      DR_OFFSET: 1,
      WEAPON_MAX: 7,
      ARMOR_MAX: 5,
      ATTACK_ROLL_BONUS: 1,
      ARMOR_BONUS_THRESHOLD: 3,
      ROUND_MS: 2750,
      ACTION_GRACE_MS: 250,
    });
  });

  test("has no level or three-attack bonus settings", () => {
    const keys = Object.keys(DUEL_CONFIG).join(" ");
    expect(keys).not.toMatch(/LEVEL|LOW_ATTACK|STAT_ARRAY\b|HP_PER_STAMINA_L1/);
  });
});

describe("stat arrays", () => {
  test("there are seven builds: six ways to assign 5, 4 and 3, plus 4/4/4", () => {
    const labels = statArrays().map((s) => `${s.attack}${s.defense}${s.stamina}`);
    expect(labels).toEqual(["543", "534", "453", "435", "354", "345", "444"]);
    for (const s of statArrays()) expect(isValidStatArray(s)).toBe(true);
  });

  test("only the two stat arrays are accepted", () => {
    for (const [attack, defense, stamina] of [
      [5, 5, 3],
      [6, 4, 3],
      [4, 4, 5],
      [3, 3, 3],
      [5, 5, 5],
      [4, 4, 3],
      [6, 3, 3],
      [5, 4, 4],
    ]) {
      expect(isValidStatArray({ attack, defense, stamina })).toBe(false);
      expect(() => createFighter("a", stats(attack, defense, stamina))).toThrow(RangeError);
    }
    expect(createFighter("a", stats(4, 4, 4)).stats).toMatchObject({ attack: 4, defense: 4, stamina: 4 });
  });
});

describe("hit points", () => {
  test.each([
    [3, 34],
    [4, 37],
    [5, 40],
  ])("stamina %i has %i HP", (stamina, hp) => {
    expect(maxHp(stamina)).toBe(hp);
  });

  test("a new fighter starts at full HP, stored in half-points, whatever the gear", () => {
    const f = createFighter("a", stats(4, 5, 3, { weaponBonus: 7, armorBonus: 5 }));
    expect(f.maxHpHalf).toBe(68);
    expect(f.hpHalf).toBe(68);
    expect(f.hpHalf / 2).toBe(34);
    expect(createFighter("b", stats(4, 4, 4)).maxHpHalf).toBe(74);
  });
});

describe("damage reduction", () => {
  test.each([
    [3, 1],
    [4, 2],
    [5, 3],
  ])("stamina %i gives %i half-points of DR (Stamina − 2 points)", (stamina, drHalf) => {
    expect(damageReductionHalf(stamina)).toBe(drHalf);
    expect(createFighter("a", stats(stamina === 5 ? 4 : 5, stamina === 3 ? 4 : 3, stamina)).drHalf).toBe(drHalf);
  });

  test("a config that would need quarter-points is refused", () => {
    expect(() => damageReductionHalf(3, { ...DUEL_CONFIG, DR_STAMINA_DIVISOR: 4 })).toThrow(RangeError);
  });
});

describe("damage", () => {
  test("is never negative, and is 0 whenever attack − defense ≤ DR", () => {
    for (let drHalf = 1; drHalf <= 3; drHalf++) {
      for (let diff = -40; diff <= 40; diff++) {
        const dmg = damageHalf(30 + diff, 30, drHalf);
        expect(dmg).toBeGreaterThanOrEqual(0);
        // diff ≤ DR  ⇔  2 × diff ≤ drHalf
        expect(dmg === 0).toBe(2 * diff <= drHalf);
      }
    }
  });

  test("edge cases at the DR boundary", () => {
    expect(damageHalf(26, 26, 1)).toBe(0); // diff 0, DR 0.5
    expect(damageHalf(27, 26, 1)).toBe(1); // diff 1, DR 0.5 → 0.5 damage
    expect(damageHalf(27, 26, 3)).toBe(0); // diff 1, DR 1.5
    expect(damageHalf(28, 26, 3)).toBe(1); // diff 2, DR 1.5 → 0.5 damage
    expect(damageHalf(10, 30, 1)).toBe(0);
  });

  test("the worked example: 34 vs 29 against Stamina 3 deals 4.5 (9 half-points)", () => {
    // Attack 5, +7 weapon, rolls 21; the defender's +5 armor gives the attack +1.
    const attacker = createFighter("attacker", stats(5, 4, 3, { weaponBonus: 7 }));
    // Defense 4, +5 armor, Stamina 3 (DR 0.5), rolls 20.
    const defender = createFighter("defender", stats(5, 4, 3, { armorBonus: 5 }));
    expect(attackTotal(attacker.stats, defender.stats, 21)).toBe(34);
    expect(defenseTotal(defender.stats, 20)).toBe(29);

    const before = defender.hpHalf;
    const hit = applyAttack(attacker, defender, { attackRoll: 21, defenseRoll: 20 });
    expect(hit.attackBonus).toBe(1);
    expect(hit.attackTotal).toBe(34);
    expect(hit.defenseTotal).toBe(29);
    expect(hit.damageHalf).toBe(9);
    expect(hit.damageHalf / 2).toBe(4.5);
    expect(before - defender.hpHalf).toBe(9);
  });
});

describe("armor-threshold attack bonus", () => {
  test.each([0, 1, 2, 3, 4, 5])("against armor %i", (armor) => {
    const expected = armor >= 3 ? 1 : 0;
    for (const build of statArrays()) {
      const attacker = stats(build.attack, build.defense, build.stamina, { weaponBonus: 4 });
      const defender = stats(5, 4, 3, { armorBonus: armor });
      expect(attackBonus(defender)).toBe(expected);
      expect(attackTotal(attacker, defender, 20)).toBe(20 + build.attack + 4 + expected);
    }
  });

  test("depends only on the defender's armor, never the attacker's", () => {
    const defender = stats(4, 4, 4, { armorBonus: 2 });
    for (let ownArmor = 0; ownArmor <= 5; ownArmor++) {
      expect(attackTotal(stats(5, 4, 3, { armorBonus: ownArmor }), defender, 20)).toBe(25);
    }
  });

  test("defense totals never get it", () => {
    for (let armor = 0; armor <= 5; armor++) {
      expect(defenseTotal(stats(5, 4, 3, { armorBonus: armor }), 20)).toBe(20 + 4 + armor);
    }
  });

  test("each attack in a round uses its own defender's armor", () => {
    const a = createFighter("a", stats(5, 4, 3, { armorBonus: 5 }));
    const b = createFighter("b", stats(5, 4, 3, { armorBonus: 2 }));
    const rng = scripted([COIN_FIRST, ...diceFor(20), ...diceFor(20), ...diceFor(20), ...diceFor(20)]);
    const { result } = resolveRound(startDuel(a, b), rng);
    const byAttacker = Object.fromEntries(result.attacks.map((x) => [x.attackerId, x]));
    expect(byAttacker.a.attackBonus).toBe(0); // b has armor 2
    expect(byAttacker.a.attackTotal).toBe(25);
    expect(byAttacker.b.attackBonus).toBe(1); // a has armor 5
    expect(byAttacker.b.attackTotal).toBe(26);
  });

  test("two fighters with Attack 3 get no bonus, and only the initiative coin is flipped", () => {
    const a = createFighter("a", stats(3, 4, 5));
    const b = createFighter("b", stats(3, 5, 4));
    // A bonus coin would need one more draw and exhaust the script.
    const rng = scripted([COIN_FIRST, ...diceFor(20), ...diceFor(20), ...diceFor(20), ...diceFor(20)]);
    const { result } = resolveRound(startDuel(a, b), rng);
    expect(result.attacks).toHaveLength(2);
    expect(result.attacks.every((x) => x.attackBonus === 0 && x.attackTotal === 23)).toBe(true);
    expect(rng.remaining()).toBe(0);
    expect(result).not.toHaveProperty("bonusWinnerId");
  });
});

describe("equipment", () => {
  test("weapon is clamped to 0–7 and armor to 0–5", () => {
    const max = createFighter("a", stats(5, 4, 3, { weaponBonus: 9, armorBonus: 8 }));
    expect(max.stats.weaponBonus).toBe(7);
    expect(max.stats.armorBonus).toBe(5);
    const inRange = createFighter("a", stats(5, 4, 3, { weaponBonus: 7, armorBonus: 5 }));
    expect(inRange.stats).toMatchObject({ weaponBonus: 7, armorBonus: 5 });
    const min = createFighter("a", stats(5, 4, 3, { weaponBonus: -1, armorBonus: -3 }));
    expect(min.stats).toMatchObject({ weaponBonus: 0, armorBonus: 0 });
  });

  test("bonuses below 0 or fractional become whole numbers in range", () => {
    const f = createFighter("a", stats(5, 4, 3, { weaponBonus: -2, armorBonus: 1.9 }));
    expect(f.stats.weaponBonus).toBe(0);
    expect(f.stats.armorBonus).toBe(1);
    expect(clampGearBonus(Number.NaN, 3)).toBe(0);
    expect(clampGearBonus(3, 3)).toBe(3);
  });

  test("a fighter keeps only stat and gear fields, so a stray level is dropped", () => {
    const withLevel = { ...stats(5, 4, 3), level: 10 } as DuelStats;
    const f = createFighter("a", withLevel);
    expect(Object.keys(f.stats).sort()).toEqual(["armorBonus", "attack", "defense", "stamina", "weaponBonus"]);
    expect(f.maxHpHalf).toBe(68);
  });
});

/** The duel with one fighter's hit points set to `hpHalf` (a duel starts both at full health). */
function hurt(duel: ReturnType<typeof startDuel>, id: string, hpHalf: number): ReturnType<typeof startDuel> {
  const [x, y] = duel.fighters;
  return { ...duel, fighters: [x.id === id ? { ...x, hpHalf } : x, y.id === id ? { ...y, hpHalf } : y] };
}

describe("combat rounds", () => {
  test("a defender defeated by the first attack does not strike back", () => {
    // a goes first and hits for far more than b's 38 half-points left (a full-health fighter has 78, more than any
    // single hit can do); b's attack would need more draws.
    const a = createFighter("a", stats(5, 4, 3, { weaponBonus: 7 }));
    const b = createFighter("b", stats(4, 5, 3));
    const rng = scripted([COIN_FIRST, ...diceFor(36), ...diceFor(6)]);

    const { state, result } = resolveRound(hurt(startDuel(a, b), "b", 38), rng);
    expect(result.firstAttackerId).toBe("a");
    expect(result.attacks).toHaveLength(1);
    expect(result.defeatedId).toBe("b");
    expect(state.winnerId).toBe("a");
    expect(state.fighters[0].hpHalf).toBe(a.maxHpHalf);
    expect(rng.remaining()).toBe(0);
  });

  test("the second attacker strikes back if they survive, and can win the round", () => {
    // b wins initiative, a takes a weak hit, then b is defeated by a's counterattack.
    const a = createFighter("a", stats(5, 4, 3, { weaponBonus: 3 }));
    const b = createFighter("b", stats(4, 5, 3));
    const rng = scripted([COIN_SECOND, ...diceFor(6), ...diceFor(36), ...diceFor(36), ...diceFor(6)]);

    // b is already hurt (38 half-points left): one hit cannot defeat a fighter at full health, which has 78 or more.
    const { state, result } = resolveRound(hurt(startDuel(a, b), "b", 38), rng);
    expect(result.firstAttackerId).toBe("b");
    expect(result.attacks.map((x) => x.attackerId)).toEqual(["b", "a"]);
    expect(result.attacks[0].damageHalf).toBe(0);
    expect(result.defeatedId).toBe("b");
    expect(state.winnerId).toBe("a");
  });

  test("a fighter who flees but is defeated before leaving is defeated, not fled", () => {
    const a = createFighter("a", stats(5, 4, 3));
    const b = createFighter("b", stats(4, 4, 4, { weaponBonus: 7 }));
    const rng = scripted([COIN_SECOND, ...diceFor(36), ...diceFor(6)]);
    // a is already hurt (38 half-points left), so one hit defeats it.
    const { state, result } = resolveRound(hurt(startDuel(a, b), "a", 38), rng, DUEL_CONFIG, { a: "FLEE" });
    expect(result.attacks.map((x) => x.attackerId)).toEqual(["b"]);
    expect(result.defeatedId).toBe("a");
    expect(result.fledIds).toEqual([]);
    expect(state.winnerId).toBe("b");
  });

  test("resolving a round does not change the state passed in", () => {
    const a = createFighter("a", stats(5, 4, 3));
    const b = createFighter("b", stats(5, 4, 3));
    const start = startDuel(a, b);
    resolveRound(start, scripted([COIN_FIRST, ...diceFor(30), ...diceFor(10), ...diceFor(30), ...diceFor(10)]));
    expect(start.round).toBe(0);
    expect(start.fighters[1].hpHalf).toBe(b.maxHpHalf);
  });

  test("initiative is flipped again every round", () => {
    const a = createFighter("a", stats(5, 4, 3, { weaponBonus: 7, armorBonus: 5 }));
    const b = createFighter("b", stats(5, 4, 3, { weaponBonus: 7, armorBonus: 5 }));
    const rng = seededRandom(7);
    let aFirst = 0;
    let rounds = 0;
    for (let i = 0; i < 2000; i++) {
      for (const round of runDuel(a, b, rng).log) {
        rounds++;
        if (round.firstAttackerId === "a") aFirst++;
      }
    }
    expect(aFirst / rounds).toBeGreaterThan(0.48);
    expect(aFirst / rounds).toBeLessThan(0.52);
  });

  test("every duel ends with exactly one fighter defeated (no draws)", () => {
    const rng = seededRandom(42);
    const arrays = statArrays();
    for (let i = 0; i < 500; i++) {
      const a = createFighter("a", { ...arrays[i % 7], weaponBonus: i % 8, armorBonus: (i * 3) % 6 });
      const b = createFighter("b", { ...arrays[(i * 5) % 7], weaponBonus: (i * 5) % 8, armorBonus: i % 6 });
      const duel = runDuel(a, b, rng);
      const winner = duel.fighters.find((f) => f.id === duel.winnerId)!;
      const loser = duel.fighters.find((f) => f.id === duel.loserId)!;
      expect(winner.hpHalf).toBeGreaterThan(0);
      expect(loser.hpHalf).toBeLessThanOrEqual(0);
      expect(duel.log.at(-1)?.defeatedId).toBe(duel.loserId);
      expect(duel.log.slice(0, -1).every((r) => r.defeatedId === null)).toBe(true);
    }
  });

  test("the same seed replays the same duel", () => {
    const a = createFighter("a", stats(3, 4, 5, { weaponBonus: 2, armorBonus: 4 }));
    const b = createFighter("b", stats(5, 3, 4, { weaponBonus: 6, armorBonus: 1 }));
    expect(runDuel(a, b, seededRandom(99)).log).toEqual(runDuel(a, b, seededRandom(99)).log);
  });

  test("a config that can never deal damage stops instead of looping forever", () => {
    const config = { ...DUEL_CONFIG, DR_OFFSET: -100, MAX_ROUNDS: 50 };
    const a = createFighter("a", stats(5, 4, 3), config);
    const b = createFighter("b", stats(5, 4, 3), config);
    expect(() => runDuel(a, b, seededRandom(1), config)).toThrow(/did not finish within 50 rounds/);
  });
});

describe("random sources", () => {
  test("cryptoRandom stays in range and hits every value", () => {
    const seen = new Set<number>();
    for (let i = 0; i < 600; i++) {
      const v = cryptoRandom.nextInt(6);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(6);
      seen.add(v);
    }
    expect(seen.size).toBe(6);
  });

  test("seededRandom is repeatable and roughly uniform", () => {
    const draw = (seed: number) =>
      Array.from(
        { length: 20 },
        (
          (r) => () =>
            r.nextInt(6)
        )(seededRandom(seed)),
      );
    expect(draw(5)).toEqual(draw(5));
    expect(draw(5)).not.toEqual(draw(6));
    const counts = Array(6).fill(0);
    const rng = seededRandom(11);
    for (let i = 0; i < 60_000; i++) counts[rng.nextInt(6)]++;
    for (const c of counts) expect(Math.abs(c - 10_000)).toBeLessThan(400);
  });

  test.each([0, -1, 1.5, Number.NaN, 2 ** 32 + 1])("both sources refuse nextInt(%d)", (n) => {
    expect(() => cryptoRandom.nextInt(n)).toThrow(RangeError);
    expect(() => seededRandom(1).nextInt(n)).toThrow(RangeError);
  });
});

describe("no levels", () => {
  test("no duel code reads a level", () => {
    const dirs = [join(import.meta.dir, "../duel"), join(import.meta.dir, "../../scripts")];
    for (const dir of dirs) {
      for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
        const code = readFileSync(join(dir, file), "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "") // block comments
          .replace(/\/\/.*$/gm, ""); // line comments
        expect({ file, readsLevel: /\blevel\b/i.test(code) }).toEqual({ file, readsLevel: false });
      }
    }
  });
});

describe("flee and default actions (resolveRound)", () => {
  const a: Fighter = createFighter("a", { attack: 5, defense: 4, stamina: 3, weaponBonus: 0, armorBonus: 0 });
  const b: Fighter = createFighter("b", { attack: 4, defense: 4, stamina: 4, weaponBonus: 0, armorBonus: 0 });
  const state = () => startDuel(a, b);

  test("a missing choice attacks, like an explicit attack", () => {
    const { result: x } = resolveRound(state(), seededRandom(7), DUEL_CONFIG);
    const { result: y } = resolveRound(state(), seededRandom(7), DUEL_CONFIG, { a: "ATTACK", b: "ATTACK" });
    expect(y.attacks).toEqual(x.attacks);
    expect(y.fledIds).toEqual([]);
  });

  test("a fleeing fighter does not attack but is still attacked", () => {
    const { result: r } = resolveRound(state(), seededRandom(3), DUEL_CONFIG, { a: "FLEE", b: "ATTACK" });
    expect(r.attacks.every((x) => x.attackerId === "b")).toBe(true);
    expect(r.attacks.length).toBe(1);
    expect(r.fledIds).toEqual(["a"]);
  });

  test("both fleeing means nobody attacks", () => {
    const { result: r } = resolveRound(state(), seededRandom(3), DUEL_CONFIG, { a: "FLEE", b: "FLEE" });
    expect(r.attacks).toHaveLength(0);
    expect(r.fledIds.sort()).toEqual(["a", "b"]);
  });
});

describe("duel playback helpers", () => {
  const fighters: DuelFighter[] = [
    {
      id: "a",
      username: "A",
      attack: 5,
      defense: 4,
      stamina: 3,
      maxHpHalf: 18,
      startHpHalf: 18,
      drHalf: 2,
    },
    {
      id: "b",
      username: "B",
      attack: 4,
      defense: 4,
      stamina: 4,
      maxHpHalf: 24,
      startHpHalf: 24,
      drHalf: 2,
    },
  ];
  const rounds: DuelRound[] = [
    {
      round: 1,
      firstAttackerId: "a",
      actions: { a: "ATTACK", b: "ATTACK" },
      uses: [],
      fledIds: [],
      attacks: [
        {
          attackerId: "a",
          defenderId: "b",
          damageHalf: 4,
          defenderHpHalf: 20,
        },
        {
          attackerId: "b",
          defenderId: "a",
          damageHalf: 6,
          defenderHpHalf: 12,
        },
      ],
    },
  ];

  test("hpAfterRounds starts from the hit points each fighter brought and follows the attacks", () => {
    const hurt = [{ ...fighters[0], startHpHalf: 7 }, fighters[1]];
    expect(hpAfterRounds(hurt, [])).toEqual({ a: 7, b: 24 });
    expect(hpAfterRounds(fighters, [])).toEqual({ a: 18, b: 24 });
    expect(hpAfterRounds(fighters, rounds)).toEqual({ a: 12, b: 20 });
  });

  test("a heal in a round counts before that round's attacks, and hpNow adds the round still being played", () => {
    const healed: DuelRound = {
      round: 2,
      firstAttackerId: "b",
      actions: { a: "ATTACK", b: "ATTACK" },
      uses: [{ playerId: "a", kind: "heal_minor", healedHalf: 6, hpHalf: 18 }],
      fledIds: [],
      attacks: [{ attackerId: "b", defenderId: "a", damageHalf: 5, defenderHpHalf: 13 }],
    };
    expect(hpAfterRounds(fighters, [...rounds, healed])).toEqual({ a: 13, b: 20 });
    const pending = [{ playerId: "b", hpHalf: 24 }];
    expect(hpNow(fighters, [...rounds, healed], pending)).toEqual({ a: 13, b: 24 });
    expect(hpNow(fighters, rounds, [])).toEqual(hpAfterRounds(fighters, rounds));
  });

  test("a hasted round's two attacks in a row both count, each from the hit points the one before left", () => {
    const hasted: DuelRound = {
      round: 2,
      firstAttackerId: "b",
      actions: { a: "ATTACK", b: "ATTACK" },
      uses: [{ playerId: "b", kind: "haste", healedHalf: 0, hpHalf: 20 }],
      fledIds: [],
      attacks: [
        { attackerId: "b", defenderId: "a", damageHalf: 5, defenderHpHalf: 7 },
        { attackerId: "b", defenderId: "a", damageHalf: 4, defenderHpHalf: 3 },
        { attackerId: "a", defenderId: "b", damageHalf: 2, defenderHpHalf: 18 },
      ],
    };
    expect(hpAfterRounds(fighters, [...rounds, hasted])).toEqual({ a: 3, b: 18 });
  });

  test("a rocket that hit a duelist is a use with a negative heal: it sets their hit points like a heal, and later attacks follow", () => {
    const struck: DuelRound = {
      round: 2,
      firstAttackerId: "a",
      actions: { a: "ATTACK", b: "ATTACK" },
      uses: [{ playerId: "a", kind: "rocket", healedHalf: -6, hpHalf: 6 }],
      fledIds: [],
      attacks: [{ attackerId: "b", defenderId: "a", damageHalf: 2, defenderHpHalf: 4 }],
    };
    expect(hpAfterRounds(fighters, [...rounds, struck])).toEqual({ a: 4, b: 20 });
    // Still being played: the rocket landed, nothing has been resolved yet.
    expect(hpNow(fighters, rounds, [{ playerId: "a", hpHalf: 6 }])).toEqual({ a: 6, b: 20 });
  });

  test("roundTimeLeft runs from 1 down to 0 and is clamped", () => {
    expect(roundTimeLeft(1000, 4000, 1000)).toBe(1);
    expect(roundTimeLeft(1000, 4000, 2500)).toBeCloseTo(0.5);
    expect(roundTimeLeft(1000, 4000, 4000)).toBe(0);
    expect(roundTimeLeft(1000, 4000, 9000)).toBe(0);
    expect(roundTimeLeft(1000, 4000, 0)).toBe(1);
    expect(roundTimeLeft(1000, 1000, 1000)).toBe(0);
  });

  test("the countdown bar ends early only by the delay the grace period does not cover", () => {
    // Up to a delay equal to the grace period a choice made as the bar empties still counts: no early end.
    expect(effectiveRoundEnd(5000, 0, 250)).toBe(5000);
    expect(effectiveRoundEnd(5000, 100, 250)).toBe(5000);
    expect(effectiveRoundEnd(5000, 250, 250)).toBe(5000);
    // A slower connection loses the part beyond it.
    expect(effectiveRoundEnd(5000, 400, 250)).toBe(4850);
    expect(effectiveRoundEnd(5000, 1000, 250)).toBe(4250);
  });

  test("the round-trip estimate starts at the first sample and then moves gradually", () => {
    expect(smoothRtt(null, 80)).toBe(80);
    expect(smoothRtt(80, 80)).toBeCloseTo(80);
    expect(smoothRtt(100, 200)).toBeCloseTo(130); // 0.7 × 100 + 0.3 × 200
    expect(smoothRtt(100, 0)).toBeLessThan(100);
  });
});

describe("a pause or resume (withPauseChanged)", () => {
  const battle = { id: "b1", round: 2, roundStartedAt: 1_000, roundEndsAt: 3_750 } as unknown as BattleState;
  const paused = {
    type: "DUEL_PAUSE_CHANGED",
    battleId: "b1",
    serverNow: 2_000,
    pausedAt: 2_000,
    roundStartedAt: 1_000,
    roundEndsAt: 3_750,
  } as const;

  test("a pause marks the duel, and a resume clears it with the round's new times", () => {
    const stopped = withPauseChanged(battle, paused);
    expect(stopped).toMatchObject({ pausedAt: 2_000, roundStartedAt: 1_000, roundEndsAt: 3_750 });
    const running = withPauseChanged(stopped, {
      ...paused,
      serverNow: 5_000,
      pausedAt: null,
      roundStartedAt: 4_000,
      roundEndsAt: 6_750,
    });
    expect(running).toMatchObject({ pausedAt: null, roundStartedAt: 4_000, roundEndsAt: 6_750 });
  });

  test("a message for another duel, or with no duel, changes nothing", () => {
    expect(withPauseChanged(battle, { ...paused, battleId: "other" })).toBe(battle);
    expect(withPauseChanged(null, paused)).toBeNull();
  });
});

describe("duel updates from the room's messages (withItemUsed, withRoundResolved)", () => {
  const battle = {
    id: "b1",
    round: 2,
    rounds: [] as DuelRound[],
    roundStartedAt: 1_000,
    roundEndsAt: 3_750,
    myAction: "FLEE",
    uses: [],
  } as unknown as BattleState;
  const use = { playerId: "a", kind: "heal_minor" as const, healedHalf: 4, hpHalf: 30 };
  const round = { round: 2, firstAttackerId: "a", actions: {}, uses: [], attacks: [], fledIds: [] } as DuelRound;

  test("an item use is added to the current round of the same duel only", () => {
    expect(withItemUsed(battle, { type: "ITEM_USED", battleId: "b1", round: 2, use })?.uses).toEqual([use]);
    expect(withItemUsed(battle, { type: "ITEM_USED", battleId: "b1", round: 1, use })).toBe(battle);
    expect(withItemUsed(battle, { type: "ITEM_USED", battleId: "b2", round: 2, use })).toBe(battle);
    expect(withItemUsed(null, { type: "ITEM_USED", battleId: "b1", round: 2, use })).toBeNull();
  });

  test("a resolved round is logged and the next one starts afresh", () => {
    const next = withRoundResolved(battle, {
      type: "ROUND_RESOLVED",
      battleId: "b1",
      serverNow: 4_000,
      round,
      hpHalf: {},
      next: { round: 3, startedAt: 4_000, endsAt: 6_750 },
    });
    expect(next).toMatchObject({
      rounds: [round],
      round: 3,
      roundStartedAt: 4_000,
      roundEndsAt: 6_750,
      myAction: null,
    });
    expect(next?.uses).toEqual([]);
  });

  test("the last round is logged without starting another; another duel's round changes nothing", () => {
    const last = { type: "ROUND_RESOLVED" as const, battleId: "b1", serverNow: 4_000, round, hpHalf: {}, next: null };
    expect(withRoundResolved(battle, last)).toMatchObject({ rounds: [round], round: 2, myAction: "FLEE" });
    expect(withRoundResolved(battle, { ...last, battleId: "b2" })).toBe(battle);
    expect(withRoundResolved(null, last)).toBeNull();
  });
});

describe("haste (resolveRound)", () => {
  const a: Fighter = createFighter("a", { attack: 5, defense: 4, stamina: 3, weaponBonus: 0, armorBonus: 0 });
  const b: Fighter = createFighter("b", { attack: 4, defense: 4, stamina: 4, weaponBonus: 0, armorBonus: 0 });
  const dice = (n: number) => [...diceFor(n), ...diceFor(n)];
  const order = (r: { attacks: { attackerId: string }[] }) => r.attacks.map((x) => x.attackerId).join("");

  test("the hasted fighter strikes twice, then the other fighter once, even when the coin favours the other", () => {
    const rng = scripted([COIN_FIRST, ...dice(20), ...dice(20), ...dice(20)]);
    const { result } = resolveRound(startDuel(a, b), rng, DUEL_CONFIG, {}, { b: { haste: true } });
    expect(result.firstAttackerId).toBe("b");
    expect(order(result)).toBe("bba");
  });

  test("haste forces an Attack, even when the fighter chose Flee", () => {
    const rng = scripted([COIN_FIRST, ...dice(20), ...dice(20), ...dice(20)]);
    const { result } = resolveRound(startDuel(a, b), rng, DUEL_CONFIG, { b: "FLEE" }, { b: { haste: true } });
    expect(result.actions.b).toBe("ATTACK");
    expect(result.fledIds).toEqual([]);
    expect(order(result)).toBe("bba");
  });

  test("when both fighters use haste the coin picks who goes first and each strikes twice (A, A, B, B)", () => {
    const rng = scripted([COIN_SECOND, ...dice(20), ...dice(20), ...dice(20), ...dice(20)]);
    const { result } = resolveRound(startDuel(a, b), rng, DUEL_CONFIG, {}, { a: { haste: true }, b: { haste: true } });
    expect(result.firstAttackerId).toBe("b");
    expect(order(result)).toBe("bbaa");
  });

  test("a defender defeated by the first strike takes no more and strikes back at nothing", () => {
    const weak = hurt(startDuel(a, b), "b", 1);
    const rng = scripted([COIN_FIRST, ...diceFor(36), ...diceFor(6), ...dice(20), ...dice(20)]);
    const { result, state } = resolveRound(weak, rng, DUEL_CONFIG, {}, { a: { haste: true } });
    expect(order(result)).toBe("a");
    expect(result.defeatedId).toBe("b");
    expect(state.winnerId).toBe("a");
  });

  test("a hasted fighter makes no strike against someone who used chicken", () => {
    const rng = scripted([COIN_FIRST, ...dice(20)]);
    const { result } = resolveRound(
      startDuel(a, b),
      rng,
      DUEL_CONFIG,
      {},
      { a: { haste: true }, b: { chicken: true } },
    );
    expect(result.attacks).toEqual([]);
    expect(result.fledIds).toEqual(["b"]);
  });
});

describe("a fighter with fewer attack and defense dice (resolveRound)", () => {
  const a: Fighter = {
    ...createFighter("a", { attack: 5, defense: 4, stamina: 3, weaponBonus: 0, armorBonus: 0 }),
    attackDice: DUEL_CONFIG.ROOM_BOT_ATTACK_DICE,
    defenseDice: DUEL_CONFIG.ROOM_BOT_DEFENSE_DICE,
  };
  const b: Fighter = createFighter("b", { attack: 4, defense: 4, stamina: 4, weaponBonus: 0, armorBonus: 0 });

  test("rolls 5 dice when attacking and 5 when defending; the other fighter rolls 6 and 6", () => {
    // a strikes first: 5 attack dice (all 3s = 15) and 6 defense dice for b; then b strikes: 6 attack dice, 5 defense dice for a (all 3s = 15).
    const rng = scripted([COIN_FIRST, 2, 2, 2, 2, 2, ...diceFor(12), ...diceFor(20), 2, 2, 2, 2, 2]);
    const { result } = resolveRound(startDuel(a, b), rng, DUEL_CONFIG, {});
    expect(rng.remaining()).toBe(0);
    expect(result.attacks.map((x) => [x.attackRoll, x.defenseRoll])).toEqual([
      [15, 12],
      [20, 15],
    ]);
  });
});

describe("fleeing (resolveRound)", () => {
  const a: Fighter = createFighter("a", { attack: 5, defense: 4, stamina: 3, weaponBonus: 0, armorBonus: 0 });
  const b: Fighter = createFighter("b", { attack: 4, defense: 4, stamina: 4, weaponBonus: 0, armorBonus: 0 });
  const dice = (n: number) => [...diceFor(n), ...diceFor(n)];

  test("the first attempt works below FLEE_FIRST_CHANCE_PCT and fails at or above it; the roll comes after the attacks", () => {
    const works = resolveRound(startDuel(a, b), scripted([COIN_FIRST, ...dice(20), 49]), DUEL_CONFIG, { a: "FLEE" });
    expect(works.result.fledIds).toEqual(["a"]);
    expect(works.result.failedFleeIds).toEqual([]);
    const fails = resolveRound(startDuel(a, b), scripted([COIN_FIRST, ...dice(20), 50]), DUEL_CONFIG, { a: "FLEE" });
    expect(fails.result.fledIds).toEqual([]);
    expect(fails.result.failedFleeIds).toEqual(["a"]);
    expect(fails.result.attacks.map((x) => x.attackerId)).toEqual(["b"]); // no attack from the fleer, the other still strikes
    expect(fails.state.winnerId).toBeNull();
  });

  test("a second attempt always works and draws no random number", () => {
    const rng = scripted([COIN_FIRST, ...dice(20)]);
    const { result } = resolveRound(startDuel(a, b), rng, DUEL_CONFIG, { a: "FLEE" }, {}, { a: 1 });
    expect(result.fledIds).toEqual(["a"]);
    expect(rng.remaining()).toBe(0);
  });

  test("a chicken always works and draws no roll, and a defeated fleer does not roll", () => {
    const chicken = scripted([COIN_FIRST]);
    const c = resolveRound(startDuel(a, b), chicken, DUEL_CONFIG, {}, { a: { chicken: true } });
    expect(c.result.fledIds).toEqual(["a"]);
    const dead = resolveRound(
      hurt(startDuel(a, b), "a", 1),
      scripted([COIN_SECOND, ...diceFor(36), ...diceFor(6)]),
      DUEL_CONFIG,
      {
        a: "FLEE",
      },
    );
    expect(dead.result.defeatedId).toBe("a");
    expect(dead.result.failedFleeIds).toEqual([]);
  });

  test("two fleeing fighters each roll, first fighter first", () => {
    const { result } = resolveRound(startDuel(a, b), scripted([COIN_SECOND, 10, 90]), DUEL_CONFIG, {
      a: "FLEE",
      b: "FLEE",
    });
    expect(result.attacks).toEqual([]);
    expect(result.fledIds).toEqual(["b"]); // b won the coin, so b rolls first (10: works), then a (90: fails)
    expect(result.failedFleeIds).toEqual(["a"]);
  });
});
