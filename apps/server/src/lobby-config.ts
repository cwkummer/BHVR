/**
 * Lobby timing that tests also need. Kept apart from `lobby.ts`, which imports `cloudflare:workers` and so cannot be
 * loaded by the integration tests (they run under Bun).
 */

/** A queued player who has not polled for this long has left. Clients poll every second. */
export const LOBBY_STALE_MS = 3_000;
