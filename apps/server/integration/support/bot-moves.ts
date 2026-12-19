/**
 * What the load test's bots know about other players. The move rules are in `shared/bot-moves.ts`, which the room's own
 * bots use too (re-exported here for the tests).
 *
 * Players inside buildings are not visible to anyone (the room only announces trips), so a hunting bot works out where
 * others probably are from the trips it has heard of, as a real client could: whoever finished a trip to a building is
 * taken to be in it until a later trip says otherwise.
 */

import {
  chooseDestination,
  HUNT_ALL_AFTER_MS,
  HUNT_ALL_WHEN_ALIVE,
  HUNT_HALF_AFTER_MS,
  isHunting,
  moveToward,
  pickMove,
  planDeparture,
  ring,
  stepsToMove,
  TripMemory,
} from "shared/bot-moves";
import type { BuildingMap } from "shared/building-map";
import type { ServerMessage } from "shared/protocol";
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
  private readonly memory = new TripMemory();
  private readonly out = new Set<string>(); // usernames of players killed
  readonly map: BuildingMap;

  constructor(map: BuildingMap) {
    this.map = map;
  }

  private readonly isIn = (trip: { username: string }) => !this.out.has(trip.username);

  /** Takes in one message a bot received; the trips of a message heard by several bots are taken in once. */
  observe(m: ServerMessage): void {
    if (m.type === "SYNC_STATE" || m.type === "TRIPS_STARTED") for (const t of m.trips) this.memory.observe(t);
    else if (m.type === "SELF_UPDATE" && m.self.trip) this.memory.observe(m.self.trip);
    else if (m.type === "PLAYER_KILLED") this.out.add(m.loserName);
  }

  /** Where each other living player probably is or is heading: the destination of their newest trip. */
  destinations(selfId: string) {
    return this.memory.destinations(selfId, this.isIn);
  }

  /** The buildings other players are on their way to, so a bot that wants no duel can keep out of them. */
  headedTo(selfId: string, now: number): Set<number> {
    return this.memory.headedTo(selfId, this.isIn, now);
  }

  /** The building of the nearest other player (see `TripMemory.nearestOpponent`). */
  nearestOpponent(selfId: string, from: number, rng: RandomSource): number | null {
    return this.memory.nearestOpponent(this.map, selfId, from, this.isIn, rng);
  }

  /** When the first of the players heading for `building` arrives (epoch ms), or null (see `TripMemory.incomingTo`). */
  incomingTo(selfId: string, building: number, now: number): number | null {
    return this.memory.incomingTo(selfId, this.isIn, building, now);
  }

  /** What a bot does as it sets off: the rocket it fires, whether it uses a Nitro, and where it goes (see `planDeparture`). */
  departure(
    selfId: string,
    from: number,
    hunting: boolean,
    now: number,
    rng: RandomSource,
    carries: { hasRocket: boolean; hasNitro: boolean },
  ) {
    return planDeparture(this.map, this.memory, selfId, from, this.isIn, hunting, now, rng, carries);
  }

  /** Where a bot in `from` sets off for, and whom it is chasing (see `chooseDestination`). */
  destinationFor(selfId: string, from: number, hunting: boolean, now: number, rng: RandomSource) {
    return chooseDestination(this.map, this.memory, selfId, from, this.isIn, hunting, now, rng);
  }
}
