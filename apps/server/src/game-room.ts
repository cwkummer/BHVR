/**
 * Match Durable Object (`GameRoom`): one instance is one match. The lobby creates it for a fixed roster
 * (`initMatch`); it runs trips between buildings, the duels that start when players meet, and elimination on the
 * Durable Object runtime (sockets, SQLite, alarms); and when the match is over and its result is safely in D1 it
 * wipes its own storage, so the room exists only for one game.
 * The logic that does not need the runtime lives in `./room/*` so it can be unit tested on its own:
 *   duels.ts, items.ts, forfeit.ts, liveness.ts         - pure game rules (rounds, loot and heals, forfeits, silence)
 *   pairing.ts, travel.ts                               - who fights whom, where players start and flee to
 *   rate-limit.ts, snapshots.ts                         - message limits, what clients are sent
 *   keyed-queue.ts                                      - per-battle serialization
 *   queries.ts, roster-cache.ts, item-store.ts          - the room's SQL, with in-memory copies of the roster and items
 *   recovery.ts                                         - repairs after a restart
 *   socket-hub.ts, alarm-schedule.ts                    - runtime wrappers
 *
 * Concurrency & durability guarantees:
 *  - `ctx.blockConcurrencyWhile(...)` runs DO SQLite migrations, repairs dangling duel references and arms the next
 *    alarm.
 *  - Players live inside buildings and travel between them. A trip is two timestamps on the roster row; the alarm
 *    completes it at its arrival time. Nothing ticks while players stand still, so the room writes only when
 *    something happens (a trip starts or ends, a duel round resolves).
 *  - In each building the players who are not in a duel pair up in order of arrival (`room/pairing.ts`), the moment
 *    someone arrives or a duel ends. A player who is not connected can still be fought: their rounds are played
 *    with the default Attack. Hit points carry from duel to duel.
 *  - A duel runs in rounds of `ROUND_MS`. Each player chooses Attack or Flee (`DUEL_ACTION`; no choice means
 *    Attack); the alarm resolves the round at its deadline, stores it in the round log and starts the next one,
 *    until someone is defeated or someone gets away (a flee opens in round 3 and the first attempt works half the time; a
 *    survivor who got away then takes a one-step trip to a neighbouring building). Haste locks the user's choice to Attack
 *    and chicken locks it to Flee.
 *    A per-battle queue makes sure each round is resolved exactly once.
 *  - Items (`room/items.ts`, `room/item-store.ts`): every building starts with loot. A player who arrives in a building
 *    takes what they can carry, unless the arrival started a duel: then they take it only if they win. The winner of a
 *    duel takes some of the loser's items and the rest are left in the building. Consumables are used with `USE_ITEM`,
 *    one per round, and a heal works at once. Items last for the match and nothing about them reaches D1.
 *  - Rockets (`FIRE_ROCKET`) hit everyone inside the target building at the moment they are fired. The flight everyone
 *    sees afterwards is only for show, so nothing about a rocket is stored.
 *  - Bots an admin added to the queue are played by this room (`runBots`, `botsPlayRound`): no socket, never absent.
 *  - The only thing written to D1 is the finished match's result, retried until it succeeds.
 */
import { DurableObject } from "cloudflare:workers";
import { eq, isNull } from "drizzle-orm";
import { type DrizzleSqliteDODatabase, drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import {
  BuildingStay,
  botPace,
  chooseAction,
  chooseItem,
  isHunting,
  planDeparture,
  TripMemory,
  wantsToFlee,
} from "shared/bot-moves";
import {
  type BuildingMap,
  buildingMapFor,
  distanceBetween,
  isBuildingId,
  stepsBetween,
  travelDurationMs,
  tripDurationMs,
} from "shared/building-map";
import { ITEM_CONFIG, isConsumableKind } from "shared/item-config";
import {
  type BattleOutcome,
  CLOSE_ELIMINATED,
  CLOSE_MATCH_OVER,
  type ClientMessage,
  type DuelAction,
  type DuelItemUse,
  type DuelRound,
  isDuelAction,
  type LootGain,
  type MatchInfo,
  type MatchResults,
  type Rocket,
  type SelfState,
  type ServerMessage,
  type Trip,
} from "shared/protocol";
import migrations from "../drizzle-do/migrations/migrations";
import { d1Run, storageDeleteAlarm, storageDeleteAll } from "./cf-async";
import { type BattleRow, battles, type MatchStateRow, matchState, type RosterRow, roster } from "./db/do-schema";
import type { DuelConfig } from "./duel/config";
import { cryptoRandom, type RandomSource } from "./duel/random";
import type { Env } from "./index";
import { type MatchConfig, matchConfigFromEnv } from "./match-config";
import { logD1, RoomStats, statsEnabled } from "./match-stats";
import { CAN_PAUSE_HEADER, parsePlayerIdHeader, type RosterPlayer } from "./player-identity";
import { AlarmScheduler, earliestTime } from "./room/alarm-schedule";
import {
  createDuelFighters,
  type Duelist,
  duelConfigFromEnv,
  duelEndLog,
  fighterName,
  isActionOnTime,
  maxHpHalfFor,
  resolveDuelRound,
  roundEffects,
  roundResolveAt,
  type StoredFighter,
} from "./room/duels";
import { dueForfeits, type ForfeitTimes, nextForfeitDeadline } from "./room/forfeit";
import { ItemStore } from "./room/item-store";
import {
  drawLoot,
  gained,
  gearOf,
  type ItemRow,
  inventoryOf,
  layOutLoot,
  pickUpFromBuilding,
  rollHealHalf,
  rollRocketDamageHalf,
  takeFromDefeated,
} from "./room/items";
import { KeyedSerialQueue } from "./room/keyed-queue";
import { isSilent } from "./room/liveness";
import { type Occupant, pairWaitingPlayers } from "./room/pairing";
import {
  absentPlayers,
  aliveRows,
  battleById,
  battleForAction,
  completeArrival,
  completeArrivalInMemory,
  connect,
  deleteBattle,
  dueArrivals,
  dueBattleIds,
  duelBuildingIds,
  duelStartedIn,
  eliminate,
  insertBattle,
  insideAnyBuilding,
  insideBuildings,
  leaveDuel,
  markAbsent,
  nextArrival,
  nextRound,
  nextRoundEnd,
  pausedBattleIds,
  playerRow,
  recordAction,
  rosterSize,
  setBattle,
  setPaused,
  setUses,
  startNitro,
  startTrip,
  travellers,
} from "./room/queries";
import { MAX_MESSAGE_CHARS, MAX_MSGS_PER_SEC, type TokenBucket, tryConsumeMessageToken } from "./room/rate-limit";
import { recoverRoomState } from "./room/recovery";
import { RosterCache } from "./room/roster-cache";
import { toBattleState, toSelfState, toTrip } from "./room/snapshots";
import { SocketHub } from "./room/socket-hub";
import { fleeDestinations, startingBuildings } from "./room/travel";

/** What the lobby tells a new room: its id, region, fixed roster (with each player's stats and gear) and how long the match may last. */
export type MatchSpec = {
  matchId: string;
  region: string;
  players: RosterPlayer[];
  maxMinutes: number;
};

/** What eliminating a player did: their place, the results if it ended the match, and what a winner took from them. */
type Elimination = { place: number; results: MatchResults | null; gains?: LootGain[] };

/**
 * A rocket that was fired. It hit when it was fired; `strikesAt` is when its flight ends on the screens, and the room
 * remembers it only so a player who connects during the flight sees it (a restart forgets it, which is harmless).
 */
type RocketShot = {
  id: string;
  shooterId: string;
  shooterName: string;
  fromBuilding: number;
  toBuilding: number;
  firedAt: number;
  strikesAt: number;
};

/** The public part of a rocket in flight: who fired it, from where to where and when. */
const toPublicRocket = (r: RocketShot): Rocket => ({
  id: r.id,
  shooterName: r.shooterName,
  from: r.fromBuilding,
  to: r.toBuilding,
  firedAt: r.firedAt,
  strikesAt: r.strikesAt,
});

export class GameRoom extends DurableObject<Env> {
  db: DrizzleSqliteDODatabase;
  // The room's SQL, for the statements written out by hand (see `room/queries.ts`); counted like `db` when the stats are on.
  private readonly sql: SqlStorage;
  private readonly rosterCache = new RosterCache();
  // The match's loot (see `room/item-store.ts`).
  private readonly items: ItemStore;
  private readonly hub: SocketHub;
  private readonly alarms: AlarmScheduler;
  private readonly battleQueue = new KeyedSerialQueue();
  // Per-player message rate limit (in memory only).
  private readonly buckets = new Map<string, TokenBucket>();
  // The map of this match; its size is fixed by the roster, so it is worked out once.
  private cachedMap: BuildingMap | null = null;
  // Earliest time the final D1 write of a finished match may be retried; null when not backing off.
  private finalizeRetryAt: number | null = null;
  // Set once the room has wiped its storage after the match; it then refuses everything.
  private wiped = false;
  // Trips that have started but are not yet announced, and the timer that announces them.
  private tripBatch: Trip[] = [];
  private tripTimer: ReturnType<typeof setTimeout> | null = null;
  private duelBuildingsDirty = false;
  // Rockets fired but not yet announced (batched with the trips).
  private rocketBatch: Rocket[] = [];
  // Rockets whose flight is still on the screens, for a player who connects during it (not stored).
  private rocketsInAir: RocketShot[] = [];
  // What this room has done, logged as the match ends when `MATCH_STATS=1` (see `match-stats.ts`).
  private readonly stats = new RoomStats();
  // The roster's size and how many are still alive (see `rosterCounts`); null until counted, and again after an elimination.
  private cachedMatch: MatchStateRow | null = null;
  private cachedTotal: number | null = null;
  private cachedAlive: number | null = null;
  // The buildings where a duel may now start because someone arrived or a duel ended there; and whether to look in every
  // building (once after the room starts, since it may have been stopped between an event and its duels).
  private readonly dirtyBuildings = new Set<number>();
  // The bots an admin added (see `shared/bot-moves.ts`). Whether any alive player may be one (false once a look found none), the
  // wait of each bot idle in a building, including when it next sets off (in memory: after a restart they wait a fresh
  // while), which of them start hunting at the half-way mark, and what they have heard of everybody's trips.
  private mayHaveBots = true;
  private readonly botStays = new Map<string, BuildingStay>();
  private readonly botHunterHalf = new Map<string, boolean>();
  private readonly botMemory = new TripMemory();
  private checkAllBuildings = true;
  // Whether a player who is alive may be away from the match. The forfeit and alarm code look for them, and when nobody can
  // be away (everyone has connected and stayed) that question is not asked. It is true after a restart, when
  // players are marked away, and while the last look found someone.
  private mayHaveAbsent = true;
  private lastLivenessCheck = 0;
  // Where duel dice, initiative, starting buildings and flee destinations come from. Real randomness; only a test would replace it.
  private readonly rng: RandomSource = cryptoRandom;
  // The match and duel settings: the defaults with this deployment's overrides (the environment never changes while
  // the object runs, so they are read once).
  private readonly config: MatchConfig;
  private readonly duelConfig: DuelConfig;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.config = matchConfigFromEnv(env);
    this.duelConfig = duelConfigFromEnv(env.DUEL_ROUND_MS, env.DUEL_ACTION_GRACE_MS);
    const storage = statsEnabled(env) ? this.stats.wrap(ctx.storage) : ctx.storage;
    this.db = drizzle(storage, { logger: false });
    this.sql = storage.sql;
    this.items = new ItemStore(this.sql);
    this.hub = new SocketHub(ctx);
    this.alarms = new AlarmScheduler(ctx.storage, this.config.alarmTickMs);
    // Respond automatically to lightweight "ping" frames without waking or running full message handlers.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));

    ctx.blockConcurrencyWhile(async () => {
      await migrate(this.db, migrations);
      const now = Date.now();
      this.alarms.reset();
      recoverRoomState(this.db, ctx.storage);
      // After a restart, anyone on the roster without a connection starts their forfeit clock now.
      const connected = this.hub.openPlayerIds();
      for (const entry of this.db.select().from(roster).where(isNull(roster.place)).all()) {
        if (!connected.has(entry.playerId) && !entry.isBot) this.markAbsent(entry.playerId, now);
      }
      // An arrival that was not written (see `completeArrivals`) is handled again now, before any message can ask a
      // player who is still on a trip, as far as their row says, to travel.
      if (this.getMatch()?.status === "ACTIVE") this.completeArrivals(now);
      this.runBots(now);
      await this.syncNextAlarm();
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Joining and leaving
  // ---------------------------------------------------------------------------------------------

  /**
   * Called by the lobby (over RPC) to turn this room into a match with a fixed roster. Every player starts in a
   * building of their own, picked at random. Repeating the call for a match that already exists changes nothing,
   * so the lobby can safely retry.
   */
  async initMatch(spec: MatchSpec): Promise<void> {
    if (this.getMatch()) return;
    const now = Date.now();
    const map = buildingMapFor(spec.players.length, this.config.buildingsPerPlayer);
    this.cachedMap = map;
    const starts = startingBuildings(map, spec.players.length, this.rng, this.config.orderedStart);
    this.transact(() => {
      this.db
        .insert(matchState)
        .values({
          id: spec.matchId,
          region: spec.region,
          startedAt: now,
          endsAt: now + spec.maxMinutes * 60_000,
          status: "ACTIVE",
        })
        .run();
      spec.players.forEach((p, i) => {
        const { id, username, bot, ...stats } = p;
        this.db
          .insert(roster)
          .values({
            playerId: id,
            username,
            ...stats,
            isBot: bot === true,
            buildingId: starts[i],
            arrivedAt: now,
            hpHalf: maxHpHalfFor(stats),
            // Nobody has connected yet: the forfeit clock for a no-show starts with the match. A bot never connects and
            // never forfeits.
            absentSince: bot ? null : now,
          })
          .run();
      });
      // Loot in every building, including the ones players start in (they take it only by arriving later).
      this.items.insertAll(
        layOutLoot(map.count, this.rng).map((l) => ({
          id: l.id,
          kind: l.item.kind,
          value: l.item.value,
          ownerId: null,
          buildingId: l.buildingId,
        })),
      );
    });
    this.mayHaveAbsent = true; // every player starts away, until they connect
    this.mayHaveBots = spec.players.some((p) => p.bot);
    this.rosterCache.clear();
    this.runBots(now);
    await this.syncNextAlarm();
  }

  /**
   * Whether `playerId` may leave this match for the lobby: they are on the roster and either eliminated or the
   * match is over. Called by the Worker for "Back to lobby" while the match is still running.
   */
  canLeave(playerId: string): boolean {
    if (this.wiped) return true;
    const match = this.getMatch();
    if (!match || match.status === "FINISHED") return true;
    const entry = this.rosterRow(playerId);
    return !entry || entry.place !== null;
  }

  /**
   * Handles WebSocket upgrade requests forwarded by the Worker entry point. Only players on the match's roster
   * get in; an eliminated player, or anyone arriving after the match ended, is told so and disconnected.
   */
  async fetch(request: Request): Promise<Response> {
    if (this.wiped) return Response.json({ error: "This match is over" }, { status: 404 });

    if (request.headers.get("Upgrade") !== "websocket") {
      return Response.json({ error: "Expected WebSocket upgrade" }, { status: 426 });
    }

    const playerId = parsePlayerIdHeader(request.headers.get("X-Player-Id"));
    if (!playerId) {
      return Response.json({ error: "Missing or invalid player id header" }, { status: 400 });
    }
    const match = this.getMatch();
    if (!match) return Response.json({ error: "No such match" }, { status: 404 });
    const entry = this.rosterRow(playerId);
    if (!entry) return Response.json({ error: "You are not in this match" }, { status: 403 });
    const gone = this.refusalFor(playerId);
    if (gone) return gone;

    const [client, server] = Object.values(new WebSocketPair());
    // Pausing is a dev-only tool: the Worker says a player may only when this deployment allows it, and the room checks
    // the setting again so that a header could never turn it on by itself.
    const canPauseDuels = this.env.DUEL_PAUSE_ENABLED === "1" && request.headers.get(CAN_PAUSE_HEADER) === "1";
    this.hub.accept(server, playerId, canPauseDuels);
    this.hub.closeSuperseded(playerId, server);
    if (entry.absentSince !== null || !entry.hasConnected) connect(this.sql, this.rosterCache, playerId);
    this.buckets.delete(playerId);

    this.sendInitialSync(server, entry, canPauseDuels);
    // Start the periodic check for silent sockets now that someone is connected.
    await this.syncNextAlarm();

    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------------------------------------------------------------------------------------------
  // The match
  // ---------------------------------------------------------------------------------------------

  /**
   * The match's row, kept in memory once it exists: it changes only when the match finishes (see
   * `finishMatchInTx`), and it is read for nearly every message and alarm.
   */
  private getMatch(): MatchStateRow | undefined {
    if (this.cachedMatch) return this.cachedMatch;
    const row = this.db.select().from(matchState).get();
    if (row) this.cachedMatch = row;
    return row;
  }

  private rosterRow(playerId: string): RosterRow | undefined {
    return playerRow(this.sql, this.rosterCache, playerId);
  }

  private rosterCounts(): { alive: number; total: number } {
    // The roster is fixed and only an elimination changes who is alive, so both numbers are kept until one does.
    if (this.cachedTotal === null || this.cachedAlive === null) {
      const size = rosterSize(this.sql, this.rosterCache);
      this.cachedTotal = size.total;
      this.cachedAlive = size.alive;
    }
    return { alive: this.cachedAlive, total: this.cachedTotal };
  }

  /** The match's map: `buildingsPerPlayer` buildings (6 in the game) per rostered player, rounded up to fill the grid. */
  private map(): BuildingMap {
    this.cachedMap ??= buildingMapFor(this.rosterCounts().total, this.config.buildingsPerPlayer);
    return this.cachedMap;
  }

  private matchInfo(match: MatchStateRow): MatchInfo {
    const { alive, total } = this.rosterCounts();
    return { playersAlive: alive, playersTotal: total, endsAt: match.endsAt, buildingCount: this.map().count };
  }

  /** What a player is told about themselves. */
  private selfState(entry: RosterRow): SelfState {
    const carried = this.items.ownedBy(entry.playerId);
    return toSelfState(entry, maxHpHalfFor(entry), inventoryOf(carried), gearOf(carried));
  }

  /** Tells a player about themselves, from `row` when the caller has just written it, else from the database. */
  private sendSelf(playerId: string, row?: RosterRow): void {
    const entry = row ?? this.rosterRow(playerId);
    if (entry && entry.place === null)
      this.hub.sendToPlayers([playerId], { type: "SELF_UPDATE", self: this.selfState(entry) });
  }

  /**
   * For a player who may not play any more (the match is over, or they were eliminated) returns a WebSocket
   * that delivers that news and closes at once, so the client can show the right screen; null for a player
   * who is still in the game.
   */
  private refusalFor(playerId: string): Response | null {
    const match = this.getMatch();
    if (!match) return null;
    const entry = this.rosterRow(playerId);
    let message: ServerMessage;
    let code: number;
    if (match.status === "FINISHED" && match.resultsJson) {
      message = { type: "GAME_OVER", results: JSON.parse(match.resultsJson) as MatchResults };
      code = CLOSE_MATCH_OVER;
    } else if (entry && entry.place !== null) {
      message = { type: "ELIMINATED", place: entry.place, playersTotal: this.rosterCounts().total };
      code = CLOSE_ELIMINATED;
    } else {
      return null;
    }
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    server.send(JSON.stringify(message));
    server.close(code, "Not playing");
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Everyone who is travelling right now, except in stealth: the only thing about other players that is public. */
  private currentTrips(): Trip[] {
    const rows = travellers(this.sql, this.rosterCache).filter((r) => !r.tripHidden);
    return rows.map(toTrip).filter((t): t is Trip => t !== null);
  }

  /**
   * Sends the initial `SYNC_STATE` to the newly connected socket: the player's own building and hit points, the
   * trips in progress (public), and the active duel with its full round log if they reconnect mid-duel, so their
   * client can pick it up at the right round. Players standing in buildings are not listed.
   */
  private sendInitialSync(server: WebSocket, entry: RosterRow, canPauseDuels: boolean): void {
    const rawBattle = entry.battleId ? (battleById(this.sql, entry.battleId) ?? null) : null;
    const duelBuildings = duelBuildingIds(this.sql);
    const rockets = this.rocketsInAir.filter((r) => r.strikesAt > Date.now()).map(toPublicRocket);

    const syncMsg: ServerMessage = {
      type: "SYNC_STATE",
      serverNow: Date.now(),
      selfId: entry.playerId,
      self: this.selfState(entry),
      trips: this.currentTrips(),
      ...(duelBuildings.length > 0 ? { duelBuildings } : {}),
      ...(rockets.length > 0 ? { rockets } : {}),
      battle: rawBattle ? toBattleState(rawBattle, entry.playerId) : null,
      match: this.matchInfo(this.getMatch()!),
      ...(this.env.BUILD_ID ? { buildId: this.env.BUILD_ID } : {}),
      ...(canPauseDuels ? { canPauseDuels } : {}),
    };
    server.send(JSON.stringify(syncMsg));
  }

  /** Starts the forfeit clock for a player with no connection (keeps the earlier time if it is already running). */
  private markAbsent(playerId: string, now: number): void {
    this.mayHaveAbsent = true;
    markAbsent(this.sql, this.rosterCache, playerId, now);
  }

  /** Alive players who are away from the match; no question is asked while none can be. */
  private absentPlayers(): RosterRow[] {
    if (!this.mayHaveAbsent) return [];
    const rows = absentPlayers(this.sql, this.rosterCache);
    this.mayHaveAbsent = rows.length > 0;
    return rows;
  }

  private forfeitTimes(): ForfeitTimes {
    return { noShowMs: this.config.noShowSeconds * 1000, absentMs: this.config.absentSeconds * 1000 };
  }

  /** The ids of players in a duel right now. */
  private duelistIds(rows: RosterRow[]): Set<string> {
    return new Set(rows.filter((r) => r.battleId !== null).map((r) => r.playerId));
  }

  /**
   * Eliminates players who have been away too long (see `room/forfeit.ts`), longest-away first, exactly as if
   * they had lost a duel: they place last among those alive, and the match ends when one player is left.
   */
  private forfeitAbsentPlayers(now: number): void {
    const times = this.forfeitTimes();
    const rows = this.absentPlayers();
    const inDuel = this.duelistIds(rows);
    const due = dueForfeits(rows, (id) => inDuel.has(id), now, times);
    for (const id of due) {
      if (this.getMatch()?.status !== "ACTIVE") return;
      const elimination = this.transact(() => this.eliminateInTx(id, now));
      this.announceElimination(id, elimination);
    }
  }

  /**
   * Closes every socket that has not pinged for `SOCKET_SILENCE_MS` (its player's connection died without a close
   * frame) and starts that player's forfeit clock, exactly as if the socket had closed. The player stays on the
   * map: they can still be fought.
   */
  private dropSilentSockets(now: number): void {
    for (const { ws, playerId, heardAt } of this.hub.openSockets()) {
      if (!isSilent(heardAt, now, this.config.socketSilenceMs)) continue;
      try {
        ws.close(1001, "No ping");
      } catch {
        // Already closing.
      }
      if (!this.hub.hasOpenSocket(playerId, ws)) this.markAbsent(playerId, now);
    }
  }

  /**
   * Handles WebSocket close frames: closes the socket with a valid code and, if the player has no other open
   * socket, starts their forfeit clock. They stay on the map.
   */
  async webSocketClose(ws: WebSocket, code: number) {
    this.hub.invalidate(); // this socket is gone: the next broadcast looks the sockets up again
    const playerId = SocketHub.playerIdOf(ws);
    const safeCode = code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
    try {
      ws.close(safeCode, "Closed");
    } catch {
      // Ignore already-closed sockets.
    }

    // After the match is over the room has wiped its tables (the close frames of the sockets it closed arrive
    // later): there is nobody left to mark absent and nothing to schedule.
    if (this.wiped) return;
    if (playerId && !this.hub.hasOpenSocket(playerId, ws)) {
      this.markAbsent(playerId, Date.now());
      // The player's forfeit clock has started: make sure the alarm will be there when it runs out.
      await this.syncNextAlarm();
    }
  }

  /**
   * Handles WebSocket error events as a close with code 1011 (which `webSocketClose` answers with 1000, as it does
   * every code outside 1000 and 3000-4999).
   */
  async webSocketError(ws: WebSocket, error: unknown) {
    console.error("WebSocket error:", error);
    await this.webSocketClose(ws, 1011);
  }

  // ---------------------------------------------------------------------------------------------
  // Client messages
  // ---------------------------------------------------------------------------------------------

  /** The player's message-rate bucket (a full one the first time). */
  private bucketFor(playerId: string, now: number): TokenBucket {
    let bucket = this.buckets.get(playerId);
    if (!bucket) {
      bucket = { msgTokens: MAX_MSGS_PER_SEC, lastTokenRefill: now };
      this.buckets.set(playerId, bucket);
    }
    return bucket;
  }

  /**
   * Processes incoming client WebSocket frames (`TRAVEL`, `DUEL_ACTION`, `USE_ITEM`, `FIRE_ROCKET` and, where allowed,
   * `DUEL_PAUSE`), enforcing per-player token-bucket rate limiting.
   */
  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    // A message already on its way when the room wiped itself finds no tables to read.
    if (this.wiped) return;
    if (typeof raw !== "string") return;
    const playerId = SocketHub.playerIdOf(ws);
    if (!playerId) return;
    if (raw.length > MAX_MESSAGE_CHARS) return;
    this.stats.wsReceived++;
    const entry = this.rosterRow(playerId);
    if (!entry || entry.place !== null) return;

    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw) as ClientMessage;
    } catch {
      return;
    }
    // Valid JSON can still be `null`, a number or a string: only an object is a message.
    if (typeof msg !== "object" || msg === null) return;

    const now = Date.now();
    if (!tryConsumeMessageToken(this.bucketFor(playerId, now), now)) return;

    if (msg.type === "DUEL_ACTION") {
      this.recordDuelAction(entry, msg);
    } else if (msg.type === "USE_ITEM") {
      this.useItem(entry, msg);
    } else if (msg.type === "DUEL_PAUSE") {
      if (SocketHub.canPauseDuels(ws)) await this.setDuelPaused(entry, msg, now);
    } else if (msg.type === "TRAVEL") {
      await this.requestTravel(entry, msg.to, now, msg.stealth === true);
    } else if (msg.type === "FIRE_ROCKET") {
      if (this.fireRocket(entry, msg.to, now)) await this.syncNextAlarm();
    } else if (msg.type === "USE_NITRO") {
      await this.useNitro(entry, now);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Trips
  // ---------------------------------------------------------------------------------------------

  /**
   * A player asks to go to building `to`. It is allowed only from a building (not during a duel or another trip),
   * to a different building that exists, while the match is running. Everyone is told that a trip started.
   */
  private async requestTravel(entry: RosterRow, to: unknown, now: number, stealth = false): Promise<void> {
    const trip = this.beginTrip(entry, to, now, stealth);
    if (!trip) return;
    // A new trip adds one deadline, its arrival. While an alarm is already set for a time still to come, the alarm
    // only needs to be no later than that; the full recomputation happens when the alarm goes off.
    if (this.alarms.hasFutureAlarm()) await this.alarms.schedule(trip.arrivesAt);
    else await this.syncNextAlarm();
  }

  /**
   * Starts the trip if it is allowed, and tells everyone (the caller sets the alarm); returns the trip, or null when it
   * is not allowed. A bot's trip is started the same way, by the room (see `runBots`). A stealth trip takes longer and is
   * told to nobody but the traveller (their own `SELF_UPDATE`): not announced, not in anyone's `SYNC_STATE`, not heard by the bots.
   */
  private beginTrip(entry: RosterRow, to: unknown, now: number, stealth = false): Trip | null {
    if (this.getMatch()?.status !== "ACTIVE") return null;
    if (entry.battleId !== null || entry.travelTo !== null) return null;
    const map = this.map();
    if (!isBuildingId(map, to) || to === entry.buildingId) return null;
    const stepMs = this.config.travelStepMs;
    // Leaving a building where a duel was already running when the player walked in costs extra time (the duel is in the way).
    const duelStartedAt = duelStartedIn(this.sql, entry.buildingId);
    const delayMs = duelStartedAt !== undefined && duelStartedAt <= entry.arrivedAt ? this.config.duelAvoidDelayMs : 0;
    const trip = this.startTripInTx(
      entry,
      to,
      tripDurationMs(distanceBetween(map, entry.buildingId, to), stepMs, { stealth, nitro: entry.nitroUntil > now }) +
        delayMs,
      now,
      undefined,
      stealth,
    );
    if (delayMs > 0) this.hub.sendToPlayers([entry.playerId], { type: "TRAVEL_DELAYED", ms: delayMs });
    if (!stealth) this.announceTrip(trip);
    this.sendSelf(entry.playerId, {
      ...entry,
      travelTo: trip.to,
      departedAt: trip.departedAt,
      arrivesAt: trip.arrivesAt,
      tripHidden: stealth,
    });
    return trip;
  }

  /**
   * Tells everyone about a trip that has started, at once by default. With `tripAnnounceMs` above 0 the trips of
   * that many ms go out together, in one message to each player (sending to every socket is the room's biggest cost).
   * That batch lives in memory and its pending timer keeps the room from hibernating (see the decision "Trips, duel
   * buildings and rockets are announced at once"): if the room restarts within the batch, its trips are not announced
   * (the players' own `SELF_UPDATE`s are not delayed, and a reconnecting player gets the trips in progress from `SYNC_STATE`).
   */
  private announceTrip(trip: Trip): void {
    const delayMs = this.config.tripAnnounceMs;
    if (delayMs === 0) {
      this.hub.broadcast({ type: "TRIPS_STARTED", trips: [trip] });
      this.botsHear([trip]);
      return;
    }
    this.tripBatch.push(trip);
    this.tripTimer ??= setTimeout(() => this.flushTrips(), delayMs);
  }

  /** Sends the trips announced since the last time, as one message. */
  private flushTrips(): void {
    this.tripTimer = null;
    const trips = this.tripBatch;
    this.tripBatch = [];
    const rockets = this.rocketBatch;
    this.rocketBatch = [];
    const duelsChanged = this.duelBuildingsDirty;
    this.duelBuildingsDirty = false;
    if (this.wiped) return;
    if (trips.length > 0) {
      this.hub.broadcast({ type: "TRIPS_STARTED", trips });
      this.botsHear(trips);
    }
    if (rockets.length > 0) this.hub.broadcast({ type: "ROCKETS_LAUNCHED", rockets });
    if (duelsChanged) this.hub.broadcast({ type: "DUEL_BUILDINGS", buildingIds: duelBuildingIds(this.sql) });
  }

  /**
   * A duel started or ended: everyone is told which buildings have one running, in the next batch with the trips (or at once
   * when trips are announced at once). The batch is in memory like the trips'; a reconnecting player gets the list in `SYNC_STATE`.
   */
  private announceDuelBuildings(): void {
    if (this.config.tripAnnounceMs === 0) {
      this.hub.broadcast({ type: "DUEL_BUILDINGS", buildingIds: duelBuildingIds(this.sql) });
      return;
    }
    this.duelBuildingsDirty = true;
    this.tripTimer ??= setTimeout(() => this.flushTrips(), this.config.tripAnnounceMs);
  }

  /** Tells everyone about a rocket just fired, in the next batch with the trips (or at once when trips are announced at once). */
  private announceRocket(rocket: Rocket): void {
    if (this.config.tripAnnounceMs === 0) {
      this.hub.broadcast({ type: "ROCKETS_LAUNCHED", rockets: [rocket] });
      return;
    }
    this.rocketBatch.push(rocket);
    this.tripTimer ??= setTimeout(() => this.flushTrips(), this.config.tripAnnounceMs);
  }

  /** Writes the start of a trip (call inside `transactionSync` when it must commit with other writes). */
  private startTripInTx(
    entry: RosterRow,
    to: number,
    durationMs: number,
    now: number,
    hpHalf?: number,
    stealth = false,
  ): Trip {
    this.stats.trips++;
    const arrivesAt = now + durationMs;
    startTrip(this.sql, this.rosterCache, entry, to, now, arrivesAt, hpHalf, stealth);
    const trip: Trip = {
      playerId: entry.playerId,
      username: entry.username,
      from: entry.buildingId,
      to,
      departedAt: now,
      arrivesAt,
      ...(stealth ? { stealth: true as const } : {}),
    };
    return trip;
  }

  /**
   * Completes every trip that has reached its destination, in order of arrival: the traveller is now inside the
   * building (and queued there by arrival time), and any duel that arrival makes possible starts at once.
   */
  private completeArrivals(now: number): void {
    const due = dueArrivals(this.sql, this.rosterCache, now);
    for (const p of due) {
      // An arrival in a building with nothing to pick up needs no write: the room's copy is right, and the row is
      // brought up to date by the player's next trip or elimination (see `completeArrivalInMemory`).
      if (this.items.inBuilding(p.travelTo!).length === 0) {
        completeArrivalInMemory(this.rosterCache, p.playerId, p.travelTo!, p.arrivesAt);
        this.stats.arrivalWritesSkipped++;
      } else {
        completeArrival(this.sql, this.rosterCache, p.playerId, p.travelTo!, p.arrivesAt);
      }
      this.dirtyBuildings.add(p.travelTo!);
      this.startDueDuels(now, p.playerId);
      // A duel that the arrival started comes before the loot: the arriver takes it only by winning (see `shareOutItemsInTx`).
      // The player is told once about their arrival: `pickUpLoot` does it when they found something.
      const inDuel = this.rosterRow(p.playerId)?.battleId !== null;
      if (inDuel || !this.pickUpLoot(p.playerId)) {
        this.sendSelf(p.playerId, { ...p, buildingId: p.travelTo!, travelTo: null, arrivedAt: p.arrivesAt });
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Items
  // ---------------------------------------------------------------------------------------------

  /**
   * Runs `fn` as one storage transaction. The room's copies (the items, the roster rows, the number of players alive and
   * the match row) are updated as the statements run, so when the transaction fails and the tables are rolled back they
   * are all forgotten and read again from the tables.
   */
  private transact<T>(fn: () => T): T {
    try {
      return this.ctx.storage.transactionSync(fn);
    } catch (e) {
      this.items.clear();
      this.rosterCache.clear();
      this.cachedAlive = null;
      this.cachedMatch = null;
      throw e;
    }
  }

  /** What a player can carry now: their gear bonuses and consumables. */
  private carryOf(entry: RosterRow) {
    const carried = this.items.ownedBy(entry.playerId);
    return { ...gearOf(carried), inventory: inventoryOf(carried) };
  }

  /**
   * `playerId`, who just arrived in a building without a duel, takes what they can carry from it. Tells them what they
   * found, and nobody else (the building's loot and what others carry are not public). Returns whether they took anything
   * (and so were sent their new state).
   */
  private pickUpLoot(playerId: string): boolean {
    const entry = this.rosterRow(playerId);
    if (!entry || entry.place !== null || entry.travelTo !== null) return false;
    // Only what was there when they arrived: after a restart an arrival is handled again, and must not take what was put down since.
    const here = this.items.inBuilding(entry.buildingId, entry.arrivedAt);
    if (here.length === 0) return false;
    const { taken } = pickUpFromBuilding(here, this.carryOf(entry));
    if (taken.length === 0) return false;
    this.transact(() => {
      for (const item of taken) this.items.give(item.id, playerId);
    });
    this.sendSelf(playerId);
    this.hub.sendToPlayers([playerId], { type: "ITEMS_GAINED", source: "building", items: taken.map(gained) });
    return true;
  }

  /**
   * A player leaves the match (call inside `transactionSync`, before they are eliminated, and not when their elimination
   * ends the match): items are drawn from what they carry (see `drawLoot`): the winner takes the ones they can
   * carry and the others are left in `buildingId`, and with no winner (a forfeit) all of them are. The items not drawn
   * are lost. A winner who arrived in that building to start this duel first takes what was already lying there. Returns
   * what the winner gained, to be sent after the transaction commits.
   */
  private shareOutItemsInTx(
    loserId: string,
    buildingId: number,
    winnerId: string | null,
    arriverId: string | null,
  ): LootGain[] {
    const gains: LootGain[] = [];
    const winner = winnerId ? this.rosterRow(winnerId) : undefined;
    let carry = winner ? this.carryOf(winner) : null;
    if (winner && carry && winnerId === arriverId) {
      const picked = pickUpFromBuilding(this.items.inBuilding(buildingId), carry);
      for (const item of picked.taken) this.items.give(item.id, winner.playerId);
      carry = picked.carry;
      if (picked.taken.length > 0) gains.push({ source: "building", items: picked.taken.map(gained) });
    }
    // Only what is drawn from the loser can go anywhere: to the winner, or into the building. The rest is lost (it stays
    // on the loser's rows, which nobody can reach; deleting it would only cost row writes).
    const loserItems = this.items.ownedBy(loserId);
    let left: ItemRow[];
    if (winner && carry) {
      const looted = takeFromDefeated(loserItems, carry, this.rng);
      for (const item of looted.taken) this.items.give(item.id, winner.playerId);
      carry = looted.carry;
      left = looted.left;
      if (looted.taken.length > 0) gains.push({ source: "defeated", items: looted.taken.map(gained) });
    } else {
      left = drawLoot(loserItems, this.rng);
    }
    const droppedAt = Date.now();
    for (const item of left) this.items.drop(item.id, buildingId, droppedAt);
    return gains;
  }

  /**
   * Uses one consumable in the current round of the player's duel. A heal is free (it leaves their Attack or Flee choice alone). Ignored
   * unless it is in time (like a choice, see `ACTION_GRACE_MS`), the player has not used one this round and has one of
   * that kind, and, for a heal, has hit points to restore. A heal works at once; haste and chicken are applied when
   * the round is resolved, and lock the user's choice for the round (haste to Attack, chicken to Flee). Both fighters are told, and the user is told their new inventory.
   */
  private useItem(p: RosterRow, msg: Extract<ClientMessage, { type: "USE_ITEM" }>): void {
    // A rocket is fired from a building (`FIRE_ROCKET`) and a Nitro is used from the panel (`USE_NITRO`), never in a duel.
    if (
      !p.battleId ||
      msg.battleId !== p.battleId ||
      !isConsumableKind(msg.kind) ||
      msg.kind === "rocket" ||
      msg.kind === "nitro"
    )
      return;
    const battle = battleById(this.sql, p.battleId);
    if (battle?.status !== "ACTIVE" || battle.pausedAt !== null) return;
    if (msg.round !== battle.round || !isActionOnTime(Date.now(), battle.roundEndsAt, this.duelConfig)) return;
    const uses = JSON.parse(battle.usesJson) as DuelItemUse[];
    // A rocket that hit the player is on the list too (as a use of kind rocket) but is not one they made.
    if (uses.filter((u) => u.playerId === p.playerId && u.kind !== "rocket").length >= ITEM_CONFIG.USES_PER_ROUND)
      return;
    const item = this.items.ownedBy(p.playerId).find((i) => i.kind === msg.kind);
    if (!item) return;
    const fighters = JSON.parse(battle.fightersJson) as [StoredFighter, StoredFighter];
    const mine = battle.player1Id === p.playerId ? 0 : 1;
    const hpHalf: [number, number] = [battle.hp1Half, battle.hp2Half];
    let healedHalf = 0;
    if (ITEM_CONFIG.HEAL_DICE[msg.kind] !== undefined) {
      const missing = fighters[mine].maxHpHalf - hpHalf[mine];
      if (missing <= 0) return; // nothing to heal: keep the item
      healedHalf = rollHealHalf(msg.kind, missing, this.rng);
      hpHalf[mine] += healedHalf;
    }
    const use: DuelItemUse = { playerId: p.playerId, kind: msg.kind, healedHalf, hpHalf: hpHalf[mine] };
    uses.push(use);
    this.transact(() => {
      this.items.remove(item.id);
      setUses(this.sql, battle.id, hpHalf[0], hpHalf[1], JSON.stringify(uses));
      // Haste locks in Attack and chicken locks in Flee (`recordDuelAction` refuses a change after either).
      const stored = mine === 0 ? battle.action1 : battle.action2;
      if (msg.kind === "haste") recordAction(this.sql, battle.id, mine === 0, "ATTACK", stored);
      if (msg.kind === "chicken") recordAction(this.sql, battle.id, mine === 0, "FLEE", stored);
    });
    this.hub.sendToPlayers([battle.player1Id, battle.player2Id], {
      type: "ITEM_USED",
      battleId: battle.id,
      round: battle.round,
      use,
    });
    this.sendSelf(p.playerId);
  }

  // ---------------------------------------------------------------------------------------------
  // Rockets
  // ---------------------------------------------------------------------------------------------

  /**
   * A player fires a rocket from the building they are in at building `to`. Allowed only while the match runs and its time has
   * not passed, from a building (not in a duel or on a trip), at a different building within `ROCKET.RANGE_STEPS` steps, and
   * only with a rocket. The rocket is used up and hits everyone inside the target building at once (see `strikeRocket`).
   * Everyone is told it is in the air (like a trip), for a flight that lasts as long as a trip there takes divided by
   * `ROCKET.SPEED_MULTIPLIER`; the flight is only for show. The caller sets the alarm. Returns whether it was fired.
   */
  private fireRocket(entry: RosterRow, to: unknown, now: number): boolean {
    const match = this.getMatch();
    if (match?.status !== "ACTIVE" || now >= match.endsAt) return false;
    if (entry.place !== null || entry.battleId !== null || entry.travelTo !== null) return false;
    const map = this.map();
    if (!isBuildingId(map, to) || to === entry.buildingId) return false;
    const rocketConfig = ITEM_CONFIG.ROCKET;
    if (stepsBetween(map, entry.buildingId, to) > rocketConfig.RANGE_STEPS) return false;
    const item = this.items.ownedBy(entry.playerId).find((i) => i.kind === "rocket");
    if (!item) return false;
    const tripMs = travelDurationMs(distanceBetween(map, entry.buildingId, to), this.config.travelStepMs);
    const shot: RocketShot = {
      id: crypto.randomUUID(),
      shooterId: entry.playerId,
      shooterName: entry.username,
      fromBuilding: entry.buildingId,
      toBuilding: to,
      firedAt: now,
      strikesAt: now + Math.max(1, Math.round(tripMs / rocketConfig.SPEED_MULTIPLIER)),
    };
    this.rocketsInAir = [...this.rocketsInAir.filter((r) => r.strikesAt > now), shot];
    this.announceRocket(toPublicRocket(shot));
    this.strikeRocket(shot, now, () => this.items.remove(item.id));
    // After the strike, so the shooter's inventory no longer lists the rocket (the shooter is in another building, so
    // the strike sends them nothing else).
    this.sendSelf(entry.playerId);
    return true;
  }

  // ---------------------------------------------------------------------------------------------
  // Nitro
  // ---------------------------------------------------------------------------------------------

  /**
   * A player uses a Nitro: for `nitroMs` their trips take `NITRO.TRAVEL_FACTOR` of the time, and the trip they are on
   * (if any) speeds up now, keeping the marker where it is on the map. Allowed only while the match runs, not in a
   * duel, with a Nitro and none active. One roster row and the item are written, in one transaction. A trip under way is
   * announced again (to everyone, or to the traveller alone when it is a stealth trip) and the alarm moved earlier.
   */
  private async useNitro(entry: RosterRow, now: number): Promise<void> {
    const trip = this.activateNitro(entry, now);
    if (trip === false) return;
    if (trip) {
      if (this.alarms.hasFutureAlarm()) await this.alarms.schedule(trip.arrivesAt);
      else await this.syncNextAlarm();
    }
  }

  /**
   * Does the work of `useNitro` except the alarm. Returns false when it is not allowed, else the trip that was sped up
   * (null when the player was not travelling), whose new arrival the caller must set the alarm for.
   */
  private activateNitro(entry: RosterRow, now: number): Trip | null | false {
    const match = this.getMatch();
    if (match?.status !== "ACTIVE" || now >= match.endsAt) return false;
    if (entry.place !== null || entry.battleId !== null || entry.nitroUntil > now) return false;
    const item = this.items.ownedBy(entry.playerId).find((i) => i.kind === "nitro");
    if (!item) return false;
    const factor = ITEM_CONFIG.NITRO.TRAVEL_FACTOR;
    let { departedAt, arrivesAt } = entry;
    const underway = entry.travelTo !== null && arrivesAt > now;
    if (underway) {
      // Both the time gone and the time left shrink by the factor around now, so the marker does not jump.
      departedAt = now - Math.round((now - departedAt) * factor);
      arrivesAt = now + Math.round((arrivesAt - now) * factor);
    }
    this.stats.nitros++;
    this.transact(() => {
      this.items.remove(item.id);
      startNitro(this.sql, this.rosterCache, entry.playerId, now + this.config.nitroMs, departedAt, arrivesAt);
    });
    const row = this.rosterRow(entry.playerId) ?? entry;
    const trip = underway ? toTrip(row) : null;
    if (trip && !row.tripHidden) this.announceTrip(trip);
    this.sendSelf(entry.playerId, row);
    return trip;
  }

  /**
   * A rocket hits: everyone inside the target building (not travellers) takes the rocket's damage, which ignores damage
   * reduction. A fighter in a duel loses the hit points from the duel (recorded as a use of kind `rocket` with the damage as a
   * negative heal, so both screens follow it). A player brought to 0 is eliminated, credited to the shooter, and what they
   * carried is drawn and left in the building. When a fighter dies the duel ends at once: the survivor neither wins nor loots.
   * Everything is written in one transaction (with `beforeStrike`, which uses up the rocket) and announced after it.
   */
  private strikeRocket(rocket: RocketShot, now: number, beforeStrike: () => void): void {
    type Hit = { id: string; damageHalf: number; hpHalf: number };
    type Death = { id: string; name: string; elimination: Elimination | undefined };
    type Ended = { battle: BattleRow; deadIds: string[] };
    const hits: Hit[] = [];
    const deaths: Death[] = [];
    const itemUses: { battle: BattleRow; use: DuelItemUse }[] = [];
    const ended = new Map<string, Ended>();
    const victimIds = insideBuildings(this.sql, this.rosterCache, [rocket.toBuilding])
      .sort((a, b) => a.arrivedAt - b.arrivedAt || (a.playerId < b.playerId ? -1 : 1))
      .map((r) => r.playerId);

    this.transact(() => {
      beforeStrike();
      for (const id of victimIds) {
        if (this.getMatch()?.status !== "ACTIVE") break;
        const row = this.rosterRow(id);
        if (!row || row.place !== null || row.travelTo !== null) continue;
        const battle = row.battleId ? battleById(this.sql, row.battleId) : undefined;
        const first = battle?.player1Id === id;
        const before = battle ? (first ? battle.hp1Half : battle.hp2Half) : row.hpHalf;
        const damageHalf = rollRocketDamageHalf(this.rng);
        const hpHalf = Math.max(0, before - damageHalf);
        hits.push({ id, damageHalf, hpHalf });
        if (battle && hpHalf > 0) {
          const use: DuelItemUse = { playerId: id, kind: "rocket", healedHalf: -damageHalf, hpHalf };
          const uses = [...(JSON.parse(battle.usesJson) as DuelItemUse[]), use];
          setUses(
            this.sql,
            battle.id,
            first ? hpHalf : battle.hp1Half,
            first ? battle.hp2Half : hpHalf,
            JSON.stringify(uses),
          );
          itemUses.push({ battle, use });
          continue;
        }
        if (battle) {
          // A fighter died: the duel ends now. Both leave it with the hit points they have (the dead one is eliminated below).
          const mine = battle.player1Id === id ? 0 : 1;
          const hpOf: [number, number] = [battle.hp1Half, battle.hp2Half];
          hpOf[mine] = 0;
          deleteBattle(this.sql, battle.id);
          // The dead fighter's hit points are written by their elimination below, in one write.
          for (const [fighterId, hp] of [
            [battle.player1Id, hpOf[0]],
            [battle.player2Id, hpOf[1]],
          ] as const) {
            if (fighterId === id) this.rosterCache.patch(id, { battleId: null, hpHalf: 0 });
            else leaveDuel(this.sql, this.rosterCache, fighterId, hp);
          }
          ended.set(battle.id, { battle, deadIds: [] });
        } else if (hpHalf > 0) {
          leaveDuel(this.sql, this.rosterCache, id, hpHalf);
        }
        if (hpHalf > 0) continue;
        const duel = [...ended.values()].find((e) => e.battle.player1Id === id || e.battle.player2Id === id);
        duel?.deadIds.push(id);
        // Nobody wins the loot: what the dead player carried is drawn and left in the target building.
        deaths.push({ id, name: row.username, elimination: this.eliminateInTx(id, now, undefined, 0) });
      }
    });

    for (const { battle, use } of itemUses) {
      this.hub.sendToPlayers([battle.player1Id, battle.player2Id], {
        type: "ITEM_USED",
        battleId: battle.id,
        round: battle.round,
        use,
      });
    }
    for (const hit of hits) {
      this.hub.sendToPlayers([hit.id], {
        type: "ROCKET_HIT",
        shooterName: rocket.shooterName,
        damageHalf: hit.damageHalf,
        hpHalf: hit.hpHalf,
      });
    }
    if (ended.size > 0) {
      this.dirtyBuildings.add(rocket.toBuilding); // whoever is still waiting there may fight now
      this.announceDuelBuildings();
    }
    for (const { battle, deadIds } of ended.values()) {
      const participantIds: [string, string] = [battle.player1Id, battle.player2Id];
      const names = deadIds.map((id) => deaths.find((d) => d.id === id)?.name ?? "A fighter");
      this.hub.sendToPlayers(participantIds, {
        type: "BATTLE_ENDED",
        outcome: "rocket",
        loserId: deadIds[0] ?? null,
        fledIds: [],
        participantIds,
        log: `${rocket.shooterName} killed ${names.join(" and ")} with a rocket.`,
      });
    }
    for (const { id } of hits) this.sendSelf(id);
    this.hub.sendToPlayers([rocket.shooterId], { type: "ROCKET_STRUCK", to: rocket.toBuilding });
    for (const death of deaths) {
      this.hub.broadcast({ type: "PLAYER_KILLED", winnerName: rocket.shooterName, loserName: death.name });
      this.announceElimination(death.id, death.elimination);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Duels
  // ---------------------------------------------------------------------------------------------

  /**
   * Starts every duel that is now possible: in each building the players who are not in a duel pair up in order of
   * arrival (see `room/pairing.ts`). A player who is not connected can be fought too.
   */
  private startDueDuels(now: number, arrivingId: string | null = null): void {
    if (!this.checkAllBuildings && this.dirtyBuildings.size === 0) return;
    // No new duel once the time limit has passed: each one would hold the match open past its limit (it only ends
    // when no duel is running), and could knock players out after time is up.
    const match = this.getMatch();
    if (match?.status !== "ACTIVE" || now >= match.endsAt) return;
    // Only buildings where something has happened since the last look can hold a new duel.
    let inside: RosterRow[];
    if (this.checkAllBuildings) {
      this.checkAllBuildings = false;
      this.dirtyBuildings.clear();
      inside = insideAnyBuilding(this.sql, this.rosterCache);
    } else if (this.dirtyBuildings.size > 0) {
      const buildingIds = [...this.dirtyBuildings];
      this.dirtyBuildings.clear();
      inside = insideBuildings(this.sql, this.rosterCache, buildingIds);
    } else {
      return;
    }
    const occupants: Occupant[] = inside.map((r) => ({
      id: r.playerId,
      buildingId: r.buildingId,
      arrivedAt: r.arrivedAt,
      departedAt: r.departedAt,
      inDuel: r.battleId !== null,
    }));
    for (const { buildingId, first, second } of pairWaitingPlayers(occupants)) {
      const a = this.duelist(first.id);
      const b = this.duelist(second.id);
      if (a && b) this.startBattle(a, b, buildingId, now, arrivingId);
    }
  }

  /** A player as a duelist: their username, the stats they chose for this game, the gear they carry and the hit points they have left. */
  private duelist(playerId: string): Duelist | null {
    const entry = this.rosterRow(playerId);
    return entry
      ? {
          id: entry.playerId,
          username: entry.username,
          stats: { ...entry, ...gearOf(this.items.ownedBy(playerId)) },
          hpHalf: entry.hpHalf,
          isBot: entry.isBot,
        }
      : null;
  }

  /**
   * Stores a new duel (round 1 starts now) and marks both participants as in it, then sends each of them
   * `BATTLE_STARTED`. The alarm resolves each round at its deadline.
   */
  private startBattle(p1: Duelist, p2: Duelist, buildingId: number, now: number, arrivingId: string | null) {
    this.stats.duels++;
    const config = this.duelConfig;
    const fighters = createDuelFighters(p1, p2, config);
    const battle = {
      id: crypto.randomUUID(),
      buildingId,
      player1Id: p1.id,
      player2Id: p2.id,
      fightersJson: JSON.stringify(fighters),
      roundsJson: "[]",
      round: 1,
      roundStartedAt: now,
      roundEndsAt: now + config.ROUND_MS,
      hp1Half: p1.hpHalf,
      hp2Half: p2.hpHalf,
      action1: null,
      action2: null,
      status: "ACTIVE" as const,
      usesJson: "[]",
      startedAt: now,
      pausedAt: null,
      // Whoever just arrived and was paired at once: they take the building's loot only if they win.
      arriverId: arrivingId === p1.id || arrivingId === p2.id ? arrivingId : null,
    };

    this.transact(() => {
      insertBattle(this.sql, battle);
      for (const id of [p1.id, p2.id]) setBattle(this.rosterCache, id, battle.id);
    });
    this.announceDuelBuildings();

    for (const id of [p1.id, p2.id]) {
      this.hub.sendToPlayers([id], { type: "BATTLE_STARTED", serverNow: now, battle: toBattleState(battle, id) });
    }
    this.botsPlayRound(battle);
  }

  /**
   * Records a player's choice for the current round of their duel. Choices for another duel or a round that has
   * already ended are ignored; within a round the last choice counts.
   */
  private recordDuelAction(p: RosterRow, msg: Extract<ClientMessage, { type: "DUEL_ACTION" }>): void {
    if (!p.battleId || msg.battleId !== p.battleId) return;
    if (!isDuelAction(msg.action)) return;
    const battle = battleForAction(this.sql, p.battleId);
    if (battle?.status !== "ACTIVE" || battle.pausedAt !== null) return;
    // Flee only opens in round `FLEE_FROM_ROUND` (a chicken works in any round).
    if (msg.action === "FLEE" && battle.round < this.duelConfig.FLEE_FROM_ROUND) return;
    // A choice made just before the timer ran out may arrive a moment after it: it still counts (see `ACTION_GRACE_MS`).
    if (msg.round !== battle.round || !isActionOnTime(Date.now(), battle.roundEndsAt, this.duelConfig)) return;
    // A fighter who used haste or chicken this round has no choice left: haste means Attack, chicken means Flee.
    const uses = JSON.parse(battle.usesJson) as DuelItemUse[];
    if (uses.some((u) => u.playerId === p.playerId && (u.kind === "haste" || u.kind === "chicken"))) return;
    const first = battle.player1Id === p.playerId;
    recordAction(this.sql, battle.id, first, msg.action, first ? battle.action1 : battle.action2);
  }

  /**
   * Pauses or resumes the player's duel (dev only; the caller has checked the socket's permission). A pause stops the
   * round where it is: the alarm ignores the duel and no choice or item is accepted until it is resumed, which gives the
   * round back the time it had left. A round whose time is already up cannot be paused (the alarm is about to resolve it).
   */
  private async setDuelPaused(
    p: RosterRow,
    msg: Extract<ClientMessage, { type: "DUEL_PAUSE" }>,
    now: number,
  ): Promise<void> {
    if (!p.battleId || msg.battleId !== p.battleId || typeof msg.paused !== "boolean") return;
    const battle = battleById(this.sql, p.battleId);
    if (battle?.status !== "ACTIVE") return;
    if (msg.paused === (battle.pausedAt !== null)) return;
    if (msg.paused && now >= battle.roundEndsAt) return;
    this.applyDuelPause(battle, msg.paused, now);
    await this.syncNextAlarm();
  }

  /** Writes a pause or a resume and tells both fighters. A resume moves the round's times later by the time spent paused. */
  private applyDuelPause(battle: BattleRow, paused: boolean, now: number): void {
    const shift = paused || battle.pausedAt === null ? 0 : now - battle.pausedAt;
    const roundStartedAt = battle.roundStartedAt + shift;
    const roundEndsAt = battle.roundEndsAt + shift;
    const pausedAt = paused ? now : null;
    this.transact(() => setPaused(this.sql, battle.id, pausedAt, roundStartedAt, roundEndsAt));
    this.hub.sendToPlayers([battle.player1Id, battle.player2Id], {
      type: "DUEL_PAUSE_CHANGED",
      battleId: battle.id,
      serverNow: now,
      pausedAt,
      roundStartedAt,
      roundEndsAt,
    });
  }

  /**
   * Resumes every paused duel once the match's time limit has passed. A match waits for its running duels before it ends, so
   * a paused one would hold it open for good.
   */
  private resumePausedDuelsIfTimeUp(now: number): void {
    const match = this.getMatch();
    if (match?.status !== "ACTIVE" || now < match.endsAt) return;
    for (const id of pausedBattleIds(this.sql)) {
      const battle = battleById(this.sql, id);
      if (battle?.pausedAt != null) this.applyDuelPause(battle, false, now);
    }
  }

  /**
   * Resolves the current round of a duel whose deadline has passed, inside the battle queue so it happens exactly
   * once. A player who chose nothing attacks (including one who is not connected). If someone is defeated or
   * gets away the duel ends; otherwise the next round starts at once.
   */
  private async advanceDuelLocked(battleId: string) {
    const battle = battleById(this.sql, battleId);
    const now = Date.now();
    const config = this.duelConfig;
    const resolveAt = battle ? roundResolveAt(battle.roundEndsAt, config) : 0;
    if (battle?.status !== "ACTIVE" || resolveAt > now) return;

    const participantIds: [string, string] = [battle.player1Id, battle.player2Id];
    const fighters = JSON.parse(battle.fightersJson) as [StoredFighter, StoredFighter];
    const rounds = JSON.parse(battle.roundsJson) as DuelRound[];
    const uses = JSON.parse(battle.usesJson) as DuelItemUse[];
    const chosen: Record<string, DuelAction> = {};
    if (isDuelAction(battle.action1)) chosen[battle.player1Id] = battle.action1;
    if (isDuelAction(battle.action2)) chosen[battle.player2Id] = battle.action2;

    const resolved = resolveDuelRound(
      fighters,
      [battle.hp1Half, battle.hp2Half],
      battle.round,
      chosen,
      this.rng,
      config,
      roundEffects(uses),
      uses,
      rounds,
    );
    rounds.push(resolved.round);
    this.stats.rounds++;
    const hpHalf = { [fighters[0].id]: resolved.hpHalf[0], [fighters[1].id]: resolved.hpHalf[1] };

    if (!resolved.over) {
      // The next round starts as this one is resolved, or now if the alarm was late, and gets its full length.
      const startedAt = Math.max(resolveAt, now);
      const next = { round: battle.round + 1, startedAt, endsAt: startedAt + config.ROUND_MS };
      nextRound(this.sql, battle.id, {
        roundsJson: JSON.stringify(rounds),
        round: next.round,
        startedAt: next.startedAt,
        endsAt: next.endsAt,
        hp1Half: resolved.hpHalf[0],
        hp2Half: resolved.hpHalf[1],
      });
      this.hub.sendToPlayers(participantIds, {
        type: "ROUND_RESOLVED",
        battleId: battle.id,
        serverNow: now,
        round: resolved.round,
        hpHalf,
        next,
      });
      this.botsPlayRound({
        id: battle.id,
        player1Id: battle.player1Id,
        player2Id: battle.player2Id,
        round: next.round,
        hp1Half: resolved.hpHalf[0],
        hp2Half: resolved.hpHalf[1],
        failedFleeIds: resolved.round.failedFleeIds ?? [],
      });
      return;
    }

    // The duel is over: remove it, write each fighter's remaining hit points, send a fighter who fled to a
    // neighbouring building and, if someone was defeated, eliminate them (which ends the match if one player is
    // left), all in one transaction.
    const outcomeKind: BattleOutcome = resolved.defeatedId ? "defeat" : "fled";
    this.dirtyBuildings.add(battle.buildingId); // whoever is still waiting there may fight now
    const winnerId = resolved.defeatedId ? participantIds.find((id) => id !== resolved.defeatedId)! : null;
    const outcome = this.transact(() => {
      deleteBattle(this.sql, battle.id);
      participantIds.forEach((id, i) => {
        // A defeated fighter's hit points are written by their elimination below, and a fleer's by their trip, in one write.
        if (id === resolved.defeatedId || resolved.fledIds.includes(id))
          this.rosterCache.patch(id, { battleId: null, hpHalf: resolved.hpHalf[i] });
        else leaveDuel(this.sql, this.rosterCache, id, resolved.hpHalf[i]);
      });
      const defeatedAt = participantIds.indexOf(resolved.defeatedId ?? "");
      const elimination = resolved.defeatedId
        ? this.eliminateInTx(
            resolved.defeatedId,
            now,
            (loserId) => this.shareOutItemsInTx(loserId, battle.buildingId, winnerId, battle.arriverId),
            resolved.hpHalf[defeatedAt],
          )
        : undefined;
      const destinations = fleeDestinations(this.map(), battle.buildingId, resolved.fledIds.length, this.rng);
      const trips: Trip[] = [];
      resolved.fledIds.forEach((id, i) => {
        const entry = this.rosterRow(id);
        if (entry?.place === null) {
          const ms = tripDurationMs(
            distanceBetween(this.map(), battle.buildingId, destinations[i]),
            this.config.travelStepMs,
            { nitro: entry.nitroUntil > now },
          );
          trips.push(this.startTripInTx(entry, destinations[i], ms, now, entry.hpHalf));
        } else if (entry) {
          leaveDuel(this.sql, this.rosterCache, id, entry.hpHalf);
        }
      });
      return { elimination, gains: elimination?.gains ?? [], trips };
    });
    this.announceDuelBuildings();

    const log = duelEndLog(fighters, {
      winnerId,
      defeatedId: resolved.defeatedId,
      fledIds: resolved.fledIds,
      rounds: rounds.length,
    });

    this.hub.sendToPlayers(participantIds, {
      type: "ROUND_RESOLVED",
      battleId: battle.id,
      serverNow: now,
      round: resolved.round,
      hpHalf,
      next: null,
    });
    const ended = {
      type: "BATTLE_ENDED" as const,
      outcome: outcomeKind,
      loserId: resolved.defeatedId,
      fledIds: resolved.fledIds,
      participantIds,
      log,
    };
    // The winner of a defeat is told what they took with the result: their duel screen stays open on it.
    for (const id of participantIds) {
      this.hub.sendToPlayers([id], id === winnerId ? { ...ended, loot: outcome.gains } : ended);
    }
    for (const trip of outcome.trips) this.announceTrip(trip);
    for (const id of participantIds) this.sendSelf(id);
    if (resolved.defeatedId && winnerId) {
      this.hub.broadcast({
        type: "PLAYER_KILLED",
        winnerName: fighterName(fighters, winnerId),
        loserName: fighterName(fighters, resolved.defeatedId),
      });
      this.announceElimination(resolved.defeatedId, outcome.elimination);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Bots
  // ---------------------------------------------------------------------------------------------

  /**
   * The bots in a duel choose for the round that has just started: Attack or Flee, and possibly an item, as a player
   * would by sending the same messages (they go through the same checks, `recordDuelAction` aside).
   */
  private botsPlayRound(b: {
    id: string;
    player1Id: string;
    player2Id: string;
    round: number;
    hp1Half: number;
    hp2Half: number;
    /** Who tried to flee in the round just resolved and failed. */
    failedFleeIds?: readonly string[];
  }): void {
    if (!this.mayHaveBots) return;
    for (const [id, mine, theirs] of [
      [b.player1Id, b.hp1Half, b.hp2Half],
      [b.player2Id, b.hp2Half, b.hp1Half],
    ] as const) {
      const entry = this.rosterRow(id);
      if (!entry?.isBot) continue;
      const max = maxHpHalfFor(entry);
      const situation = {
        mineHalf: mine,
        maxHalf: max,
        hunting: this.botHunts(entry, Date.now()),
        failedFleeLastRound: b.failedFleeIds?.includes(id) ?? false,
      };
      const action = chooseAction(b.round, situation);
      // The round has just begun, so nothing is stored yet.
      recordAction(this.sql, b.id, b.player1Id === id, action, null);
      const kind = chooseItem(
        inventoryOf(this.items.ownedBy(id)),
        action,
        { mine, theirs, max },
        wantsToFlee(situation),
      );
      if (kind) this.useItem(entry, { type: "USE_ITEM", battleId: b.id, round: b.round, kind });
    }
  }

  /** Whether a trip's player is still in the match (what the bots' memory asks about the trips it holds). */
  private readonly botIsIn = (trip: { playerId: string }): boolean => this.rosterRow(trip.playerId)?.place === null;

  /**
   * The bots hear trips when the players do (see `announceTrip`). A hunter idle in a building that somebody is now heading
   * for starts waiting for them from this moment, as a test bot does when its client receives the trip.
   */
  private botsHear(trips: readonly Trip[]): void {
    for (const trip of trips) this.botMemory.observe(trip);
    if (!this.mayHaveBots || this.botStays.size === 0) return;
    const now = Date.now();
    const pace = botPace(this.config.travelStepMs);
    for (const [id, stay] of this.botStays) {
      const bot = this.rosterRow(id);
      if (!bot || bot.place !== null || bot.battleId !== null || bot.travelTo !== null) continue;
      if (!this.botHunts(bot, now)) continue;
      stay.look(now, this.rng, pace, this.botMemory.incomingTo(id, this.botIsIn, bot.buildingId, now));
    }
  }

  /**
   * Moves the bots that are waiting in a building: a bot that has waited long enough sets off for another building, and
   * one that has just arrived (or has no wait yet, after a restart) starts waiting. The waiting and the setting off are
   * the same code the load test's bots use (`BuildingStay`, `planDeparture`). The alarm calls it after every arrival and
   * duel, and it is also called when the room starts.
   */
  private runBots(now: number): void {
    if (!this.mayHaveBots) return;
    const match = this.getMatch();
    if (match?.status !== "ACTIVE") return;
    const alive = aliveRows(this.sql, this.rosterCache);
    const bots = alive.filter((r) => r.isBot);
    if (bots.length === 0) {
      this.mayHaveBots = false;
      this.botStays.clear();
      return;
    }
    if (now >= match.endsAt) return; // time is up: nobody sets off now
    const pace = botPace(this.config.travelStepMs);
    // A rocket a bot fires can kill other bots (or end the match) while this loop runs, so each bot is read again.
    for (const listed of bots) {
      if (this.getMatch()?.status !== "ACTIVE") return;
      let bot = this.rosterRow(listed.playerId);
      if (!bot || bot.place !== null) {
        this.botStays.delete(listed.playerId);
        continue;
      }
      if (bot.battleId !== null || bot.travelTo !== null) {
        this.botStays.delete(bot.playerId);
        continue;
      }
      const hunting = this.botHunts(bot, now);
      let stay = this.botStays.get(bot.playerId);
      if (!stay) {
        stay = new BuildingStay();
        this.botStays.set(bot.playerId, stay);
      }
      stay.look(
        now,
        this.rng,
        pace,
        hunting ? this.botMemory.incomingTo(bot.playerId, this.botIsIn, bot.buildingId, now) : null,
      );
      if (!stay.isDue(now)) continue;
      this.botStays.delete(bot.playerId);
      const carries = this.items.ownedBy(bot.playerId);
      const plan = planDeparture(
        this.map(),
        this.botMemory,
        bot.playerId,
        bot.buildingId,
        this.botIsIn,
        hunting,
        now,
        this.rng,
        {
          hasRocket: carries.some((i) => i.kind === "rocket"),
          hasNitro: carries.some((i) => i.kind === "nitro"),
        },
      );
      // A hunter fires its rocket, then uses a nitro (it has none active, and the room refuses a second), then sets off.
      // The row is read again so the trip it then starts is a Nitro trip.
      if (plan.rocketAt !== null) this.fireRocket(bot, plan.rocketAt, now);
      if (plan.useNitro) {
        this.activateNitro(bot, now);
        bot = this.rosterRow(bot.playerId) ?? bot;
      }
      this.beginTrip(bot, plan.to, now);
    }
  }

  /**
   * Whether a bot hunts now (see `isHunting`). The half of the bots that start hunting early is drawn the first time
   * a bot is asked, so it is the same for the destination and the duel choices.
   */
  private botHunts(bot: RosterRow, now: number): boolean {
    const match = this.getMatch();
    if (!match) return false;
    let inHalf = this.botHunterHalf.get(bot.playerId);
    if (inHalf === undefined) {
      inHalf = this.rng.nextInt(2) === 0;
      this.botHunterHalf.set(bot.playerId, inHalf);
    }
    const alive = aliveRows(this.sql, this.rosterCache).length;
    return isHunting(now - match.startedAt, inHalf, botPace(this.config.travelStepMs), alive);
  }

  /** When the next bot sets off, or undefined while none is waiting. */
  private nextBotMoveAt(): number | undefined {
    let next: number | undefined;
    for (const stay of this.botStays.values()) {
      const at = stay.dueAt;
      if (at !== null && (next === undefined || at < next)) next = at;
    }
    return next;
  }

  // ---------------------------------------------------------------------------------------------
  // Elimination and the end of the match
  // ---------------------------------------------------------------------------------------------

  /**
   * Eliminates `loserId` (call inside `transactionSync`): they place as many players as were alive, and if only one
   * player is left the match finishes with that player as the winner. Returns the place and the results when the
   * match finished, or undefined if the player was already out. `hpHalf` is the hit points they end with (a fighter
   * leaving a duel passes them here, and is not sent through `leaveDuel`, so that the row is written once); a player who
   * is not in a duel keeps the ones they have.
   */
  private eliminateInTx(
    loserId: string,
    now: number,
    shareOut?: (loserId: string) => LootGain[],
    hpHalf?: number,
  ): Elimination | undefined {
    const entry = this.rosterRow(loserId);
    if (!entry || entry.place !== null) return undefined;
    const { alive } = this.rosterCounts();
    const lastStanding = alive - 1 <= 1;
    // What the loser carried goes to the winner and the building, unless this ends the match (nobody will use it).
    // A player who forfeits has no winner: everything is left in the building they were in or left.
    const gains = lastStanding
      ? undefined
      : (shareOut?.(loserId) ?? this.shareOutItemsInTx(loserId, entry.buildingId, null, null));
    eliminate(this.sql, this.rosterCache, loserId, alive, now, hpHalf ?? entry.hpHalf, entry.buildingId);
    this.cachedAlive = null;
    const results = lastStanding ? this.finishMatchInTx("last_standing", now) : null;
    return { place: alive, results, gains };
  }

  /**
   * Ends the match (call inside `transactionSync`): survivors take first place (all of them, if time ran out) and
   * the results are stored. Returns the results.
   */
  private finishMatchInTx(endedBy: MatchResults["endedBy"], now: number): MatchResults {
    const match = this.getMatch()!;
    this.db.update(roster).set({ place: 1, eliminatedAt: now, travelTo: null }).where(isNull(roster.place)).run();
    this.rosterCache.clear();
    this.cachedAlive = null;
    const rows = this.db.select().from(roster).all();
    const placements = rows
      .map((r) => ({ playerId: r.playerId, username: r.username, place: r.place ?? 1 }))
      .sort((a, b) => a.place - b.place || a.username.localeCompare(b.username));
    const winners = placements.filter((p) => p.place === 1);
    const results: MatchResults = {
      matchId: match.id,
      winnerId: winners.length === 1 ? winners[0].playerId : null,
      endedBy,
      placements,
    };
    this.db
      .update(matchState)
      .set({ status: "FINISHED", resultsJson: JSON.stringify(results) })
      .where(eq(matchState.id, match.id))
      .run();
    this.cachedMatch = null;
    return results;
  }

  /**
   * Tells everyone what an elimination did (after the transaction committed): the loser is told their place and
   * disconnected, everyone sees the new count, and if the match is over everyone gets the results.
   */
  private announceElimination(loserId: string, elimination: Elimination | undefined): void {
    if (!elimination) return;
    // The final duel's loser hears the whole result (like everyone else) rather than just their own place.
    if (elimination.results) {
      this.announceMatchOver(elimination.results);
      return;
    }
    const { total, alive } = this.rosterCounts();
    this.hub.sendToPlayers([loserId], { type: "ELIMINATED", place: elimination.place, playersTotal: total });
    this.hub.closePlayer(loserId, CLOSE_ELIMINATED, "Eliminated");
    this.hub.broadcast({ type: "MATCH_UPDATE", playersAlive: alive });
  }

  private announceMatchOver(results: MatchResults): void {
    this.hub.broadcast({ type: "GAME_OVER", results });
    this.hub.closeAll(CLOSE_MATCH_OVER, "Match over");
    this.finalizeRetryAt = Date.now();
  }

  /** Ends the match when its time limit has passed and no duel is still being played. */
  private finishIfTimeUp(now: number): void {
    const match = this.getMatch();
    if (match?.status !== "ACTIVE" || now < match.endsAt) return;
    if (this.db.select().from(battles).get()) return;
    const results = this.transact(() => this.finishMatchInTx("time_limit", now));
    this.announceMatchOver(results);
  }

  /**
   * Once the match is over: records the result in D1 (what a player sees if they
   * come back later) and then wipes this room's storage. Anything that fails is retried, so a D1 outage delays
   * the wipe but never loses the result.
   */
  private async finalizeMatch(now: number): Promise<void> {
    const match = this.getMatch();
    if (match?.status !== "FINISHED") return;
    if (this.finalizeRetryAt !== null && now < this.finalizeRetryAt) return;
    this.finalizeRetryAt = null;
    try {
      const finishSql = "UPDATE matches SET status = 'FINISHED', finished_at = ?, results_json = ? WHERE id = ?";
      logD1(this.env, finishSql);
      await d1Run(this.env.DB, { sql: finishSql, params: [now, match.resultsJson, match.id] });
    } catch (err) {
      console.error(`Match ${match.id} is over but could not be finalized yet; retrying:`, err);
      this.finalizeRetryAt = Date.now() + this.config.finalizeRetryMs;
      return;
    }
    if (statsEnabled(this.env)) {
      const summary = this.stats.summary(match.id, this.rosterCounts().total, this.hub.sent, Date.now(), {
        sets: this.alarms.setCount,
        deletes: this.alarms.deleteCount,
      });
      console.log(`[match-stats] ${JSON.stringify(summary)}`);
    }
    this.wiped = true;
    if (this.tripTimer) clearTimeout(this.tripTimer);
    this.tripTimer = null;
    this.tripBatch = [];
    this.rocketBatch = [];
    this.rocketsInAir = [];
    this.duelBuildingsDirty = false;
    this.rosterCache.clear();
    this.items.clear();
    this.cachedMatch = null;
    this.hub.closeAll(CLOSE_MATCH_OVER, "Match over");
    await storageDeleteAlarm(this.ctx.storage);
    await storageDeleteAll(this.ctx.storage);
  }

  // ---------------------------------------------------------------------------------------------
  // Alarm
  // ---------------------------------------------------------------------------------------------

  /**
   * Arms (or clears) the alarm for the earliest of: the end of an active duel's current round, the next trip's
   * arrival, the match's time limit (once no duel is running), a finished match's final D1 write,
   * the next bot move, the next forfeit, or the next check for silent sockets while anyone is connected.
   */
  private async syncNextAlarm() {
    const nextRound = nextRoundEnd(this.sql);
    const nextTrip = nextArrival(this.sql, this.rosterCache);

    const match = this.getMatch();
    const finished = match?.status === "FINISHED";
    const rows = finished ? [] : this.absentPlayers();
    const inDuel = this.duelistIds(rows);
    await this.alarms.schedule(
      earliestTime([
        // A duel's round is resolved once its grace for late choices has passed.
        nextRound === null ? undefined : roundResolveAt(nextRound, this.duelConfig),
        // The next traveller to arrive.
        finished ? undefined : (nextTrip ?? undefined),
        // A running match ends at its time limit, but not while a duel is still being played.
        match && !finished && nextRound === null ? match.endsAt : undefined,
        // A finished match waits only for its result to reach D1 before it wipes itself.
        finished ? (this.finalizeRetryAt ?? Date.now()) : undefined,
        // The next time a bot sets off.
        finished ? undefined : this.nextBotMoveAt(),
        // The next player due to forfeit for being away too long.
        finished ? undefined : nextForfeitDeadline(rows, (id) => inDuel.has(id), this.forfeitTimes()),
        // While anyone is connected, look for sockets that have gone silent.
        finished || this.hub.openCount() === 0 ? undefined : Date.now() + this.config.livenessCheckMs,
      ]),
    );
  }

  /**
   * Durable Object alarm handler: drops sockets that stopped pinging, resumes paused duels once time is up, resolves the rounds of duels whose deadline has passed, forfeits players who stayed away too long, completes the trips that have arrived, ends the match at
   * its time limit, starts any duel that became possible, moves the bots, writes a finished match's result, and
   * schedules the next alarm.
   */
  async alarm() {
    this.alarms.reset();
    const now = Date.now();
    // Silent sockets only need looking for every `livenessCheckMs`, not at each of the many alarms a match has.
    if (now - this.lastLivenessCheck >= this.config.livenessCheckMs) {
      this.lastLivenessCheck = now;
      this.dropSilentSockets(now);
    }
    this.resumePausedDuelsIfTimeUp(now);
    const dueBattles = dueBattleIds(this.sql, now - this.duelConfig.ACTION_GRACE_MS);

    const settled = await Promise.allSettled(
      dueBattles.map((id) => this.battleQueue.run(id, () => this.advanceDuelLocked(id))),
    );
    // One duel that fails must not stop the rest of the alarm, but it is not to go unseen: it is tried again at the next alarm.
    settled.forEach((result, i) => {
      if (result.status === "rejected")
        console.error(`Duel ${dueBattles[i]} could not be advanced; retrying:`, result.reason);
    });

    this.forfeitAbsentPlayers(Date.now());
    if (this.getMatch()?.status === "ACTIVE") this.completeArrivals(Date.now());
    this.finishIfTimeUp(Date.now());
    if (this.getMatch()?.status === "FINISHED") {
      await this.finalizeMatch(Date.now());
      if (this.wiped) return;
    } else {
      this.startDueDuels(Date.now());
      this.runBots(Date.now());
    }
    await this.syncNextAlarm();
  }
}
