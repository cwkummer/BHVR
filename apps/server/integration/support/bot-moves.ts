/**
 * How the load test's bots choose where to go, and what they can know about other players. Pure, so it is unit tested.
 *
 * A bot moves one or two steps at a time. Players inside buildings are not visible to anyone (the room only
 * announces trips), so a hunting bot works out where others probably are from the trips it has heard of, as a real
 * client could: whoever finished a trip to a building is taken to be in it until a later trip says otherwise.
 */

import {
  HUNT_ALL_AFTER_MS,
  HUNT_ALL_WHEN_ALIVE,
  HUNT_HALF_AFTER_MS,
  isHunting,
  moveToward,
  pickMove,
  ring,
  stepsToMove,
} from "shared/bot-moves";
import { type BuildingMap, stepsBetween } from "shared/building-map";
import type { ServerMessage, Trip } from "shared/protocol";
import type { RandomSource } from "../../src/duel/random";

export {
  HUNT_ALL_AFTER_MS,
  HUNT_ALL_WHEN_ALIVE,
  HUNT_HALF_AFTER_MS,
  isHunting,
  moveToward,
  pickMove,
  ring,
  stepsToMove,
};

/** What a match's bots have heard about everybody's trips (shared by the bots of one match). */
export class World {
  /** Each player's newest announced trip, by player id. */
  private readonly lastTrip = new Map<string, Trip>();
  private readonly out = new Set<string>(); // usernames of players killed
  readonly map: BuildingMap;

  constructor(map: BuildingMap) {
    this.map = map;
  }

  /** Takes in one message a bot received; the trips of a message heard by several bots are taken in once. */
  observe(m: ServerMessage): void {
    if (m.type === "SYNC_STATE" || m.type === "TRIPS_STARTED") this.learn(m.trips);
    else if (m.type === "SELF_UPDATE" && m.self.trip) this.learn([m.self.trip]);
    else if (m.type === "PLAYER_KILLED") this.out.add(m.loserName);
  }

  private learn(trips: Trip[]) {
    for (const t of trips) {
      const seen = this.lastTrip.get(t.playerId);
      if (!seen || t.departedAt > seen.departedAt) this.lastTrip.set(t.playerId, t);
    }
  }

  /**
   * Where each other living player probably is or is heading: the destination of their newest trip. A player
   * who has not been heard of travelling has not moved from where the match put them, which a bot cannot see.
   */
  destinations(selfId: string): { playerId: string; building: number; arrivesAt: number }[] {
    const out: { playerId: string; building: number; arrivesAt: number }[] = [];
    for (const [playerId, t] of this.lastTrip) {
      if (playerId !== selfId && !this.out.has(t.username))
        out.push({ playerId, building: t.to, arrivesAt: t.arrivesAt });
    }
    return out;
  }

  /** The buildings other players are on their way to, so a bot that wants no duel can keep out of them. */
  headedTo(selfId: string, now: number): Set<number> {
    return new Set(
      this.destinations(selfId)
        .filter((d) => d.arrivesAt > now)
        .map((d) => d.building),
    );
  }

  /**
   * The building of the nearest other player (fewest steps from `from`, ties broken at random), for a bot that wants a
   * duel: where that player is, or, for one on a trip, where it is heading, since that is where it will be. Null when
   * nobody is known to be anywhere but `from` itself.
   */
  nearestOpponent(selfId: string, from: number, rng: RandomSource): number | null {
    const found = this.destinations(selfId).filter((d) => d.building !== from);
    if (found.length === 0) return null;
    const best = Math.min(...found.map((d) => stepsBetween(this.map, from, d.building)));
    const nearest = found.filter((d) => stepsBetween(this.map, from, d.building) === best);
    return nearest[rng.nextInt(nearest.length)].building;
  }

  /**
   * When the first of the players heading for `building` arrives (epoch ms), or null if nobody is on the way there. A
   * hunter in that building waits for them instead of leaving: an arrival where somebody stands starts a duel at once,
   * so it need not wait for any others.
   */
  incomingTo(selfId: string, building: number, now: number): number | null {
    const arrivals = this.destinations(selfId)
      .filter((d) => d.building === building && d.arrivesAt > now)
      .map((d) => d.arrivesAt);
    return arrivals.length === 0 ? null : Math.min(...arrivals);
  }
}
