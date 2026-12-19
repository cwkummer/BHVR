/**
 * Unit tests for the item rules (`room/items.ts`) and the loot tables (`shared/item-config.ts`): what is rolled, how the loot is
 * laid out, who can pick up what, what the winner of a duel takes, and how haste and chicken change a round
 * (`duel/rules.ts`). Randomness is scripted or seeded, so every test is deterministic.
 */
import { describe, expect, test } from "bun:test";
import { DUEL_CONFIG } from "shared/duel-config";
import {
  CONSUMABLE_KINDS,
  ITEM_CONFIG,
  ITEM_LABELS,
  type ItemRandom,
  pickWeighted,
  type Weighted,
} from "shared/item-config";
import { seededRandom } from "../duel/random";
import { createFighter, type Fighter, resolveRound, startDuel } from "../duel/rules";
import {
  type Carry,
  canTake,
  drawLoot,
  drawSome,
  gained,
  gearOf,
  type ItemRow,
  inventoryOf,
  layOutLoot,
  pickUpFromBuilding,
  rollHealHalf,
  rollItem,
  rollRocketDamageHalf,
  takeFromDefeated,
  withItem,
} from "../room/items";

/** A random source that returns the given draws in order (each must be a valid answer for the `n` asked). */
const scripted = (...values: number[]): ItemRandom => ({
  nextInt(n) {
    const v = values.shift();
    if (v === undefined || v < 0 || v >= n) throw new Error(`scripted draw ${v} does not fit nextInt(${n})`);
    return v;
  },
});

const row = (id: number, kind: ItemRow["kind"], value = 0, where: Partial<ItemRow> = {}): ItemRow => ({
  id,
  kind,
  value,
  ownerId: null,
  buildingId: 1,
  ...where,
});
const empty: Carry = { weaponBonus: 0, armorBonus: 0, inventory: {} };

describe("the loot tables", () => {
  const total = (t: Weighted<unknown>) => t.reduce((n, [, w]) => n + w, 0);

  test("every table adds up to what the design says", () => {
    expect(total(ITEM_CONFIG.WEAPON_BONUS_WEIGHTS)).toBe(100);
    expect(total(ITEM_CONFIG.ARMOR_BONUS_WEIGHTS)).toBe(100);
    expect(total(ITEM_CONFIG.HEAL_SIZE_WEIGHTS)).toBe(100);
    expect(ITEM_CONFIG.WEAPON_BONUS_WEIGHTS.map(([v, w]) => `+${v}:${w}`)).toEqual(["+1:50", "+2:35", "+3:15"]);
    expect(ITEM_CONFIG.ARMOR_BONUS_WEIGHTS.map(([v, w]) => `+${v}:${w}`)).toEqual(["+1:60", "+2:40"]);
    expect(ITEM_CONFIG.HEAL_SIZE_WEIGHTS.map(([v, w]) => `${v}:${w}`)).toEqual([
      "heal_minor:50",
      "heal_medium:35",
      "heal_large:15",
    ]);
    expect(ITEM_CONFIG.STACK_MAX).toEqual({
      heal_minor: 3,
      heal_medium: 4,
      heal_large: 5,
      haste: 2,
      chicken: 2,
      rocket: 2,
      nitro: 2,
    });
    expect(ITEM_CONFIG.HEAL_DICE).toEqual({ heal_minor: 3, heal_medium: 6, heal_large: 9 });
    expect(ITEM_CONFIG.HEAL_DIE_SIDES).toBe(4);
    expect(total(ITEM_CONFIG.CONSUMABLE_FAMILY_WEIGHTS)).toBe(100);
    expect(ITEM_CONFIG.CONSUMABLE_FAMILY_WEIGHTS.map(([v, w]) => `${v}:${w}`)).toEqual([
      "heal:60",
      "haste:10",
      "chicken:10",
      "rocket:10",
      "nitro:10",
    ]);
    expect([ITEM_CONFIG.GEAR_CHANCE_PCT, ITEM_CONFIG.CONSUMABLE_CHANCE_PCT]).toEqual([75, 75]);
    // The labels are built from the numbers above, so they must read as the game describes them.
    expect(ITEM_LABELS.heal_minor).toEqual({ name: "3D4 Heal", text: "Restores 3d4 hit points now." });
    expect(ITEM_LABELS.heal_medium.name).toBe("6D4 Heal");
    expect(ITEM_LABELS.heal_large.name).toBe("9D4 Heal");
    expect(ITEM_LABELS.rocket.text).toBe(
      "Fire at a building up to 2 steps away: 5d4 damage to everyone inside, at once. Not usable in a duel.",
    );
  });

  test("pickWeighted walks the table by the draw", () => {
    const table: Weighted<string> = [
      ["a", 2],
      ["b", 3],
    ];
    expect([0, 1, 2, 3, 4].map((v) => pickWeighted(scripted(v), table))).toEqual(["a", "a", "b", "b", "b"]);
    expect(() => pickWeighted(scripted(0), [["a", 0]])).toThrow();
  });

  test("rolled items follow the rates (seeded, many draws)", () => {
    const rng = seededRandom(2024);
    const n = 40_000;
    const count: Record<string, number> = {};
    for (let i = 0; i < n; i++) {
      const g = rollItem(rng, "gear");
      count[`${g.kind}+${g.value}`] = (count[`${g.kind}+${g.value}`] ?? 0) + 1;
      const c = rollItem(rng, "consumable");
      count[c.kind] = (count[c.kind] ?? 0) + 1;
    }
    const near = (key: string, share: number, of: number) =>
      expect(Math.abs((count[key] ?? 0) / of - share)).toBeLessThan(0.02);
    const sumOf = (prefix: string) =>
      Object.entries(count)
        .filter(([k]) => k.startsWith(prefix))
        .reduce((total, [, v]) => total + v, 0);
    const weapons = sumOf("weapon");
    const armor = sumOf("armor");
    expect(Math.abs(weapons / n - 0.5)).toBeLessThan(0.02); // gear is a weapon or armor 50/50
    near("weapon+1", 0.5, weapons);
    near("weapon+2", 0.35, weapons);
    near("weapon+3", 0.15, weapons);
    near("armor+1", 0.6, armor);
    near("armor+2", 0.4, armor);
    // Heal 60%, and haste, chicken, rocket and nitro 10% each; a heal is minor 50%, medium 35%, large 15%.
    const heals = (count.heal_minor ?? 0) + (count.heal_medium ?? 0) + (count.heal_large ?? 0);
    expect(Math.abs(heals / n - 0.6)).toBeLessThan(0.02);
    expect(Math.abs((count.haste ?? 0) / n - 0.1)).toBeLessThan(0.02);
    expect(Math.abs((count.chicken ?? 0) / n - 0.1)).toBeLessThan(0.02);
    expect(Math.abs((count.rocket ?? 0) / n - 0.1)).toBeLessThan(0.02);
    expect(Math.abs((count.nitro ?? 0) / n - 0.1)).toBeLessThan(0.02);
    near("heal_minor", 0.5, heals);
    near("heal_medium", 0.35, heals);
    near("heal_large", 0.15, heals);
  });

  test("a gear slot draws the kind, then the bonus; a consumable slot the family, then the heal size", () => {
    // gear: kind draw 1 = armor, bonus draw 60 = +2 (60 is past the 60 weight of +1)
    expect(rollItem(scripted(1, 60), "gear")).toEqual({ kind: "armor", value: 2 });
    expect(rollItem(scripted(0, 99), "gear")).toEqual({ kind: "weapon", value: 3 });
    // consumable: family draw 0 = heal (0 to 59), size draw 85 = large; family 60 to 69 = haste, 70 to 79 = chicken, 80 to 89 = rocket, 90 to 99 = nitro
    expect(rollItem(scripted(0, 85), "consumable")).toEqual({ kind: "heal_large", value: 0 });
    expect(rollItem(scripted(60), "consumable")).toEqual({ kind: "haste", value: 0 });
    expect(rollItem(scripted(75), "consumable")).toEqual({ kind: "chicken", value: 0 });
    expect(rollItem(scripted(85), "consumable")).toEqual({ kind: "rocket", value: 0 });
    expect(rollItem(scripted(95), "consumable")).toEqual({ kind: "nitro", value: 0 });
  });
});

describe("laying out the loot", () => {
  test("a building rolls its gear slot and its consumable slot separately, 75% each", () => {
    const slots = ITEM_CONFIG.lootSlots;
    // Draws below 75 get the slot, draws of 75 and up do not; gear is drawn first.
    expect(slots(scripted(0, 0))).toEqual(["gear", "consumable"]);
    expect(slots(scripted(74, 74))).toEqual(["gear", "consumable"]);
    expect(slots(scripted(75, 0))).toEqual(["consumable"]);
    expect(slots(scripted(0, 75))).toEqual(["gear"]);
    expect(slots(scripted(99, 99))).toEqual([]);
  });

  test("loot is laid out at the rates, with ids counting up from 1 in building order", () => {
    const buildings = 4_000;
    const laid = layOutLoot(buildings, seededRandom(1));
    expect(laid.map((l) => l.id)).toEqual(Array.from({ length: laid.length }, (_, i) => i + 1));
    const isGear = (l: (typeof laid)[number]) => l.item.kind === "weapon" || l.item.kind === "armor";
    const gear = laid.filter(isGear).length;
    expect(Math.abs(gear / buildings - 0.75)).toBeLessThan(0.03);
    expect(Math.abs((laid.length - gear) / buildings - 0.75)).toBeLessThan(0.03);
    // Independent rolls: about a quarter of the buildings hold nothing, and about 56% hold both.
    const perBuilding = Array.from({ length: buildings }, () => 0);
    for (const l of laid) perBuilding[l.buildingId]++;
    expect(Math.abs(perBuilding.filter((n) => n === 0).length / buildings - 0.0625)).toBeLessThan(0.02);
    expect(Math.abs(perBuilding.filter((n) => n === 2).length / buildings - 0.5625)).toBeLessThan(0.03);
    // Within a building the gear comes before the consumable.
    for (let b = 0; b < 50; b++) {
      const kinds = laid.filter((l) => l.buildingId === b).map(isGear);
      expect(kinds).toEqual([...kinds].sort((x, y) => Number(y) - Number(x)));
    }
  });

  test("the number of items per building is a function of the random source, so a formula can replace the fixed two", () => {
    const config = {
      ...ITEM_CONFIG,
      lootSlots: (rng: ItemRandom) => Array(rng.nextInt(3) + 1).fill("gear") as "gear"[],
    };
    const laid = layOutLoot(50, seededRandom(5), config);
    const perBuilding = Array.from({ length: 50 }, (_, b) => laid.filter((l) => l.buildingId === b).length);
    expect(new Set(perBuilding)).toEqual(new Set([1, 2, 3]));
    expect(laid.every((l) => l.item.kind === "weapon" || l.item.kind === "armor")).toBe(true);
  });
});

describe("carrying", () => {
  test("gear is the sum of the weapons and armor carried; consumables add nothing", () => {
    expect(gearOf([])).toEqual({ weaponBonus: 0, armorBonus: 0 });
    expect(
      gearOf([
        { kind: "weapon", value: 3 },
        { kind: "weapon", value: 2 },
        { kind: "armor", value: 1 },
        { kind: "haste", value: 0 },
        { kind: "heal_minor", value: 0 },
      ]),
    ).toEqual({ weaponBonus: 5, armorBonus: 1 });
  });

  test("gear stops at its maximum and each consumable at its own stack limit", () => {
    expect(DUEL_CONFIG.WEAPON_MAX).toBe(7);
    expect(canTake({ kind: "weapon", value: 3 }, { ...empty, weaponBonus: 4 })).toBe(true);
    expect(canTake({ kind: "weapon", value: 3 }, { ...empty, weaponBonus: 5 })).toBe(false);
    expect(canTake({ kind: "armor", value: 2 }, { ...empty, armorBonus: 3 })).toBe(true);
    expect(canTake({ kind: "armor", value: 2 }, { ...empty, armorBonus: 4 })).toBe(false);
    expect(canTake({ kind: "haste", value: 0 }, { ...empty, inventory: { haste: 1 } })).toBe(true);
    expect(canTake({ kind: "haste", value: 0 }, { ...empty, inventory: { haste: 2 } })).toBe(false);
    expect(canTake({ kind: "chicken", value: 0 }, { ...empty, inventory: { chicken: 2 } })).toBe(false);
    // The heals carry 3, 4 and 5 (the bigger, the more).
    for (const [kind, max] of [
      ["heal_minor", 3],
      ["heal_medium", 4],
      ["heal_large", 5],
    ] as const) {
      expect(canTake({ kind, value: 0 }, { ...empty, inventory: { [kind]: max - 1 } })).toBe(true);
      expect(canTake({ kind, value: 0 }, { ...empty, inventory: { [kind]: max } })).toBe(false);
    }
    // Each kind has its own stack: three minor heals do not stop a medium heal.
    expect(canTake({ kind: "heal_medium", value: 0 }, { ...empty, inventory: { heal_minor: 3 } })).toBe(true);
  });

  test("withItem adds without changing the input", () => {
    const before = { ...empty };
    expect(withItem(empty, { kind: "weapon", value: 2 })).toEqual({ ...empty, weaponBonus: 2 });
    expect(withItem(empty, { kind: "chicken", value: 0 }).inventory).toEqual({ chicken: 1 });
    expect(empty).toEqual(before);
  });

  test("inventoryOf counts consumables only; gained names what a player is told", () => {
    const items = [row(1, "weapon", 2), row(2, "haste"), row(3, "haste"), row(4, "heal_minor")];
    expect(inventoryOf(items)).toEqual({ haste: 2, heal_minor: 1 });
    expect(gained(row(1, "weapon", 2))).toEqual({ kind: "weapon", bonus: 2 });
    expect(gained(row(2, "haste"))).toEqual({ kind: "haste", bonus: 0 });
  });
});

describe("arriving in a building", () => {
  test("a player takes everything they can carry, lowest id first, and leaves what would overcap", () => {
    const here = [row(4, "weapon", 3), row(2, "armor", 2), row(3, "haste"), row(1, "weapon", 1)];
    const { taken, carry } = pickUpFromBuilding(here, { ...empty, weaponBonus: 6, armorBonus: 0 });
    // weapon+1 (id 1) fits at 6 → 7; weapon+3 (id 4) would pass 7 and stays
    expect(taken.map((i) => i.id)).toEqual([1, 2, 3]);
    expect(carry).toEqual({ weaponBonus: 7, armorBonus: 2, inventory: { haste: 1 } });
  });

  test("a full stack stays in the building", () => {
    const here = [row(1, "chicken"), row(2, "chicken")];
    const { taken } = pickUpFromBuilding(here, { ...empty, inventory: { chicken: 1 } });
    expect(taken.map((i) => i.id)).toEqual([1]);
  });

  test("an empty building gives nothing", () => {
    expect(pickUpFromBuilding([], empty)).toEqual({ taken: [], carry: empty });
  });
});

describe("taking from a defeated player", () => {
  const loser = (): ItemRow[] =>
    [
      row(1, "weapon", 1),
      row(2, "weapon", 2),
      row(3, "armor", 1),
      row(4, "haste"),
      row(5, "chicken"),
      row(6, "heal_minor"),
      row(7, "heal_minor"),
    ].map((i) => ({ ...i, ownerId: "loser", buildingId: null }));

  test("the winner takes one weapon, one armor and two consumables chosen at random; the rest is lost", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const { taken, left, carry } = takeFromDefeated(loser(), empty, seededRandom(seed));
      expect(taken.filter((i) => i.kind === "weapon")).toHaveLength(1);
      expect(taken.filter((i) => i.kind === "armor")).toHaveLength(1);
      expect(taken.filter((i) => CONSUMABLE_KINDS.includes(i.kind as never))).toHaveLength(2);
      expect(taken).toHaveLength(4);
      expect(left).toEqual([]); // the winner could carry everything drawn, so nothing is left for the building
      // The three items that were not drawn go nowhere: they are neither taken nor left.
      expect(new Set(taken.map((i) => i.id)).size).toBe(4);
      const weapon = taken.find((i) => i.kind === "weapon")!;
      expect(carry.weaponBonus).toBe(weapon.value);
      expect(carry.armorBonus).toBe(1);
    }
  });

  test("every item can be chosen: over many seeds each weapon and each consumable is taken sometimes", () => {
    const seen = new Set<number>();
    for (let seed = 1; seed <= 200; seed++)
      for (const i of takeFromDefeated(loser(), empty, seededRandom(seed)).taken) seen.add(i.id);
    expect([...seen].sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  test("a drawn item the winner cannot carry is left for the building, and is not replaced by another", () => {
    // The winner already has +7 weapon, so the weapon that is drawn stays; the armor and two consumables still go.
    const { taken, left } = takeFromDefeated(loser(), { ...empty, weaponBonus: 7 }, seededRandom(3));
    expect(taken.some((i) => i.kind === "weapon")).toBe(false);
    expect(left.map((i) => i.kind)).toEqual(["weapon"]); // only the drawn weapon, not the other one
    expect(taken).toHaveLength(3);
  });

  test("drawLoot is what a player who leaves can pass on: at most one weapon, one armor and two consumables", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const drawn = drawLoot(loser(), seededRandom(seed));
      expect(drawn).toHaveLength(4);
      expect(drawn.filter((i) => i.kind === "weapon")).toHaveLength(1);
      expect(drawn.filter((i) => i.kind === "armor")).toHaveLength(1);
    }
    expect(drawLoot([], seededRandom(1))).toEqual([]);
    expect(drawLoot([row(1, "haste")], seededRandom(1)).map((i) => i.id)).toEqual([1]);
  });

  test("a full stack of the drawn consumable is left; a loser with little gives what they have", () => {
    const few = [row(1, "haste", 0, { ownerId: "x", buildingId: null })];
    const full = takeFromDefeated(few, { ...empty, inventory: { haste: 3 } }, seededRandom(1));
    expect(full.taken).toEqual([]);
    expect(full.left.map((i) => i.id)).toEqual([1]);
    const none = takeFromDefeated([], empty, seededRandom(1));
    expect(none).toEqual({ taken: [], left: [], carry: empty });
  });

  test("drawSome never repeats and gives all when asked for more than there are", () => {
    const rng = seededRandom(4);
    expect(drawSome(rng, [1, 2, 3], 5).sort()).toEqual([1, 2, 3]);
    expect(new Set(drawSome(rng, [1, 2, 3, 4, 5, 6], 3)).size).toBe(3);
  });
});

describe("haste and chicken in a round", () => {
  const a: Fighter = createFighter("a", { attack: 5, defense: 4, stamina: 3, weaponBonus: 0, armorBonus: 0 });
  const b: Fighter = createFighter("b", { attack: 4, defense: 4, stamina: 4, weaponBonus: 0, armorBonus: 0 });
  const state = () => startDuel(a, b);

  test("haste makes its user attack first, whatever the coin says", () => {
    for (let seed = 1; seed <= 40; seed++) {
      expect(
        resolveRound(state(), seededRandom(seed), DUEL_CONFIG, {}, { a: { haste: true } }).result.firstAttackerId,
      ).toBe("a");
      expect(
        resolveRound(state(), seededRandom(seed), DUEL_CONFIG, {}, { b: { haste: true } }).result.firstAttackerId,
      ).toBe("b");
    }
  });

  test("when both used haste the coin decides, as without it", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const plain = resolveRound(state(), seededRandom(seed), DUEL_CONFIG).result;
      const both = resolveRound(
        state(),
        seededRandom(seed),
        DUEL_CONFIG,
        {},
        { a: { haste: true }, b: { haste: true } },
      ).result;
      expect(both.firstAttackerId).toBe(plain.firstAttackerId);
      expect(both.attacks[0]).toEqual(plain.attacks[0]); // the same dice for the first attack
      if (both.attacks.length === 4) {
        expect(both.attacks.map((x) => x.attackerId)).toEqual(
          [plain.firstAttackerId, plain.firstAttackerId].concat(both.attacks[2].attackerId, both.attacks[2].attackerId),
        );
      }
    }
  });

  test("haste does not change the first attack's dice: the same seed gives the same first roll, then the extra attack follows", () => {
    // With the coin already agreeing with haste, the first attack is identical and the extra one comes right after it.
    for (let seed = 1; seed <= 20; seed++) {
      const plain = resolveRound(state(), seededRandom(seed), DUEL_CONFIG).result;
      const hasted = resolveRound(
        state(),
        seededRandom(seed),
        DUEL_CONFIG,
        {},
        { [plain.firstAttackerId]: { haste: true } },
      ).result;
      expect(hasted.attacks[0]).toEqual(plain.attacks[0]);
      if (hasted.attacks.length > 1) expect(hasted.attacks[1].attackerId).toBe(plain.firstAttackerId);
      expect(hasted.actions).toEqual(plain.actions);
    }
  });

  test("chicken flees the round without being hit, and the user does not attack", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const { result } = resolveRound(
        state(),
        seededRandom(seed),
        DUEL_CONFIG,
        { a: "ATTACK", b: "ATTACK" },
        { a: { chicken: true } },
      );
      expect(result.actions.a).toBe("FLEE");
      expect(result.attacks.every((x) => x.defenderId !== "a" && x.attackerId !== "a")).toBe(true);
      expect(result.fledIds).toEqual(["a"]);
      expect(result.defeatedId).toBeNull();
    }
  });

  test("chicken beats a flee that would have been hit, and two chickens end the duel with no attack", () => {
    const hit = resolveRound(state(), seededRandom(2), DUEL_CONFIG, { a: "FLEE", b: "ATTACK" }).result;
    expect(hit.attacks).toHaveLength(1); // a plain flee is still attacked
    const safe = resolveRound(
      state(),
      seededRandom(2),
      DUEL_CONFIG,
      { a: "FLEE", b: "ATTACK" },
      { a: { chicken: true } },
    ).result;
    expect(safe.attacks).toHaveLength(0);
    const both = resolveRound(
      state(),
      seededRandom(2),
      DUEL_CONFIG,
      {},
      { a: { chicken: true }, b: { chicken: true } },
    ).result;
    expect(both.attacks).toHaveLength(0);
    expect(both.fledIds.sort()).toEqual(["a", "b"]);
  });

  test("a lethal attack is prevented by chicken", () => {
    const weak = { ...state(), fighters: [{ ...a, hpHalf: 1 }, b] as [Fighter, Fighter] };
    let killed = 0;
    for (let seed = 1; seed <= 60; seed++)
      if (resolveRound(weak, seededRandom(seed), DUEL_CONFIG).result.defeatedId === "a") killed++;
    expect(killed).toBeGreaterThan(0); // without chicken a is sometimes defeated
    for (let seed = 1; seed <= 60; seed++) {
      expect(
        resolveRound(weak, seededRandom(seed), DUEL_CONFIG, {}, { a: { chicken: true } }).result.defeatedId,
      ).toBeNull();
    }
  });
});

describe("rollRocketDamageHalf", () => {
  test("rolls five four-sided dice and gives back twice the points", () => {
    expect(rollRocketDamageHalf(scripted(0, 0, 0, 0, 0))).toBe(10); // five ones: 5 points
    expect(rollRocketDamageHalf(scripted(3, 3, 3, 3, 3))).toBe(40); // five fours: 20 points
  });

  test("draws exactly the dice of the config, each with the config's sides", () => {
    const sides: number[] = [];
    rollRocketDamageHalf({ nextInt: (n) => (sides.push(n), 0) });
    expect(sides).toEqual(Array(ITEM_CONFIG.ROCKET.DAMAGE_DICE).fill(ITEM_CONFIG.ROCKET.DAMAGE_DIE_SIDES));
  });
});

describe("rollHealHalf", () => {
  test("rolls the heal's dice and gives back twice the points, never more than is missing", () => {
    // A large heal is 9d4: nine fours are 36 points, 72 half-points.
    expect(rollHealHalf("heal_large", 100, scripted(3, 3, 3, 3, 3, 3, 3, 3, 3))).toBe(72);
    // A minor heal is 3d4: three ones are 3 points, 6 half-points.
    expect(rollHealHalf("heal_minor", 100, scripted(0, 0, 0))).toBe(6);
    // Capped at what is missing.
    expect(rollHealHalf("heal_medium", 3, scripted(3, 3, 3, 3, 3, 3))).toBe(3);
  });

  test("draws one die per point of the heal's size, and none for a kind without dice", () => {
    const draws: number[] = [];
    const counting: ItemRandom = { nextInt: (n) => (draws.push(n), 0) };
    rollHealHalf("heal_medium", 100, counting);
    expect(draws).toEqual(Array(6).fill(ITEM_CONFIG.HEAL_DIE_SIDES));
    expect(rollHealHalf("haste", 100, scripted())).toBe(0);
  });
});
