/**
 * The pace the test servers run at. The load test's fast pace and the integration suite share one set of timers, each a
 * tenth of its production length, so a number measured in one means the same in the other.
 */
import { incomingWaitMs } from "shared/bot-moves";
import { TRAVEL_STEP_MS } from "shared/building-map";
import { DUEL_CONFIG } from "shared/duel-config";
import { MATCH_CONFIG } from "../../src/match-config";
import { CLIENT_PING_MS } from "../../src/room/liveness";

export type Pace = {
  /** Production length multiplied by this. */
  scale: number;
  stepMs: number;
  roundMs: number;
  /** How long late duel choices still count after a round ends. */
  graceMs: number;
  tripAnnounceMs: number;
  /** Extra trip time for a player who leaves a building where a duel they arrived into is still running. */
  duelAvoidDelayMs: number;
  matchMinutes: number;
  /** Seconds after the match starts that a player who has not connected forfeits. */
  noShowSeconds: number;
  /** Seconds a player who dropped may stay away before they forfeit. */
  absentSeconds: number;
  /** How often a client pings the room, and how long the room lets a socket stay silent before it counts as dropped. */
  pingMs: number;
  socketSilenceMs: number;
  /** How often the room looks for silent sockets, and how long a finished match waits to retry saving its result. */
  livenessCheckMs: number;
  finalizeRetryMs: number;
  /** How long a Nitro lasts. */
  nitroMs: number;
  /** How often a player waiting in the lobby asks whether a match is ready. */
  lobbyPollMs: number;
  /** The longest a hunter waits in a building, from when it hears of a player on the way there, for the duel with them. */
  incomingWaitMs: number;
};

/**
 * The fastest a client polls the lobby, the real client's one second: joins are limited to 120 a minute per user, a
 * limit set in the Worker's configuration that no pace changes, so a tenth of a second would be refused.
 */
export const MIN_LOBBY_POLL_MS = 1_000;

/** The shortest silence limit and silence check a pace uses: less would drop healthy sockets when the test process stalls. */
export const MIN_SOCKET_SILENCE_MS = 3_000;
export const MIN_LIVENESS_CHECK_MS = 1_000;
/** The shortest Nitro a pace uses: the lowest `MATCH_NITRO_MS` the Worker accepts. */
export const MIN_NITRO_MS = 100;
/** The shortest ping interval a pace uses. */
export const MIN_PING_MS = 1_000;

/**
 * The pace of the real game at `scale`: every timer is the server's own default (`MATCH_CONFIG`, `DUEL_CONFIG`, the
 * client's ping in `room/liveness.ts`) times `scale`, so a change to a default reaches the tests too.
 */
export const paceAt = (scale: number): Pace => ({
  scale,
  stepMs: Math.round(TRAVEL_STEP_MS * scale),
  roundMs: Math.round(DUEL_CONFIG.ROUND_MS * scale),
  graceMs: Math.round(DUEL_CONFIG.ACTION_GRACE_MS * scale),
  tripAnnounceMs: Math.round(MATCH_CONFIG.tripAnnounceMs * scale),
  duelAvoidDelayMs: Math.round(MATCH_CONFIG.duelAvoidDelayMs * scale),
  matchMinutes: Math.round(MATCH_CONFIG.maxMinutes * scale),
  // The settings take whole seconds, at least one.
  noShowSeconds: Math.max(1, Math.round(MATCH_CONFIG.noShowSeconds * scale)),
  absentSeconds: Math.max(1, Math.round(MATCH_CONFIG.absentSeconds * scale)),
  // The ping, the silence limit and the check for it are not shrunk below 1 s, 3 s and 1 s (production: 5 s, 15 s and
  // 5 s; a tenth would be 500 ms, 1.5 s and 500 ms), so a busy test process does not get its healthy sockets dropped.
  pingMs: Math.max(MIN_PING_MS, Math.round(CLIENT_PING_MS * scale)),
  socketSilenceMs: Math.max(MIN_SOCKET_SILENCE_MS, Math.round(MATCH_CONFIG.socketSilenceMs * scale)),
  livenessCheckMs: Math.max(MIN_LIVENESS_CHECK_MS, Math.round(MATCH_CONFIG.livenessCheckMs * scale)),
  finalizeRetryMs: Math.round(MATCH_CONFIG.finalizeRetryMs * scale),
  nitroMs: Math.max(MIN_NITRO_MS, Math.round(MATCH_CONFIG.nitroMs * scale)),
  lobbyPollMs: Math.max(MIN_LOBBY_POLL_MS, Math.round(MIN_LOBBY_POLL_MS * scale)),
  // 11 s at the real pace and 1.1 s at a tenth of it (the room's bots use the same `incomingWaitMs`).
  incomingWaitMs: incomingWaitMs(scale),
});

/** A tenth of production: 500 ms steps, 275 ms rounds with a 25 ms grace period, trips announced after 100 ms, 3 s to connect and 6 s away, a ping every second, a check for silent sockets every second and 3 s of silence allowed. */
export const FAST_PACE = paceAt(0.1);
