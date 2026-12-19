/**
 * React hook managing the WebSocket connection to a match's `GameRoom` Durable Object.
 * Handles:
 *  - One-shot initial ticket consumption scoped to `roomId` and fresh ticket minting on reconnect.
 *  - Application-level ping/pong liveness monitoring alongside DO auto-response ping/pong.
 *  - Exponential backoff with jitter, and `onShardUnavailable` when the server no longer has a ticket for this match
 *    (it is over, or the player is no longer in it) so the app can ask `/api/join` where the player belongs now.
 *  - The end of the player's game: `eliminated` (they lost a duel) and `gameOver` (the match ended); the socket is
 *    closed by the server in both cases and is not reopened.
 *  - Session supersession handling (close code 4001) when another tab opens the same player session.
 *  - Server clock offset estimation (`clockOffsetMs`) and the connection's one-way delay (`latencyMs`, from the
 *    ping round trip), the player's own place and hit points (`self`), the trips in progress (`trips`, the only
 *    thing known about other players), the active `battle` and the latest kill announcements.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { smoothRtt, withItemUsed, withPauseChanged, withRoundResolved } from "shared/duel-playback";
import type { ConsumableKind } from "shared/item-config";
import {
  type BattleOutcome,
  type BattleState,
  CLOSE_ELIMINATED,
  CLOSE_MATCH_OVER,
  CLOSE_SUPERSEDED,
  type ClientMessage,
  type DuelAction,
  type GainedItem,
  type LootGain,
  type MatchInfo,
  type MatchResults,
  type Rocket,
  type SelfState,
  type ServerMessage,
  type Trip,
} from "shared/protocol";
import { AUTH_EXPIRED_ERROR, ROOM_UNAVAILABLE_ERROR } from "../api/errors";
import { buildWatch } from "../build";
import { halfText } from "../screen-text";

/** One line of the kill feed: who killed whom, and when this page heard of it (epoch ms, this page's clock). */
export type Announcement = { id: number; at: number; text: string };

/** How many kill announcements are kept (a match of 20 has at most 19 kills); the screen shows the latest that fit. */
const MAX_ANNOUNCEMENTS = 30;

// Reconnection backoff, shard failover threshold, and application heartbeat timing constants.
const BASE_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 15_000;
const MAX_CONSECUTIVE_FAILURES_BEFORE_REMATCH = 3;
// The room treats a socket silent for 15 s as disconnected (`SOCKET_SILENCE_MS`), so ping well inside that.
const PING_INTERVAL_MS = 5_000;
const PONG_TIMEOUT_MS = 5_000;
// A connection must stay open this long before the next drop is treated as a new trouble: one that opens and drops
// at once keeps lengthening the wait instead of retrying every second for ever.
const STABLE_CONNECTION_MS = 10_000;
// Up to this much is added to each reconnect wait so clients that lost the server together do not retry together.
const RECONNECT_JITTER_MS = 400;
// The code given to a connection the heartbeat gave up on (the browser's own "closed abnormally").
const CLOSE_ABNORMAL = 1006;
// The delay estimate changes only when it moved by at least this much, so small jitter does not re-render the screen.
const LATENCY_STEP_MS = 5;

/**
 * A duel the player won by defeating the other fighter, kept open on its result until the player chooses to leave it
 * (`dismissDuelOver`): who lost, what the player took (from the building and from the loser), and the result line.
 */
export type DuelOver = {
  loserId: string;
  /** The defeated fighter's name, as it was on the duel screen. */
  opponentName: string | null;
  log: string;
  loot: LootGain[];
};

/** Set when the player lost a duel: they are out, with no spectating. */
export type Elimination = { place: number; playersTotal: number };

/** How a battle ended, kept until the player dismisses the result screen. */
export type BattleResult = {
  outcome: BattleOutcome;
  /** The defeated fighter; null when the duel ended by fleeing. */
  loserId: string | null;
  fledIds: string[];
  participantIds: [string, string];
  /** The other fighter's name, as it was on the duel screen. */
  opponentName: string | null;
  log: string;
};

export function useGameRoom(
  roomId: string | null,
  initialWsTicket: string | null,
  fetchWsTicket: ((roomId: string) => Promise<string>) | null,
  onShardUnavailable?: () => void,
) {
  const wsRef = useRef<WebSocket | null>(null);
  // The initial ticket this hook last tried: each ticket is single use and lives 20 s, so it is never tried twice.
  const lastInitialTicketRef = useRef<string | null>(null);
  const onShardUnavailableRef = useRef(onShardUnavailable);
  onShardUnavailableRef.current = onShardUnavailable;

  const [connected, setConnected] = useState(false);
  const [synced, setSynced] = useState(false);
  const [selfId, setSelfId] = useState<string | null>(null);
  const [superseded, setSuperseded] = useState(false);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const clockOffsetRef = useRef(0);
  clockOffsetRef.current = clockOffsetMs;
  // Estimated one-way delay to the server (half the smoothed ping round trip), in ms; 0 until measured.
  const [latencyMs, setLatencyMs] = useState(0);
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [self, setSelf] = useState<SelfState | null>(null);
  const [trips, setTrips] = useState<Record<string, Trip>>({});
  // The buildings where a duel is running (public), and, while a player's trip is longer because they left a building
  // where a duel was running, how much longer (ms).
  const [duelBuildings, setDuelBuildings] = useState<number[]>([]);
  const [travelDelayMs, setTravelDelayMs] = useState<number | null>(null);
  // Rockets in flight (public, like trips); the map stops drawing one once its strike time has passed, and the next sync replaces the list.
  const [rockets, setRockets] = useState<Rocket[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const nextAnnouncementId = useRef(1);
  // What the player picked up on arriving, shown in a popup until they close it; pickups made meanwhile are added.
  const [found, setFound] = useState<GainedItem[] | null>(null);
  const [battle, setBattle] = useState<BattleState | null>(null);
  const [battleResult, setBattleResult] = useState<BattleResult | null>(null);
  // Whether the room lets this player pause duels (dev only); decided when the socket connects.
  const [canPauseDuels, setCanPauseDuels] = useState(false);
  const [duelOver, setDuelOver] = useState<DuelOver | null>(null);
  const duelOverRef = useRef<DuelOver | null>(null);
  duelOverRef.current = duelOver;
  const [matchInfo, setMatchInfo] = useState<MatchInfo | null>(null);
  const [eliminated, setEliminated] = useState<Elimination | null>(null);
  const [gameOver, setGameOver] = useState<MatchResults | null>(null);
  // The active duel, readable from callbacks that must not change identity when it advances.
  const battleRef = useRef<BattleState | null>(null);
  battleRef.current = battle;
  const selfIdRef = useRef<string | null>(null);
  selfIdRef.current = selfId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reconnectNonce is not read inside; bumping it forces a fresh connection
  useEffect(() => {
    setSynced(false);
    if (!fetchWsTicket || !roomId) return;

    // The initial ticket is for the first connection of each run of this effect, unless an earlier run already tried it
    // (a manual reconnect): later connections mint their own.
    let initialTicketUsed = lastInitialTicketRef.current === initialWsTicket;
    let reconnectTimer: ReturnType<typeof setTimeout>;
    let pingTimer: ReturnType<typeof setInterval>;
    let pongTimeout: ReturnType<typeof setTimeout> | undefined;
    let onVisible: (() => void) | null = null;
    let pingSentAt: number | null = null;
    let smoothedRtt: number | null = null;
    let isUnmounted = false;
    let reconnectAttempt = 0;
    let stableTimer: ReturnType<typeof setTimeout> | undefined;
    let openedOnce = false;
    let failedBeforeOpen = 0;

    /** Tries `connect` again after an exponentially growing wait (capped), with jitter so clients do not retry in step. */
    const scheduleReconnect = () => {
      const expDelay = Math.min(MAX_RECONNECT_MS, BASE_RECONNECT_MS * 2 ** reconnectAttempt);
      const jitter = Math.floor(Math.random() * RECONNECT_JITTER_MS);
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => void connect(), expDelay + jitter);
    };

    /**
     * Acquires a WebSocket ticket (using `initialWsTicket` once for this `roomId`, then minting
     * new tickets via `fetchWsTicket`), opens the WebSocket, and wires message/close handlers.
     */
    const connect = async () => {
      if (isUnmounted) return;
      let ticket: string;
      if (initialWsTicket && !initialTicketUsed) {
        initialTicketUsed = true;
        lastInitialTicketRef.current = initialWsTicket;
        ticket = initialWsTicket;
      } else {
        try {
          ticket = await fetchWsTicket(roomId);
        } catch (err) {
          // Do not retry if the session token itself is expired/invalid.
          if (err instanceof Error && err.name === AUTH_EXPIRED_ERROR) return;
          // The server cannot take us back into this room: re-matchmake instead of retrying it.
          if (err instanceof Error && err.name === ROOM_UNAVAILABLE_ERROR && onShardUnavailableRef.current) {
            onShardUnavailableRef.current();
            return;
          }
          if (!isUnmounted) scheduleReconnect();
          return;
        }
      }
      if (isUnmounted) return;

      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const url = `${protocol}//${window.location.host}/ws/${encodeURIComponent(roomId)}?ticket=${encodeURIComponent(ticket)}`;
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        openedOnce = true;
        failedBeforeOpen = 0;
        clearTimeout(stableTimer);
        stableTimer = setTimeout(() => {
          reconnectAttempt = 0;
        }, STABLE_CONNECTION_MS);
        setSuperseded(false);
        setConnected(true);
        clearInterval(pingTimer);
        clearTimeout(pongTimeout);
        pongTimeout = undefined;

        // Periodically send "ping"; if no "pong" arrives within PONG_TIMEOUT_MS the connection is dead. A socket that
        // died silently may never report its close, so give up on it here and reconnect without waiting for that.
        const sendPing = () => {
          if (ws.readyState !== WebSocket.OPEN || pongTimeout !== undefined) return;
          pingSentAt = performance.now();
          ws.send("ping");
          pongTimeout = setTimeout(() => {
            pongTimeout = undefined;
            if (wsRef.current !== ws) return;
            ws.onopen = ws.onmessage = ws.onclose = null;
            try {
              ws.close();
            } catch {
              // Already closed.
            }
            handleClosed(CLOSE_ABNORMAL);
          }, PONG_TIMEOUT_MS);
        };
        pingTimer = setInterval(sendPing, PING_INTERVAL_MS);
        sendPing(); // measure the connection straight away, not only after the first interval
        // Browsers slow timers in hidden tabs: ping the moment the tab is back so a quiet tab is not taken for dead.
        onVisible = () => {
          if (document.visibilityState === "visible") sendPing();
        };
        document.addEventListener("visibilitychange", onVisible);
      };

      ws.onmessage = (event) => {
        if (event.data === "pong") {
          clearTimeout(pongTimeout);
          pongTimeout = undefined;
          if (pingSentAt !== null) {
            smoothedRtt = smoothRtt(smoothedRtt, performance.now() - pingSentAt);
            pingSentAt = null;
            const oneWay = Math.round(smoothedRtt / 2);
            setLatencyMs((prev) => (Math.abs(prev - oneWay) >= LATENCY_STEP_MS ? oneWay : prev));
          }
          return;
        }
        let msg: ServerMessage;
        try {
          msg = JSON.parse(event.data) as ServerMessage;
        } catch {
          // Ignore malformed JSON frames.
          return;
        }

        switch (msg.type) {
          case "SYNC_STATE": {
            buildWatch.report(msg.buildId);
            // Estimate clock offset so the round timer lines up with the server's schedule.
            setClockOffsetMs(msg.serverNow - Date.now());
            setSelfId(msg.selfId);
            setDuelOver(null);
            setSelf(msg.self);
            setTrips(Object.fromEntries(msg.trips.map((t) => [t.playerId, t])));
            setDuelBuildings(msg.duelBuildings ?? []);
            setRockets(msg.rockets ?? []);
            setBattle(msg.battle);
            setCanPauseDuels(msg.canPauseDuels === true);
            setMatchInfo(msg.match);
            setSynced(true);
            break;
          }

          case "SELF_UPDATE":
            setSelf(msg.self);
            if (!msg.self.trip) setTravelDelayMs(null); // arrived: the notice has done its job
            break;

          case "DUEL_BUILDINGS":
            setDuelBuildings(msg.buildingIds);
            break;

          case "TRAVEL_DELAYED":
            setTravelDelayMs(msg.ms);
            break;

          case "ROCKETS_LAUNCHED":
            // Debug aid: how late each rocket's announcement arrived against how long it flies.
            for (const r of msg.rockets) {
              const serverNow = Date.now() + clockOffsetRef.current;
              console.debug(
                `[rocket] ${r.id.slice(0, 8)} ${r.from}->${r.to} flight ${r.strikesAt - r.firedAt} ms, announced ${serverNow - r.firedAt} ms after firing, ${r.strikesAt - serverNow} ms left to draw`,
              );
            }
            setRockets((prev) => [...prev.filter((r) => !msg.rockets.some((n) => n.id === r.id)), ...msg.rockets]);
            break;

          case "ROCKET_HIT": {
            const id = nextAnnouncementId.current++;
            const text = `${msg.shooterName}'s rocket hit you for ${halfText(msg.damageHalf)} HP.`;
            setAnnouncements((prev) => [...prev, { id, at: Date.now(), text }].slice(-MAX_ANNOUNCEMENTS));
            break;
          }

          case "ROCKET_STRUCK": {
            const id = nextAnnouncementId.current++;
            const text = `Your rocket struck building ${msg.to}.`;
            setAnnouncements((prev) => [...prev, { id, at: Date.now(), text }].slice(-MAX_ANNOUNCEMENTS));
            break;
          }

          case "TRIPS_STARTED":
            setTrips((prev) => ({ ...prev, ...Object.fromEntries(msg.trips.map((t) => [t.playerId, t])) }));
            break;

          case "PLAYER_KILLED": {
            const id = nextAnnouncementId.current++;
            const text = `${msg.winnerName} killed ${msg.loserName}.`;
            setAnnouncements((prev) => [...prev, { id, at: Date.now(), text }].slice(-MAX_ANNOUNCEMENTS));
            break;
          }

          case "BATTLE_STARTED":
            setClockOffsetMs(msg.serverNow - Date.now());
            setBattle(msg.battle);
            setBattleResult(null);
            setDuelOver(null); // a new duel starts while the last result is still open: the fight comes first
            break;

          case "ITEM_USED":
            setBattle((prev) => withItemUsed(prev, msg));
            break;

          case "DUEL_PAUSE_CHANGED":
            setClockOffsetMs(msg.serverNow - Date.now());
            setBattle((prev) => withPauseChanged(prev, msg));
            break;

          case "ITEMS_GAINED":
            if (msg.items.length > 0) setFound((prev) => [...(prev ?? []), ...msg.items]);
            break;

          case "ROUND_RESOLVED":
            // The room resolved a round: add it to the duel and start the next round's clock, if there is one.
            setClockOffsetMs(msg.serverNow - Date.now());
            setBattle((prev) => withRoundResolved(prev, msg));
            break;

          case "MATCH_UPDATE":
            setMatchInfo((prev) => (prev ? { ...prev, playersAlive: msg.playersAlive } : prev));
            break;

          case "ELIMINATED":
            setBattle(null);
            setEliminated({ place: msg.place, playersTotal: msg.playersTotal });
            break;

          case "GAME_OVER":
            setBattle(null);
            setGameOver(msg.results);
            break;

          case "BATTLE_ENDED": {
            const opponentName =
              battleRef.current?.fighters.find(
                (f) => f.id === msg.participantIds.find((id) => id !== selfIdRef.current),
              )?.username ?? null;
            if (msg.outcome !== "rocket" && msg.loserId !== null && msg.loserId !== selfIdRef.current) {
              // The player defeated the other fighter: the duel screen stays open on the result and the loot.
              const loot = (msg.loot ?? []).filter((g) => g.items.length > 0);
              setDuelOver({ loserId: msg.loserId, opponentName, log: msg.log, loot });
              break;
            }
            setBattle(null);
            setBattleResult({
              outcome: msg.outcome,
              loserId: msg.loserId,
              fledIds: msg.fledIds,
              participantIds: msg.participantIds,
              opponentName,
              log: msg.log,
            });
            break;
          }
        }
      };

      /** Everything that follows a connection ending, whether the socket reported it or the heartbeat gave up on it. */
      const handleClosed = (code: number) => {
        setConnected(false);
        setSynced(false);
        setSelfId(null);
        setBattle(null);
        setDuelOver(null);
        clearInterval(pingTimer);
        clearTimeout(pongTimeout);
        clearTimeout(stableTimer);
        pongTimeout = undefined;
        if (onVisible) document.removeEventListener("visibilitychange", onVisible);
        onVisible = null;
        if (isUnmounted) return;

        // The server closed this socket because the player is out or the match is over: nothing to reconnect to.
        if (code === CLOSE_ELIMINATED || code === CLOSE_MATCH_OVER) return;

        // The server closed this socket because a newer tab took over.
        if (code === CLOSE_SUPERSEDED) {
          setSuperseded(true);
          return;
        }

        // If a connection never opened before closing, count toward shard failover threshold.
        if (!openedOnce) {
          failedBeforeOpen += 1;
          if (failedBeforeOpen >= MAX_CONSECUTIVE_FAILURES_BEFORE_REMATCH && onShardUnavailableRef.current) {
            failedBeforeOpen = 0;
            onShardUnavailableRef.current();
            return;
          }
        }

        scheduleReconnect();
      };
      ws.onclose = (event) => handleClosed(event.code);
    };

    void connect();
    return () => {
      isUnmounted = true;
      clearTimeout(reconnectTimer);
      clearInterval(pingTimer);
      clearTimeout(pongTimeout);
      clearTimeout(stableTimer);
      if (onVisible) document.removeEventListener("visibilitychange", onVisible);
      // Detach the old socket first: its close, which may arrive after a newer connection is up, must not reset that one.
      const old = wsRef.current;
      if (old) old.onopen = old.onmessage = old.onclose = null;
      old?.close();
      setSelf(null);
      setTrips({});
      setDuelBuildings([]);
      setRockets([]);
      setTravelDelayMs(null);
      setAnnouncements([]);
      setFound(null);
      setBattle(null);
      setBattleResult(null);
      setMatchInfo(null);
      setEliminated(null);
      setGameOver(null);
      setSynced(false);
      setSelfId(null);
    };
  }, [roomId, initialWsTicket, fetchWsTicket, reconnectNonce]);

  /**
   * Dismisses the battle result screen.
   */
  const dismissBattleResult = useCallback(() => setBattleResult(null), []);
  /** The player closes the popup of what they found. */
  const dismissFound = useCallback(() => setFound(null), []);
  /** The player closes the notice that their trip was delayed. */
  const dismissTravelDelay = useCallback(() => setTravelDelayMs(null), []);
  /** The player leaves the duel screen they were kept on after winning. */
  const dismissDuelOver = useCallback(() => {
    // Only while the finished duel is still the one on screen: a new duel that has just started is not closed by this.
    if (!duelOverRef.current) return;
    setDuelOver(null);
    setBattle(null);
  }, []);

  /**
   * Manually triggers a fresh connection attempt, clearing any superseded-tab banner.
   */
  const reconnectNow = useCallback(() => {
    setSuperseded(false);
    setReconnectNonce((n) => n + 1);
  }, []);

  /**
   * Sends a JSON-encoded client intent message only when the socket is open.
   */
  const sendMessage = useCallback((payload: ClientMessage) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    }
  }, []);

  /**
   * Chooses Attack or Flee for the current round of the player's duel. The last choice before the round ends
   * counts; the server ignores a choice that arrives late.
   */
  const sendDuelAction = useCallback(
    (action: DuelAction) => {
      const b = battleRef.current;
      if (!b) return;
      sendMessage({ type: "DUEL_ACTION", battleId: b.id, round: b.round, action });
      setBattle((prev) => (prev && prev.id === b.id && prev.round === b.round ? { ...prev, myAction: action } : prev));
    },
    [sendMessage],
  );

  /** Uses one consumable in the current round. The room decides whether it is allowed; the answer is `ITEM_USED`. */
  const sendUseItem = useCallback(
    (kind: ConsumableKind) => {
      const b = battleRef.current;
      if (!b) return;
      sendMessage({ type: "USE_ITEM", battleId: b.id, round: b.round, kind });
    },
    [sendMessage],
  );

  /** Pauses (or resumes) the player's duel. Only a room that allows it (dev) and a real player get an answer: `DUEL_PAUSE_CHANGED`. */
  const sendDuelPause = useCallback(
    (paused: boolean) => {
      const b = battleRef.current;
      if (!b) return;
      sendMessage({ type: "DUEL_PAUSE", battleId: b.id, paused });
    },
    [sendMessage],
  );

  /** Asks the room to start a trip to building `to`. The room decides whether it is allowed. */
  const sendTravel = useCallback((to: number) => sendMessage({ type: "TRAVEL", to }), [sendMessage]);

  /** Fires a rocket at building `to`. The room decides whether it is allowed; the answer is `ROCKETS_LAUNCHED`. */
  const sendFireRocket = useCallback((to: number) => sendMessage({ type: "FIRE_ROCKET", to }), [sendMessage]);

  return {
    connected,
    synced,
    selfId,
    superseded,
    clockOffsetMs,
    latencyMs,
    self,
    trips,
    duelBuildings,
    rockets,
    sendFireRocket,
    travelDelayMs,
    dismissTravelDelay,
    announcements,
    found,
    dismissFound,
    battle,
    battleResult,
    matchInfo,
    eliminated,
    gameOver,
    duelOver,
    dismissDuelOver,
    dismissBattleResult,
    sendDuelAction,
    sendUseItem,
    canPauseDuels,
    sendDuelPause,
    sendTravel,
    reconnectNow,
  };
}
