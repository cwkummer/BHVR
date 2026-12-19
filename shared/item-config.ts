/**
 * Items: what exists, how much of it is laid out in a match and how likely each kind is. Every tunable number is
 * here, next to `duel-config.ts`; change loot balance here, not in `apps/server/src/room/items.ts`. It lives in
 * `shared/` so the client names and describes items the same way as the server.
 *
 * Items last for one match. Weapons and armor are never carried as inventory: picking one up adds its bonus to the
 * player's weapon or armor bonus (up to `DUEL_CONFIG.WEAPON_MAX` and `ARMOR_MAX`), but the item itself is still tracked,
 * because the winner of a duel can take it from the loser. Consumables are carried (up to `STACK_MAX` of each
 * kind) and used in duels, one per round. A heal costs the round nothing; haste locks Attack and chicken locks Flee for
 * the round. The rocket is the exception: it is fired from a building, never in a duel, and hits at once.
 */

/** The only thing the loot code needs from a random source (`RandomSource` in the server satisfies it). */
export type ItemRandom = { nextInt(n: number): number };

export const GEAR_KINDS = ["weapon", "armor"] as const;
export type GearKind = (typeof GEAR_KINDS)[number];

/** One-use items, in the order a player's inventory lists them. */
export const CONSUMABLE_KINDS = [
  "heal_minor",
  "heal_medium",
  "heal_large",
  "haste",
  "chicken",
  "rocket",
  "nitro",
] as const;
export type ConsumableKind = (typeof CONSUMABLE_KINDS)[number];

export const ITEM_KINDS = [...GEAR_KINDS, ...CONSUMABLE_KINDS] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** Whether a value (a stored kind, or one a client sent) is a consumable kind. */
export const isConsumableKind = (kind: unknown): kind is ConsumableKind =>
  (CONSUMABLE_KINDS as readonly unknown[]).includes(kind);

/** What a loot slot in a building holds before it is rolled: some gear, or a consumable. */
export type LootSlot = "gear" | "consumable";

/** A weighted choice: the value is picked with probability `weight` / (the weights' sum). Weights are whole numbers. */
export type Weighted<T> = readonly (readonly [value: T, weight: number])[];

export const ITEM_CONFIG = {
  /**
   * Each building rolls its two loot slots separately: a gear slot with `GEAR_CHANCE_PCT` and a consumable slot with
   * `CONSUMABLE_CHANCE_PCT`, so a building holds nothing, one item or both. Called once per building with the match's
   * random source, and it may return any list (for example `rng.nextInt(3) + 1` slots), in the order the items are laid
   * out. Two draws, always, so the rest of the layout does not depend on what they came to.
   */
  GEAR_CHANCE_PCT: 75,
  CONSUMABLE_CHANCE_PCT: 75,
  lootSlots: (rng: ItemRandom): readonly LootSlot[] => {
    const slots: LootSlot[] = [];
    if (rng.nextInt(100) < ITEM_CONFIG.GEAR_CHANCE_PCT) slots.push("gear");
    if (rng.nextInt(100) < ITEM_CONFIG.CONSUMABLE_CHANCE_PCT) slots.push("consumable");
    return slots;
  },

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

  /** A consumable slot is a heal 60% of the time, and haste, chicken, rocket and nitro 10% each. */
  CONSUMABLE_FAMILY_WEIGHTS: [
    ["heal", 60],
    ["haste", 10],
    ["chicken", 10],
    ["rocket", 10],
    ["nitro", 10],
  ] as Weighted<"heal" | "haste" | "chicken" | "rocket" | "nitro">,
  /** A heal is minor 50%, medium 35% or large 15% of the time. */
  HEAL_SIZE_WEIGHTS: [
    ["heal_minor", 50],
    ["heal_medium", 35],
    ["heal_large", 15],
  ] as Weighted<"heal_minor" | "heal_medium" | "heal_large">,
  /** Hit points a heal restores: this many four-sided dice (3d4, 6d4, 9d4). Whole hit points. */
  HEAL_DICE: { heal_minor: 3, heal_medium: 6, heal_large: 9 } as Readonly<Partial<Record<ConsumableKind, number>>>,
  HEAL_DIE_SIDES: 4,

  /** A player carries at most this many of each consumable kind: the bigger the heal, the more of it. */
  STACK_MAX: { heal_minor: 3, heal_medium: 4, heal_large: 5, haste: 2, chicken: 2, rocket: 2, nitro: 2 } as Readonly<
    Record<ConsumableKind, number>
  >,
  /** Consumables a player may use in one round of a duel. */
  USES_PER_ROUND: 1,

  /**
   * The rocket: used from inside a building (never in a duel) on another building at most `RANGE_STEPS` steps away in any
   * direction. It hits every player inside the target building at the moment it is fired, for `DAMAGE_DICE` dice of
   * `DAMAGE_DIE_SIDES` sides, whole hit points, ignoring damage reduction. The flight everyone sees afterwards is only
   * for show: it lasts as long as a trip there takes, divided by `SPEED_MULTIPLIER`.
   */
  ROCKET: { RANGE_STEPS: 2, SPEED_MULTIPLIER: 5, DAMAGE_DICE: 5, DAMAGE_DIE_SIDES: 4 },

  /**
   * Nitro: used from the side panel (never in a duel), it makes the player's trips take `TRAVEL_FACTOR` of the time for
   * `MATCH_NITRO_MS` (30 seconds), and speeds up a trip already under way. Only one can be active at a time. Stealth
   * (1.5 times as long) with Nitro (2/3) comes to normal speed.
   */
  NITRO: { TRAVEL_FACTOR: 2 / 3 },

  /**
   * What is drawn at random from a player who loses a duel or forfeits, from what they hold: this many weapons, armor
   * pieces and consumables (fewer if they have fewer). The winner of a duel takes the drawn items they can carry; the
   * drawn items they cannot carry, or all of them when a player forfeits, are left in the building. Everything the
   * player held that was not drawn is lost.
   */
  DEFEAT_LOOT: { weapons: 1, armor: 1, consumables: 2 },
} as const;

/** The dice of a heal as written on the screens, such as "3d4", from `HEAL_DICE` and `HEAL_DIE_SIDES`. */
const healDice = (kind: keyof typeof ITEM_CONFIG.HEAL_DICE): string =>
  `${ITEM_CONFIG.HEAL_DICE[kind]}d${ITEM_CONFIG.HEAL_DIE_SIDES}`;
const healLabel = (kind: keyof typeof ITEM_CONFIG.HEAL_DICE) => ({
  name: `${healDice(kind).toUpperCase()} Heal`,
  text: `Restores ${healDice(kind)} hit points now.`,
});

/** Names and one-line descriptions for the screens. The numbers in them come from `ITEM_CONFIG`, so they cannot drift. */
export const ITEM_LABELS: Readonly<Record<ConsumableKind, { name: string; text: string }>> = {
  heal_minor: healLabel("heal_minor"),
  heal_medium: healLabel("heal_medium"),
  heal_large: healLabel("heal_large"),
  haste: { name: "Haste", text: "You attack first and strike twice; locks Attack this round." },
  chicken: { name: "Chicken", text: "You flee this round and nothing can hit you." },
  rocket: {
    name: "Rocket",
    text: `Fire at a building up to ${ITEM_CONFIG.ROCKET.RANGE_STEPS} steps away: ${ITEM_CONFIG.ROCKET.DAMAGE_DICE}d${ITEM_CONFIG.ROCKET.DAMAGE_DIE_SIDES} damage to everyone inside, at once. Not usable in a duel.`,
  },
  nitro: {
    name: "Nitro",
    text: "For 30 seconds your trips take two thirds of the time, and the trip you are on speeds up now. Not usable in a duel.",
  },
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
