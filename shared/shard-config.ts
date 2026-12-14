/**
 * Regions and match ids shared by the Worker router, the lobby and the `GameRoom` Durable Object.
 *
 * A "shard" is a single match: it is created by a regional lobby when enough players have queued, holds a
 * fixed roster, and is destroyed when the match ends. Its id is `<continent>-<12 hex digits>`, e.g.
 * `na-3f9a0c41b2de`.
 */

/** Region prefixes, matching Cloudflare's `request.cf.continent` codes (lowercased). */
export const CONTINENTS = ["na", "eu", "as", "oc", "sa", "af"] as const;
export type Continent = (typeof CONTINENTS)[number];

/** True if `value` is one of the supported region codes. */
export function isContinent(value: string): value is Continent {
  return (CONTINENTS as readonly string[]).includes(value);
}

/** Number of random hex digits in a match id. */
export const MATCH_ID_HEX_LENGTH = 12;

/** `length` random lowercase hex digits (an even number), from `crypto.getRandomValues`. */
export function randomHex(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length / 2));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A fresh match id for `continent` (random, so it cannot be guessed or collide in practice). */
export function newMatchId(continent: Continent): string {
  return `${continent}-${randomHex(MATCH_ID_HEX_LENGTH)}`;
}

/** A match id: a lowercase region prefix, a hyphen and `MATCH_ID_HEX_LENGTH` lowercase hex digits. */
const MATCH_ID_PATTERN = new RegExp(`^([a-z]+)-[0-9a-f]{${MATCH_ID_HEX_LENGTH}}$`);

/** Parses a match id into its region, or returns null for anything that is not a well-formed match id. */
export function parseMatchId(raw: string): { continent: Continent } | null {
  const match = MATCH_ID_PATTERN.exec(raw);
  if (!match || !isContinent(match[1])) return null;
  return { continent: match[1] };
}
