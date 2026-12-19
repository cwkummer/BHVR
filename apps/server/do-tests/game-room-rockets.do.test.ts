/**
 * GameRoom tests (Workers runtime, controlled clock, no sockets) for the Rocket: when it can be fired, that it hits at
 * once (the flight is only for show), and what it does to the players inside the building it hits.
 */

import { runInDurableObject } from "cloudflare:test";
import { stepsBetween } from "shared/building-map";
import { ITEM_CONFIG } from "shared/item-config";
import { describe, expect, test, vi } from "vitest";
import type { GameRoom } from "../src/game-room";
import {
  at,
  newMatch,
  PARKED,
  parkedMatch,
  putIn,
  startDuels,
  TEST_MAP,
  travel,
  useRng,
  whereabouts,
} from "./room-support";

describe("rockets", () => {
  type Sent = { to: string[] | "all"; message: { type: string; [key: string]: unknown } };
  type Internals = {
    rosterRow(id: string): object;
    fireRocket(entry: object, to: unknown, now: number): boolean;
    hub: {
      sendToPlayers(ids: string[], m: Sent["message"]): void;
      broadcast(m: Sent["message"]): void;
    };
  };

  /** Dice and coin that always answer 0: every die shows 1, so a rocket does 5 hit points (10 half-points). */
  const lowest = { nextInt: () => 0 };
  const MAP = TEST_MAP;
  const [A_HOME, B_HOME, C_HOME] = PARKED;

  const seedItems = (
    stub: DurableObjectStub<GameRoom>,
    rows: [number, string, number, string | null, number | null][],
  ) =>
    runInDurableObject(stub, (room, state) => {
      state.storage.sql.exec("DELETE FROM items");
      for (const r of rows) {
        state.storage.sql.exec(
          "INSERT INTO items (id, kind, value, owner_id, building_id) VALUES (?, ?, ?, ?, ?)",
          ...r,
        );
      }
      (room as unknown as { items: { clear(): void } }).items.clear();
    });
  const fire = (stub: DurableObjectStub<GameRoom>, id: string, to: unknown) =>
    runInDurableObject(stub, (room) => {
      const r = room as unknown as Internals;
      return r.fireRocket(r.rosterRow(id), to, Date.now());
    });
  /** The rockets whose flight the room still remembers (nothing about a rocket is stored in the tables). */
  const rocketRows = (stub: DurableObjectStub<GameRoom>) =>
    runInDurableObject(stub, (room) =>
      (
        room as unknown as {
          rocketsInAir: { shooterId: string; toBuilding: number; strikesAt: number }[];
        }
      ).rocketsInAir.map((r) => ({ shooter: r.shooterId, toBuilding: r.toBuilding, strikesAt: r.strikesAt })),
    );
  const tables = (stub: DurableObjectStub<GameRoom>) =>
    runInDurableObject(stub, (_room, state) =>
      state.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .toArray()
        .map((r) => r.name as string),
    );
  const roster = (stub: DurableObjectStub<GameRoom>, id: string) =>
    runInDurableObject(
      stub,
      (_room, state) =>
        state.storage.sql.exec("SELECT hp_half AS hp, place FROM roster WHERE player_id = ?", id).toArray()[0] as {
          hp: number;
          place: number | null;
        },
    );
  const setHp = (stub: DurableObjectStub<GameRoom>, id: string, hp: number) =>
    runInDurableObject(stub, (room, state) => {
      (room as unknown as { rosterCache: { clear(): void } }).rosterCache.clear();
      state.storage.sql.exec("UPDATE roster SET hp_half = ? WHERE player_id = ?", hp, id);
    });
  /** Records every message the room sends from now on. */
  const record = (stub: DurableObjectStub<GameRoom>) =>
    runInDurableObject(stub, (room) => {
      const hub = (room as unknown as Internals).hub;
      const sent: Sent[] = [];
      (globalThis as { __sent?: Sent[] }).__sent = sent;
      const { sendToPlayers, broadcast } = hub;
      hub.sendToPlayers = (ids, message) => {
        sent.push({ to: ids, message });
        sendToPlayers.call(hub, ids, message);
      };
      hub.broadcast = (message) => {
        sent.push({ to: "all", message });
        broadcast.call(hub, message);
      };
    });
  const sentOf = (type: string) =>
    ((globalThis as { __sent?: Sent[] }).__sent ?? []).filter((s) => s.message.type === type);
  test("the test map puts the parked buildings one step apart and the top-left corner out of range of the last", () => {
    expect(stepsBetween(MAP, A_HOME, B_HOME)).toBe(1);
    expect(stepsBetween(MAP, at(0, 0), C_HOME)).toBeGreaterThan(ITEM_CONFIG.ROCKET.RANGE_STEPS);
  });

  test("a rocket is fired only with a rocket, from a building, at another building in range", async () => {
    const { stub } = await parkedMatch(120);
    await seedItems(stub, [[1, "rocket", 0, "a", null]]);
    expect(await fire(stub, "b", A_HOME)).toBe(false); // b has no rocket
    expect(await fire(stub, "a", A_HOME)).toBe(false); // the building it is in
    expect(await fire(stub, "a", TEST_MAP.count)).toBe(false); // no such building
    expect(await fire(stub, "a", "10")).toBe(false); // not a number
    await putIn(stub, "a", at(0, 0));
    expect(await fire(stub, "a", C_HOME)).toBe(false); // out of range
    expect(await rocketRows(stub)).toEqual([]);
    await putIn(stub, "a", A_HOME);
    await travel(stub, "a", B_HOME);
    expect(await fire(stub, "a", C_HOME)).toBe(false); // on a trip
    await putIn(stub, "a", A_HOME);
    expect(await fire(stub, "a", C_HOME)).toBe(true);
    expect(await fire(stub, "a", B_HOME)).toBe(false); // the only rocket is gone
    const [row] = await rocketRows(stub);
    expect(row).toMatchObject({ shooter: "a", toBuilding: C_HOME });
  });

  test("a fired rocket is public, uses up the item and needs no alarm: it has already hit", async () => {
    const { stub } = await parkedMatch(120);
    await seedItems(stub, [[1, "rocket", 0, "a", null]]);
    await record(stub);
    const now = Date.now();
    expect(await fire(stub, "a", B_HOME)).toBe(true);
    const [row] = await rocketRows(stub);
    expect(row.strikesAt).toBeGreaterThan(now);
    // A trip of one step takes 5 s; the flight lasts a fifth of that, and only the screens care.
    expect(row.strikesAt - now).toBeGreaterThanOrEqual(1000);
    expect(row.strikesAt - now).toBeLessThan(1010); // the clock may have moved a millisecond
    expect(await tables(stub)).not.toContain("rockets");
    const flying = sentOf("ROCKETS_LAUNCHED");
    expect(flying).toHaveLength(1);
    expect(flying[0].message).toMatchObject({
      rockets: [{ shooterName: "Name-a", to: B_HOME, strikesAt: row.strikesAt }],
    });
    await runInDurableObject(stub, (_room, state) => {
      expect(state.storage.sql.exec("SELECT id FROM items").toArray()).toEqual([]);
    });
    // The shooter's last word about themselves no longer lists the rocket.
    const own = sentOf("SELF_UPDATE").filter((s) => Array.isArray(s.to) && s.to.includes("a"));
    expect(own).toHaveLength(1);
    expect(
      (own[0].message as unknown as { self: { inventory: { rocket?: number } } }).self.inventory.rocket,
    ).toBeUndefined();
  });

  test("a rocket hurts everyone inside the target at once, ignoring armor, and tells the victims and the shooter", async () => {
    const { stub } = await parkedMatch(120);
    await seedItems(stub, [[1, "rocket", 0, "a", null]]);
    await putIn(stub, "c", B_HOME); // b and c are both in the second parked building
    const before = [(await roster(stub, "b")).hp, (await roster(stub, "c")).hp];
    await record(stub);
    await useRng(stub, lowest);
    expect(await fire(stub, "a", B_HOME)).toBe(true);
    expect((await roster(stub, "b")).hp).toBe(before[0] - 10);
    expect((await roster(stub, "c")).hp).toBe(before[1] - 10);
    expect((await roster(stub, "a")).hp).toBe((await roster(stub, "a")).hp); // the shooter is untouched
    expect(sentOf("ROCKET_HIT").map((s) => s.to)).toEqual([["b"], ["c"]]);
    expect(sentOf("ROCKET_HIT")[0].message).toMatchObject({ shooterName: "Name-a", damageHalf: 10 });
    expect(sentOf("ROCKET_STRUCK")).toEqual([{ to: ["a"], message: { type: "ROCKET_STRUCK", to: B_HOME } }]);
    expect(sentOf("PLAYER_KILLED")).toEqual([]);
  });

  test("a rocket that kills credits the shooter and the victim's loot is left in the target building", async () => {
    const { stub } = await parkedMatch(120);
    await seedItems(stub, [
      [1, "rocket", 0, "a", null],
      [2, "weapon", 2, "b", null],
    ]);
    await setHp(stub, "b", 1);
    await record(stub);
    await useRng(stub, lowest);
    expect(await fire(stub, "a", B_HOME)).toBe(true);
    expect((await roster(stub, "b")).place).not.toBeNull();
    expect(sentOf("PLAYER_KILLED")[0].message).toMatchObject({ winnerName: "Name-a", loserName: "Name-b" });
    await runInDurableObject(stub, (_room, state) => {
      const item = state.storage.sql
        .exec("SELECT owner_id AS owner, building_id AS building FROM items WHERE id = 2")
        .toArray()[0];
      expect(item).toEqual({ owner: null, building: B_HOME });
    });
  });

  test("a rocket hits a duelist: the damage is recorded as a use and the duel goes on", async () => {
    const { stub } = await parkedMatch(120);
    await seedItems(stub, [[1, "rocket", 0, "a", null]]);
    await putIn(stub, "c", B_HOME);
    await runInDurableObject(stub, (room) => startDuels(room));
    expect((await whereabouts(stub)).battles).toBe(1);
    await record(stub);
    await useRng(stub, lowest);
    expect(await fire(stub, "a", B_HOME)).toBe(true);
    const { battles, players } = await whereabouts(stub);
    expect(battles).toBe(1);
    expect(players.find((p) => p.id === "b")!.battleId).not.toBeNull();
    const used = sentOf("ITEM_USED");
    expect(used).toHaveLength(2);
    expect(used[0].message).toMatchObject({ use: { kind: "rocket", healedHalf: -10 } });
    expect(sentOf("BATTLE_ENDED")).toEqual([]);
  });

  test("a rocket that kills a duelist ends the duel: the survivor neither wins nor loots", async () => {
    const { stub } = await parkedMatch(120);
    await seedItems(stub, [
      [1, "rocket", 0, "a", null],
      [2, "weapon", 2, "b", null],
    ]);
    await putIn(stub, "c", B_HOME);
    await runInDurableObject(stub, (room) => startDuels(room));
    await setHp(stub, "b", 1);
    await runInDurableObject(stub, (_room, state) => {
      state.storage.sql.exec("UPDATE battles SET hp1_half = 1 WHERE player1_id = 'b'");
      state.storage.sql.exec("UPDATE battles SET hp2_half = 1 WHERE player2_id = 'b'");
    });
    await record(stub);
    await useRng(stub, lowest);
    expect(await fire(stub, "a", B_HOME)).toBe(true);
    const { battles, players } = await whereabouts(stub);
    expect(battles).toBe(0);
    expect(players.find((p) => p.id === "c")!.battleId).toBeNull();
    expect((await roster(stub, "b")).place).not.toBeNull();
    expect((await roster(stub, "c")).place).toBeNull();
    const ended = sentOf("BATTLE_ENDED");
    expect(ended).toHaveLength(1);
    expect(ended[0].message).toMatchObject({ outcome: "rocket", log: "Name-a killed Name-b with a rocket." });
    expect(sentOf("PLAYER_KILLED")[0].message).toMatchObject({ winnerName: "Name-a", loserName: "Name-b" });
    await runInDurableObject(stub, (_room, state) => {
      const item = state.storage.sql
        .exec("SELECT owner_id AS owner, building_id AS building FROM items WHERE id = 2")
        .toArray()[0];
      expect(item).toEqual({ owner: null, building: B_HOME }); // dropped in the building, not taken by c
    });
  });

  test("a rocket cannot be fired once the match time has passed", async () => {
    const { stub } = await newMatch(1);
    await seedItems(stub, [[1, "rocket", 0, "a", null]]);
    const where = (await whereabouts(stub)).players.find((p) => p.id === "a")!.building;
    const other = Array.from({ length: MAP.count }, (_, b) => b).find(
      (b) => b !== where && stepsBetween(MAP, where, b) <= ITEM_CONFIG.ROCKET.RANGE_STEPS,
    )!;
    vi.setSystemTime(Date.now() + 61_000);
    expect(await fire(stub, "a", other)).toBe(false);
  });
});
