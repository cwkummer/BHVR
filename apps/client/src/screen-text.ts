import { ITEM_LABELS } from "shared/item-config";
import type { GainedItem } from "shared/protocol";

/** Wording and small decisions for the screens, kept apart from `App` so they can be tested on their own. */

/** Shown on the build screen after the server dropped a queued player (no polls reached it for a few seconds). */
export const QUEUE_DROPPED_NOTICE =
  "You were removed from the queue because we lost contact with this tab. Browsers pause background tabs. Choose your build to rejoin.";

/** Whether an answer to a lobby poll means the server dropped the player: they were queued and are now asked to choose. */
export function wasDroppedFromQueue(before: string | undefined, after: string): boolean {
  return before === "lobby" && after === "choose_stats";
}

/** The connection line of the HUD. */
export function connectionStatusText(connected: boolean, superseded: boolean): string {
  if (connected) return "🟢 Connected";
  return superseded ? "🟡 This match is open in another tab" : "🔴 Reconnecting...";
}

/** One item as told to the player who picked it up: "Weapon +2", "Haste". */
export function itemText(item: GainedItem): string {
  if (item.kind === "weapon") return `Weapon +${item.bonus}`;
  if (item.kind === "armor") return `Armor +${item.bonus}`;
  return ITEM_LABELS[item.kind].name;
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

/** A time of day on this page's clock, 24-hour with seconds ("14:03:27"), for the kill feed. */
export function timeOfDayText(epochMs: number): string {
  const d = new Date(epochMs);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
