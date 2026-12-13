/** Small helpers both load tests share: reading their settings and summarising measurements. */
import { resolve } from "node:path";

/** The server package's folder (where `load-logs/` goes). */
export const SERVER_DIR = resolve(import.meta.dir, "../..");

/** A whole-number setting from the environment, or `fallback` when it is missing or outside `min`..`max`. */
export function intEnv(name: string, fallback: number, min: number, max: number): number {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

/** The value at fraction `p` (0 to 1) of an ascending list; 0 for an empty one. */
export function percentile(sorted: number[], p: number): number {
  return sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}
