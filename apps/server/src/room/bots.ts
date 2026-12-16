/**
 * The players the room plays itself: the bots an admin adds to the queue. They have no connection. The room asks this
 * file what a bot does and carries it out as if the bot had sent the message: a bot in a building waits a while and sets
 * off for another one, and in a duel it picks Attack or Flee and may use an item each round. Pure, so it is unit tested.
 *
 * A bot knows only what a player's browser knows: its own building and the trips everyone has announced (`BotMemory`),
 * never where somebody stands inside a building. Its moves come from `shared/bot-moves.ts`, the same rules the test bots
 * (`integration/support/bot.ts`) follow, so a room full of bots behaves like a load test: wandering at first, then
 * hunting. Times are the real ones, scaled by `botPace`.
 */

import { moveToward, pickMove } from "shared/bot-moves";
import { type BuildingMap, stepsBetween, TRAVEL_STEP_MS } from "shared/building-map";
import type { ConsumableKind } from "shared/item-config";
import type { DuelAction, Trip } from "shared/protocol";
import type { RandomSource } from "../duel/random";

/** How much faster than production this room's clock runs: 1 normally, 0.1 at the fast pace (taken from the travel step). */
export const botPace = (travelStepMs: number): number => travelStepMs / TRAVEL_STEP_MS;

/** How long a bot stays in a building: 1 to 2 s one time in five and 3 to 8 s the rest (like the test bots), times `pace`. */
export function dwellMs(rng: RandomSource, pace: number): number {
  return pace * (rng.nextInt(10) < 2 ? 1_000 + rng.nextInt(1_001) : 3_000 + rng.nextInt(5_001));
}

/** One time in ten a bot flees. */
export function chooseAction(rng: RandomSource): DuelAction {
  return rng.nextInt(10) === 0 ? "FLEE" : "ATTACK";
}

const HEALS: readonly ConsumableKind[] = ["heal_large", "heal_medium", "heal_minor"];

/**
 * The consumable a bot uses this round of a duel, if any (the room allows one a round): chicken in place of a flee, the
 * biggest heal it has when it is below half its hit points, haste when it has fewer hit points than the other fighter.
 */
export function chooseItem(
  inventory: Partial<Record<ConsumableKind, number>>,
  action: DuelAction,
  hpHalf: { mine: number; theirs: number; max: number },
): ConsumableKind | null {
  const have = (kind: ConsumableKind) => (inventory[kind] ?? 0) > 0;
  if (action === "FLEE" && have("chicken")) return "chicken";
  if (hpHalf.mine * 2 < hpHalf.max) {
    const heal = HEALS.find(have);
    if (heal) return heal;
  }
  if (hpHalf.mine < hpHalf.theirs && have("haste")) return "haste";
  return null;
}

/** What the bots have heard of everybody's trips: each player's newest announced trip. One per room. */
export class BotMemory {
  private readonly lastTrip = new Map<string, Pick<Trip, "to" | "departedAt" | "arrivesAt">>();

  /** Takes in a trip that has started. */
  observe(trip: Trip): void {
    const seen = this.lastTrip.get(trip.playerId);
    if (!seen || trip.departedAt >= seen.departedAt) this.lastTrip.set(trip.playerId, trip);
  }

  /** Where each other player in `alive` probably is or is heading: the destination of their newest trip. */
  private destinations(selfId: string, alive: ReadonlySet<string>) {
    const out: { building: number; arrivesAt: number }[] = [];
    for (const [playerId, trip] of this.lastTrip) {
      if (playerId !== selfId && alive.has(playerId)) out.push({ building: trip.to, arrivesAt: trip.arrivesAt });
    }
    return out;
  }

  /** The buildings other players are on their way to, which a bot that wants no duel keeps out of. */
  headedTo(selfId: string, alive: ReadonlySet<string>, now: number): Set<number> {
    return new Set(
      this.destinations(selfId, alive)
        .filter((d) => d.arrivesAt > now)
        .map((d) => d.building),
    );
  }

  /** The building of the nearest other player known to be anywhere but `from`, or null when there is none. */
  nearestOpponent(
    map: BuildingMap,
    selfId: string,
    from: number,
    alive: ReadonlySet<string>,
    rng: RandomSource,
  ): number | null {
    const found = this.destinations(selfId, alive).filter((d) => d.building !== from);
    if (found.length === 0) return null;
    const best = Math.min(...found.map((d) => stepsBetween(map, from, d.building)));
    const nearest = found.filter((d) => stepsBetween(map, from, d.building) === best);
    return nearest[rng.nextInt(nearest.length)].building;
  }
}

/**
 * The building a bot in `from` sets off for. A hunter heads for the nearest player it has heard of; a wanderer (or a
 * hunter who has heard of nobody) goes one or two steps at random, keeping out of buildings somebody is heading for.
 */
export function chooseDestination(
  map: BuildingMap,
  memory: BotMemory,
  selfId: string,
  from: number,
  alive: ReadonlySet<string>,
  hunting: boolean,
  now: number,
  rng: RandomSource,
): number {
  const avoid = hunting ? undefined : memory.headedTo(selfId, alive, now);
  const target = hunting ? memory.nearestOpponent(map, selfId, from, alive, rng) : null;
  const to = target === null ? pickMove(map, from, rng, avoid) : moveToward(map, from, target, rng);
  return to === from ? pickMove(map, from, rng, avoid) : to;
}
