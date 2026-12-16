/**
 * How a scripted player chooses where to go: one or two steps at a time, and, once it hunts, towards another player.
 * Pure, so it is unit tested. Shared by the test bots (`integration/support/bot-moves.ts`) and the bots the room plays
 * for an admin (`apps/server/src/room/bots.ts`), so both behave alike.
 */
import { type BuildingMap, neighbours, stepsBetween } from "./building-map";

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
  return pool[rng.nextInt(pool.length)] ?? from;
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
 * Whether a bot hunts (heads for other players to start duels) `elapsedMs` into the match: never before the five-minute
 * mark; after it only the bots that drew `inHalf`; after the ten-minute mark all of them; and at any time all of them
 * once `playersAlive` (as the bot knows it, null when it does not yet) is `HUNT_ALL_WHEN_ALIVE` or fewer. `scale`
 * shrinks both times (the load test's fast pace).
 */
export function isHunting(elapsedMs: number, inHalf: boolean, scale = 1, playersAlive: number | null = null): boolean {
  if (playersAlive !== null && playersAlive <= HUNT_ALL_WHEN_ALIVE) return true;
  if (elapsedMs >= HUNT_ALL_AFTER_MS * scale) return true;
  return inHalf && elapsedMs >= HUNT_HALF_AFTER_MS * scale;
}
