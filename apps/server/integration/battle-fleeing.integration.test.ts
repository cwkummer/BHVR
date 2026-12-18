/**
 * Fleeing (the fighter runs to a building next door), and dropping out of a duel and resuming it, against a real Worker.
 * Part of the duel suites; see `support/battle-suite.ts` for the shared setup. A round is `ROUND` ms here.
 */
import { describe, expect, test } from "bun:test";
import { buildingMapFor, distanceBetween, neighbours, travelDurationMs } from "shared/building-map";
import { DUEL_CONFIG } from "shared/duel-config";
import { expectConsistentRounds, fleeUntilGone, untilRound, useBattleServer } from "./support/battle-suite";
import { sleep, waitUntil } from "./support/client";
import { STEP_MS } from "./support/server";

/** The first round where Flee is open. */
const FLEE_ROUND = DUEL_CONFIG.FLEE_FROM_ROUND;

const battle = useBattleServer();
const { joinTogether, meet } = battle;

describe("fleeing", () => {
  test("a player who flees makes no attack that round, still takes the opponent's attack, then runs to a building next door; nobody is eliminated", async () => {
    const [a, b, c] = await joinTogether(["alice6", "bob6", "cara6"]);
    const home = a.building!;
    await b.travelTo(home);
    const started = await a.waitFor("BATTLE_STARTED");
    await b.waitFor("BATTLE_STARTED");
    // The first try works `FLEE_FIRST_CHANCE_PCT` of the time and a second always does.
    await untilRound(a, FLEE_ROUND);
    await fleeUntilGone(a);
    const end = await a.waitFor("BATTLE_ENDED", undefined, 10_000);
    await b.waitFor("BATTLE_ENDED", undefined, 10_000);

    const rounds = a.all("ROUND_RESOLVED").map((m) => m.round);
    const round = rounds.at(-1)!;
    // Rounds before FLEE_ROUND are Attack; the flee takes the first try or, after a failure, a second.
    expect([FLEE_ROUND, FLEE_ROUND + 1]).toContain(rounds.length);
    for (const earlier of rounds.slice(0, FLEE_ROUND - 1)) expect(earlier.actions.alice6).toBe("ATTACK");
    expect(round.actions).toEqual({ alice6: "FLEE", bob6: "ATTACK" });
    expect(round.attacks.map((x) => x.attackerId)).toEqual(["bob6"]); // Alice did not attack, Bob did
    expect(round.attacks[0].defenderId).toBe("alice6");
    expect(round.fledIds).toEqual(["alice6"]);
    expectConsistentRounds(started.battle, rounds);
    expect(end).toMatchObject({ outcome: "fled", loserId: null, fledIds: ["alice6"] });
    if (rounds.length === FLEE_ROUND + 1) expect(rounds[FLEE_ROUND - 1].failedFleeIds).toEqual(["alice6"]); // the first try failed, the next one worked

    // Alice starts a trip to a building next to the one she fled from; everyone sees it.
    const trip = await c.waitForTrip((t) => t.playerId === "alice6");
    expect(neighbours(buildingMapFor(3), home)).toContain(trip.to);
    expect(trip).toMatchObject({ username: "Alice6", from: home });
    expect(trip.arrivesAt - trip.departedAt).toBe(
      travelDurationMs(distanceBetween(buildingMapFor(3), home, trip.to), STEP_MS),
    ); // 5 s next door, 7.07 s diagonally
    // She arrives there, with the hit points she had at the end of the duel; Bob stays where he was.
    await waitUntil(() => a.building === trip.to, 5_000, "Alice to arrive next door");
    expect(a.self?.hpHalf).toBe(round.attacks[0].defenderHpHalf);
    expect(b.building).toBe(home);
    // Bob keeps what Alice's attacks in the rounds before the flee left him (Flee opens in round `FLEE_ROUND`, so she attacked in
    // every round before it): the hit points after the last attack on him, or his starting ones if none landed.
    const hitsOnBob = rounds.flatMap((r) => r.attacks).filter((x) => x.defenderId === "bob6");
    expect(b.self?.hpHalf).toBe(hitsOnBob.at(-1)?.defenderHpHalf ?? started.battle.fighters[1].startHpHalf);

    // Nobody is out.
    await sleep(500);
    expect(a.all("ELIMINATED")).toHaveLength(0);
    expect(b.all("ELIMINATED")).toHaveLength(0);
    expect(a.isOpen && b.isOpen).toBe(true);
    expect(c.all("PLAYER_KILLED")).toHaveLength(0);
  }, 60_000);

  test("two fighters who both keep trying to flee end the duel with no loser and nobody eliminated", async () => {
    const { a, b } = await meet("alice7", "bob7");
    await a.waitFor("BATTLE_STARTED");
    await b.waitFor("BATTLE_STARTED");
    await untilRound(a, FLEE_ROUND);
    // Flee works the first time only half the time, so one fighter may leave a round before the other: the duel ends
    // when the first one is gone. (Both leaving in the same round is covered with fixed dice in the Durable Object tests.)
    await Promise.all([fleeUntilGone(a), fleeUntilGone(b)]);
    const end = await a.waitFor("BATTLE_ENDED", undefined, 10_000);
    expect(end.outcome).toBe("fled");
    expect(end.loserId).toBeNull();
    expect(end.fledIds.length).toBeGreaterThan(0);
    await sleep(300);
    expect(a.all("ELIMINATED")).toHaveLength(0);
    expect(b.all("ELIMINATED")).toHaveLength(0);
  }, 60_000);

  test("a fleer can be fought again by arriving in the same building as someone", async () => {
    const { a, b } = await meet("fleea", "fleeb");
    const home = a.building!;
    await a.waitFor("BATTLE_STARTED");
    await untilRound(a, FLEE_ROUND);
    await fleeUntilGone(a);
    await a.waitFor("BATTLE_ENDED", undefined, 10_000);
    const trip = await a.waitForTrip((t) => t.playerId === "fleea");
    await waitUntil(() => a.building === trip.to, 5_000, "the fleer to arrive next door");
    // Travelling back into the building where the other player is waiting starts a new duel at once.
    const mark = a.mark();
    await a.travelTo(home);
    await a.waitFor("BATTLE_STARTED", undefined, 10_000, mark);
    expect(a.all("BATTLE_STARTED")).toHaveLength(2);
    expect(a.all("ELIMINATED")).toHaveLength(0);
    expect(b.all("ELIMINATED")).toHaveLength(0);
    // The second duel starts from the hit points the first one left them with.
    const second = a.all("BATTLE_STARTED")[1].battle;
    const me = second.fighters.find((f) => f.id === "fleea")!;
    expect(me.startHpHalf).toBe(a.all("ROUND_RESOLVED").at(-1)!.hpHalf.fleea);
  }, 60_000);
});

describe("dropping out of a duel", () => {
  test("a player who drops mid-duel stays in it, gets the duel back on reconnect, and the duel carries on", async () => {
    const { a, b } = await meet("alice8", "bob8");
    const started = await a.waitFor("BATTLE_STARTED");
    const mark = a.mark();

    await b.close();
    await sleep(100);
    // The opponent is not told they left: the duel is still going.
    expect(a.all("BATTLE_ENDED", mark)).toHaveLength(0);

    const roomBefore = b.roomId;
    const mark2 = b.mark();
    await b.reconnect();
    expect(b.roomId).toBe(roomBefore);
    const sync = b.all("SYNC_STATE", mark2)[0];
    expect(sync.battle).toMatchObject({ id: started.battle.id, status: "ACTIVE" });
    expect(sync.battle!.fighters).toEqual(started.battle.fighters);

    const end = await a.waitFor("BATTLE_ENDED", undefined, 30_000);
    await waitUntil(() => b.all("BATTLE_ENDED", mark2).length > 0, 5_000, "the resumed player to see the result");
    expect(b.all("BATTLE_ENDED", mark2)[0].loserId).toBe(end.loserId);
  }, 60_000);

  test("a player who drops and never comes back still plays the duel out with the default Attack", async () => {
    const { a, b } = await meet("alice9", "bob9");
    await a.waitFor("BATTLE_STARTED");
    await b.close();
    const end = await a.waitFor("BATTLE_ENDED", undefined, 30_000);
    expect(end.outcome).toBe("defeat");
    expect(a.all("ROUND_RESOLVED").every((m) => m.round.actions.bob9 === "ATTACK")).toBe(true);
  }, 60_000);
});
