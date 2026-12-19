/**
 * Top-level client application shell for BHVR Edge RPG.
 * Coordinates:
 *  1. Google Identity Services sign-in and exchange of Google ID tokens for minimal session tokens.
 *  2. Session persistence in `localStorage`. An expired session is noticed by the first request that gets a 401.
 *  3. `/api/join`, which says where the player belongs (the lobby queue, their match, or the results of a finished
 *     one), with epoch guarding and in-flight deduplication. Lobby polling repeats it every second.
 *  4. WebSocket room connection (useGameRoom), the building map (BuildingMap), the duel screen (BattleModal) and the
 *     lobby, elimination and results screens.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { buildingLabel, buildingMapOfSize } from "shared/building-map";
import type { CoreStats } from "shared/duel-config";
import {
  type ApiResponse,
  apiFetch,
  createApiClient,
  type JoinSuccess,
  publicApiClient,
  readApiError,
} from "./api/client";
import { AUTH_EXPIRED_ERROR, AuthExpiredError, RoomUnavailableError } from "./api/errors";
import { GOOGLE_CLIENT_ID, loadGsi, requestSilentGoogleCredential } from "./auth/google";
import { buildWatch } from "./build";
import { BattleModal } from "./components/BattleModal";
import { BattleResultModal } from "./components/BattleResultModal";
import { BuildingMap } from "./components/BuildingMap";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { FoundPopup } from "./components/FoundPopup";
import { JoinErrorScreen } from "./components/JoinErrorScreen";
import { LobbyScreen } from "./components/LobbyScreen";
import { MatchEndScreen } from "./components/MatchEndScreen";
import { MatchHeader } from "./components/MatchHeader";
import { MatchLayout } from "./components/MatchLayout";
import { SignInScreen } from "./components/SignInScreen";
import { StatChoiceScreen } from "./components/StatChoiceScreen";
import { TravelDelayNotice } from "./components/TravelDelayNotice";
import { UpdateRequired } from "./components/UpdateRequired";
import { useGameRoom } from "./hooks/useGameRoom";
import { useLobbyPoll } from "./hooks/useLobbyPoll";
import { foundPopupVisible, QUEUE_DROPPED_NOTICE, wasDroppedFromQueue } from "./screen-text";
import { loadSavedSession, SESSION_STORAGE_KEY, saveSession, sessionTokenSubject } from "./session-token";

/** The signed-in player's session: only the token, since identity and profile come from the server over the socket. */
type AuthSession = { token: string };

/** The answer of `/api/join`, with the time it arrived (the lobby countdown is measured from it). */
type JoinState = JoinSuccess & { receivedAt: number };

/** How often a player waiting in the lobby asks again (the server forgets a silent player after 3 s). */
const LOBBY_POLL_MS = 1_000;
/**
 * How many lobby polls in a row may fail (a network blip, a 429 or 5xx) before the player is shown the error. The
 * server forgets a silent player after 3 s, so by the third failed poll the place in the queue is lost anyway.
 */
const MAX_LOBBY_POLL_FAILURES = 3;

/**
 * The whole page: the game's screens, reloading itself when the server was deployed again after this page loaded
 * (see `build.ts`).
 */
export default function App() {
  const outdated = useSyncExternalStore(buildWatch.subscribe, buildWatch.outdated);
  return (
    <>
      <Screens />
      {outdated && <UpdateRequired serverBuildId={buildWatch.serverBuildId() ?? ""} />}
    </>
  );
}

function Screens() {
  // Hydrate persisted session token from localStorage on initial mount.
  const [auth, setAuth] = useState<AuthSession | null>(() => loadSavedSession(localStorage));
  // The player's own id, needed for screens shown when no room is connected. It is read from the session token
  // (no request, so it cannot fail; a saved session whose token has no readable id is discarded on startup, so
  // this is never null while signed in), and is only used to find the player in the results, never to trust an identity.
  const myUserId = auth ? sessionTokenSubject(auth.token) : null;
  const [joined, setJoined] = useState<JoinState | null>(null);
  const session = joined?.status === "match" ? joined : null;
  // The latest answer, readable from `runJoinRequest` to tell what changed without depending on it.
  const joinedRef = useRef(joined);
  joinedRef.current = joined;
  const [joinError, setJoinError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  // The build chosen for the game being queued for, and whether the player is picking a different one.
  const [chosenBuild, setChosenBuild] = useState<CoreStats | null>(null);
  const [changingBuild, setChangingBuild] = useState(false);
  // Why the player is back on the build screen after being queued (the server dropped them), if that happened.
  const [queueNotice, setQueueNotice] = useState<string | null>(null);
  // Monotonic epoch counter used to ignore async join completions from superseded/expired sessions.
  const joinEpochRef = useRef(0);
  // Current session, readable from callbacks without making them depend on the token. A silent
  // renewal swaps the token here, so a running connection and its reconnect loop keep their identity.
  const authRef = useRef<AuthSession | null>(auth);
  const refreshInFlightRef = useRef<Promise<boolean> | null>(null);

  /**
   * Clears active React auth/room state, while advancing `joinEpochRef` to invalidate any in-flight asynchronous
   * join requests. The saved session is left as it is (see `clearExpiredSession`).
   */
  const endSession = useCallback(() => {
    joinEpochRef.current += 1;
    authRef.current = null;
    setAuth(null);
    setJoined(null);
    setChosenBuild(null);
    setQueueNotice(null);
  }, []);

  /** Clears the saved session and everything `endSession` clears. */
  const clearExpiredSession = useCallback(() => {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    endSession();
  }, [endSession]);

  /**
   * Handles an unrecoverable HTTP 401 by clearing the session and asking for a manual sign-in.
   * The player's match is remembered by the server, so signing back in leads straight back to it.
   */
  const handleAuthExpired = useCallback(() => {
    clearExpiredSession();
    setJoinError("Session expired. Please sign in with Google again.");
  }, [clearExpiredSession]);

  /** Makes `token` the current session: kept for the next visit, and read by running requests and connections. */
  const adoptSession = useCallback((token: string) => {
    const next = saveSession(localStorage, token);
    authRef.current = next;
    setAuth(next);
  }, []);

  // The saved session is shared by every tab of this browser. When another tab changes it, follow: a renewal for the
  // same player only swaps the token this tab uses; a sign-out there, or another account, signs this tab out too
  // (without touching what the other tab saved).
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== SESSION_STORAGE_KEY) return;
      const next = loadSavedSession({ getItem: () => event.newValue, removeItem: () => {} });
      const current = authRef.current;
      if (!current) return;
      if (next && sessionTokenSubject(next.token) === sessionTokenSubject(current.token)) {
        authRef.current = next;
        setAuth(next);
        return;
      }
      endSession();
      setJoinError(null);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [endSession]);

  /**
   * Tries to renew an expired session without the player doing anything, by asking Google for a
   * credential silently and exchanging it for a new session token. Concurrent callers share one
   * attempt. Returns false when it cannot (the caller then asks the player to sign in), including when
   * Google would sign in as a different account or the player signed out while it was running.
   */
  const refreshSession = useCallback((): Promise<boolean> => {
    if (refreshInFlightRef.current !== null) return refreshInFlightRef.current;
    const epoch = joinEpochRef.current;
    const previousSubject = authRef.current ? sessionTokenSubject(authRef.current.token) : null;
    const attempt = (async () => {
      try {
        await loadGsi();
        const credential = await requestSilentGoogleCredential();
        if (!credential || joinEpochRef.current !== epoch) return false;
        const res = await publicApiClient.api.auth.google.$post({ json: { idToken: credential } });
        if (!res.ok || joinEpochRef.current !== epoch) return false;
        const { token } = await res.json();
        // Never swap the account of a running game; a different Google account must sign in explicitly.
        if (previousSubject && sessionTokenSubject(token) !== previousSubject) return false;
        adoptSession(token);
        return true;
      } catch {
        return false;
      }
    })().finally(() => {
      refreshInFlightRef.current = null;
    });
    refreshInFlightRef.current = attempt;
    return attempt;
  }, [adoptSession]);

  /**
   * Runs an authenticated request with the current session token. On a 401 it first tries a silent
   * re-authentication and repeats the request once; only if that fails does it end the session.
   * A 401 never reaches the caller: it has already been handled and surfaces as AuthExpiredError.
   */
  const authedRequest = useCallback(
    async (send: (token: string) => Promise<ApiResponse>): Promise<ApiResponse> => {
      const token = authRef.current?.token;
      if (!token) throw new AuthExpiredError();
      const first = await send(token);
      if (first.status !== 401) return first;
      if (await refreshSession()) {
        const renewed = authRef.current?.token;
        if (renewed) {
          const second = await send(renewed);
          if (second.status !== 401) return second;
        }
      }
      handleAuthExpired();
      throw new AuthExpiredError();
    },
    [refreshSession, handleAuthExpired],
  );

  /**
   * Exchanges a Google credential JWT with `/api/auth/google` for a server-signed session token
   * and persists it in `localStorage` so every tab of this browser shares it. Rejects with a readable message.
   */
  const handleGoogleCredential = useCallback(
    async (idToken: string) => {
      setJoinError(null);
      const res = await publicApiClient.api.auth.google.$post({
        json: { idToken },
      });
      if (!res.ok) {
        throw new Error(await readApiError(res, "Google sign-in failed"));
      }
      adoptSession((await res.json()).token);
    },
    [adoptSession],
  );

  /**
   * Signs the user out explicitly and clears any displayed matchmaking or auth error.
   */
  const signOut = useCallback(() => {
    clearExpiredSession();
    setJoinError(null);
  }, [clearExpiredSession]);

  /**
   * Asks `/api/join` where the player belongs: the lobby queue, their match (with a one-time WebSocket ticket), or
   * the results of a match that has ended. Asking again is always safe.
   */
  const requestJoin = useCallback(
    async (stats?: CoreStats): Promise<JoinState> => {
      // The stats chosen for this game go with the request that joins the lobby; later polls carry none.
      const res = await authedRequest((token) =>
        apiFetch("/api/join", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, ...(stats ? { "Content-Type": "application/json" } : {}) },
          body: stats ? JSON.stringify(stats) : undefined,
        }),
      );
      if (!res.ok) {
        throw new Error(await readApiError(res, "Failed to join"));
      }
      return { ...((await res.json()) as JoinSuccess), receivedAt: Date.now() };
    },
    [authedRequest],
  );

  /**
   * Gets a fresh WebSocket ticket for reconnecting to `targetRoomId`: asks `/api/join` again, which leads back
   * to the same match for as long as the player is in it. 429 and 5xx are transient and retried with backoff.
   */
  const fetchWsTicket = useCallback(
    async (targetRoomId: string): Promise<string> => {
      const res = await authedRequest((token) => createApiClient(token).api.join.$post());
      if (!res.ok) {
        throw new Error(await readApiError(res, "Failed to get a reconnect ticket"));
      }
      const data = (await res.json()) as JoinSuccess;
      if (data.status !== "match" || data.roomId !== targetRoomId) {
        throw new RoomUnavailableError("This match is no longer available");
      }
      return data.wsTicket;
    },
    [authedRequest],
  );

  const signedIn = auth !== null;

  // The build picker only belongs to the lobby: leave it behind once the player is anywhere else.
  useEffect(() => {
    if (joined?.status !== "lobby") setChangingBuild(false);
  }, [joined?.status]);

  // How many lobby polls in a row have failed, and a counter that restarts the poll timer after one fails.
  const lobbyPollFailuresRef = useRef(0);
  const [pollRetryNonce, setPollRetryNonce] = useState(0);

  // Shares a single in-flight /api/join promise across retry effects and shard failovers.
  const inFlightJoinRef = useRef<Promise<JoinState> | null>(null);

  /**
   * Executes or joins an in-flight `/api/join` request while enforcing cancellation
   * and epoch checks so stale responses never overwrite newer session state. `onFailure` decides what a failure
   * means (the default shows it to the player); an expired session always does.
   */
  const runJoinRequest = useCallback(
    (epoch: number, isCancelled?: () => boolean, onFailure?: (err: Error) => void) => {
      const task = (inFlightJoinRef.current ?? requestJoin()).finally(() => {
        if (inFlightJoinRef.current === task) {
          inFlightJoinRef.current = null;
        }
      });
      inFlightJoinRef.current = task;

      task
        .then((nextRoom) => {
          if (isCancelled?.() || joinEpochRef.current !== epoch) return;
          lobbyPollFailuresRef.current = 0;
          setJoinError(null);
          if (wasDroppedFromQueue(joinedRef.current?.status, nextRoom.status)) setQueueNotice(QUEUE_DROPPED_NOTICE);
          setJoined(nextRoom);
        })
        .catch((err: Error) => {
          if (isCancelled?.() || joinEpochRef.current !== epoch) return;
          if (onFailure && err.name !== AUTH_EXPIRED_ERROR) onFailure(err);
          else setJoinError(err.message);
        });
    },
    [requestJoin],
  );

  // Automatically ask `/api/join` once authenticated, or when the user presses "Try again". A player with no
  // match is answered `choose_stats`: they pick their stats for the game, then join the lobby with them.
  // biome-ignore lint/correctness/useExhaustiveDependencies: retryNonce is not read inside; changing it is how Retry re-runs the join
  useEffect(() => {
    if (!signedIn) {
      inFlightJoinRef.current = null;
      return;
    }
    let cancelled = false;
    const epoch = joinEpochRef.current;
    runJoinRequest(epoch, () => cancelled);

    return () => {
      cancelled = true;
    };
  }, [signedIn, runJoinRequest, retryNonce]);

  /** Joins the lobby with the stats chosen for this game (only for this game: the next lobby asks again). */
  const chooseStats = useCallback(
    async (stats: CoreStats) => {
      const epoch = ++joinEpochRef.current;
      const next = await requestJoin(stats);
      if (joinEpochRef.current !== epoch) return;
      setJoinError(null);
      setQueueNotice(null);
      setChosenBuild(stats);
      setChangingBuild(false);
      setJoined(next);
    },
    [requestJoin],
  );

  /** Saves a new name for the player. Rejects with the server's message (e.g. the name is taken). */
  const renameSelf = useCallback(
    async (username: string) => {
      const res = await authedRequest((token) => createApiClient(token).api.username.$post({ json: { username } }));
      if (!res.ok) throw new Error(await readApiError(res, "Could not change your name"));
      const saved = (await res.json()) as { username: string };
      setJoined((j) => (j?.status === "choose_stats" ? { ...j, username: saved.username } : j));
    },
    [authedRequest],
  );

  /**
   * "Leave queue": takes the player out of the lobby, then asks `/api/join` where they belong, which is the build
   * choice (or their match, if one was made for them just before). Rejects with a readable message.
   */
  const leaveQueue = useCallback(async () => {
    const res = await authedRequest((token) => createApiClient(token).api.lobby.leave.$post());
    // 409: a match was already made for this player; asking `/api/join` again leads to it.
    if (!res.ok && res.status !== 409) throw new Error(await readApiError(res, "Could not leave the queue"));
    joinEpochRef.current += 1;
    setChangingBuild(false);
    setChosenBuild(null);
    setJoined(null);
    setRetryNonce((n) => n + 1);
  }, [authedRequest]);

  /**
   * Admins only ("Fill with bots"): fills the queue with bots, which starts the countdown. The next poll shows them.
   * Rejects with a readable message.
   */
  const addBots = useCallback(async () => {
    const res = await authedRequest((token) => createApiClient(token).api.lobby.bots.$post());
    if (!res.ok) throw new Error(await readApiError(res, "Could not add bots"));
  }, [authedRequest]);

  // While waiting in the lobby, ask again every second: that keeps the player in the queue (the server drops a
  // player it has not heard from for 3 s) and finds the match as soon as it has started. A hidden tab's timers are
  // slowed by the browser, so the player is also checked the moment the tab is visible again.
  // A poll that fails does not end the wait: the next one is tried, and only a run of failures is shown to the player.
  const pollLobby = useCallback(
    () =>
      runJoinRequest(joinEpochRef.current, undefined, (err) => {
        lobbyPollFailuresRef.current += 1;
        if (lobbyPollFailuresRef.current >= MAX_LOBBY_POLL_FAILURES) {
          lobbyPollFailuresRef.current = 0;
          setJoinError(err.message);
        } else {
          setPollRetryNonce((n) => n + 1);
        }
      }),
    [runJoinRequest],
  );
  const pollKey = useMemo(() => ({ joined, pollRetryNonce }), [joined, pollRetryNonce]);
  useLobbyPoll(signedIn && joined?.status === "lobby", pollKey, LOBBY_POLL_MS, pollLobby);

  /**
   * Triggered by `useGameRoom` when the match can no longer be reached (it is over, or the player is out of it):
   * asks `/api/join` again so the player lands on the right screen.
   */
  const handleShardUnavailable = useCallback(() => {
    if (!signedIn) return;
    const epoch = ++joinEpochRef.current;
    runJoinRequest(epoch);
  }, [signedIn, runJoinRequest]);

  /** "Back to lobby": leaves the finished or lost match, then queues again. Rejects with a readable message. */
  const leaveMatch = useCallback(async () => {
    const res = await authedRequest((token) => createApiClient(token).api.match.leave.$post());
    if (!res.ok) throw new Error(await readApiError(res, "Could not leave the match"));
    joinEpochRef.current += 1;
    setJoined(null);
    setRetryNonce((n) => n + 1);
  }, [authedRequest]);

  // Connect to the assigned GameRoom Durable Object and subscribe to live world/combat updates.
  const {
    connected,
    synced,
    selfId,
    superseded,
    clockOffsetMs,
    latencyMs,
    self,
    trips,
    announcements,
    duelBuildings,
    rockets,
    sendFireRocket,
    sendUseNitro,
    travelDelayMs,
    dismissTravelDelay,
    found,
    dismissFound,
    battle,
    battleResult,
    matchInfo,
    eliminated,
    gameOver,
    dismissBattleResult,
    sendDuelAction,
    sendUseItem,
    canPauseDuels,
    sendDuelPause,
    duelOver,
    dismissDuelOver,
    sendTravel,
    reconnectNow,
  } = useGameRoom(
    session?.roomId ?? null,
    session?.wsTicket ?? null,
    signedIn ? fetchWsTicket : null,
    handleShardUnavailable,
  );

  // The player id the game screen is shown for. `selfId` is cleared whenever the socket drops, but the
  // screen must stay mounted across a reconnect (it would flash blank), so keep the last known id until the
  // user signs out.
  const [lastSelfId, setLastSelfId] = useState<string | null>(null);
  useEffect(() => {
    if (selfId) setLastSelfId(selfId);
  }, [selfId]);
  useEffect(() => {
    if (!auth) setLastSelfId(null);
  }, [auth]);

  // The map follows from how many buildings the match has; the player can travel only from a building, while
  // connected and not in a duel.
  const buildingCount = matchInfo?.buildingCount ?? null;
  const map = useMemo(() => (buildingCount === null ? null : buildingMapOfSize(buildingCount)), [buildingCount]);
  const canTravel = connected && synced && !battle && !battleResult && self?.buildingId != null;
  // Aiming a rocket: allowed from a building, outside a duel, with a rocket in the pack; Esc cancels. A change in what
  // the player may do (a duel starts, the last rocket is gone, a trip begins) ends it.
  const [aimingRocket, setAimingRocket] = useState(false);
  // How the player moves: Rapid (false) or Stealth (true), sent with each trip.
  const [stealth, setStealth] = useState(false);
  // Nitro: usable from a building or on a trip (not in a duel) with one in the pack and none running; the map shows the
  // shorter trip times while it runs, and a timer ends that when it runs out.
  const nitroUntil = self?.nitroUntil ?? null;
  const [nitroOn, setNitroOn] = useState(false);
  useEffect(() => {
    const left = nitroUntil === null ? 0 : nitroUntil - (Date.now() + clockOffsetMs);
    setNitroOn(left > 0);
    if (left <= 0) return;
    const timer = setTimeout(() => setNitroOn(false), left);
    return () => clearTimeout(timer);
  }, [nitroUntil, clockOffsetMs]);
  const canAimRocket = canTravel && (self?.inventory.rocket ?? 0) > 0;
  useEffect(() => {
    if (!canAimRocket) setAimingRocket(false);
  }, [canAimRocket]);
  useEffect(() => {
    if (!aimingRocket) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAimingRocket(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [aimingRocket]);
  // One function for as long as the room's sender lasts: a new one on every render would redraw every square of the map.
  const fireRocket = useCallback(
    (to: number) => {
      setAimingRocket(false);
      sendFireRocket(to);
    },
    [sendFireRocket],
  );

  // Error screen: with a session the player can try again or sign out; without one it only dismisses the notice.
  if (joinError) {
    return (
      <JoinErrorScreen
        message={joinError}
        signedIn={Boolean(auth)}
        onRetry={() => {
          setJoinError(null);
          setRetryNonce((n) => n + 1);
        }}
        onLeave={auth ? signOut : () => setJoinError(null)}
      />
    );
  }

  // Render Google Sign-In screen when no session token is present.
  if (!auth) {
    return <SignInScreen clientId={GOOGLE_CLIENT_ID} onCredential={handleGoogleCredential} onError={setJoinError} />;
  }

  // Every game starts with choosing stats, which are used for that game only.
  if (joined?.status === "choose_stats") {
    return (
      <StatChoiceScreen
        onChoose={chooseStats}
        onSignOut={signOut}
        username={joined.username}
        onRename={renameSelf}
        notice={queueNotice}
      />
    );
  }

  // The player's game is over: the match ended (from the socket, or found on join after a reload) ...
  const finalResults = gameOver ?? (joined?.status === "results" ? joined.results : null);
  const myId = myUserId ?? lastSelfId;
  if ((finalResults || eliminated) && myId) {
    return <MatchEndScreen myId={myId} results={finalResults} eliminated={eliminated} onBack={leaveMatch} />;
  }

  // Waiting in the lobby queue for enough players.
  if (joined?.status === "lobby") {
    // Changing the build keeps the player queued (the lobby is still being polled behind this screen).
    if (changingBuild) {
      return (
        <StatChoiceScreen
          onChoose={chooseStats}
          onSignOut={signOut}
          onCancel={() => setChangingBuild(false)}
          current={chosenBuild}
        />
      );
    }
    return (
      <LobbyScreen
        lobby={joined.lobby}
        receivedAt={joined.receivedAt}
        onSignOut={signOut}
        build={chosenBuild}
        onChangeBuild={() => setChangingBuild(true)}
        onLeave={leaveQueue}
        onAddBots={addBots}
      />
    );
  }

  // Waiting for /api/join to answer.
  if (!session) {
    return (
      <main className="w-full h-screen bg-slate-950 text-white flex items-center justify-center">
        Finding your game...
      </main>
    );
  }

  return (
    <MatchLayout>
      {/* The player's health, gear and items, the match clock, the rules and recent kills */}
      <MatchHeader
        self={self}
        matchInfo={matchInfo}
        clockOffsetMs={clockOffsetMs}
        announcements={announcements}
        connected={connected}
        superseded={superseded}
        onReconnect={reconnectNow}
        onUseNitro={
          connected && synced && !battle && !battleResult && !nitroOn && (self?.inventory.nitro ?? 0) > 0
            ? sendUseNitro
            : undefined
        }
        onAimRocket={canAimRocket ? () => setAimingRocket((a) => !a) : undefined}
        aiming={aimingRocket}
        nitroActive={nitroOn}
        stealth={stealth}
        onStealthChange={setStealth}
      />

      {/* What the player picked up on arriving, until they close it; held while a duel or its result is on screen */}
      {found && foundPopupVisible(found, Boolean(battle || battleResult)) && (
        <FoundPopup items={found} onExit={dismissFound} />
      )}

      {/* Told once when leaving a building with a running duel adds time to the trip */}
      {travelDelayMs !== null && <TravelDelayNotice ms={travelDelayMs} onClose={dismissTravelDelay} />}

      {/* The map: travel is possible from a building, when connected and not in a duel */}
      {map && (
        <ErrorBoundary title="The map could not be drawn" message="Reload the page to try again.">
          <BuildingMap
            map={map}
            selfId={selfId ?? lastSelfId}
            here={self?.buildingId ?? null}
            ownTrip={self?.trip ?? null}
            trips={Object.values(trips)}
            duelBuildings={duelBuildings}
            clockOffsetMs={clockOffsetMs}
            canTravel={canTravel}
            onTravel={(to) => sendTravel(to, stealth)}
            stealth={stealth}
            nitro={nitroOn}
            rockets={rockets}
            targeting={aimingRocket}
            onFireRocket={fireRocket}
          />
        </ErrorBoundary>
      )}

      {/* Duel screen shown whenever the player is in an active duel */}
      {battle && selfId && map && (
        <BattleModal
          myId={selfId}
          battle={battle}
          where={buildingLabel(map, battle.buildingId)}
          clockOffsetMs={clockOffsetMs}
          latencyMs={latencyMs}
          onAction={sendDuelAction}
          inventory={self?.inventory ?? {}}
          onUseItem={sendUseItem}
          onPause={canPauseDuels ? sendDuelPause : undefined}
          endsAt={matchInfo?.endsAt}
          over={duelOver}
          onExit={dismissDuelOver}
        />
      )}

      {/* Outcome of the last duel (victory, defeat or fled, and the final log line), shown until dismissed */}
      {!battle && battleResult && lastSelfId && (
        <BattleResultModal myId={lastSelfId} result={battleResult} onClose={dismissBattleResult} />
      )}
    </MatchLayout>
  );
}
