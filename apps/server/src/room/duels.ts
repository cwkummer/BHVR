/**
 * Live duels, round by round: building a duel's fighters, and resolving one round from the actions chosen.
 * Pure: the random source and the clock are passed in, so it is unit tested with a seeded source. The duel
 * rules themselves live in `../duel/rules.ts`.
 */
import type { DuelAction, DuelFighter, DuelItemUse, DuelRound } from "shared/protocol";
import { type CoreStats, DUEL_CONFIG, type DuelConfig } from "../duel/config";
import type { RandomSource } from "../duel/random";
import { createFighter, type DuelStats, type Fighter, type RoundEffects, resolveRound } from "../duel/rules";

/** Smallest and largest round length `DUEL_ROUND_MS` may set. */
const MIN_ROUND_MS = 50;
const MAX_ROUND_MS = 60_000;

/** Largest grace period `DUEL_ACTION_GRACE_MS` may set (0 is allowed: late choices then never count). */
const MAX_GRACE_MS = 5_000;

/**
 * The duel config with the round length and the grace period for late choices overridden by the optional
 * `DUEL_ROUND_MS` (whole milliseconds from 50 to 60,000) and `DUEL_ACTION_GRACE_MS` (whole milliseconds from 0 to
 * 5,000) environment variables. Anything else, or nothing, keeps the default in `DUEL_CONFIG`; each is checked alone.
 */
export function duelConfigFromEnv(
  raw: string | undefined,
  graceRaw?: string,
  base: DuelConfig = DUEL_CONFIG,
): DuelConfig {
  const ms = raw === undefined ? NaN : Number(raw);
  const grace = graceRaw === undefined || graceRaw === "" ? NaN : Number(graceRaw);
  return {
    ...base,
    ...(Number.isInteger(ms) && ms >= MIN_ROUND_MS && ms <= MAX_ROUND_MS ? { ROUND_MS: ms } : {}),
    ...(Number.isInteger(grace) && grace >= 0 && grace <= MAX_GRACE_MS ? { ACTION_GRACE_MS: grace } : {}),
  };
}

/** What the consumables used this round do to it, per fighter: haste strikes first, chicken flees untouched. */
export function roundEffects(uses: readonly Pick<DuelItemUse, "playerId" | "kind">[]): RoundEffects {
  const effects: Record<string, { haste?: boolean; chicken?: boolean }> = {};
  for (const u of uses) {
    if (u.kind === "haste") effects[u.playerId] = { ...effects[u.playerId], haste: true };
    if (u.kind === "chicken") effects[u.playerId] = { ...effects[u.playerId], chicken: true };
  }
  return effects;
}

/** A fighter's name, as the duel's players know it ("A fighter" for an id that is not in the duel). */
export function fighterName(fighters: readonly Pick<DuelFighter, "id" | "username">[], id: string): string {
  return fighters.find((f) => f.id === id)?.username ?? "A fighter";
}

/**
 * The result line of a duel that has just ended, sent to both fighters: who defeated whom and in how many rounds, or
 * who fled.
 */
export function duelEndLog(
  fighters: readonly Pick<DuelFighter, "id" | "username">[],
  end: { winnerId: string | null; defeatedId: string | null; fledIds: readonly string[]; rounds: number },
): string {
  if (end.defeatedId && end.winnerId) {
    const rounds = `${end.rounds} round${end.rounds === 1 ? "" : "s"}`;
    return `${fighterName(fighters, end.winnerId)} defeated ${fighterName(fighters, end.defeatedId)} in ${rounds}!`;
  }
  if (end.fledIds.length === 2) return "Both fighters fled the duel.";
  return `${fighterName(fighters, end.fledIds[0])} fled the duel.`;
}

/** When a round that ends (for the players) at `roundEndsAt` is resolved: after the grace for late choices. */
export function roundResolveAt(roundEndsAt: number, config: Pick<DuelConfig, "ACTION_GRACE_MS">): number {
  return roundEndsAt + config.ACTION_GRACE_MS;
}

/** Whether a choice arriving at `now` still counts for a round that ends at `roundEndsAt` (see `ACTION_GRACE_MS`). */
export function isActionOnTime(now: number, roundEndsAt: number, config: Pick<DuelConfig, "ACTION_GRACE_MS">): boolean {
  return now < roundResolveAt(roundEndsAt, config);
}

/**
 * A duelist as the room stores it: what the players are shown (`DuelFighter`) plus the gear, which only the room knows.
 * `toBattleState` (`snapshots.ts`) sends the public part only.
 */
export type StoredFighter = DuelFighter & {
  weaponBonus: number;
  armorBonus: number;
  /** Dice rolled when attacking, set only for the room's own bots (`ROOM_BOT_ATTACK_DICE`); missing means `DICE_COUNT`. Never sent. */
  attackDice?: number;
  /** Dice rolled when defending, set only for the room's own bots (`ROOM_BOT_DEFENSE_DICE`); missing means `DICE_COUNT`. Never sent. */
  defenseDice?: number;
};

/** A fighter without the gear: what a player is allowed to see of another. */
export function publicFighter(f: StoredFighter): DuelFighter {
  return {
    id: f.id,
    username: f.username,
    attack: f.attack,
    defense: f.defense,
    stamina: f.stamina,
    maxHpHalf: f.maxHpHalf,
    startHpHalf: f.startHpHalf,
    drHalf: f.drHalf,
  };
}

/** A player about to duel: their stats and the hit points (half-points) they bring, which carry over from earlier duels. */
export type Duelist = { id: string; username: string; stats: DuelStats; hpHalf: number; isBot?: boolean };

/** A player's maximum hit points (half-points) for the stats they chose: what they start the match with. */
export function maxHpHalfFor(stats: CoreStats, config: DuelConfig = DUEL_CONFIG): number {
  // Gear does not change hit points, so none is passed.
  return createFighter("max-hp", { ...stats, weaponBonus: 0, armorBonus: 0 }, config).maxHpHalf;
}

/** The two fighters of a new duel as sent to the players (and stored), each with the hit points they bring. */
export function createDuelFighters(
  first: Duelist,
  second: Duelist,
  config: DuelConfig = DUEL_CONFIG,
): [StoredFighter, StoredFighter] {
  const wire = (d: Duelist, opponent: Duelist): StoredFighter => {
    const f = createFighter(d.id, d.stats, config);
    return {
      id: d.id,
      username: d.username,
      attack: f.stats.attack,
      defense: f.stats.defense,
      stamina: f.stats.stamina,
      weaponBonus: f.stats.weaponBonus,
      armorBonus: f.stats.armorBonus,
      maxHpHalf: f.maxHpHalf,
      startHpHalf: d.hpHalf,
      drHalf: f.drHalf,
      ...(d.isBot && !opponent.isBot
        ? { attackDice: config.ROOM_BOT_ATTACK_DICE, defenseDice: config.ROOM_BOT_DEFENSE_DICE }
        : {}),
    };
  };
  return [wire(first, second), wire(second, first)];
}

export type ResolvedRound = {
  round: DuelRound;
  /** Hit points left per fighter after the round, in half-points. */
  hpHalf: [number, number];
  defeatedId: string | null;
  fledIds: string[];
  /** True when this round ended the duel: someone was defeated or fled. */
  over: boolean;
};

/**
 * Resolves round number `roundNumber` for the two fighters, who have `hpHalf` hit points left, given what each
 * chose (a missing choice attacks). Returns the round as sent to the players and the fighters' new hit points.
 */
export function resolveDuelRound(
  fighters: readonly [StoredFighter, StoredFighter],
  hpHalf: readonly [number, number],
  roundNumber: number,
  actions: Readonly<Record<string, DuelAction>>,
  rng: RandomSource,
  config: DuelConfig = DUEL_CONFIG,
  effects: RoundEffects = {},
  uses: readonly DuelItemUse[] = [],
  earlierRounds: readonly Pick<DuelRound, "failedFleeIds">[] = [],
): ResolvedRound {
  const toFighter = (f: StoredFighter, hp: number): Fighter => ({
    id: f.id,
    stats: {
      attack: f.attack,
      defense: f.defense,
      stamina: f.stamina,
      weaponBonus: f.weaponBonus,
      armorBonus: f.armorBonus,
    },
    maxHpHalf: f.maxHpHalf,
    drHalf: f.drHalf,
    ...(f.attackDice === undefined ? {} : { attackDice: f.attackDice }),
    ...(f.defenseDice === undefined ? {} : { defenseDice: f.defenseDice }),
    hpHalf: hp,
  });
  const state = {
    round: roundNumber - 1,
    fighters: [toFighter(fighters[0], hpHalf[0]), toFighter(fighters[1], hpHalf[1])] as [Fighter, Fighter],
    winnerId: null,
  };
  // A fighter whose earlier attempt to flee failed always gets away on the next one.
  const fleeAttempts: Record<string, number> = {};
  for (const r of earlierRounds) for (const id of r.failedFleeIds ?? []) fleeAttempts[id] = (fleeAttempts[id] ?? 0) + 1;
  const { state: next, result } = resolveRound(state, rng, config, actions, effects, fleeAttempts);
  // The dice and totals stay here: they would tell a player the other's gear (see shared/protocol.ts).
  const round: DuelRound = {
    round: result.round,
    firstAttackerId: result.firstAttackerId,
    actions: result.actions,
    uses: [...uses],
    attacks: result.attacks.map((x) => ({
      attackerId: x.attackerId,
      defenderId: x.defenderId,
      damageHalf: x.damageHalf,
      defenderHpHalf: x.defenderHpHalf,
    })),
    fledIds: result.fledIds,
    ...(result.failedFleeIds.length > 0 ? { failedFleeIds: result.failedFleeIds } : {}),
  };
  return {
    round,
    hpHalf: [next.fighters[0].hpHalf, next.fighters[1].hpHalf],
    defeatedId: result.defeatedId,
    fledIds: result.fledIds,
    over: result.defeatedId !== null || result.fledIds.length > 0,
  };
}
