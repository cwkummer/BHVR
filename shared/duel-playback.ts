/**
 * Pure helpers for showing a duel from its resolved rounds, and for keeping a duel up to date from the room's messages,
 * shared by the client and the tests' scripted client (so both see a duel the same way).
 */
import type { BattleState, DuelFighter, DuelRound, ServerMessage } from "./protocol";

/**
 * Hit points left per fighter id (half-points) after the given resolved rounds; before any round, the hit points each
 * fighter brought into the duel (`startHpHalf`, which carry over from earlier duels). In a round the consumables used
 * came first (a heal or a rocket hit is applied when it happens, before the round is resolved), then the attacks, so
 * the last value written for a fighter wins.
 */
export function hpAfterRounds(fighters: readonly DuelFighter[], rounds: readonly DuelRound[]): Record<string, number> {
  const hp: Record<string, number> = {};
  for (const f of fighters) hp[f.id] = f.startHpHalf;
  for (const r of rounds) {
    for (const u of r.uses) hp[u.playerId] = u.hpHalf;
    for (const a of r.attacks) hp[a.defenderId] = a.defenderHpHalf;
  }
  return hp;
}

/** Hit points as `hpAfterRounds` has them, plus the consumables used so far in the round that is still being played. */
export function hpNow(
  fighters: readonly DuelFighter[],
  rounds: readonly DuelRound[],
  uses: readonly { playerId: string; hpHalf: number }[],
): Record<string, number> {
  const hp = hpAfterRounds(fighters, rounds);
  for (const u of uses) hp[u.playerId] = u.hpHalf;
  return hp;
}

/** Smoothing weight of a new round-trip sample (0 to 1): higher follows changes faster, lower is steadier. */
const RTT_SMOOTHING = 0.3;

/** The running round-trip estimate after a new sample (the first sample is taken as is). */
export function smoothRtt(previous: number | null, sample: number): number {
  return previous === null ? sample : previous * (1 - RTT_SMOOTHING) + sample * RTT_SMOOTHING;
}

/**
 * When the countdown bar should reach zero, on the server's clock. A choice made while the bar still shows
 * arrives `oneWayMs` later; the room accepts choices for `graceMs` after a round ends, so with a fast enough
 * connection the bar can run to the round's end. For a slower one it ends early by the part of the delay the
 * grace does not cover, so a choice made while the bar is visible always arrives in time.
 */
export function effectiveRoundEnd(endsAt: number, oneWayMs: number, graceMs: number): number {
  return endsAt - Math.max(0, oneWayMs - graceMs);
}

/** Fraction (0 to 1) of the current round still to run, for the countdown bar: 1 at its start, 0 at its end. */
export function roundTimeLeft(startedAt: number, endsAt: number, now: number): number {
  const length = endsAt - startedAt;
  if (length <= 0) return 0;
  return Math.min(1, Math.max(0, (endsAt - now) / length));
}

/** The duel after `ITEM_USED`: the use is added to the current round, if it is for this duel and round. */
export function withItemUsed(
  battle: BattleState | null,
  m: Extract<ServerMessage, { type: "ITEM_USED" }>,
): BattleState | null {
  return battle && battle.id === m.battleId && battle.round === m.round
    ? { ...battle, uses: [...battle.uses, m.use] }
    : battle;
}

/** The duel after `DUEL_PAUSE_CHANGED`: paused or running again, with the round's times as the room has them now. */
export function withPauseChanged(
  battle: BattleState | null,
  m: Extract<ServerMessage, { type: "DUEL_PAUSE_CHANGED" }>,
): BattleState | null {
  return battle && battle.id === m.battleId
    ? { ...battle, pausedAt: m.pausedAt, roundStartedAt: m.roundStartedAt, roundEndsAt: m.roundEndsAt }
    : battle;
}

/**
 * The duel after `ROUND_RESOLVED`: the round is added to its log and, unless it ended the duel, the next round starts
 * with no choice made and no item used. A message for another duel changes nothing.
 */
export function withRoundResolved(
  battle: BattleState | null,
  m: Extract<ServerMessage, { type: "ROUND_RESOLVED" }>,
): BattleState | null {
  if (!battle || battle.id !== m.battleId) return battle;
  return {
    ...battle,
    rounds: [...battle.rounds, m.round],
    ...(m.next
      ? { round: m.next.round, roundStartedAt: m.next.startedAt, roundEndsAt: m.next.endsAt, myAction: null, uses: [] }
      : {}),
  };
}
