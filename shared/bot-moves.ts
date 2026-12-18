/**
 * How a scripted player chooses what to do: how long it stays in a building, where it goes (one or two steps at a time,
 * and, once it hunts, towards another player), and what it does in a duel. Pure, so it is unit tested. Shared by the test
 * bots (`apps/server/integration/support/bot.ts`) and the bots the room plays for an admin (`GameRoom`, see
 * `docs/admin.md`), so both behave alike. A bot knows only what a player's browser knows: its own building and the trips
 * everyone has announced (`TripMemory`), never where somebody stands inside a building.
 */
import { type BuildingMap, neighbours, stepsBetween, TRAVEL_STEP_MS } from "./building-map";
import { DUEL_CONFIG } from "./duel-config";
import { type ConsumableKind, ITEM_CONFIG } from "./item-config";
import type { DuelAction, Trip } from "./protocol";

/** The one thing the choices need from a random source (the server's `RandomSource` fits). */
export type RandomSource = { nextInt(n: number): number };

/** The buildings exactly `steps` steps from `from`. */
export function ring(map: BuildingMap, from: number, steps: number): number[] {
  if (steps === 1) return neighbours(map, from);
  const out: number[] = [];
  for (let id = 0; id < map.count; id++) if (stepsBetween(map, from, id) === steps) out.push(id);
  return out;
}

/** One step 80% of the time and two steps 20% of the time (`pickMove` falls back to one on a map too small for two). */
export function stepsToMove(rng: RandomSource): 1 | 2 {
  return rng.nextInt(10) < 8 ? 1 : 2;
}

/**
 * A random building one or two steps from `from` (80% one step, 20% two). Buildings in `avoid` (where other players are
 * known to be heading) are left out while there is any other choice: first of the length drawn, then of the other
 * length, and only when every building within two steps is in `avoid` is one of them picked. Without `avoid` the
 * choice, and the random numbers it uses, are the same as they ever were.
 */
export function pickMove(map: BuildingMap, from: number, rng: RandomSource, avoid?: ReadonlySet<number>): number {
  const wanted = stepsToMove(rng);
  const choices = ring(map, from, wanted);
  const near = choices.length > 0 ? choices : [...ring(map, from, 1), ...ring(map, from, 2)];
  const free = (list: number[]) => (avoid ? list.filter((b) => !avoid.has(b)) : list);
  let pool = free(near);
  if (pool.length === 0) pool = free([...ring(map, from, 1), ...ring(map, from, 2)]);
  if (pool.length === 0) pool = near;
  if (pool.length === 0) return from; // a map of one building: nowhere else to go
  return pool[rng.nextInt(pool.length)];
}

/**
 * The building to go to in order to get closer to `target`: always two steps from `from`, of those the ones that end
 * closest to the target; a target within two steps is simply the answer. (A target more than two steps away always
 * has a building exactly two steps from `from` on the way to it, so the choice is never empty.)
 */
export function moveToward(map: BuildingMap, from: number, target: number, rng: RandomSource): number {
  const away = stepsBetween(map, from, target);
  if (away <= 2) return target;
  const choices = ring(map, from, 2);
  const best = Math.min(...choices.map((b) => stepsBetween(map, b, target)));
  const closest = choices.filter((b) => stepsBetween(map, b, target) === best);
  return closest[rng.nextInt(closest.length)];
}

/** How far into a match (ms, at the real pace) half of the bots (chosen at random) start hunting, and when all of them do. */
export const HUNT_HALF_AFTER_MS = 4 * 60_000;
export const HUNT_ALL_AFTER_MS = 8 * 60_000;
/** Every bot hunts, whatever the time, once this many players or fewer are left in its match. */
export const HUNT_ALL_WHEN_ALIVE = 3;

/**
 * Whether a bot hunts (heads for other players to start duels) `elapsedMs` into the match: never before the four-minute
 * mark; after it only the bots that drew `inHalf`; after the eight-minute mark all of them; and at any time all of them
 * once `playersAlive` (as the bot knows it, null when it does not yet) is `HUNT_ALL_WHEN_ALIVE` or fewer. `scale`
 * shrinks both times (the load test's fast pace).
 */
export function isHunting(elapsedMs: number, inHalf: boolean, scale = 1, playersAlive: number | null = null): boolean {
  if (playersAlive !== null && playersAlive <= HUNT_ALL_WHEN_ALIVE) return true;
  if (elapsedMs >= HUNT_ALL_AFTER_MS * scale) return true;
  return inHalf && elapsedMs >= HUNT_HALF_AFTER_MS * scale;
}

/** How much faster than production a room's clock runs: 1 normally, 0.1 at the fast pace (taken from the travel step). */
export const botPace = (travelStepMs: number): number => travelStepMs / TRAVEL_STEP_MS;

/** How long a bot stays in a building: 1 to 2 s one time in five and 3 to 8 s the rest, times `pace` (1 is production). */
export function dwellMs(rng: RandomSource, pace: number): number {
  return pace * (rng.nextInt(10) < 2 ? 1_000 + rng.nextInt(1_001) : 3_000 + rng.nextInt(5_001));
}

/** A bot that hunts wants to flee below this share of its maximum hit points... */
export const HUNTER_FLEE_BELOW = 0.25;
/** ...and one that does not hunt below this share. */
export const OTHER_FLEE_BELOW = 0.5;

/** What a bot knows when deciding whether to flee: its hit points, whether it hunts and whether its last attempt failed. */
export type FleeSituation = {
  /** Its hit points and its maximum, in half-points. */
  mineHalf: number;
  maxHalf: number;
  hunting: boolean;
  /** It tried to flee in the previous round and failed: it tries again, whatever its hit points. */
  failedFleeLastRound: boolean;
};

/**
 * Whether a bot wants to leave the duel: its last attempt failed, or it is below a quarter of its hit points when it hunts
 * and below half when it does not. Whether it can try this round is another matter (`chooseAction`; a chicken works in any round).
 */
export function wantsToFlee(s: FleeSituation): boolean {
  if (s.failedFleeLastRound) return true;
  return s.mineHalf < s.maxHalf * (s.hunting ? HUNTER_FLEE_BELOW : OTHER_FLEE_BELOW);
}

/** A bot's choice for round `round`: Flee when it wants to and the round allows it (`FLEE_FROM_ROUND`), otherwise Attack. It draws no random numbers. */
export function chooseAction(round: number, s: FleeSituation): DuelAction {
  return round >= DUEL_CONFIG.FLEE_FROM_ROUND && wantsToFlee(s) ? "FLEE" : "ATTACK";
}

const HEALS: readonly ConsumableKind[] = ["heal_large", "heal_medium", "heal_minor"];

/**
 * The consumable a bot uses this round of a duel, if any (the room allows one a round): chicken whenever it wants to flee
 * (`wantsFlee`, `action === "FLEE"` if not given) and has one, in any round, because a chicken works at once; otherwise the
 * biggest heal it has when it is below half its hit points; otherwise haste (only in a round it attacks) when it has fewer hit points than
 * the other fighter. It takes no random draws, so what a bot does with its items does not change anything else it chooses.
 */
export function chooseItem(
  inventory: Partial<Record<ConsumableKind, number>>,
  action: DuelAction,
  hpHalf: { mine: number; theirs: number; max: number },
  wantsFlee: boolean = action === "FLEE",
): ConsumableKind | null {
  const have = (kind: ConsumableKind) => (inventory[kind] ?? 0) > 0;
  if (wantsFlee && have("chicken")) return "chicken";
  if (hpHalf.mine * 2 < hpHalf.max) {
    const heal = HEALS.find(have);
    if (heal) return heal;
  }
  // Haste forces an Attack, so a bot that is fleeing never uses it.
  if (action === "ATTACK" && hpHalf.mine < hpHalf.theirs && have("haste")) return "haste";
  return null;
}

/** Whether a trip's player is still in the match (the room knows by id, a test bot by the name in a kill notice). */
export type StillIn = (trip: Pick<Trip, "playerId" | "username">) => boolean;

/** What a match's bots have heard of everybody's trips: each player's newest announced trip. One per match. */
export class TripMemory {
  private readonly lastTrip = new Map<string, Trip>();

  /** Takes in a trip that has started; only each player's newest is kept. */
  observe(trip: Trip): void {
    const seen = this.lastTrip.get(trip.playerId);
    if (!seen || trip.departedAt >= seen.departedAt) this.lastTrip.set(trip.playerId, trip);
  }

  /**
   * Where each other player still in the match probably is or is heading: the destination of their newest trip. A player
   * who has not been heard of travelling has not moved from where the match put them, which a bot cannot see.
   */
  destinations(selfId: string, isIn: StillIn): { playerId: string; building: number; arrivesAt: number }[] {
    const out: { playerId: string; building: number; arrivesAt: number }[] = [];
    for (const [playerId, t] of this.lastTrip) {
      if (playerId !== selfId && isIn(t)) out.push({ playerId, building: t.to, arrivesAt: t.arrivesAt });
    }
    return out;
  }

  /** The buildings other players are on their way to, so a bot that wants no duel can keep out of them. */
  headedTo(selfId: string, isIn: StillIn, now: number): Set<number> {
    return new Set(
      this.destinations(selfId, isIn)
        .filter((d) => d.arrivesAt > now)
        .map((d) => d.building),
    );
  }

  /**
   * The building of the nearest other player (fewest steps from `from`, ties broken at random), for a bot that wants a
   * duel: where that player is, or, for one on a trip, where it is heading, since that is where it will be. Null when
   * nobody is known to be anywhere but `from` itself.
   */
  nearestOpponent(map: BuildingMap, selfId: string, from: number, isIn: StillIn, rng: RandomSource): number | null {
    const found = this.destinations(selfId, isIn).filter((d) => d.building !== from);
    if (found.length === 0) return null;
    const best = Math.min(...found.map((d) => stepsBetween(map, from, d.building)));
    const nearest = found.filter((d) => stepsBetween(map, from, d.building) === best);
    return nearest[rng.nextInt(nearest.length)].building;
  }

  /**
   * When the first of the players heading for `building` arrives (epoch ms), or null if nobody is on the way there. A
   * hunter in that building waits for them instead of leaving: an arrival where somebody stands starts a duel at once,
   * so it need not wait for any others.
   */
  incomingTo(selfId: string, isIn: StillIn, building: number, now: number): number | null {
    const arrivals = this.destinations(selfId, isIn)
      .filter((d) => d.building === building && d.arrivesAt > now)
      .map((d) => d.arrivesAt);
    return arrivals.length === 0 ? null : Math.min(...arrivals);
  }
}

/**
 * The building a hunting bot that carries a rocket fires at before it sets off: where the nearest player it has heard of is
 * (see `TripMemory.nearestOpponent`) when that is within the rocket's range, otherwise null (the bot holds on to it).
 */
export function chooseRocketTarget(
  map: BuildingMap,
  memory: TripMemory,
  selfId: string,
  from: number,
  isIn: StillIn,
  rng: RandomSource,
): number | null {
  const target = memory.nearestOpponent(map, selfId, from, isIn, rng);
  return target !== null && stepsBetween(map, from, target) <= ITEM_CONFIG.ROCKET.RANGE_STEPS ? target : null;
}

/**
 * The building a bot in `from` sets off for, and the building it is chasing (null when it is not). A hunter heads for the
 * nearest player it has heard of; a wanderer (or a hunter who has heard of nobody) goes one or two steps at random,
 * keeping out of buildings somebody is heading for. The bot never stays where it is.
 */
export function chooseDestination(
  map: BuildingMap,
  memory: TripMemory,
  selfId: string,
  from: number,
  isIn: StillIn,
  hunting: boolean,
  now: number,
  rng: RandomSource,
): { to: number; target: number | null } {
  const avoid = hunting ? undefined : memory.headedTo(selfId, isIn, now);
  const target = hunting ? memory.nearestOpponent(map, selfId, from, isIn, rng) : null;
  const to = target === null ? pickMove(map, from, rng, avoid) : moveToward(map, from, target, rng);
  return { to: to === from ? pickMove(map, from, rng, avoid) : to, target };
}
