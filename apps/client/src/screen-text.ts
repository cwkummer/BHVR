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

/** Half-points as points, with a decimal only for an odd number: 5 gives "2.5", 6 gives "3". */
export const halfText = (n: number): string => (n % 2 === 0 ? String(n / 2) : (n / 2).toFixed(1));

/** What a consumable used in a duel did, for the duel log: "Ann used 3D4 Heal (+2.5 HP)". */
export function itemUseText(name: string, use: { kind: keyof typeof ITEM_LABELS; healedHalf: number }): string {
  const label = ITEM_LABELS[use.kind].name;
  // A rocket hit is recorded as a use of the rocket by the victim, with the damage as a negative heal.
  if (use.kind === "rocket") return `${name} was hit by a rocket (−${halfText(-use.healedHalf)} HP)`;
  return use.healedHalf > 0 ? `${name} used ${label} (+${halfText(use.healedHalf)} HP)` : `${name} used ${label}`;
}

/** The fill colour of a health bar (a Tailwind class) for the share of health left, 0 to 100. */
export const hpBarColor = (pct: number): string =>
  pct > 50 ? "bg-emerald-500" : pct > 25 ? "bg-amber-400" : "bg-rose-500";

/**
 * The line under the duel buttons saying how the round will go for the player: `usedItem` is the consumable they
 * used this round (if any), `locked` whether it is too late to choose, and `myAction` what they picked (null: nothing,
 * which counts as Attack).
 */
export function duelHintText(state: {
  over: boolean;
  usedItem: "chicken" | "haste" | "other" | null;
  locked: boolean;
  myAction: "ATTACK" | "FLEE" | null;
  secondsLeft: number;
  /** Dev only: the duel is paused. */
  paused?: boolean;
  /** For a screen reader: no seconds, which would change every second and be read out each time. */
  announce?: boolean;
}): string {
  if (state.over) return "The duel is over. Exit when you are ready.";
  if (state.paused) return "The duel is paused. The round continues from here when it is resumed.";
  if (state.usedItem === "chicken") return "You will flee at the end of this round and nothing can hit you.";
  if (state.usedItem === "haste") return "You will strike first, twice, this round.";
  if (state.locked) return `Locked in: you will ${state.myAction === "FLEE" ? "flee" : "attack"} this round.`;
  if (state.myAction === null) {
    return state.announce
      ? "No choice yet: you will attack when the round ends."
      : `No choice yet: you will attack in ${state.secondsLeft}s.`;
  }
  if (state.myAction === "ATTACK") return "You will attack this round.";
  return "You will flee at the end of this round (the enemy may still hit you).";
}

/** Whether the popup of what the player found is shown: not while a duel or its result is on screen, which would hide it. */
export const foundPopupVisible = (found: readonly unknown[] | null, duelOrResultShown: boolean): boolean =>
  found !== null && !duelOrResultShown;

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
