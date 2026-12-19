/**
 * The rules for items in a match, as pure functions: rolling the loot laid out in the buildings, what a player can pick
 * up, and what the winner of a duel takes from the loser. No storage and no clock: the random source is passed in, and
 * every number comes from `shared/item-config.ts`. `item-store.ts` keeps the items; `game-room.ts` applies these rules.
 */
import { DUEL_CONFIG } from "shared/duel-config";
import {
  CONSUMABLE_KINDS,
  type ConsumableKind,
  type GearKind,
  type Inventory,
  ITEM_CONFIG,
  type ItemKind,
  type ItemRandom,
  isConsumableKind,
  type LootSlot,
  pickWeighted,
} from "shared/item-config";
import type { GainedItem } from "shared/protocol";

type ItemConfig = typeof ITEM_CONFIG;

/** An item as stored: in a building (`buildingId`) or carried by a player (`ownerId`), never both. `value` is a weapon's or armor's bonus (0 for a consumable). */
export type ItemRow = {
  id: number;
  kind: ItemKind;
  value: number;
  ownerId: string | null;
  buildingId: number | null;
  /** When it was last put down in a building (epoch ms); absent for loot laid out at the start. */
  droppedAt?: number;
};

/** An item that does not exist yet: what the loot roll returns. */
export type NewItem = { kind: ItemKind; value: number };

/** What decides whether a player can take an item: their gear bonuses and how many of each consumable they carry. */
export type Carry = { weaponBonus: number; armorBonus: number; inventory: Inventory };

// ---------------------------------------------------------------------------------------------------------
// Rolling loot
// ---------------------------------------------------------------------------------------------------------

/** One item for one loot slot. */
export function rollItem(rng: ItemRandom, slot: LootSlot, config: ItemConfig = ITEM_CONFIG): NewItem {
  if (slot === "gear") {
    const kind: GearKind = pickWeighted(rng, config.GEAR_KIND_WEIGHTS);
    const value = pickWeighted(rng, kind === "weapon" ? config.WEAPON_BONUS_WEIGHTS : config.ARMOR_BONUS_WEIGHTS);
    return { kind, value };
  }
  const family = pickWeighted(rng, config.CONSUMABLE_FAMILY_WEIGHTS);
  const kind: ConsumableKind = family === "heal" ? pickWeighted(rng, config.HEAL_SIZE_WEIGHTS) : family;
  return { kind, value: 0 };
}

/**
 * The loot for the whole map: for each building in turn, one item per slot `config.lootSlots` returns (none, one or two
 * by default). Ids count up from 1
 * in that order. Every building gets loot, including the ones players start in (they pick it up only by arriving).
 */
export function layOutLoot(
  buildingCount: number,
  rng: ItemRandom,
  config: ItemConfig = ITEM_CONFIG,
): { id: number; buildingId: number; item: NewItem }[] {
  const laid: { id: number; buildingId: number; item: NewItem }[] = [];
  for (let buildingId = 0; buildingId < buildingCount; buildingId++) {
    for (const slot of config.lootSlots(rng))
      laid.push({ id: laid.length + 1, buildingId, item: rollItem(rng, slot, config) });
  }
  return laid;
}

// ---------------------------------------------------------------------------------------------------------
// Carrying
// ---------------------------------------------------------------------------------------------------------

/** How many of each consumable these items are. */
export function inventoryOf(items: readonly Pick<ItemRow, "kind">[]): Inventory {
  const inventory: Inventory = {};
  for (const { kind } of items) if (isConsumableKind(kind)) inventory[kind] = (inventory[kind] ?? 0) + 1;
  return inventory;
}

/** Whether a player with `carry` can take `item`: gear must not push a bonus past its maximum, a consumable must not pass the stack limit. */
export function canTake(
  item: Pick<ItemRow, "kind" | "value">,
  carry: Carry,
  config: ItemConfig = ITEM_CONFIG,
  duel = DUEL_CONFIG,
): boolean {
  if (item.kind === "weapon") return carry.weaponBonus + item.value <= duel.WEAPON_MAX;
  if (item.kind === "armor") return carry.armorBonus + item.value <= duel.ARMOR_MAX;
  return (carry.inventory[item.kind] ?? 0) < config.STACK_MAX[item.kind];
}

/** `carry` after taking `item` (a new object; the input is not changed). Call only when `canTake` says yes. */
export function withItem(carry: Carry, item: Pick<ItemRow, "kind" | "value">): Carry {
  if (item.kind === "weapon") return { ...carry, weaponBonus: carry.weaponBonus + item.value };
  if (item.kind === "armor") return { ...carry, armorBonus: carry.armorBonus + item.value };
  return { ...carry, inventory: { ...carry.inventory, [item.kind]: (carry.inventory[item.kind] ?? 0) + 1 } };
}

/**
 * A player's weapon and armor bonuses: the sum of the weapons and armor they carry. They are not stored (picking
 * something up writes the item only), so this is the one place they come from.
 */
export function gearOf(carried: readonly Pick<ItemRow, "kind" | "value">[]): {
  weaponBonus: number;
  armorBonus: number;
} {
  let weaponBonus = 0;
  let armorBonus = 0;
  for (const item of carried) {
    if (item.kind === "weapon") weaponBonus += item.value;
    else if (item.kind === "armor") armorBonus += item.value;
  }
  return { weaponBonus, armorBonus };
}

/** What an item is called when it is announced to its new owner. */
export function gained(item: Pick<ItemRow, "kind" | "value">): GainedItem {
  return item.kind === "weapon" || item.kind === "armor"
    ? { kind: item.kind, bonus: item.value }
    : { kind: item.kind as ConsumableKind, bonus: 0 };
}

/**
 * A player arrives in a building: they take everything there they can carry, lowest id first. Anything that would
 * push a bonus or a stack past its limit stays where it is.
 */
export function pickUpFromBuilding(
  inBuilding: readonly ItemRow[],
  carry: Carry,
  config: ItemConfig = ITEM_CONFIG,
): { taken: ItemRow[]; carry: Carry } {
  const taken: ItemRow[] = [];
  let now = carry;
  for (const item of [...inBuilding].sort((a, b) => a.id - b.id)) {
    if (!canTake(item, now, config)) continue;
    now = withItem(now, item);
    taken.push(item);
  }
  return { taken, carry: now };
}

/**
 * The half-points a heal of `kind` restores to a fighter missing `missingHalf`: its dice (`HEAL_DICE`, whole hit points)
 * rolled, doubled, and never more than is missing. Call only for a heal, and only when something is missing (a heal at
 * full health is refused and keeps the item, so no dice are rolled).
 */
export function rollHealHalf(
  kind: ConsumableKind,
  missingHalf: number,
  rng: ItemRandom,
  config: ItemConfig = ITEM_CONFIG,
): number {
  const dice = config.HEAL_DICE[kind] ?? 0;
  let points = 0;
  for (let i = 0; i < dice; i++) points += 1 + rng.nextInt(config.HEAL_DIE_SIDES);
  return Math.min(missingHalf, 2 * points);
}

/**
 * The half-points of damage one rocket does to one player: its dice (`ROCKET`, whole hit points) rolled and doubled. Damage
 * reduction does not apply (a rocket is not an attack), and it is not capped: the caller keeps hit points at 0 or more.
 */
export function rollRocketDamageHalf(rng: ItemRandom, config: ItemConfig = ITEM_CONFIG): number {
  let points = 0;
  for (let i = 0; i < config.ROCKET.DAMAGE_DICE; i++) points += 1 + rng.nextInt(config.ROCKET.DAMAGE_DIE_SIDES);
  return 2 * points;
}

// ---------------------------------------------------------------------------------------------------------
// Looting a defeated player
// ---------------------------------------------------------------------------------------------------------

/** `count` items drawn at random from `items`, without repeats (all of them when there are fewer). */
export function drawSome<T>(rng: ItemRandom, items: readonly T[], count: number): T[] {
  const pool = [...items];
  const drawn: T[] = [];
  while (drawn.length < count && pool.length > 0) drawn.push(pool.splice(rng.nextInt(pool.length), 1)[0]);
  return drawn;
}

/** What is drawn from a player's items when they leave the match: `DEFEAT_LOOT` weapons, armor pieces and consumables, at random. */
export function drawLoot(items: readonly ItemRow[], rng: ItemRandom, config: ItemConfig = ITEM_CONFIG): ItemRow[] {
  const sorted = [...items].sort((a, b) => a.id - b.id);
  return [
    ...drawSome(
      rng,
      sorted.filter((i) => i.kind === "weapon"),
      config.DEFEAT_LOOT.weapons,
    ),
    ...drawSome(
      rng,
      sorted.filter((i) => i.kind === "armor"),
      config.DEFEAT_LOOT.armor,
    ),
    ...drawSome(
      rng,
      sorted.filter((i) => (CONSUMABLE_KINDS as readonly string[]).includes(i.kind)),
      config.DEFEAT_LOOT.consumables,
    ),
  ];
}

/**
 * The winner of a duel takes items from the loser: the ones `drawLoot` draws, as many as the winner can carry (a drawn
 * item the winner cannot carry is not replaced by another). `left` is the drawn items the winner did not take: the caller
 * puts them in the building. The loser's other items, never drawn, are lost.
 */
export function takeFromDefeated(
  loserItems: readonly ItemRow[],
  winner: Carry,
  rng: ItemRandom,
  config: ItemConfig = ITEM_CONFIG,
): { taken: ItemRow[]; left: ItemRow[]; carry: Carry } {
  const drawn = drawLoot(loserItems, rng, config);
  const taken: ItemRow[] = [];
  const left: ItemRow[] = [];
  let carry = winner;
  for (const item of drawn) {
    if (canTake(item, carry, config)) {
      carry = withItem(carry, item);
      taken.push(item);
    } else {
      left.push(item);
    }
  }
  return { taken, left, carry };
}
