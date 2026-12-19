/**
 * Shared WebSocket client-to-server and server-to-client message protocol for BHVR Edge RPG.
 * Players are inside buildings and nobody can see where. The public information is: a trip in progress (who is
 * travelling, from where to where, and when they leave and arrive), a rocket in flight (who fired it, and from where to
 * where), and which buildings have a duel running. A player is told only about their own building, their own hit
 * points and their own duel; combat numbers go only to the two players in a duel.
 *
 * A duel is played in rounds of `roundMs` (2.75 seconds by default). During a round each fighter picks `ATTACK` or `FLEE`
 * (`DUEL_ACTION`; Flee opens in round 3); a fighter who has not picked when the round ends attacks. The server accepts
 * choices for a further 0.25 seconds by default (the grace period for choices that arrive just late), then resolves the
 * round and sends `ROUND_RESOLVED`; the duel ends when someone is defeated or flees, or when a rocket kills a fighter.
 *
 * Gear is private: nothing here tells one player another's weapon or armor bonus, and the dice and totals of an attack
 * stay on the server (a total would give the bonus away), so a player sees only the damage of each attack. Items a
 * player holds are sent only to that player; when one is used in a duel both fighters are told.
 */
import type { Trip } from "./building-map";
import type { ConsumableKind, Inventory } from "./item-config";

export type { Trip };

/**
 * Lifecycle states of a persisted battle. A battle row exists only while it is `ACTIVE`; it is deleted
 * when it ends. Add a state here (and handle it) before writing any other value.
 */
export const BATTLE_STATUSES = ["ACTIVE"] as const;
export type BattleStatus = (typeof BATTLE_STATUSES)[number];

/**
 * One duelist, as shown on the duel screen. HP, damage and damage reduction are in half-points (HP × 2). The
 * duelist's gear is not here: the server keeps it (see `StoredFighter` in `apps/server/src/room/duels.ts`).
 */
export type DuelFighter = {
  id: string;
  username: string;
  attack: number;
  defense: number;
  stamina: number;
  maxHpHalf: number;
  /** Hit points the fighter brought into this duel: hit points carry over from one duel to the next. */
  startHpHalf: number;
  drHalf: number;
};

/** One attack: the damage dealt and what the defender has left (half-points). The dice and totals are not sent. */
export type DuelAttack = {
  attackerId: string;
  defenderId: string;
  damageHalf: number;
  defenderHpHalf: number;
};

/**
 * A consumable used during a round. A heal restores `healedHalf` half-points at once (never past the maximum) and
 * leaves the user with `hpHalf`; a rocket that hits a fighter in a duel is recorded as a use of kind `rocket` by the victim, with a
 * negative `healedHalf` (the damage) and the hit points left; haste (attack first and twice, Attack locked in) and chicken (flee untouched, Flee locked in) change how the round resolves and have no numbers.
 */
export type DuelItemUse = {
  playerId: string;
  kind: ConsumableKind;
  healedHalf: number;
  hpHalf: number;
};

/** What a fighter does in a round. Fleeing means leaving the duel at the end of the round, without attacking. */
export const DUEL_ACTIONS = ["ATTACK", "FLEE"] as const;
export type DuelAction = (typeof DUEL_ACTIONS)[number];

/** Whether a value (a stored or received choice) is a duel action. */
export const isDuelAction = (value: unknown): value is DuelAction =>
  (DUEL_ACTIONS as readonly unknown[]).includes(value);

/**
 * One resolved round: who attacked first, what each fighter chose, the attacks that happened (none to four: a
 * fleeing fighter does not attack, a fighter defeated by an attack does not strike back, and a fighter who used haste
 * attacks twice in a row) and who fled (a fighter who flees and is not defeated this round leaves the duel).
 */
export type DuelRound = {
  round: number;
  firstAttackerId: string;
  /** What each fighter did: a fighter who used chicken is shown as fleeing. */
  actions: Record<string, DuelAction>;
  /** The consumables used during this round, in order. They happened before the attacks. */
  uses: DuelItemUse[];
  attacks: DuelAttack[];
  /** Fighters who fled and got away: the duel ends. */
  fledIds: string[];
  /** Fighters who tried to flee and failed (they did not attack and stay in the duel). Absent means none. */
  failedFleeIds?: string[];
};

/**
 * An active duel, synchronized to the two participants. `rounds` are the rounds resolved so far; the current
 * round `round` (1-based) ends at `roundEndsAt`, when the server resolves it with whatever each fighter chose
 * (an unchosen action is `ATTACK`). `myAction` is what the receiving player has chosen so far this round.
 */
export type BattleState = {
  id: string;
  /** The building the duel is in (known only to the two fighters). */
  buildingId: number;
  player1Id: string;
  player2Id: string;
  fighters: [DuelFighter, DuelFighter];
  rounds: DuelRound[];
  round: number;
  roundStartedAt: number;
  roundEndsAt: number;
  roundMs: number;
  status: BattleStatus;
  myAction: DuelAction | null;
  /**
   * The consumables used so far in the current round. `fighters` keep the hit points they brought into the duel, so
   * each use carries its user's hit points after it; `hpNow` in `duel-playback.ts` puts the two together.
   */
  uses: DuelItemUse[];
  /**
   * Dev only (see `DUEL_PAUSE_ENABLED`): when a player paused the duel, on the server's clock; absent or null while it runs.
   * While it is set the round does not run down, and no choice or item is accepted. `roundStartedAt` and `roundEndsAt`
   * are the round as it was when paused: resuming moves both later by the time spent paused.
   */
  pausedAt?: number | null;
};

/** How a duel ended: someone was defeated, someone fled, or a rocket killed a fighter (the survivor neither wins nor loots). */
export type BattleOutcome = "defeat" | "fled" | "rocket";

/**
 * A rocket in flight (public, like a trip): who fired it, from which building to which, and when it was fired and
 * when its flight ends (`strikesAt`, epoch ms). The rocket hit when it was fired; the flight is only for show. The
 * shooter's name is told, never their building's occupants.
 */
export type Rocket = {
  id: string;
  shooterName: string;
  from: number;
  to: number;
  firedAt: number;
  strikesAt: number;
};

/** One player's final standing: 1 is the winner, and a player eliminated while N were alive places Nth. */
export type MatchPlacement = { playerId: string; username: string; place: number };

/** How a match ended and who placed where. `winnerId` is null when time ran out with several survivors. */
export type MatchResults = {
  matchId: string;
  winnerId: string | null;
  endedBy: "last_standing" | "time_limit";
  /** Best place first. Survivors of a timed-out match all share place 1. */
  placements: MatchPlacement[];
};

/** Live match numbers for the HUD, sent with `SYNC_STATE` and kept up to date by `MATCH_UPDATE`. */
export type MatchInfo = { playersAlive: number; playersTotal: number; endsAt: number; buildingCount: number };

/**
 * What a player knows about themselves: their name, the building they are in (null while travelling), their trip if they are
 * on one, and their hit points (half-points), which carry over between duels and never regenerate.
 */
export type SelfState = {
  username: string;
  buildingId: number | null;
  trip: Trip | null;
  hpHalf: number;
  maxHpHalf: number;
  /** The player's own weapon and armor bonuses (nobody else is told them). */
  weaponBonus: number;
  armorBonus: number;
  /** The consumables the player carries. */
  inventory: Inventory;
  /** Until when the player's Nitro is active (epoch ms on the server's clock), or null when it is not. */
  nitroUntil: number | null;
};

/** Where the regional lobby stands for a player waiting in it. `startsAt` is null until enough have queued. */
export type LobbyStatus = {
  queued: number;
  minPlayers: number;
  maxPlayers: number;
  startsAt: number | null;
  serverNow: number;
  /** Present (true) only in an admin's own answer: they may fill the queue with bots (`/api/lobby/bots`). */
  canAddBots?: true;
};

/** The socket was closed because a newer tab of the same player took over: the client offers a manual reconnect. */
export const CLOSE_SUPERSEDED = 4001;
/** WebSocket close codes with a meaning to the client (it does not reconnect after either of these two). */
export const CLOSE_ELIMINATED = 4002;
export const CLOSE_MATCH_OVER = 4003;

/**
 * Messages sent by connected clients over the room WebSocket.
 */
export type ClientMessage =
  // Start a trip to another building. Allowed only from a building, not during a duel or another trip. With `stealth`
  // the trip takes `MOVEMENT.STEALTH_FACTOR` times as long and is shown to nobody but the traveller.
  | { type: "TRAVEL"; to: number; stealth?: boolean }
  // The player's choice for the current round of their duel; the last choice before the round ends counts. Flee is
  // refused before round 3, and a choice cannot be changed after haste (Attack) or chicken (Flee) was used this round.
  | { type: "DUEL_ACTION"; battleId: string; round: number; action: DuelAction }
  // Use one consumable in the current round of the player's duel. One per round. A heal does not touch the Attack or
  // Flee choice; haste locks Attack and chicken locks Flee. A rocket cannot be used here (see `FIRE_ROCKET`).
  | { type: "USE_ITEM"; battleId: string; round: number; kind: ConsumableKind }
  // Dev only, and only from a real player (never a bot): pause the player's duel, or resume it. See `DUEL_PAUSE_ENABLED`.
  | { type: "DUEL_PAUSE"; battleId: string; paused: boolean }
  // Fire a rocket from the player's building at another building within range. Allowed only from a building, not in a duel or on a trip.
  | { type: "FIRE_ROCKET"; to: number }
  // Use a Nitro: trips take less time for a while (see `ITEM_CONFIG.NITRO`), the trip under way included. Not in a duel.
  | { type: "USE_NITRO" };

/**
 * Messages broadcast or unicast by `GameRoom` to connected clients.
 */
export type ServerMessage =
  | {
      type: "SYNC_STATE";
      serverNow: number;
      selfId: string;
      self: SelfState;
      /** Everyone who is travelling right now (public). Players inside buildings are not listed. */
      trips: Trip[];
      battle: BattleState | null;
      match: MatchInfo;
      /** The id of the build the server runs; a client built from another one asks its player to reload. Absent when unknown (local runs). */
      buildId?: string;
      /** Whether this player may pause their duels (the room runs with `DUEL_PAUSE_ENABLED` and the player is a real one). Absent means no. */
      canPauseDuels?: boolean;
      /** The buildings where a duel is running (public: they show red on the map). Absent means none. */
      duelBuildings?: number[];
      /** The rockets in flight (public). Absent means none. */
      rockets?: Rocket[];
    }
  | { type: "MATCH_UPDATE"; playersAlive: number }
  // This player lost a duel (or was killed by a rocket) and is out; the room then closes their socket
  // (`CLOSE_ELIMINATED`). There is no spectating.
  | { type: "ELIMINATED"; place: number; playersTotal: number }
  // The match is over; sent to everyone still connected, then the room closes their sockets (`CLOSE_MATCH_OVER`).
  | { type: "GAME_OVER"; results: MatchResults }
  // Trips that started since the last announcement (anyone's: the traveller is told too). The room announces trips at
  // once by default; with `tripAnnounceMs` above 0 it batches them, at most once per that many ms, so that a busy room
  // sends one message to each player instead of one per trip. A trip may then be announced up to that long after it started.
  | { type: "TRIPS_STARTED"; trips: Trip[] }
  // The buildings where a duel is running changed: this is the whole list now. Sent to everyone, batched with the trips.
  | { type: "DUEL_BUILDINGS"; buildingIds: number[] }
  // Rockets fired since the last announcement (anyone's, the shooter is told too), batched with the trips.
  | { type: "ROCKETS_LAUNCHED"; rockets: Rocket[] }
  // A rocket hit the receiving player: who fired it, the damage and the hit points left (half-points). Private to the victim.
  | { type: "ROCKET_HIT"; shooterName: string; damageHalf: number; hpHalf: number }
  // The receiving player's rocket struck building `to` (nothing more is told: not who was inside, nor what it did).
  | { type: "ROCKET_STRUCK"; to: number }
  // The receiving player left a building where a duel they walked into is still running, so their trip takes `ms` longer.
  | { type: "TRAVEL_DELAYED"; ms: number }
  // The receiving player's own state changed (arrived in a building, hit points after a duel).
  | { type: "SELF_UPDATE"; self: SelfState }
  // A duel or a rocket ended in a death (`winnerName` is the winner of the duel, or the shooter of the rocket). Sent to
  // everyone, by name only: nothing about where it happened.
  | { type: "PLAYER_KILLED"; winnerName: string; loserName: string }
  | { type: "BATTLE_STARTED"; serverNow: number; battle: BattleState }
  // A fighter used a consumable, or a rocket hit one (kind `rocket`, a negative `healedHalf`); sent at once to both
  // fighters (the hit points have already changed).
  | { type: "ITEM_USED"; battleId: string; round: number; use: DuelItemUse }
  // A duel was paused (`pausedAt` is when) or resumed (`pausedAt` is null, and the round's times have moved later by the time
  // spent paused). Sent to both fighters. Dev only.
  | {
      type: "DUEL_PAUSE_CHANGED";
      battleId: string;
      serverNow: number;
      pausedAt: number | null;
      roundStartedAt: number;
      roundEndsAt: number;
    }
  // The receiving player picked up items on arriving in a building. Private to them. (What a duel's winner takes is in
  // `BATTLE_ENDED.loot`, so the duel screen can show it with the result.)
  | { type: "ITEMS_GAINED"; source: "building"; items: GainedItem[] }
  // A round was resolved. `next` is the following round's deadline, or null when this round ended the duel.
  | {
      type: "ROUND_RESOLVED";
      battleId: string;
      serverNow: number;
      round: DuelRound;
      /** Hit points left per fighter, in half-points. */
      hpHalf: Record<string, number>;
      next: { round: number; startedAt: number; endsAt: number } | null;
    }
  | {
      type: "BATTLE_ENDED";
      outcome: BattleOutcome;
      /**
       * The fighter who was defeated or killed by a rocket, or null if the duel ended because someone fled. When a
       * rocket killed both fighters it is the first of them.
       */
      loserId: string | null;
      /** Fighters who fled (and were not defeated this round). */
      fledIds: string[];
      participantIds: [string, string];
      log: string;
      /**
       * Only in the winner's copy of a duel that ended in a defeat: what they took, as one entry for what was lying in the
       * building (when their arrival started the duel) and one for what they took from the loser. Empty when nothing was
       * taken. The client keeps the duel screen open on it until the player chooses to leave.
       */
      loot?: LootGain[];
    };

/** An item a player has just picked up, as told to that player. Weapons and armor give `bonus`. */
export type GainedItem = { kind: "weapon" | "armor"; bonus: number } | { kind: ConsumableKind; bonus: 0 };

/**
 * Items a duel's winner took, by where they came from: what was lying in the building (when their arrival started the
 * duel) or what they took from the defeated player.
 */
export type LootGain = { source: "building" | "defeated"; items: GainedItem[] };
