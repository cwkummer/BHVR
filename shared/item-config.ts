/**
 * Items: what exists, how much of it is laid out in a match and how likely each kind is. Every tunable number is
 * here, next to `duel-config.ts`; change loot balance here, not in `apps/server/src/room/items.ts`. It lives in
 * `shared/` so the client names and describes items the same way as the server.
 *
 * Items last for one match. Weapons and armor are never carried as inventory: picking one up adds its bonus to the
 * player's weapon or armor bonus (up to `DUEL_CONFIG.WEAPON_MAX` and `ARMOR_MAX`), but the item itself is still tracked,
 * because the winner of a duel can take it from the loser. Consumables are carried (up to `CONSUMABLE_STACK_MAX` of each
 * kind) and used in duels, one per round, at no cost to the round's Attack or Flee.
 */

/** The only thing the loot code needs from a random source (`RandomSource` in the server satisfies it). */
export type ItemRandom = { nextInt(n: number): number };

export const GEAR_KINDS = ["weapon", "armor"] as const;
export type GearKind = (typeof GEAR_KINDS)[number];

/** One-use items, in the order a player's inventory lists them. */
export const CONSUMABLE_KINDS = ["heal_minor", "heal_medium", "heal_large", "haste", "chicken"] as const;
export type ConsumableKind = (typeof CONSUMABLE_KINDS)[number];

export const ITEM_KINDS = [...GEAR_KINDS, ...CONSUMABLE_KINDS] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export const isGearKind = (kind: string): kind is GearKind => (GEAR_KINDS as readonly string[]).includes(kind);
export const isConsumableKind = (kind: string): kind is ConsumableKind =>
  (CONSUMABLE_KINDS as readonly string[]).includes(kind);

/** What a loot slot in a building holds before it is rolled: some gear, or a consumable. */
export type LootSlot = "gear" | "consumable";

/** A weighted choice: the value is picked with probability `weight` / (the weights' sum). Weights are whole numbers. */
export type Weighted<T> = readonly (readonly [value: T, weight: number])[];

export const ITEM_CONFIG = {
  /**
   * The loot laid out in each building when the match starts: one entry per item, in order. Called once per building
   * with the match's random source, so it may return a different number each time (for example
   * `rng.nextInt(3) + 1` slots). The default is one piece of gear and one consumable in every building.
   */
  lootSlots: (_rng: ItemRandom): readonly LootSlot[] => ["gear", "consumable"],

  /** A gear slot is a weapon or armor with these weights (50/50). */
  GEAR_KIND_WEIGHTS: [
    ["weapon", 1],
    ["armor", 1],
  ] as Weighted<GearKind>,
  /** A weapon's bonus: +1 half the time, +2 35% and +3 15% of the time. */
  WEAPON_BONUS_WEIGHTS: [
    [1, 50],
    [2, 35],
    [3, 15],
  ] as Weighted<number>,
  /** An armor's bonus: +1 60% and +2 40% of the time. */
  ARMOR_BONUS_WEIGHTS: [
    [1, 60],
    [2, 40],
  ] as Weighted<number>,

  /** A consumable slot is a heal, haste or chicken, one in three each. */
  CONSUMABLE_FAMILY_WEIGHTS: [
    ["heal", 1],
    ["haste", 1],
    ["chicken", 1],
  ] as Weighted<"heal" | "haste" | "chicken">,
  /** A heal is minor 50%, medium 35% or large 15% of the time. */
  HEAL_SIZE_WEIGHTS: [
    ["heal_minor", 50],
    ["heal_medium", 35],
    ["heal_large", 15],
  ] as Weighted<ConsumableKind>,
  /** Hit points a heal restores: this many six-sided dice (d6, 2d6, 3d6). Whole hit points. */
  HEAL_DICE: { heal_minor: 1, heal_medium: 2, heal_large: 3 } as Readonly<Partial<Record<ConsumableKind, number>>>,
  HEAL_DIE_SIDES: 6,

  /** A player carries at most this many of each consumable kind. */
  CONSUMABLE_STACK_MAX: 3,
  /** Consumables a player may use in one round of a duel. */
  USES_PER_ROUND: 1,

  /**
   * What is drawn at random from a player who loses a duel or forfeits, from what they hold: this many weapons, armor
   * pieces and consumables (fewer if they have fewer). The winner of a duel takes the drawn items they can carry; the
   * drawn items they cannot carry, or all of them when a player forfeits, are left in the building. Everything the
   * player held that was not drawn is lost.
   */
  DEFEAT_LOOT: { weapons: 1, armor: 1, consumables: 2 },
} as const;

/** Names and one-line descriptions for the screens. */
export const ITEM_LABELS: Readonly<Record<ConsumableKind, { name: string; text: string }>> = {
  heal_minor: { name: "Minor heal", text: "Restores 1d6 hit points now." },
  heal_medium: { name: "Medium heal", text: "Restores 2d6 hit points now." },
  heal_large: { name: "Large heal", text: "Restores 3d6 hit points now." },
  haste: { name: "Haste", text: "You attack first this round." },
  chicken: { name: "Chicken", text: "You flee this round and nothing can hit you." },
};

/** What a player carries: how many of each consumable (kinds they have none of are left out). */
export type Inventory = Partial<Record<ConsumableKind, number>>;

/** One entry of a weighted table, picked with one draw from `rng`. Throws on an empty or all-zero table. */
export function pickWeighted<T>(rng: ItemRandom, table: Weighted<T>): T {
  const total = table.reduce((sum, [, weight]) => sum + weight, 0);
  if (!(total > 0)) throw new RangeError("A weighted table needs a positive total weight");
  let roll = rng.nextInt(total);
  for (const [value, weight] of table) {
    if (roll < weight) return value;
    roll -= weight;
  }
  throw new Error("unreachable: the roll is below the total weight");
}
