/**
 * Pure projections of room state into the compact values sent to clients.
 */
import type { Inventory } from "shared/item-config";
import {
  type BattleState,
  type BattleStatus,
  type DuelItemUse,
  type DuelRound,
  isDuelAction,
  type SelfState,
  type Trip,
} from "shared/protocol";
import { publicFighter, type StoredFighter } from "./duels";

/** The columns of a `battles` row that clients are shown. */
export type BattleSource = {
  id: string;
  buildingId: number;
  player1Id: string;
  player2Id: string;
  fightersJson: string;
  roundsJson: string;
  round: number;
  roundStartedAt: number;
  roundEndsAt: number;
  action1: string | null;
  action2: string | null;
  status: BattleStatus;
  usesJson: string;
  pausedAt?: number | null;
};

/**
 * Projects a stored duel into the `BattleState` sent to one of its players: the rounds resolved so far, the
 * current round's deadline, and what that player (only) has chosen for the current round. The stored fighters carry
 * their gear; the players are sent the fighters without it.
 */
export function toBattleState(row: BattleSource, forPlayerId: string): BattleState {
  const mine = forPlayerId === row.player1Id ? row.action1 : forPlayerId === row.player2Id ? row.action2 : null;
  return {
    id: row.id,
    buildingId: row.buildingId,
    player1Id: row.player1Id,
    player2Id: row.player2Id,
    fighters: (JSON.parse(row.fightersJson) as [StoredFighter, StoredFighter]).map(
      publicFighter,
    ) as BattleState["fighters"],
    rounds: JSON.parse(row.roundsJson) as DuelRound[],
    round: row.round,
    roundStartedAt: row.roundStartedAt,
    roundEndsAt: row.roundEndsAt,
    roundMs: row.roundEndsAt - row.roundStartedAt,
    status: row.status,
    myAction: isDuelAction(mine) ? mine : null,
    uses: JSON.parse(row.usesJson) as DuelItemUse[],
    ...(row.pausedAt != null ? { pausedAt: row.pausedAt } : {}),
  };
}

/** What a roster entry says about where a player is. */
export type PlacedPlayer = {
  playerId: string;
  username: string;
  buildingId: number;
  travelTo: number | null;
  departedAt: number;
  arrivesAt: number;
  hpHalf: number;
  /** Whether the current trip is a stealth trip (absent counts as no). */
  tripHidden?: boolean;
  /** Until when the player's Nitro is active (absent or in the past: none). */
  nitroUntil?: number;
};

/** The public trip of a player who is travelling, or null when they are inside a building. */
export function toTrip(p: PlacedPlayer): Trip | null {
  if (p.travelTo === null) return null;
  return {
    playerId: p.playerId,
    username: p.username,
    from: p.buildingId,
    to: p.travelTo,
    departedAt: p.departedAt,
    arrivesAt: p.arrivesAt,
    ...(p.tripHidden ? { stealth: true as const } : {}),
  };
}

/** What a player is told about themselves: where they are, their hit points, their gear and the consumables they carry. */
export function toSelfState(
  p: PlacedPlayer,
  maxHpHalf: number,
  inventory: Inventory,
  gear: { weaponBonus: number; armorBonus: number },
  now: number = Date.now(),
): SelfState {
  const trip = toTrip(p);
  return {
    username: p.username,
    buildingId: trip ? null : p.buildingId,
    trip,
    hpHalf: p.hpHalf,
    maxHpHalf,
    weaponBonus: gear.weaponBonus,
    armorBonus: gear.armorBonus,
    inventory,
    nitroUntil: p.nitroUntil !== undefined && p.nitroUntil > now ? p.nitroUntil : null,
  };
}
