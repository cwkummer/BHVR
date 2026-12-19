/**
 * Tests for `useGameRoom` against a fake WebSocket in a small DOM (happy-dom): how server messages become
 * state, how the heartbeat measures latency, and what happens when the socket closes for each reason.
 * Timers are captured, not run, so reconnect and failover steps are triggered by hand.
 */

import { describe, expect, test } from "bun:test";
import type { DuelRound, ServerMessage } from "shared/protocol";
import { CLOSE_ELIMINATED, CLOSE_MATCH_OVER } from "shared/protocol";
import { buildWatch } from "../build";
import type { DuelOver } from "../hooks/useGameRoom";
import {
  battleState,
  FakeWebSocket,
  installRoomEnv,
  mount,
  run,
  selfState,
  syncMsg,
  timers,
  trip,
  unmount,
} from "./use-game-room-support";

installRoomEnv();

describe("useGameRoom", () => {
  test("connects to the room with the initial ticket, then syncs state", async () => {
    const s = await mount();
    expect(s.ws().url).toBe("wss://game.test/ws/na-room?ticket=t1");
    await run(() => s.ws().open());
    expect(s.hook().connected).toBe(true);
    expect(s.hook().synced).toBe(false);

    await run(() => s.ws().message(syncMsg()));
    expect(s.hook().synced).toBe(true);
    expect(s.hook().selfId).toBe("me");
    expect(s.hook().self).toEqual(selfState());
    expect(Object.keys(s.hook().trips)).toEqual(["bob"]);
    expect(s.hook().matchInfo?.playersAlive).toBe(2);
    expect(Math.abs(s.hook().clockOffsetMs - 5000)).toBeLessThan(500);
    await unmount(s);
  });

  test("the build id the server sends when the socket connects is checked against this page's", async () => {
    const real = buildWatch.report;
    const heard: (string | null | undefined)[] = [];
    buildWatch.report = (id) => void heard.push(id);
    try {
      const s = await mount();
      await run(() => s.ws().open());
      await run(() => s.ws().message(syncMsg({ buildId: "newer" })));
      expect(heard).toEqual(["newer"]);
      await run(() => s.ws().message(syncMsg()));
      expect(heard).toEqual(["newer", undefined]); // a server that sends none is passed on as unknown
      await unmount(s);
    } finally {
      buildWatch.report = real;
    }
  });

  test("trips, the player's own updates and the match count are kept as they arrive", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().message(syncMsg()));
    await run(() =>
      s.ws().message({ type: "TRIPS_STARTED", trips: [trip("cat", { to: 7 })] } as unknown as ServerMessage),
    );
    expect(Object.keys(s.hook().trips).sort()).toEqual(["bob", "cat"]);
    expect(s.hook().trips.cat.to).toBe(7);
    // A later trip by the same player replaces the earlier one, and a batch can hold several players' trips.
    await run(() =>
      s.ws().message({
        type: "TRIPS_STARTED",
        trips: [trip("cat", { to: 5 }), trip("dan", { to: 2 })],
      } as unknown as ServerMessage),
    );
    expect(s.hook().trips.cat.to).toBe(5);
    expect(s.hook().trips.dan.to).toBe(2);
    await run(() =>
      s
        .ws()
        .message({ type: "SELF_UPDATE", self: selfState({ buildingId: 6, hpHalf: 11 }) } as unknown as ServerMessage),
    );
    expect(s.hook().self).toMatchObject({ buildingId: 6, hpHalf: 11 });
    await run(() => s.ws().message({ type: "MATCH_UPDATE", playersAlive: 1 } as unknown as ServerMessage));
    expect(s.hook().matchInfo?.playersAlive).toBe(1);
    await unmount(s);
  });

  test("rockets in flight come with the sync and each launch; a hit and a strike are announced; a rocket ends a duel without a win screen", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    const r1 = { id: "r1", shooterName: "Ann", from: 0, to: 1, firedAt: 1, strikesAt: 2 };
    const r2 = { ...r1, id: "r2" };
    await run(() => s.ws().message(syncMsg({ rockets: [r1] } as never)));
    expect(s.hook().rockets).toEqual([r1]);
    await run(() => s.ws().message({ type: "ROCKETS_LAUNCHED", rockets: [r2] } as unknown as ServerMessage));
    expect(s.hook().rockets.map((r) => r.id)).toEqual(["r1", "r2"]);
    await run(() =>
      s
        .ws()
        .message({ type: "ROCKET_HIT", shooterName: "Ann", damageHalf: 14, hpHalf: 20 } as unknown as ServerMessage),
    );
    await run(() => s.ws().message({ type: "ROCKET_STRUCK", to: 3 } as unknown as ServerMessage));
    expect(s.hook().announcements.map((a) => a.text)).toEqual([
      "Ann's rocket hit you for 7 HP.",
      "Your rocket struck building 3.",
    ]);
    // The survivor of a duel that a rocket ended gets the plain result, not the win screen with loot.
    await run(() =>
      s.ws().message({
        type: "BATTLE_ENDED",
        outcome: "rocket",
        loserId: "other",
        fledIds: [],
        participantIds: ["me", "other"],
        log: "Ann killed Bob with a rocket.",
      } as unknown as ServerMessage),
    );
    expect(s.hook().duelOver).toBeNull();
    expect(s.hook().battleResult).toMatchObject({ outcome: "rocket", loserId: "other" });
    await unmount(s);
  });

  test("the buildings with a duel come with the sync and are replaced by each update; a delayed trip is noted until arrival", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().message(syncMsg({ duelBuildings: [3] } as never)));
    expect(s.hook().duelBuildings).toEqual([3]);
    await run(() => s.ws().message({ type: "DUEL_BUILDINGS", buildingIds: [3, 5] } as unknown as ServerMessage));
    expect(s.hook().duelBuildings).toEqual([3, 5]);
    await run(() => s.ws().message({ type: "DUEL_BUILDINGS", buildingIds: [] } as unknown as ServerMessage));
    expect(s.hook().duelBuildings).toEqual([]);
    await run(() => s.ws().message({ type: "TRAVEL_DELAYED", ms: 3000 } as unknown as ServerMessage));
    expect(s.hook().travelDelayMs).toBe(3000);
    await run(() => s.hook().dismissTravelDelay());
    expect(s.hook().travelDelayMs).toBeNull();
    await run(() => s.ws().message({ type: "TRAVEL_DELAYED", ms: 3000 } as unknown as ServerMessage));
    await run(() =>
      s
        .ws()
        .message({ type: "SELF_UPDATE", self: selfState({ buildingId: 6, trip: null }) } as unknown as ServerMessage),
    ); // arrived
    expect(s.hook().travelDelayMs).toBeNull();
    await unmount(s);
  });

  test("a new sync replaces the trips and the player's state", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().message(syncMsg()));
    await run(() => s.ws().message(syncMsg({ self: selfState({ buildingId: 9 }), trips: [] })));
    expect(s.hook().self?.buildingId).toBe(9);
    expect(s.hook().trips).toEqual({});
    await unmount(s);
  });

  test("a kill is announced by name and time, the latest 30 are kept, and none goes away by itself", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().message(syncMsg()));
    const kill = (w: string, l: string) =>
      run(() => s.ws().message({ type: "PLAYER_KILLED", winnerName: w, loserName: l } as unknown as ServerMessage));
    const before = Date.now();
    await kill("Ann", "Bob");
    expect(s.hook().announcements.map((a) => a.text)).toEqual(["Ann killed Bob."]);
    expect(s.hook().announcements[0].at).toBeGreaterThanOrEqual(before);
    const liveTimers = timers.filter((t) => t.live).length;
    for (let n = 1; n <= 31; n++) await kill("Ann", `P${n}`);
    const texts = s.hook().announcements.map((a) => a.text);
    expect(texts).toHaveLength(30);
    expect(texts[0]).toBe("Ann killed P2.");
    expect(texts.at(-1)).toBe("Ann killed P31.");
    expect(timers.filter((t) => t.live).length).toBe(liveTimers); // no expiry timers
    await unmount(s);
  });

  test("ignores malformed frames", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().onmessage?.({ data: "{not json" }));
    expect(s.hook().connected).toBe(true);
    await unmount(s);
  });

  test("pings on open and turns the pong round trip into a one-way delay", async () => {
    let now = 1000;
    const realNow = performance.now.bind(performance);
    performance.now = () => now;
    try {
      const s = await mount();
      await run(() => s.ws().open());
      expect(s.ws().sent).toEqual(["ping"]);
      now = 1120;
      await run(() => s.ws().message("pong"));
      expect(s.hook().latencyMs).toBe(60);
      await unmount(s);
    } finally {
      performance.now = realNow;
    }
  });

  test("a missing pong gives up on the socket and schedules a reconnect", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    // Two 5 s timers exist after opening: the ping interval, then the pong deadline.
    const fiveSecond = timers.filter((t) => t.live && t.ms === 5000);
    expect(fiveSecond).toHaveLength(2);
    const pongTimeout = fiveSecond[1];
    expect(pongTimeout).toBeDefined();
    await run(() => pongTimeout!.fn());
    expect(s.hook().connected).toBe(false);
    expect(timers.some((t) => t.live && t.ms >= 1000 && t.ms < 1400)).toBe(true);
    await unmount(s);
  });

  test("items: a use is added to the round being played and cleared when the next round starts", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().message(syncMsg({ battle: battleState() })));
    const use = { playerId: "bob", kind: "haste" as const, healedHalf: 0, hpHalf: 20 };
    await run(() => s.ws().message({ type: "ITEM_USED", battleId: "b1", round: 1, use } as unknown as ServerMessage));
    expect(s.hook().battle?.uses).toEqual([use]);
    // A use for another duel or another round is ignored.
    await run(() =>
      s.ws().message({ type: "ITEM_USED", battleId: "other", round: 1, use } as unknown as ServerMessage),
    );
    await run(() => s.ws().message({ type: "ITEM_USED", battleId: "b1", round: 9, use } as unknown as ServerMessage));
    expect(s.hook().battle?.uses).toHaveLength(1);

    await run(() => s.hook().sendUseItem("heal_minor"));
    expect(JSON.parse(s.ws().sent.at(-1)!)).toEqual({ type: "USE_ITEM", battleId: "b1", round: 1, kind: "heal_minor" });

    const round: DuelRound = {
      round: 1,
      firstAttackerId: "bob",
      actions: {},
      uses: [use],
      attacks: [],
      fledIds: [],
    };
    await run(() =>
      s.ws().message({
        type: "ROUND_RESOLVED",
        battleId: "b1",
        round,
        serverNow: Date.now(),
        next: { round: 2, startedAt: 4000, endsAt: 6750 },
      } as unknown as ServerMessage),
    );
    expect(s.hook().battle?.uses).toEqual([]);
    expect(s.hook().battle?.rounds[0].uses).toEqual([use]);

    await unmount(s);
  });

  test("what the player finds opens a popup that stays until they exit it", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().message(syncMsg()));
    const gained = (items: unknown[]) =>
      run(() => s.ws().message({ type: "ITEMS_GAINED", source: "building", items } as unknown as ServerMessage));
    expect(s.hook().found).toBeNull();
    await gained([]); // nothing found: no popup
    expect(s.hook().found).toBeNull();
    await gained([{ kind: "weapon", bonus: 2 }]);
    expect(s.hook().found).toEqual([{ kind: "weapon", bonus: 2 }]);
    // A second find before the player exits is added to the same popup.
    await gained([{ kind: "haste", bonus: 0 }]);
    expect(s.hook().found).toEqual([
      { kind: "weapon", bonus: 2 },
      { kind: "haste", bonus: 0 },
    ]);
    await run(() => s.hook().dismissFound());
    expect(s.hook().found).toBeNull();
    await unmount(s);
  });

  test("a duel: choice is sent and remembered, rounds are added, the result is kept until dismissed", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().message(syncMsg({ battle: battleState() })));
    expect(s.hook().battle?.id).toBe("b1");

    await run(() => s.hook().sendDuelAction("FLEE"));
    expect(JSON.parse(s.ws().sent[1])).toEqual({ type: "DUEL_ACTION", battleId: "b1", round: 1, action: "FLEE" });
    expect(s.hook().battle?.myAction).toBe("FLEE");

    const round: DuelRound = { round: 1, firstAttackerId: "me", actions: {}, uses: [], attacks: [], fledIds: [] };
    await run(() =>
      s.ws().message({
        type: "ROUND_RESOLVED",
        battleId: "b1",
        round,
        serverNow: Date.now(),
        next: { round: 2, startedAt: 4000, endsAt: 6750 },
      } as unknown as ServerMessage),
    );
    expect(s.hook().battle).toMatchObject({ round: 2, roundStartedAt: 4000, roundEndsAt: 6750, myAction: null });
    expect(s.hook().battle?.rounds).toHaveLength(1);

    // A round for some other duel is ignored.
    await run(() =>
      s.ws().message({
        type: "ROUND_RESOLVED",
        battleId: "other",
        round,
        serverNow: Date.now(),
        next: null,
      } as unknown as ServerMessage),
    );
    expect(s.hook().battle?.rounds).toHaveLength(1);

    await run(() =>
      s.ws().message({
        type: "BATTLE_ENDED",
        outcome: "fled",
        loserId: null,
        fledIds: ["me"],
        participantIds: ["me", "bob"],
        log: "x",
      } as unknown as ServerMessage),
    );
    expect(s.hook().battle).toBeNull();
    expect(s.hook().battleResult).toMatchObject({ outcome: "fled", fledIds: ["me"], opponentName: null });
    await run(() => s.hook().dismissBattleResult());
    expect(s.hook().battleResult).toBeNull();
    await unmount(s);
  });

  const named = [
    { id: "me", username: "Me" },
    { id: "bob", username: "Bob" },
  ] as never;
  const ended = (loserId: string | null, extra: Record<string, unknown> = {}) =>
    ({
      type: "BATTLE_ENDED",
      outcome: loserId === null ? "fled" : "defeat",
      loserId,
      fledIds: [],
      participantIds: ["me", "bob"],
      log: "x",
      ...extra,
    }) as unknown as ServerMessage;

  test("the result of a duel the player lost remembers the opponent's name from the duel screen", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().message(syncMsg({ battle: battleState({ fighters: named }) })));
    await run(() => s.ws().message(ended("me")));
    expect(s.hook().battle).toBeNull();
    expect(s.hook().battleResult).toMatchObject({ loserId: "me", opponentName: "Bob" });
    expect(s.hook().duelOver).toBeNull();
    await unmount(s);
  });

  test("a duel the player won stays open on its result and what was looted, until the player exits", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().message(syncMsg({ battle: battleState({ fighters: named }) })));
    const loot: DuelOver["loot"] = [
      { source: "building", items: [{ kind: "armor", bonus: 2 }] },
      {
        source: "defeated",
        items: [
          { kind: "haste", bonus: 0 },
          { kind: "weapon", bonus: 1 },
        ],
      },
      { source: "defeated", items: [] }, // an empty entry is not shown
    ];
    await run(() => s.ws().message(ended("bob", { loot })));
    // The duel is still on screen, finished, and no separate result screen is shown.
    expect(s.hook().battle?.id).toBe("b1");
    expect(s.hook().battleResult).toBeNull();
    expect(s.hook().duelOver).toEqual({
      loserId: "bob",
      opponentName: "Bob",
      log: "x",
      loot: [loot[0], loot[1]],
    });
    // The loot is shown on the duel screen only, not in the popup of finds.
    expect(s.hook().found).toBeNull();

    await run(() => s.hook().dismissDuelOver());
    expect(s.hook().duelOver).toBeNull();
    expect(s.hook().battle).toBeNull();
    await unmount(s);
  });

  test("a win with nothing taken still stays open, with an empty loot list", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().message(syncMsg({ battle: battleState({ fighters: named }) })));
    await run(() => s.ws().message(ended("bob", { loot: [] })));
    expect(s.hook().duelOver).toMatchObject({ loserId: "bob", loot: [] });
    await run(() => s.ws().message(ended("bob"))); // an old server sends no loot at all
    expect(s.hook().duelOver?.loot).toEqual([]);
    await unmount(s);
  });

  test("a new duel that starts while the result is open replaces it, and Exit then does not close the new duel", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().message(syncMsg({ battle: battleState({ fighters: named }) })));
    await run(() => s.ws().message(ended("bob", { loot: [] })));
    expect(s.hook().duelOver).not.toBeNull();
    await run(() =>
      s.ws().message({
        type: "BATTLE_STARTED",
        serverNow: Date.now(),
        battle: battleState({ id: "b2", fighters: named }),
      } as unknown as ServerMessage),
    );
    expect(s.hook().duelOver).toBeNull();
    expect(s.hook().battle?.id).toBe("b2");
    await run(() => s.hook().dismissDuelOver()); // the Exit button of the old result, clicked a moment late
    expect(s.hook().battle?.id).toBe("b2");
    await unmount(s);
  });

  test("a duel that ends by a flee still gives the old result screen, even for a fleeing opponent", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().message(syncMsg({ battle: battleState({ fighters: named }) })));
    await run(() => s.ws().message(ended(null, { fledIds: ["bob"] })));
    expect(s.hook().battle).toBeNull();
    expect(s.hook().duelOver).toBeNull();
    expect(s.hook().battleResult).toMatchObject({ outcome: "fled", fledIds: ["bob"], opponentName: "Bob" });
    await unmount(s);
  });

  test("duel actions are not sent without a duel", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.hook().sendDuelAction("ATTACK"));
    expect(s.ws().sent).toEqual(["ping"]);
    await run(() => s.hook().sendTravel(5));
    expect(JSON.parse(s.ws().sent[1])).toEqual({ type: "TRAVEL", to: 5 });
    await run(() => s.hook().sendTravel(6, true));
    expect(JSON.parse(s.ws().sent[2])).toEqual({ type: "TRAVEL", to: 6, stealth: true });
    await run(() => s.hook().sendUseNitro());
    expect(JSON.parse(s.ws().sent[3])).toEqual({ type: "USE_NITRO" });
    await unmount(s);
  });

  test("elimination and game over are recorded and the socket is not reopened", async () => {
    for (const [code, msg] of [
      [CLOSE_ELIMINATED, { type: "ELIMINATED", place: 4, playersTotal: 9 }],
      [
        CLOSE_MATCH_OVER,
        { type: "GAME_OVER", results: { matchId: "m", winnerId: "bob", endedBy: "last_standing", placements: [] } },
      ],
    ] as const) {
      const s = await mount();
      await run(() => s.ws().open());
      await run(() => s.ws().message(msg as unknown as ServerMessage));
      if (msg.type === "ELIMINATED") expect(s.hook().eliminated).toEqual({ place: 4, playersTotal: 9 });
      else expect(s.hook().gameOver?.winnerId).toBe("bob");
      timers.length = 0;
      await run(() => s.ws().serverClose(code));
      expect(timers.filter((t) => t.live)).toHaveLength(0);
      expect(FakeWebSocket.instances.length).toBe(1);
      await unmount(s);
      FakeWebSocket.instances = [];
    }
  });

  test("close code 4001 marks the tab superseded without reconnecting; reconnectNow tries again", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    timers.length = 0;
    await run(() => s.ws().serverClose(4001));
    expect(s.hook().superseded).toBe(true);
    expect(timers.filter((t) => t.live)).toHaveLength(0);
    await run(() => s.hook().reconnectNow());
    expect(s.hook().superseded).toBe(false);
    expect(FakeWebSocket.instances.length).toBe(2);
    // The first ticket is spent (and long expired): reconnecting mints a new one instead of trying it again.
    expect(s.ws().url).toContain("ticket=fresh");
    await unmount(s);
  });

  test("an ordinary close reconnects with a fresh ticket after a backoff", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    timers.length = 0;
    await run(() => s.ws().serverClose(1006));
    expect(s.hook().connected).toBe(false);
    const retry = timers.find((t) => t.live);
    expect(retry && retry.ms >= 1000 && retry.ms < 1400).toBe(true);
    await run(async () => retry!.fn());
    expect(FakeWebSocket.instances.length).toBe(2);
    expect(s.ws().url).toContain("ticket=fresh");
    await unmount(s);
  });

  test("three connections that never open hand over to matchmaking", async () => {
    const s = await mount();
    for (let i = 0; i < 3; i++) {
      timers.length = 0;
      await run(() => s.ws().serverClose(1006));
      if (i < 2) await run(async () => timers.find((t) => t.live)!.fn());
    }
    expect(s.shard.calls).toBe(1);
    expect(FakeWebSocket.instances.length).toBe(3);
    await unmount(s);
  });

  test("a ticket refused because the room is gone hands over to matchmaking", async () => {
    const s = await mount({
      ticket: null,
      fetch: async () => {
        throw Object.assign(new Error("gone"), { name: "RoomUnavailableError" });
      },
    });
    expect(s.shard.calls).toBe(1);
    expect(FakeWebSocket.instances.length).toBe(0);
    await unmount(s);
  });

  test("an expired session stops retrying quietly", async () => {
    const s = await mount({
      ticket: null,
      fetch: async () => {
        throw Object.assign(new Error("expired"), { name: "AuthExpiredError" });
      },
    });
    expect(s.shard.calls).toBe(0);
    expect(timers.filter((t) => t.live)).toHaveLength(0);
    await unmount(s);
  });

  test("another ticket failure retries with backoff, and the retry asks for a ticket again", async () => {
    let asked = 0;
    const s = await mount({
      ticket: null,
      fetch: async () => {
        asked++;
        if (asked === 1) throw new Error("network");
        return "second";
      },
    });
    const retry = timers.filter((t) => t.live && t.ms >= 1000);
    expect(retry).toHaveLength(1);
    expect(FakeWebSocket.instances).toHaveLength(0);
    await run(async () => retry[0].fn());
    expect(asked).toBe(2);
    expect(s.ws().url).toContain("ticket=second");
    await unmount(s);
  });

  test("unmounting closes the socket and drops the state", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().message(syncMsg()));
    const ws = s.ws();
    await unmount(s);
    expect(ws.readyState).toBe(FakeWebSocket.CLOSED);
  });
});
