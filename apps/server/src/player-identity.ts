/**
 * Trust-boundary types for `GameRoom`: the Worker forwards only the verified user id, in the `X-Player-Id`
 * header, after it has checked the ticket. Nothing else about the player crosses that boundary; the room knows
 * the player's username and stats for this game from its roster.
 */
import { type CoreStats, isValidStatArray } from "./duel/rules";

/** The stats a player chooses for a game. Gear is not among them: a player has none until they pick items up in the match. */
export type PlayerDuelStats = CoreStats;

/**
 * A player of a new match as the lobby hands them to its room: who they are, and their stats for this game.
 * `bot` marks a player the room plays itself (one an admin added to the queue).
 */
export type RosterPlayer = PlayerDuelStats & { id: string; username: string; bot?: true };

const MAX_ID_LENGTH = 64;

/** The header the Worker sets (and the room reads) to say that the player may pause duels; see `DUEL_PAUSE_ENABLED`. */
export const CAN_PAUSE_HEADER = "X-Can-Pause-Duels";

/**
 * Whether an account's email is a bot's: the test and load-test bots are seeded with `@example.test` addresses (a domain
 * that cannot belong to a real person), while a real player signs in with Google and has their own address.
 */
export function isBotEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith("@example.test");
}

const isIntInRange = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/**
 * Validates the raw `X-Player-Id` header value; null if it is missing, empty or too long.
 */
export function parsePlayerIdHeader(rawHeader: string | null): string | null {
  if (!rawHeader || rawHeader.length > MAX_ID_LENGTH) return null;
  return rawHeader;
}

/**
 * Validates stats chosen by a player (untrusted input from a request body) into `PlayerDuelStats`, or null if they are
 * not a whole-number assignment of one of the allowed stat arrays.
 */
export function parseChosenStats(chosen: unknown): PlayerDuelStats | null {
  if (typeof chosen !== "object" || chosen === null) return null;
  const { attack, defense, stamina } = chosen as Record<string, unknown>;
  if (!isIntInRange(attack, 0, 100) || !isIntInRange(defense, 0, 100) || !isIntInRange(stamina, 0, 100)) return null;
  if (!isValidStatArray({ attack, defense, stamina })) return null;
  return { attack, defense, stamina };
}
