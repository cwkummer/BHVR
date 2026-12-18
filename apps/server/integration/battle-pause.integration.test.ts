/**
 * Pausing a duel (dev only, see `DUEL_PAUSE_ENABLED`) against a real Worker: a real player's pause stops the round for both
 * fighters and a resume gives it back its remaining time, a bot's pause is ignored, and choices are refused while paused.
 * Only accounts with a real email are real players; the other test users have `@example.test` addresses, like the bots.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { DUEL_CONFIG } from "shared/duel-config";
import { GRACE, ROUND, untilRound } from "./support/battle-suite";
import { GameClient, sleep } from "./support/client";
import { startServer, type TestServer } from "./support/server";

const real = (id: string) => ({ id, username: id, email: `${id}@gmail.test` });
const bot = (id: string) => ({ id, username: id });

let server: TestServer;
let clients: GameClient[] = [];

beforeAll(async () => {
  server = await startServer(
    [
      real("pausea"),
      real("pauseb"),
      real("pausec"),
      real("paused"),
      real("pausee"),
      bot("botpa"),
      bot("botpb"),
      bot("botpc"),
    ],
    { vars: { DUEL_ROUND_MS: String(ROUND), DUEL_ACTION_GRACE_MS: String(GRACE), DUEL_PAUSE_ENABLED: "1" } },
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

/** Two players in one match, the second travelling to the first's building: a duel starts. */
async function duel(first: string, second: string) {
  const [a, b] = await GameClient.joinMatch(server, [first, second]);
  clients.push(a, b);
  await b.travelTo(a.building!);
  const started = await a.waitFor("BATTLE_STARTED");
  await b.waitFor("BATTLE_STARTED");
  return { a, b, battleId: started.battle.id };
}

describe("pausing a duel", () => {
  test("only a real player is told they may pause", async () => {
    const [a, b] = await GameClient.joinMatch(server, ["pausea", "botpa"]);
    clients.push(a, b);
    expect((await a.waitFor("SYNC_STATE")).canPauseDuels).toBe(true);
    expect((await b.waitFor("SYNC_STATE")).canPauseDuels).toBeUndefined();
  });

  test("a pause holds the round for both fighters, and a resume gives back the time it had left", async () => {
    const { a, b, battleId } = await duel("pauseb", "pausec");
    // Pause in the first round where Flee is open, so a refused Flee shows: a refused Attack would look the same as the default.
    const first = await untilRound(a, DUEL_CONFIG.FLEE_FROM_ROUND);
    const resolvedBefore = a.all("ROUND_RESOLVED").length;
    await sleep(200);
    a.send({ type: "DUEL_PAUSE", battleId, paused: true });
    const pausedA = await a.waitFor("DUEL_PAUSE_CHANGED", (m) => m.pausedAt !== null);
    const pausedB = await b.waitFor("DUEL_PAUSE_CHANGED", (m) => m.pausedAt !== null);
    expect(pausedB.pausedAt).toBe(pausedA.pausedAt);

    // Well past the round's deadline and its grace: nothing is resolved, and a choice is refused.
    await sleep(ROUND + GRACE + 400);
    expect(a.all("ROUND_RESOLVED")).toHaveLength(resolvedBefore);
    b.send({ type: "DUEL_ACTION", battleId, round: first.round, action: "FLEE" });
    await sleep(300);

    b.send({ type: "DUEL_PAUSE", battleId, paused: false }); // either real fighter may resume
    const resumed = await a.waitFor("DUEL_PAUSE_CHANGED", (m) => m.pausedAt === null);
    expect(resumed.roundEndsAt - first.roundEndsAt).toBeGreaterThanOrEqual(ROUND + GRACE + 400);
    expect(resumed.roundEndsAt - resumed.serverNow).toBeGreaterThan(0);
    expect(resumed.roundEndsAt - resumed.serverNow).toBeLessThanOrEqual(ROUND - 100);

    const round = await a.waitFor("ROUND_RESOLVED", (m) => m.round.round === first.round, 5_000);
    expect(round.round.fledIds).toEqual([]); // the refused Flee was not recorded
    expect(round.round.actions.pausec).toBe("ATTACK");
  });

  test("a bot cannot pause, even in a duel with a real player", async () => {
    const { a, b, battleId } = await duel("paused", "botpb");
    b.send({ type: "DUEL_PAUSE", battleId, paused: true });
    await a.waitFor("ROUND_RESOLVED", undefined, 5_000); // the round ran on
    expect(a.all("DUEL_PAUSE_CHANGED")).toHaveLength(0);
    expect(b.all("DUEL_PAUSE_CHANGED")).toHaveLength(0);
  });

  test("a real player can pause a duel against a bot, and the bot cannot resume it", async () => {
    const { a, b, battleId } = await duel("pausee", "botpc");
    a.send({ type: "DUEL_PAUSE", battleId, paused: true });
    await b.waitFor("DUEL_PAUSE_CHANGED", (m) => m.pausedAt !== null);
    b.send({ type: "DUEL_PAUSE", battleId, paused: false });
    await sleep(ROUND + GRACE + 300);
    expect(a.all("DUEL_PAUSE_CHANGED").filter((m) => m.pausedAt === null)).toHaveLength(0);
    expect(a.all("ROUND_RESOLVED")).toHaveLength(0);
    a.send({ type: "DUEL_PAUSE", battleId, paused: false });
    await a.waitFor("ROUND_RESOLVED", undefined, 5_000);
  });
});
