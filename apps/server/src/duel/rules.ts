/**
 * One-on-one duel rules: derived stats, attack resolution and combat rounds. Pure functions with no
 * storage or sockets; all randomness comes from an injected `RandomSource` and all numbers from `DuelConfig`.
 *
 * Hit points and damage are whole **half-points** (`hpHalf = HP × 2`), because damage reduction can be
 * fractional (Stamina 3 gives DR 0.5). No floating point is used in the rules; the client shows them as points with halves.
 *
 * Balance-tested only for one-on-one duels. Characters have no level: nothing here reads one.
 */

import { isValidStatArray, statArrays } from "shared/duel-config";
import type { DuelAction } from "shared/protocol";
import { type CoreStats, DUEL_CONFIG, type DuelConfig } from "./config";
import type { RandomSource } from "./random";

export { isValidStatArray, statArrays };

/** A character's combat stats. Attack, Defense and Stamina are a permutation of one of `STAT_ARRAYS`. */
export type DuelStats = {
  attack: number;
  defense: number;
  stamina: number;
  weaponBonus: number;
  armorBonus: number;
};

export type { CoreStats };

/** A fighter in a duel, with gear clamped and derived values computed once. */
export type Fighter = {
  readonly id: string;
  readonly stats: Readonly<DuelStats>;
  readonly maxHpHalf: number;
  readonly drHalf: number;
  /** Dice this fighter rolls when attacking; missing means `DICE_COUNT`. */
  readonly attackDice?: number;
  /** Dice this fighter rolls when defending; missing means `DICE_COUNT`. */
  readonly defenseDice?: number;
  /** Current hit points in half-points. 0 or below means defeated. */
  hpHalf: number;
};

export type AttackResult = {
  attackerId: string;
  defenderId: string;
  /** The raw dice sums (DICE_COUNT × dDICE_SIDES). */
  attackRoll: number;
  defenseRoll: number;
  /** Added to this attack's total: ATTACK_ROLL_BONUS when the defender's armor is at the threshold, else 0. */
  attackBonus: number;
  attackTotal: number;
  defenseTotal: number;
  damageHalf: number;
  /** The defender's hit points after this attack, in half-points. */
  defenderHpHalf: number;
};

export type RoundResult = {
  round: number;
  firstAttackerId: string;
  /** What each fighter chose (a fighter with no entry attacks). */
  actions: Record<string, DuelAction>;
  /**
   * The attacks that happened, in order: none if no attack was made (both fled, or a fighter who chose Attack faced
   * one who used a chicken, which nothing can hit), one if only one fighter attacked or the first attack defeated the
   * defender, otherwise two.
   * A fighter who used haste attacks twice in a row, so there can be up to four (A, A, B, B).
   */
  attacks: AttackResult[];
  /** The fighter defeated this round, or null if both are still standing. */
  defeatedId: string | null;
  /** Fighters who chose to flee, were not defeated and got away: they leave the duel at the end of this round. */
  fledIds: string[];
  /** Fighters who tried to flee (without a chicken), were not defeated and failed: they stay in the duel. */
  failedFleeIds: string[];
};

/** What consumables did to a round, per fighter id (a fighter with no entry used none). Items are in `shared/item-config.ts`. */
export type RoundEffects = Readonly<Record<string, { haste?: boolean; chicken?: boolean }>>;

export type DuelState = {
  /** The number of rounds resolved so far. */
  round: number;
  fighters: readonly [Fighter, Fighter];
  winnerId: string | null;
};

export type DuelResult = {
  winnerId: string;
  loserId: string;
  rounds: number;
  log: RoundResult[];
  fighters: readonly [Fighter, Fighter];
};

// ---------------------------------------------------------------------------------------------------------
// Character creation and derived values
// ---------------------------------------------------------------------------------------------------------

/** maxHP = HP_BASE + HP_PER_STAMINA × Stamina. */
export function maxHp(stamina: number, config: DuelConfig = DUEL_CONFIG): number {
  return config.HP_BASE + config.HP_PER_STAMINA * stamina;
}

/**
 * Damage reduction in half-points: 2 × (Stamina / DR_STAMINA_DIVISOR − DR_OFFSET), which is Stamina − 2
 * with the default config. Throws if the config makes DR something other than a multiple of 0.5.
 */
export function damageReductionHalf(stamina: number, config: DuelConfig = DUEL_CONFIG): number {
  const twiceStamina = 2 * stamina;
  if (twiceStamina % config.DR_STAMINA_DIVISOR !== 0) {
    throw new RangeError(
      `DR for stamina ${stamina} is not a multiple of 0.5 with DR_STAMINA_DIVISOR ${config.DR_STAMINA_DIVISOR}`,
    );
  }
  return twiceStamina / config.DR_STAMINA_DIVISOR - 2 * config.DR_OFFSET;
}

/** A gear bonus as a whole number from 0 to `max`. */
export function clampGearBonus(value: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(max, Math.max(0, Math.trunc(value)));
}

/**
 * A fighter at full health. Throws if the stats are not a valid assignment of one of `STAT_ARRAYS`; clamps
 * weapon and armor bonuses to their limits. Only the six stat and gear fields are kept.
 */
export function createFighter(id: string, stats: DuelStats, config: DuelConfig = DUEL_CONFIG): Fighter {
  if (!isValidStatArray(stats, config)) {
    const options = config.STAT_ARRAYS.map((array) => array.join(", ")).join(" or ");
    throw new RangeError(
      `Attack/Defense/Stamina ${stats.attack}/${stats.defense}/${stats.stamina} must use ${options}, once each`,
    );
  }
  const clamped: DuelStats = {
    attack: stats.attack,
    defense: stats.defense,
    stamina: stats.stamina,
    weaponBonus: clampGearBonus(stats.weaponBonus, config.WEAPON_MAX),
    armorBonus: clampGearBonus(stats.armorBonus, config.ARMOR_MAX),
  };
  const maxHpHalf = 2 * maxHp(clamped.stamina, config);
  return { id, stats: clamped, maxHpHalf, drHalf: damageReductionHalf(clamped.stamina, config), hpHalf: maxHpHalf };
}

// ---------------------------------------------------------------------------------------------------------
// Attack resolution
// ---------------------------------------------------------------------------------------------------------

/** `count` dice (DICE_COUNT, 6, by default) of DICE_SIDES sides, summed. */
export function rollDice(
  rng: RandomSource,
  config: DuelConfig = DUEL_CONFIG,
  count: number = config.DICE_COUNT,
): number {
  let total = 0;
  for (let i = 0; i < count; i++) total += 1 + rng.nextInt(config.DICE_SIDES);
  return total;
}

/**
 * The bonus on an attack against `defender`: ATTACK_ROLL_BONUS when the defender's armor bonus is at least
 * ARMOR_BONUS_THRESHOLD, otherwise 0. Depends only on the defender's armor, never on the attacker.
 */
export function attackBonus(defender: Pick<DuelStats, "armorBonus">, config: DuelConfig = DUEL_CONFIG): number {
  return defender.armorBonus >= config.ARMOR_BONUS_THRESHOLD ? config.ATTACK_ROLL_BONUS : 0;
}

/** roll + Attack + WeaponBonus + `attackBonus(defender)`. */
export function attackTotal(
  attacker: DuelStats,
  defender: Pick<DuelStats, "armorBonus">,
  roll: number,
  config: DuelConfig = DUEL_CONFIG,
): number {
  return roll + attacker.attack + attacker.weaponBonus + attackBonus(defender, config);
}

/** roll + Defense + ArmorBonus. Defense totals never get a bonus. */
export function defenseTotal(defender: DuelStats, roll: number): number {
  return roll + defender.defense + defender.armorBonus;
}

/** Damage in half-points: max(0, 2 × (attackTotal − defenseTotal) − drHalf). Never negative. */
export function damageHalf(attack: number, defense: number, drHalf: number): number {
  return Math.max(0, 2 * (attack - defense) - drHalf);
}

/**
 * Resolves one attack from fixed dice rolls and applies the damage to the defender (mutates
 * `defender.hpHalf`). Separate from the dice so a known roll can be tested directly.
 */
export function applyAttack(
  attacker: Fighter,
  defender: Fighter,
  rolls: { attackRoll: number; defenseRoll: number },
  config: DuelConfig = DUEL_CONFIG,
): AttackResult {
  const atk = attackTotal(attacker.stats, defender.stats, rolls.attackRoll, config);
  const def = defenseTotal(defender.stats, rolls.defenseRoll);
  const dmg = damageHalf(atk, def, defender.drHalf);
  defender.hpHalf -= dmg;
  return {
    attackerId: attacker.id,
    defenderId: defender.id,
    attackRoll: rolls.attackRoll,
    defenseRoll: rolls.defenseRoll,
    attackBonus: attackBonus(defender.stats, config),
    attackTotal: atk,
    defenseTotal: def,
    damageHalf: dmg,
    defenderHpHalf: defender.hpHalf,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Rounds and duels
// ---------------------------------------------------------------------------------------------------------

/** A new duel between two fighters, both at full health. The fighters are copied, not shared. */
export function startDuel(a: Fighter, b: Fighter): DuelState {
  if (a.id === b.id) throw new Error("A fighter cannot duel itself");
  return {
    round: 0,
    fighters: [
      { ...a, hpHalf: a.maxHpHalf },
      { ...b, hpHalf: b.maxHpHalf },
    ],
    winnerId: null,
  };
}

/**
 * Resolves one round and returns the new state (the input state is not changed).
 *
 * Each fighter either attacks or flees (`actions`; a missing entry means attack). A fleeing fighter does not
 * attack, but is still hit by an enemy attack made before they leave; a fighter who flees, survives the round and
 * gets away (see `FLEE_FIRST_CHANCE_PCT`; `fleeAttempts` is the number of earlier failed attempts per fighter) leaves
 * the duel, and one who fails stays in it. This function does not check `FLEE_FROM_ROUND`: the room refuses an early
 * Flee choice. The initiative coin decides who attacks first, and a defeated defender never strikes back.
 *
 * `effects` are the consumables used this round. Haste makes its user attack (whatever they chose) first and
 * twice in a row, then the other fighter attacks (when both used it, the coin decides who goes first and each
 * attacks twice: A, A, B, B). Chicken makes its user flee, whatever they chose, and no attack against them is made that round.
 *
 * Random draws, in order: the initiative coin (always drawn, so haste does not change what the dice do after it), then
 * the attack and defense dice of the first attack, then those of the second attack if there is one. A fighter who
 * does not attack draws no dice, so the dice a round uses depend only on who attacks. After the attacks, each fleeing
 * fighter who is not defeated and has not failed before (and used no chicken) draws one `nextInt(100)` for the escape.
 */
export function resolveRound(
  state: DuelState,
  rng: RandomSource,
  config: DuelConfig = DUEL_CONFIG,
  actions: Readonly<Record<string, DuelAction>> = {},
  effects: RoundEffects = {},
  fleeAttempts: Readonly<Record<string, number>> = {},
): { state: DuelState; result: RoundResult } {
  if (state.winnerId) throw new Error("The duel is already over");
  const fighters: [Fighter, Fighter] = [{ ...state.fighters[0] }, { ...state.fighters[1] }];
  const round = state.round + 1;

  const coin = rng.nextInt(2);
  const hasted = fighters.map((f) => effects[f.id]?.haste === true);
  const firstIndex = hasted[0] !== hasted[1] ? (hasted[0] ? 0 : 1) : coin;
  const first = fighters[firstIndex];
  const second = fighters[1 - firstIndex];
  const choose = (f: Fighter): DuelAction =>
    effects[f.id]?.chicken ? "FLEE" : effects[f.id]?.haste ? "ATTACK" : (actions[f.id] ?? "ATTACK");
  const chosen: Record<string, DuelAction> = { [first.id]: choose(first), [second.id]: choose(second) };

  // The strikes in order: the first fighter's, then the second's. A hasted fighter strikes twice in a row.
  const strikes: [Fighter, Fighter][] = [];
  for (const [attacker, defender] of [
    [first, second],
    [second, first],
  ] as const) {
    if (chosen[attacker.id] !== "ATTACK" || effects[defender.id]?.chicken) continue;
    strikes.push([attacker, defender]);
    if (effects[attacker.id]?.haste) strikes.push([attacker, defender]);
  }

  const attacks: AttackResult[] = [];
  let defeatedId: string | null = null;
  for (const [attacker, defender] of strikes) {
    if (defeatedId !== null) break; // the defeated never strikes back, and nothing more is thrown at them
    attacks.push(
      applyAttack(
        attacker,
        defender,
        {
          attackRoll: rollDice(rng, config, attacker.attackDice),
          defenseRoll: rollDice(rng, config, defender.defenseDice),
        },
        config,
      ),
    );
    if (defender.hpHalf <= 0) defeatedId = defender.id;
  }

  // Fleeing: a chicken always works. Otherwise the first attempt of a duel works `FLEE_FIRST_CHANCE_PCT` percent of the
  // time, and a later one always does (an attempt that works ends the duel for that fighter, so a later one means the
  // earlier failed). The rolls come after the attacks, first fighter first, and only for a fighter who needs one.
  const fledIds: string[] = [];
  const failedFleeIds: string[] = [];
  for (const id of [first.id, second.id]) {
    if (chosen[id] !== "FLEE" || id === defeatedId) continue;
    const escapes =
      effects[id]?.chicken === true || (fleeAttempts[id] ?? 0) > 0 || rng.nextInt(100) < config.FLEE_FIRST_CHANCE_PCT;
    (escapes ? fledIds : failedFleeIds).push(id);
  }
  const winnerId = defeatedId === null ? null : defeatedId === first.id ? second.id : first.id;
  return {
    state: { round, fighters, winnerId },
    result: { round, firstAttackerId: first.id, actions: chosen, attacks, defeatedId, fledIds, failedFleeIds },
  };
}

/**
 * Fights a whole duel and returns the winner, the number of rounds and the round-by-round log. Throws if
 * no one is defeated within `MAX_ROUNDS`, which only happens with a config that cannot deal damage.
 */
export function runDuel(a: Fighter, b: Fighter, rng: RandomSource, config: DuelConfig = DUEL_CONFIG): DuelResult {
  let state = startDuel(a, b);
  const log: RoundResult[] = [];
  while (!state.winnerId) {
    if (state.round >= config.MAX_ROUNDS) throw new Error(`Duel did not finish within ${config.MAX_ROUNDS} rounds`);
    const next = resolveRound(state, rng, config);
    state = next.state;
    log.push(next.result);
  }
  const winnerId = state.winnerId;
  const loserId = state.fighters[0].id === winnerId ? state.fighters[1].id : state.fighters[0].id;
  return { winnerId, loserId, rounds: state.round, log, fighters: state.fighters };
}
