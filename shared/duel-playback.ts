/**
 * Pure helpers for showing a duel from its resolved rounds, shared by the client and the tests.
 */
import type { DuelFighter, DuelRound } from "./protocol";

/**
 * Hit points left per fighter id (half-points) after the given resolved rounds; full health before any attack. In a
 * round the consumables used came first (a heal is applied when it is used, before the round is resolved), then the attacks.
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
