/**
 * GameRoom tests of a player's connection, inside the Workers runtime with a controlled clock: real sockets accepted
 * by the room, with the messages and closes the runtime would deliver called directly. They cover when a player's
 * forfeit clock starts and stops (a second tab, a socket gone silent, a player coming back), and the limits on what a
 * client may send.
 */

import { runInDurableObject } from "cloudflare:test";
import { describe, expect, test } from "vitest";
import type { GameRoom } from "../src/game-room";
import { MAX_MESSAGE_CHARS, MAX_MSGS_PER_SEC } from "../src/room/rate-limit";
import { useFakeClock } from "./clock";
import { newMatch } from "./room-support";

const clock = useFakeClock();

type Connections = {
  webSocketMessage(ws: WebSocket, raw: string): Promise<void>;
  dropSilentSockets(now: number): void;
  buckets: Map<string, { msgTokens: number }>;
};

/** Opens a socket to the room as `playerId`, as the Worker would after checking their ticket. */
async function connect(stub: DurableObjectStub<GameRoom>, playerId: string) {
  const res = await stub.fetch("http://room/ws", { headers: { Upgrade: "websocket", "X-Player-Id": playerId } });
  expect(res.status).toBe(101);
  res.webSocket?.accept();
}

/** When the player's forfeit clock started, or null while they are connected. */
const absentSince = (stub: DurableObjectStub<GameRoom>, playerId: string) =>
  runInDurableObject(
    stub,
    (_room, state) =>
      state.storage.sql.exec("SELECT absent_since FROM roster WHERE player_id = ?", playerId).one().absent_since,
  );

/** The room's sockets of one player, by state. */
const socketStates = (stub: DurableObjectStub<GameRoom>, playerId: string) =>
  runInDurableObject(stub, (_room, state) => state.getWebSockets(playerId).map((ws) => ws.readyState));

describe("a player's connection", () => {
  test("a no-show's clock runs from the start of the match, and stops when they connect", async () => {
    const { stub } = await newMatch(120);
    expect(await absentSince(stub, "a")).toBe(Date.now());
    await connect(stub, "a");
    expect(await absentSince(stub, "a")).toBeNull();
  });

  test("a second tab closes the first, and the player's clock does not start", async () => {
    const { stub } = await newMatch(120);
    await connect(stub, "a");
    await connect(stub, "a");
    expect(await socketStates(stub, "a")).toEqual([WebSocket.OPEN]);
    expect(await absentSince(stub, "a")).toBeNull();
  });

  test("a socket gone silent is closed and starts the clock; coming back stops it", async () => {
    const { stub } = await newMatch(120);
    await connect(stub, "a");
    clock.advance(15_000);
    await runInDurableObject(stub, (room) => (room as unknown as Connections).dropSilentSockets(Date.now()));
    expect(await absentSince(stub, "a")).toBeNull(); // 15 s is not yet silent
    clock.advance(1);
    const droppedAt = Date.now();
    await runInDurableObject(stub, (room) => (room as unknown as Connections).dropSilentSockets(droppedAt));
    expect(await socketStates(stub, "a")).not.toContain(WebSocket.OPEN);
    expect(await absentSince(stub, "a")).toBe(droppedAt);
    clock.advance(1_000);
    await connect(stub, "a");
    expect(await absentSince(stub, "a")).toBeNull();
  });
});

describe("what a client may send", () => {
  test("a message over the size limit is dropped before it is read, and costs nothing from the rate limit", async () => {
    const { stub } = await newMatch(120);
    await connect(stub, "a");
    const tokens = await runInDurableObject(stub, async (room, state) => {
      const r = room as unknown as Connections;
      const ws = state.getWebSockets("a")[0];
      await r.webSocketMessage(ws, JSON.stringify({ type: "TRAVEL", to: 1, pad: "x".repeat(MAX_MESSAGE_CHARS) }));
      return r.buckets.get("a")?.msgTokens;
    });
    expect(tokens).toBeUndefined();
  });

  test("a flood of messages is cut off once the player's bucket is empty", async () => {
    const { stub } = await newMatch(120);
    await connect(stub, "a");
    const tokens = await runInDurableObject(stub, async (room, state) => {
      const r = room as unknown as Connections;
      const ws = state.getWebSockets("a")[0];
      const left: number[] = [];
      for (let i = 0; i < MAX_MSGS_PER_SEC + 5; i++) {
        await r.webSocketMessage(ws, JSON.stringify({ type: "UNKNOWN" }));
        left.push(r.buckets.get("a")?.msgTokens ?? -1);
      }
      return left;
    });
    expect(tokens[0]).toBe(MAX_MSGS_PER_SEC - 1);
    expect(tokens.at(-1)).toBe(0);
  });
});
