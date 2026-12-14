/**
 * More `useGameRoom` tests (set-up in `use-game-room-support.tsx`): a tab becoming visible again, stale heartbeats
 * and other edge cases of the connection.
 */

import { describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { DuelRound, ServerMessage } from "shared/protocol";
import { useGameRoom } from "../hooks/useGameRoom";
import {
  battleState,
  FakeWebSocket,
  type Hook,
  installRoomEnv,
  mount,
  run,
  syncMsg,
  timers,
  unmount,
} from "./use-game-room-support";

installRoomEnv();

describe("useGameRoom edge cases", () => {
  test("a tab that becomes visible again pings straight away", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().message("pong"));
    expect(s.ws().sent).toEqual(["ping"]);
    await run(() => void document.dispatchEvent(new window.Event("visibilitychange") as unknown as Event));
    expect(s.ws().sent).toEqual(["ping", "ping"]);
    await unmount(s);
  });

  test("small changes in measured delay do not cause updates", async () => {
    let now = 1000;
    const realNow = performance.now.bind(performance);
    performance.now = () => now;
    try {
      const s = await mount();
      await run(() => s.ws().open());
      now = 1120; // 120 ms round trip: 60 ms one way
      await run(() => s.ws().message("pong"));
      expect(s.hook().latencyMs).toBe(60);
      await run(() => void document.dispatchEvent(new window.Event("visibilitychange") as unknown as Event));
      now = 1250; // 130 ms sample, smoothed to 123: still within 5 ms of 60 one way
      await run(() => s.ws().message("pong"));
      expect(s.hook().latencyMs).toBe(60);
      await run(() => void document.dispatchEvent(new window.Event("visibilitychange") as unknown as Event));
      now = 1650; // a 400 ms sample moves the estimate clearly
      await run(() => s.ws().message("pong"));
      expect(s.hook().latencyMs).toBeGreaterThan(70);
      await unmount(s);
    } finally {
      performance.now = realNow;
    }
  });

  test("a socket that closes after the hook unmounted does not reconnect", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    const ws = s.ws();
    await unmount(s);
    timers.length = 0;
    await run(() => ws.serverClose(1006));
    expect(timers.filter((t) => t.live)).toHaveLength(0);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  test("a pong deadline left over from a replaced socket is ignored", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    const stale = timers.filter((t) => t.live && t.ms === 5000)[1];
    await run(() => s.hook().reconnectNow());
    expect(FakeWebSocket.instances).toHaveLength(2);
    await run(() => s.ws().open());
    await run(() => stale.fn());
    expect(s.hook().connected).toBe(true);
    expect(FakeWebSocket.instances).toHaveLength(2);
    await unmount(s);
  });

  test("a replaced socket's late close does not disturb the new connection", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    const old = s.ws();
    await run(() => s.hook().reconnectNow());
    expect(FakeWebSocket.instances).toHaveLength(2);
    await run(() => s.ws().open());
    await run(() => s.ws().message(syncMsg({ battle: battleState() })));
    expect(s.hook().synced).toBe(true);
    timers.length = 0;
    await run(() => old.serverClose(1006));
    expect(s.hook().connected).toBe(true);
    expect(s.hook().synced).toBe(true);
    expect(s.hook().selfId).toBe("me");
    expect(s.hook().battle).not.toBeNull();
    expect(timers.filter((t) => t.live)).toHaveLength(0);
    await unmount(s);
  });

  test("a connection that opens and drops at once waits longer each time; one that stayed up starts over", async () => {
    const s = await mount();
    const retryDelay = () => timers.filter((t) => t.live).at(-1)?.ms ?? 0;
    // Open and drop three times in a row: the wait doubles (1 s, 2 s, 4 s, each plus under 0.4 s of jitter).
    const waits: number[] = [];
    for (let i = 0; i < 3; i++) {
      await run(() => s.ws().open());
      timers.length = 0;
      await run(() => s.ws().serverClose(1006));
      waits.push(retryDelay());
      await run(async () =>
        timers
          .filter((t) => t.live)
          .at(-1)
          ?.fn(),
      );
    }
    expect(waits[0]).toBeGreaterThanOrEqual(1000);
    expect(waits[0]).toBeLessThan(1400);
    expect(waits[1]).toBeGreaterThanOrEqual(2000);
    expect(waits[2]).toBeGreaterThanOrEqual(4000);
    // A connection that stays open for the stable time clears the history.
    await run(() => s.ws().open());
    const stable = timers.filter((t) => t.live && t.ms === 10_000);
    expect(stable).toHaveLength(1);
    await run(async () => stable[0].fn());
    timers.length = 0;
    await run(() => s.ws().serverClose(1006));
    expect(retryDelay()).toBeLessThan(1400);
    await unmount(s);
  });

  test("a new ticket for the same room is used on the next connection", async () => {
    let current: Hook | undefined;
    const fetchTicket = async () => "fresh";
    function Probe({ ticket }: { ticket: string }) {
      current = useGameRoom("na-room", ticket, fetchTicket);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Probe ticket="t1" />));
    expect(FakeWebSocket.instances[0].url).toContain("ticket=t1");
    await act(async () => root.render(<Probe ticket="t2" />));
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(FakeWebSocket.instances[1].url).toContain("ticket=t2");
    expect(current).toBeDefined();
    await act(async () => root.unmount());
  });

  test("without a room it does not connect", async () => {
    function Probe() {
      useGameRoom(null, null, null);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Probe />));
    expect(FakeWebSocket.instances).toHaveLength(0);
    await act(async () => root.unmount());
  });

  test("a duel starting replaces any earlier result; the last round keeps the round clock as it was", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    await run(() => s.ws().message(syncMsg({ battle: battleState() })));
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
    expect(s.hook().battleResult).not.toBeNull();
    await run(() =>
      s.ws().message({
        type: "BATTLE_STARTED",
        battle: battleState({ id: "b2" }),
        serverNow: Date.now(),
      } as unknown as ServerMessage),
    );
    expect(s.hook().battle?.id).toBe("b2");
    expect(s.hook().battleResult).toBeNull();

    const round: DuelRound = { round: 1, firstAttackerId: "me", actions: {}, uses: [], attacks: [], fledIds: [] };
    await run(() =>
      s.ws().message({
        type: "ROUND_RESOLVED",
        battleId: "b2",
        round,
        serverNow: Date.now(),
        next: null,
      } as unknown as ServerMessage),
    );
    expect(s.hook().battle).toMatchObject({ round: 1, roundEndsAt: 3750 });
    expect(s.hook().battle?.rounds).toHaveLength(1);
    await unmount(s);
  });

  test("a socket that cannot be closed after a missed pong is still replaced", async () => {
    const s = await mount();
    await run(() => s.ws().open());
    const ws = s.ws();
    ws.close = () => {
      throw new Error("already closed");
    };
    const deadline = timers.filter((t) => t.live && t.ms === 5000)[1];
    await run(() => deadline.fn());
    expect(s.hook().connected).toBe(false);
    expect(timers.some((t) => t.live && t.ms >= 1000 && t.ms < 1400)).toBe(true);
    ws.close = () => {};
    await unmount(s);
  });
});
