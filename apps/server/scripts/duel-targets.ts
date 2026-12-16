/**
 * Balance targets for the duel rules (revision 4), plus the code both balance scripts share. Win rates are
 * percentages; lengths are rounds. Unless a metric says otherwise, both fighters have full gear (+7 weapon,
 * +5 armor) and the metric covers all 49 ordered pairings of the seven builds.
 *
 * Each script has its own bands:
 *  - `EXACT_TARGETS` (`duel-exact.ts`) are strict, because exact results have no noise: about ±0.3 to ±0.5
 *    around the figures in the combat spec.
 *  - `SIMULATION_TARGETS` (`duel-balance.ts`) are wider, so sampling noise does not fail a correct engine.
 *    At the default 10,000 duels per pairing, a build's field win rate is within about ±0.4 points of the
 *    exact value, and each band leaves about 4 standard errors of room or more. The default seed is fixed, so
 *    the default run gives the same result every time.
 *
 * Exact values with the current rules (HP = 30 + 3 × Stamina), for reference: field win rate 47.98% (A3/D4/S5)
 * to 51.91% (A4/D5/S3), 50.05% for A4/D4/S4; average 10.99 rounds; shortest pairing 7.85 rounds, longest 15.60;
 * one less weapon 34.82%; one less armor 35.77%. (With the earlier HP = 10 + 3 × Stamina they were 47.26% to
 * 52.74%, 5.78 rounds, 3.94 to 8.39 rounds, 38.85% and 39.60%.)
 */
import { DUEL_CONFIG } from "../src/duel/config";
import { type CoreStats, type DuelStats, statArrays } from "../src/duel/rules";

export type Band = { min: number; max: number };

export type DuelTargets = {
  /** Each build's average win rate against all seven builds, mirror match included. */
  fieldWinRate: Band;
  /** Mean fight length over all pairings. */
  averageRounds: Band;
  /** The shortest and the longest pairing's mean fight length. */
  shortestPairingRounds: Band;
  longestPairingRounds: Band;
  /** Win rate with one less weapon, or one less armor, than an otherwise equal opponent. */
  oneLessWeapon: Band;
  oneLessArmor: Band;
};

/** Strict bands for the exact calculation. The spec's figures are in the comments. */
export const EXACT_TARGETS: DuelTargets = {
  fieldWinRate: { min: 47, max: 53 }, // spec: 47.3–52.7
  averageRounds: { min: 10.7, max: 11.3 }, // about 11.0
  shortestPairingRounds: { min: 7.6, max: 8.1 }, // about 7.85
  longestPairingRounds: { min: 15.3, max: 15.9 }, // about 15.6
  oneLessWeapon: { min: 34.3, max: 35.3 }, // about 34.8
  oneLessArmor: { min: 35.3, max: 36.3 }, // about 35.8
};

/** Wider bands for the simulation, leaving room for sampling noise. */
export const SIMULATION_TARGETS: DuelTargets = {
  fieldWinRate: { min: 46.5, max: 53.5 },
  averageRounds: { min: 10.6, max: 11.4 },
  shortestPairingRounds: { min: 7.5, max: 8.2 },
  longestPairingRounds: { min: 15, max: 16 },
  oneLessWeapon: { min: 34, max: 35.6 },
  oneLessArmor: { min: 35, max: 36.6 },
};

/**
 * Exact-script-only checks against the spec's gear tables. Each is checked within ±`tolerance` of the
 * spec's figure; gaps or differences the spec does not list are printed but not checked.
 */
export const GEAR_TABLE_TARGETS = {
  /**
   * Under-geared fighter's win rate (%) by total gear gap: any two gear sets whose weapon + armor totals
   * differ by the gap, averaged over all builds.
   */
  winRateByGearGap: { 1: 35.5, 2: 23.0, 3: 13.6, 4: 7.4, 5: 3.6, 6: 1.7, 7: 0.7, 8: 0.3, 10: 0.0 } as Record<
    number,
    number
  >,
  /** The same with only the weapon different, or only the armor, at a gap of 3. */
  weaponOnlyGap3: 10.8,
  armorOnlyGap3: 20.0,
  winRateTolerance: 0.5,
  /** Mean fight length with equal gear, by weapon − armor, averaged over all gear with that difference. */
  roundsByWeaponMinusArmor: {
    [-5]: 58.2,
    [-4]: 43.1,
    [-3]: 32.7,
    [-2]: 27.2,
    [-1]: 22.1,
    0: 18.0,
    1: 14.6,
    2: 12.1,
    3: 10.3,
    4: 9.0,
    5: 8.0,
    6: 7.0,
    7: 6.2,
  } as Record<number, number>,
  roundsTolerance: 0.3,
};

/** The result of one pairing: a's win rate (0–1) against b, and the mean number of rounds. */
export type PairingResult = { winRate: number; meanRounds: number };
export type Gear = Pick<DuelStats, "weaponBonus" | "armorBonus">;

export const FULL_GEAR: Gear = { weaponBonus: DUEL_CONFIG.WEAPON_MAX, armorBonus: DUEL_CONFIG.ARMOR_MAX };

export type DuelMetrics = {
  builds: CoreStats[];
  /** pairings[i][j] is build i against build j, both at full gear. */
  pairings: PairingResult[][];
  /** Win rate (0–1) of each build against the field, in `builds` order. */
  fieldWinRates: number[];
  meanRounds: number;
  shortest: { label: string; meanRounds: number };
  longest: { label: string; meanRounds: number };
  oneLessWeapon: number;
  oneLessArmor: number;
};

/**
 * Plays every ordered pairing of the builds at full gear, and again with the first fighter one weapon
 * point and one armor point short, through `pair` (exact or simulated).
 */
export function collectMetrics(pair: (a: DuelStats, b: DuelStats) => PairingResult): DuelMetrics {
  const builds = statArrays();
  const n = builds.length;
  const pairings: PairingResult[][] = [];
  const fieldWinRates = Array<number>(n).fill(0);
  let totalRounds = 0;
  let shortest = { label: "", meanRounds: Infinity };
  let longest = { label: "", meanRounds: 0 };
  let weaponDown = 0;
  let armorDown = 0;

  for (let i = 0; i < n; i++) {
    pairings.push([]);
    for (let j = 0; j < n; j++) {
      const a: DuelStats = { ...builds[i], ...FULL_GEAR };
      const b: DuelStats = { ...builds[j], ...FULL_GEAR };
      const even = pair(a, b);
      pairings[i].push(even);
      fieldWinRates[i] += even.winRate / n;
      totalRounds += even.meanRounds;
      const label = `${statLabel(builds[i])} v ${statLabel(builds[j])}`;
      if (even.meanRounds < shortest.meanRounds) shortest = { label, meanRounds: even.meanRounds };
      if (even.meanRounds > longest.meanRounds) longest = { label, meanRounds: even.meanRounds };
      weaponDown += pair({ ...a, weaponBonus: a.weaponBonus - 1 }, b).winRate;
      armorDown += pair({ ...a, armorBonus: a.armorBonus - 1 }, b).winRate;
    }
  }
  return {
    builds,
    pairings,
    fieldWinRates,
    meanRounds: totalRounds / (n * n),
    shortest,
    longest,
    oneLessWeapon: weaponDown / (n * n),
    oneLessArmor: armorDown / (n * n),
  };
}

/** Collects misses and formats checked values with a ✗ when outside their band. */
export class Checker {
  readonly failures: string[] = [];

  check(value: number, band: Band, what: string, digits: number): string {
    const ok = value >= band.min && value <= band.max;
    if (!ok) this.failures.push(`${what}: ${value.toFixed(digits)} outside ${band.min}–${band.max}`);
    return `${value.toFixed(digits)}${ok ? " " : "✗"}`;
  }
}

/** Prints the full-gear metrics against `targets`, recording misses in `checker`. */
export function reportMetrics(m: DuelMetrics, targets: DuelTargets, checker: Checker, verbose: boolean): void {
  const t = targets;
  const range = (b: Band) => `${b.min}–${b.max}`;
  const row = (name: string, value: string, band: Band, note = "") =>
    console.log(`${name.padEnd(28)} ${value.padEnd(9)} ${range(band).padEnd(11)} ${note}`);

  console.log(`${"Metric".padEnd(28)} ${"Value".padEnd(9)} ${"Target".padEnd(11)} Notes`);
  console.log(`${"-".repeat(28)} ${"-".repeat(9)} ${"-".repeat(11)} ${"-".repeat(24)}`);
  m.builds.forEach((build, i) => {
    const label = statLabel(build);
    row(
      `Field win % ${label}`,
      checker.check(m.fieldWinRates[i] * 100, t.fieldWinRate, `${label} field win rate`, 2),
      t.fieldWinRate,
    );
  });
  row("Average rounds", checker.check(m.meanRounds, t.averageRounds, "average rounds", 2), t.averageRounds);
  row(
    "Shortest pairing (rounds)",
    checker.check(m.shortest.meanRounds, t.shortestPairingRounds, "shortest pairing", 2),
    t.shortestPairingRounds,
    m.shortest.label,
  );
  row(
    "Longest pairing (rounds)",
    checker.check(m.longest.meanRounds, t.longestPairingRounds, "longest pairing", 2),
    t.longestPairingRounds,
    m.longest.label,
  );
  row("−1 weapon win %", checker.check(m.oneLessWeapon * 100, t.oneLessWeapon, "one less weapon", 2), t.oneLessWeapon);
  row("−1 armor win %", checker.check(m.oneLessArmor * 100, t.oneLessArmor, "one less armor", 2), t.oneLessArmor);

  if (verbose) {
    const labels = m.builds.map(statLabel);
    console.log(`\nWin % of the row build against the column build (mean rounds in brackets):`);
    console.log(`${"".padEnd(9)}${labels.map((l) => l.padStart(15)).join("")}`);
    m.pairings.forEach((rowResults, i) => {
      const cells = rowResults.map((p) => `${(p.winRate * 100).toFixed(1)} (${p.meanRounds.toFixed(1)})`.padStart(15));
      console.log(`${labels[i].padEnd(9)}${cells.join("")}`);
    });
  }
}

/** Prints the misses and exits with code 1 if there are any. */
export function finish(checker: Checker): void {
  if (checker.failures.length) {
    console.log(`\n${checker.failures.length} metric(s) outside target (✗):`);
    for (const f of checker.failures) console.log(`  - ${f}`);
    process.exit(1);
  }
  console.log("\nAll metrics within target.");
}

export const statLabel = (s: { attack: number; defense: number; stamina: number }) =>
  `A${s.attack}/D${s.defense}/S${s.stamina}`;
