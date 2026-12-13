import { type BuildingMap, buildingLabel } from "shared/building-map";
import { CONSUMABLE_KINDS, type Inventory, ITEM_LABELS } from "shared/item-config";
import type { GainedItem } from "shared/protocol";

/** Wording and small decisions for the screens, kept apart from `App` so they can be tested on their own. */

/** Shown on the build screen after the server dropped a queued player (no polls reached it for a few seconds). */
export const QUEUE_DROPPED_NOTICE =
  "You were removed from the queue because we lost contact with this tab. Browsers pause background tabs. Choose your build to rejoin.";

/** Whether an answer to a lobby poll means the server dropped the player: they were queued and are now asked to choose. */
export function wasDroppedFromQueue(before: string | undefined, after: string): boolean {
  return before === "lobby" && after === "choose_stats";
}

/** The match line of the HUD. The internal match id is deliberately not shown. */
export function matchStatusText(info: { playersAlive: number; playersTotal: number } | null | undefined): string {
  return info ? `In a match · ${info.playersAlive} of ${info.playersTotal} players left` : "In a match";
}

/** The connection line of the HUD. */
export function connectionStatusText(connected: boolean, superseded: boolean): string {
  if (connected) return "🟢 Connected";
  return superseded ? "🟡 This match is open in another tab" : "🔴 Reconnecting...";
}

/**
 * Where the player is, for the HUD: the building they are in, or the trip they are on and how long it has left.
 * `now` is on the server's clock.
 */
export function placeText(
  self: { buildingId: number | null; trip: { to: number; arrivesAt: number } | null } | null,
  map: BuildingMap | null,
  now: number,
): string {
  if (!self || !map) return "Finding your building…";
  if (self.trip) {
    const seconds = Math.max(0, Math.ceil((self.trip.arrivesAt - now) / 1000));
    return `On the road to ${buildingLabel(map, self.trip.to)} · arrives in ${seconds} s`;
  }
  return self.buildingId === null
    ? "Finding your building…"
    : `You are in building ${buildingLabel(map, self.buildingId)}`;
}

/** The player's hit points, from half-points: "HP 9.5 / 19". */
export function hpText(self: { hpHalf: number; maxHpHalf: number } | null): string {
  if (!self) return "";
  const half = (n: number) => (n % 2 === 0 ? String(n / 2) : (n / 2).toFixed(1));
  return `HP ${half(Math.max(0, self.hpHalf))} / ${half(self.maxHpHalf)}`;
}

/** The player's own weapon and armor bonuses: "Weapon +2 · Armor +1". */
export function gearText(self: { weaponBonus: number; armorBonus: number } | null): string {
  if (!self) return "";
  return `Weapon +${self.weaponBonus} · Armor +${self.armorBonus}`;
}

/** The consumables the player carries, in the order of `CONSUMABLE_KINDS`: "Minor heal ×2, Haste ×1" ("none" when empty). */
export function inventoryText(inventory: Inventory | null | undefined): string {
  const parts = CONSUMABLE_KINDS.filter((k) => (inventory?.[k] ?? 0) > 0).map(
    (k) => `${ITEM_LABELS[k].name} ×${inventory?.[k]}`,
  );
  return parts.length > 0 ? parts.join(", ") : "none";
}

/** One item as told to the player who picked it up: "Weapon +2", "Haste". */
export function itemText(item: GainedItem): string {
  if (item.kind === "weapon") return `Weapon +${item.bonus}`;
  if (item.kind === "armor") return `Armor +${item.bonus}`;
  return ITEM_LABELS[item.kind].name;
}

/** The line shown when the player picks something up: "Found Weapon +2, Haste" or, after a duel, "Looted ...". */
export function gainedText(source: "building" | "defeated", items: readonly GainedItem[]): string {
  return `${source === "defeated" ? "Looted" : "Found"} ${items.map(itemText).join(", ")}`;
}

/** What a consumable used in a duel did, for the duel log: "Ann used Minor heal (+2.5 HP)". */
export function itemUseText(name: string, use: { kind: keyof typeof ITEM_LABELS; healedHalf: number }): string {
  const half = (n: number) => (n % 2 === 0 ? String(n / 2) : (n / 2).toFixed(1));
  const label = ITEM_LABELS[use.kind].name;
  return use.healedHalf > 0 ? `${name} used ${label} (+${half(use.healedHalf)} HP)` : `${name} used ${label}`;
}

/** The last stretch of a match, in which its clock is shown in red. */
export const LOW_TIME_MS = 2 * 60_000;

/** Whether `leftMs` is little enough to warn about. */
export const isLowOnTime = (leftMs: number): boolean => leftMs <= LOW_TIME_MS;

/** A time left as minutes and seconds ("14:32", "0:05"), counting a started second as not yet gone; never below 0:00. */
export function clockText(leftMs: number): string {
  const seconds = Math.max(0, Math.ceil(leftMs / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Hit points from half-points for the number beside a health bar: a whole number, rounded down (never below 0). */
export const wholeHp = (hpHalf: number): number => Math.floor(Math.max(0, hpHalf) / 2);
