/**
 * Errors the app throws to tell `useGameRoom` why a reconnect ticket could not be had. The hook recognises them by
 * `name` (so tests can raise them without importing these classes), using the name constants below.
 */

export const AUTH_EXPIRED_ERROR = "AuthExpiredError";
export const ROOM_UNAVAILABLE_ERROR = "RoomUnavailableError";

/**
 * Thrown when an authenticated API call gets HTTP 401 that a silent sign-in could not fix, so callers (such as the
 * reconnect ticket fetch) can tell an expired session from a transient network or server error and stop retrying.
 */
export class AuthExpiredError extends Error {
  constructor(message = "Session expired. Please sign in with Google again.") {
    super(message);
    this.name = AUTH_EXPIRED_ERROR;
  }
}

/**
 * Thrown when `/api/join` no longer leads to the match the socket belongs to (it is over, or the player is out
 * of it), so reconnecting is pointless and the client should show where `/api/join` now sends the player.
 */
export class RoomUnavailableError extends Error {
  constructor(message = "Room unavailable") {
    super(message);
    this.name = ROOM_UNAVAILABLE_ERROR;
  }
}
