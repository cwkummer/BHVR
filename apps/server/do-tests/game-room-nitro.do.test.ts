/**
 * GameRoom tests (Workers runtime, controlled clock, no sockets) for Nitro: who may use it, how it shortens the trips that
 * start while it runs and the trip under way, what is announced, and when it ends.
 */

import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, test } from "vitest";
import type { GameRoom } from "../src/game-room";
import { useFakeClock } from "./clock";
import { at, inspect, parkedMatch, putIn, recording, travel, whereabouts } from "./room-support";

const clock = useFakeClock();
const STEP_MS = 5_000; // MATCH_TRAVEL_STEP_MS of the test room
const NITRO_MS = 30_000; // MATCH_NITRO_MS of the test room

type Internals = {
  rosterRow(id: string): { nitroUntil: number };
  useNitro(entry: object, now: number): Promise<void>;
  activateNitro(entry: object, now: number): unknown;
};

const give = (stub: DurableObjectStub<GameRoom>, id: string, kind: string, count = 1) =>
  runInDurableObject(stub, (room, state) => {
    for (let i = 0; i < count; i++)
      state.storage.sql.exec(
        "INSERT INTO items (id, kind, value, owner_id, building_id) VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM items), ?, 0, ?, NULL)",
        kind,
        id,
      );
    (room as unknown as { items: { clear(): void } }).items.clear();
  });
const nitros = (stub: DurableObjectStub<GameRoom>, id: string) =>
  runInDurableObject(
    stub,
    (_room, state) =>
      state.storage.sql.exec("SELECT COUNT(*) AS n FROM items WHERE owner_id = ? AND kind = 'nitro'", id).one()
        .n as number,
  );
const useNitro = (stub: DurableObjectStub<GameRoom>, id: string) =>
  runInDurableObject(stub, async (room) => {
    const r = room as unknown as Internals;
    await r.useNitro(r.rosterRow(id), Date.now());
  });
/** What the room broadcasts to everyone while `body` runs (`recording` sees only the messages sent to named players). */
const broadcasts = async (stub: DurableObjectStub<GameRoom>, body: () => Promise<unknown>) => {
  const sent: { type: string; trips?: { arrivesAt: number }[] }[] = [];
  await runInDurableObject(stub, (room) => {
    const hub = (room as unknown as { hub: { broadcast(m: object): void } }).hub;
    const real = hub.broadcast.bind(hub);
    hub.broadcast = (m) => {
      sent.push(m as (typeof sent)[number]);
      real(m);
    };
  });
  await body();
  return sent;
};
const nitroUntil = (stub: DurableObjectStub<GameRoom>, id: string) =>
  runInDurableObject(stub, (room) => (room as unknown as Internals).rosterRow(id).nitroUntil);

describe("nitro", () => {
  test("is refused without a nitro, and uses one up with one, lasting NITRO_MS", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(0, 0));
    await useNitro(stub, "a");
    expect(await nitroUntil(stub, "a")).toBe(0);
    await give(stub, "a", "nitro", 2);
    await useNitro(stub, "a");
    expect(await nitroUntil(stub, "a")).toBe(Date.now() + NITRO_MS);
    expect(await nitros(stub, "a")).toBe(1);
  });

  test("is refused while one is active, and allowed again once it has run out", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(0, 0));
    await give(stub, "a", "nitro", 2);
    await useNitro(stub, "a");
    clock.advance(NITRO_MS - 1);
    await useNitro(stub, "a");
    expect(await nitros(stub, "a")).toBe(1);
    clock.advance(1);
    await useNitro(stub, "a");
    expect(await nitros(stub, "a")).toBe(0);
    expect(await nitroUntil(stub, "a")).toBe(Date.now() + NITRO_MS);
  });

  test("a trip that starts while it runs takes two thirds of the time, and a later one is normal again", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(0, 0));
    await give(stub, "a", "nitro");
    await useNitro(stub, "a");
    await travel(stub, "a", at(1, 0));
    let a = (await whereabouts(stub)).players.find((p) => p.id === "a")!;
    expect(a.arrivesAt - Date.now()).toBe(Math.round((STEP_MS * 2) / 3));
    clock.advance(NITRO_MS);
    await runDurableObjectAlarm(stub);
    await travel(stub, "a", at(0, 0));
    a = (await whereabouts(stub)).players.find((p) => p.id === "a")!;
    expect(a.arrivesAt - Date.now()).toBe(STEP_MS);
  });

  test("with Stealth it comes to normal speed", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(0, 0));
    await give(stub, "a", "nitro");
    await useNitro(stub, "a");
    await travel(stub, "a", at(1, 0), true);
    const a = (await whereabouts(stub)).players.find((p) => p.id === "a")!;
    expect(a.arrivesAt - Date.now()).toBe(STEP_MS);
  });

  test("used on a trip, it brings the arrival forward, announces the trip again and moves the alarm", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(0, 0));
    await give(stub, "a", "nitro");
    await travel(stub, "a", at(1, 0));
    clock.advance(1_500); // 3.5 s left of 5
    let messages: Awaited<ReturnType<typeof recording>>["messages"] = [];
    const sent = await broadcasts(stub, async () => {
      messages = (
        await recording(stub, async (room) => {
          const r = room as unknown as Internals;
          await r.useNitro(r.rosterRow("a"), Date.now());
        })
      ).messages;
    });
    const a = (await whereabouts(stub)).players.find((p) => p.id === "a")!;
    expect(a.arrivesAt - Date.now()).toBe(Math.round((3_500 * 2) / 3));
    expect((await inspect(stub)).alarm).toBe(a.arrivesAt);
    expect(sent.find((m) => m.type === "TRIPS_STARTED")?.trips?.[0].arrivesAt).toBe(a.arrivesAt);
    // The marker stays where it was: 30% of the way, before and after.
    const trip = (
      messages.find((m) => m.type === "SELF_UPDATE")!.self as { trip: { departedAt: number; arrivesAt: number } }
    ).trip;
    expect((Date.now() - trip.departedAt) / (trip.arrivesAt - trip.departedAt)).toBeCloseTo(0.3, 2);
    clock.advance(a.arrivesAt - Date.now());
    await runDurableObjectAlarm(stub);
    expect((await whereabouts(stub)).players.find((p) => p.id === "a")).toMatchObject({
      building: at(1, 0),
      travelTo: null,
    });
  });

  test("used on a stealth trip, the trip is not announced to anyone else", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "a", at(0, 0));
    await give(stub, "a", "nitro");
    await travel(stub, "a", at(1, 0), true);
    clock.advance(1_000);
    let messages: Awaited<ReturnType<typeof recording>>["messages"] = [];
    const sent = await broadcasts(stub, async () => {
      messages = (
        await recording(stub, async (room) => {
          const r = room as unknown as Internals;
          await r.useNitro(r.rosterRow("a"), Date.now());
        })
      ).messages;
    });
    expect(sent.some((m) => m.type === "TRIPS_STARTED")).toBe(false);
    expect(messages.some((m) => m.type === "SELF_UPDATE")).toBe(true);
    expect(messages.filter((m) => m.type === "SELF_UPDATE").every((m) => m.ids.join() === "a")).toBe(true);
  });

  test("cannot be used in a duel", async () => {
    const { stub } = await parkedMatch(120);
    await give(stub, "a", "nitro");
    await runInDurableObject(stub, async (room) => {
      const r = room as unknown as Internals & { rosterRow(id: string): { battleId: string | null } };
      const entry = { ...r.rosterRow("a"), battleId: "some-duel" };
      await r.useNitro(entry, Date.now());
    });
    expect(await nitros(stub, "a")).toBe(1);
  });
});
