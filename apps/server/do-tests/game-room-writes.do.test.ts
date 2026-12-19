/**
 * GameRoom tests (Workers runtime, controlled clock, no sockets) for how much the room writes: the statements and
 * rows each kind of change costs.
 */

import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, test } from "vitest";
import type { GameRoom } from "../src/game-room";
import { connect, startTrip } from "../src/room/queries";
import type { RosterCache } from "../src/room/roster-cache";
import { useFakeClock } from "./clock";
import {
  type Internals,
  inspect,
  parkedMatch,
  putIn,
  recording,
  recordingFromOutside,
  type Spied,
  travel,
} from "./room-support";

const clock = useFakeClock();

describe("fewer statements", () => {
  const readsPlayerRow = (q: string) => /FROM roster WHERE player_id = \?/.test(q);
  // Any read of roster rows (the room answers questions about the roster from its cache once it has read it).
  const readsRoster = (q: string) => /^\s*select\b[\s\S]*\bfrom "?roster"?/i.test(q);
  /** Every player connects, through the same code the room runs when a socket connects. */
  const connectAll = (stub: DurableObjectStub<GameRoom>) =>
    runInDurableObject(stub, (room) => {
      const r = room as unknown as { sql: SqlStorage; rosterCache: RosterCache };
      for (const id of ["a", "b", "c"]) connect(r.sql, r.rosterCache, id);
    });
  const rowOf = (stub: DurableObjectStub<GameRoom>, id: string) =>
    runInDurableObject(stub, (room) => (room as unknown as Spied).rosterRow(id) as object);
  /** What a player would be told about themselves if the room read their row now. */
  const selfOf = (stub: DurableObjectStub<GameRoom>, id: string) =>
    runInDurableObject(stub, (room) => {
      const r = room as unknown as Spied;
      return r.selfState(r.rosterRow(id));
    });

  test("a socket that connects again writes nothing to the roster", async () => {
    const { stub } = await parkedMatch(120);
    const open = async () => {
      const res = await stub.fetch("http://room/ws", { headers: { Upgrade: "websocket", "X-Player-Id": "a" } });
      expect(res.status).toBe(101);
      res.webSocket?.accept();
    };
    const first = await recordingFromOutside(stub, open);
    expect(first.statements.some((q) => /^\s*UPDATE roster/i.test(q))).toBe(true);
    const second = await recordingFromOutside(stub, open);
    expect(second.statements.filter((q) => /^\s*(UPDATE|INSERT|DELETE)\b/i.test(q))).toEqual([]);
  });

  test("a player is told about a trip they start without their row being read again", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 0);
    const entry = await rowOf(stub, "a");
    const { statements, messages } = await recording(stub, (room) =>
      (room as unknown as Internals).requestTravel(entry, 2, Date.now()),
    );
    const told = messages.filter((m) => m.type === "SELF_UPDATE" && m.ids[0] === "a");
    expect(told).toHaveLength(1);
    expect(told[0].self).toEqual(await selfOf(stub, "a")); // what the player was told is what the database says
    expect((told[0].self as { trip: unknown }).trip).not.toBeNull();
    expect(statements.filter(readsPlayerRow)).toEqual([]);
  });

  test("a player is told about their arrival without their row being read again", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 0);
    await travel(stub, "a", 1);
    clock.advance(5_000);
    const { statements, messages } = await recordingFromOutside(stub, () => runDurableObjectAlarm(stub));
    const told = messages.filter((m) => m.type === "SELF_UPDATE" && m.ids[0] === "a");
    expect(told).toHaveLength(1);
    expect(told[0].self).toEqual(await selfOf(stub, "a"));
    expect((told[0].self as { buildingId: number; trip: unknown }).buildingId).toBe(1);
    expect((told[0].self as { trip: unknown }).trip).toBeNull();
    expect(statements.filter(readsPlayerRow)).toEqual([]);
  });

  test("once everyone has connected, nobody is absent and the roster is not read again", async () => {
    const { stub } = await parkedMatch(120);
    await connectAll(stub);
    await recording(stub, (room) => room.syncNextAlarm());
    const second = await recording(stub, async (room) => {
      expect(room.absentPlayers()).toEqual([]);
      await room.syncNextAlarm();
    });
    expect(second.statements.filter(readsRoster)).toEqual([]);
    await travel(stub, "a", 1);
    clock.advance(5_000);
    const third = await recordingFromOutside(stub, () => runDurableObjectAlarm(stub));
    expect(third.statements.filter(readsRoster)).toEqual([]);
  });

  test("a player who drops is found as absent, and their forfeit is scheduled", async () => {
    const { stub } = await parkedMatch(120);
    await connectAll(stub);
    await recording(stub, (room) => room.syncNextAlarm()); // finds nobody away
    const droppedAt = Date.now();
    await recording(stub, async (room) => {
      room.markAbsent("b", droppedAt);
      await room.syncNextAlarm();
    });
    const away = await runInDurableObject(stub, (room) =>
      (room as unknown as Spied).absentPlayers().map((r) => (r as { playerId: string }).playerId),
    );
    expect(away).toEqual(["b"]);
    expect((await inspect(stub)).alarm).toBe(droppedAt + 60_000); // the absence limit (60 s), not the match end
  });

  test("a room that comes back from a restart finds its absent players again", async () => {
    const { stub } = await parkedMatch(120);
    await connectAll(stub);
    await recording(stub, (room) => room.syncNextAlarm());
    const restartedAt = Date.now();
    await evictDurableObject(stub); // nobody has a socket, so everyone is away again
    const away = await runInDurableObject(
      stub,
      (_room, state) =>
        state.storage.sql.exec("SELECT COUNT(*) AS n FROM roster WHERE absent_since IS NOT NULL").toArray()[0].n,
    );
    expect(away).toBe(3);
    await recording(stub, (room) => room.syncNextAlarm());
    // The restarted room read the roster afresh and scheduled their forfeit, not just the end of the match.
    expect((await inspect(stub)).alarm).toBe(restartedAt + 60_000);
  });
});

describe("a transaction that fails", () => {
  test("leaves the room reading the rolled-back rows from the table, not from its copy", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", 0);
    const seen = await runInDurableObject(stub, (room, state) => {
      const r = room as unknown as Spied & {
        sql: SqlStorage;
        rosterCache: RosterCache;
        transact<T>(fn: () => T): T;
      };
      r.rosterRow("a"); // the row is in the room's copy
      expect(() =>
        r.transact(() => {
          startTrip(r.sql, r.rosterCache, "a", 3, 1, 2);
          throw new Error("a later statement fails");
        }),
      ).toThrow("a later statement fails");
      const stored = state.storage.sql.exec("SELECT travel_to FROM roster WHERE player_id = 'a'").one().travel_to;
      return { stored, read: (r.rosterRow("a") as { travelTo: number | null }).travelTo };
    });
    expect(seen).toEqual({ stored: null, read: null });
  });
});
