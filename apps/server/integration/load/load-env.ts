/** Small helpers both load tests share: reading their settings and summarising measurements. */
import { resolve } from "node:path";

/** The server package's folder (where `load-logs/` goes). */
export const SERVER_DIR = resolve(import.meta.dir, "../..");

/**
 * A whole-number setting from the environment: `fallback` when it is unset or empty, and an error when it is set to
 * anything but a whole number from `min` to `max`. A typo must stop the run, not quietly run something else.
 */
export function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max} (got "${raw}")`);
  }
  return n;
}

/** Like {@link intEnv}, for a setting that is one of a few words: `fallback` when unset or empty, an error for any other word. */
export function choiceEnv<T extends string>(name: string, fallback: T, choices: readonly T[]): T {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!(choices as readonly string[]).includes(raw)) {
    throw new Error(`${name} must be one of ${choices.join(", ")} (got "${raw}")`);
  }
  return raw as T;
}

/** The value at fraction `p` (0 to 1) of an ascending list; 0 for an empty one. */
export function percentile(sorted: number[], p: number): number {
  return sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}
