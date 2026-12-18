/**
 * Shared setup for the duel suites (`battle-*.integration.test.ts`): one test server per file, a roster of users
 * for every test, and helpers to put two players in a match and have one travel to the other's building. Registers the Bun
 * lifecycle hooks, so call `useBattleServer()` once at the top of a test file.
 */
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { type CoreStats, DUEL_CONFIG } from "shared/duel-config";
import type { BattleState, DuelRound } from "shared/protocol";
import { GameClient, sleep, waitUntil } from "./client";
import { startServer, type TestServer } from "./server";

/** A round long enough for a scripted client to act within it. */
export const ROUND = 800;
/** The grace period for late choices: production's, which the late-choice tests rely on. */
export const GRACE = 250;

/** Resolves when the player's duel has reached `round` (Flee opens in round `DUEL_CONFIG.FLEE_FROM_ROUND`, which takes a few rounds). */
export async function untilRound(c: GameClient, round: number, timeoutMs = 20_000): Promise<BattleState> {
  await waitUntil(() => (c.battle?.round ?? 0) >= round, timeoutMs, `${c.userId}'s duel to reach round ${round}`);
  return c.battle!;
}

/**
 * Has the player choose Flee in every round from `FLEE_FROM_ROUND` until their duel is over. The first attempt works
 * `FLEE_FIRST_CHANCE_PCT` of the time and one after a failure always does, so this takes one or two rounds, and always ends with them gone.
 */
export async function fleeUntilGone(c: GameClient, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let chosenFor = "";
  while (c.battle && Date.now() < deadline) {
    const b = c.battle;
    const key = `${b.id}:${b.round}`;
    if (b.round >= DUEL_CONFIG.FLEE_FROM_ROUND && key !== chosenFor) {
      chosenFor = key;
      c.chooseAction("FLEE");
    }
    await sleep(25);
  }
  if (c.battle) throw new Error(`${c.userId} did not get away in time`);
}

/** Every user any duel test needs; each test uses its own, because a player stays in their match until it is over. */
const IDS = [
  ...["1", "2", "3", "4", "5", "6", "7", "8", "9"].flatMap((n) => [`alice${n}`, `bob${n}`, `cara${n}`]),
  "rema",
  "remb",
  "remc",
  "fleea",
  "fleeb",
  "gracea",
  "graceb",
];

/** The stats each player chooses, by user id (players left out choose the default). */
type Stats = Record<string, CoreStats>;

export function useBattleServer() {
  let server: TestServer;
  let clients: GameClient[] = [];
  const track = <T extends GameClient>(c: T): T => (clients.push(c), c);

  beforeAll(async () => {
    server = await startServer(
      IDS.map((id) => ({ id, username: id[0].toUpperCase() + id.slice(1) })),
      {
        vars: { DUEL_ROUND_MS: String(ROUND), DUEL_ACTION_GRACE_MS: String(GRACE) },
      },
    );
  }, 120_000);

  afterEach(async () => {
    await Promise.all(clients.map((c) => c.close()));
    clients = [];
    await sleep(200);
  });

  afterAll(async () => {
    await server?.stop();
  });

  /** Queues the players together (they become one match), returning their clients in order. */
  async function joinTogether(userIds: string[], stats: Stats = {}) {
    const joined = await GameClient.joinMatch(server, userIds, stats);
    joined.forEach(track);
    return joined;
  }

  /** Joins two players and has the second travel to the first's building, where a duel starts at once. */
  async function meet(first: string, second: string, stats: Stats = {}) {
    const [a, b] = await joinTogether([first, second], stats);
    await b.travelTo(a.building!);
    return { a, b };
  }

  return {
    get server() {
      return server;
    },
    joinTogether,
    meet,
  };
}

/**
 * Checks that a duel's rounds add up: the hit points after each heal and attack, and that nothing follows the end.
 * The dice, totals and gear never reach a client (they would give the other player's gear away), so the attack formula is
 * checked where the numbers are, in the rules' unit tests; here only what a player is shown has to be consistent.
 */
export function expectConsistentRounds(battle: Pick<BattleState, "fighters">, rounds: DuelRound[]) {
  const hp = new Map(battle.fighters.map((f) => [f.id, f.startHpHalf]));
  const maxHp = new Map(battle.fighters.map((f) => [f.id, f.maxHpHalf]));
  rounds.forEach((round, i) => {
    expect(round.round).toBe(i + 1);
    // Consumables came first: a heal adds what it says and never goes past the maximum.
    for (const use of round.uses) {
      expect(use.healedHalf).toBeGreaterThanOrEqual(0);
      expect(use.hpHalf).toBe(hp.get(use.playerId)! + use.healedHalf);
      expect(use.hpHalf).toBeLessThanOrEqual(maxHp.get(use.playerId)!);
      hp.set(use.playerId, use.hpHalf);
    }
    for (const atk of round.attacks) {
      // Whoever chose Flee makes no attack.
      expect(round.actions[atk.attackerId]).toBe("ATTACK");
      expect(atk.damageHalf).toBeGreaterThanOrEqual(0);
      hp.set(atk.defenderId, hp.get(atk.defenderId)! - atk.damageHalf);
      expect(atk.defenderHpHalf).toBe(hp.get(atk.defenderId)!);
    }
  });
}
