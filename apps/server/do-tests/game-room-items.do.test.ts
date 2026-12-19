/**
 * GameRoom tests (Workers runtime, controlled clock, no sockets) for the match's loot: where items are placed, found,
 * carried and dropped.
 */

import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, test, vi } from "vitest";
import { seededRandom } from "../src/duel/random";
import type { GameRoom } from "../src/game-room";
import {
  at,
  forgetRosterRows,
  newMatch,
  PARKED,
  parkedMatch,
  putIn,
  TEST_MAP,
  travel,
  useRng,
  whereabouts,
} from "./room-support";

describe("items", () => {
  type ItemRowSql = { id: number; kind: string; value: number; owner: string | null; building: number | null };
  type ItemSeed = [id: number, kind: string, value: number, owner: string | null, building: number | null];
  type ItemInternals = {
    rng: { nextInt(n: number): number };
    rosterRow(id: string): object;
    useItem(entry: object, msg: object): void;
    recordDuelAction(entry: object, msg: object): void;
    shareOutItemsInTx(loser: string, building: number, winner: string | null, arriver: string | null): unknown;
    eliminateInTx(id: string, now: number): unknown;
  };
  /** Dice and coin that always answer 0: the first fighter in the duel goes first and every roll is a 1, so each hit does the least (1 half-point). */
  const noDamage = { nextInt: () => 0 };

  /** Replaces the match's loot with exactly these items (the room keeps a copy, which is dropped). */
  const seedItems = (stub: DurableObjectStub<GameRoom>, rows: ItemSeed[]) =>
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
  const itemRows = (stub: DurableObjectStub<GameRoom>) =>
    runInDurableObject(
      stub,
      (_room, state) =>
        state.storage.sql
          .exec("SELECT id, kind, value, owner_id AS owner, building_id AS building FROM items ORDER BY id")
          .toArray() as ItemRowSql[],
    );
  const ownedBy = async (stub: DurableObjectStub<GameRoom>, owner: string) =>
    (await itemRows(stub)).filter((i) => i.owner === owner).map((i) => i.id);
  const inBuilding = async (stub: DurableObjectStub<GameRoom>, building: number) =>
    (await itemRows(stub)).filter((i) => i.building === building).map((i) => i.id);
  const setBonuses = (stub: DurableObjectStub<GameRoom>, id: string, weapon: number, armor: number) =>
    runInDurableObject(stub, (room, state) => {
      forgetRosterRows(room);
      state.storage.sql.exec(
        "UPDATE roster SET weapon_bonus = ?, armor_bonus = ? WHERE player_id = ?",
        weapon,
        armor,
        id,
      );
    });
  const bonusesOf = (stub: DurableObjectStub<GameRoom>, id: string) =>
    runInDurableObject(
      stub,
      (_room, state) =>
        state.storage.sql
          .exec("SELECT weapon_bonus AS weapon, armor_bonus AS armor FROM roster WHERE player_id = ?", id)
          .toArray()[0] as { weapon: number; armor: number },
    );
  const battleRow = (stub: DurableObjectStub<GameRoom>) =>
    runInDurableObject(
      stub,
      (_room, state) =>
        state.storage.sql.exec("SELECT * FROM battles").toArray()[0] as
          | Record<string, string | number | null>
          | undefined,
    );

  /** `id` leaves for building `to` and the alarm completes the trip. */
  async function arrive(stub: DurableObjectStub<GameRoom>, id: string, to: number) {
    await travel(stub, id, to);
    const { arrivesAt } = (await whereabouts(stub)).players.find((p) => p.id === id)!;
    vi.setSystemTime(arrivesAt);
    await runDurableObjectAlarm(stub);
  }

  test("every building starts with up to one piece of gear and one consumable, in a table that is WITHOUT ROWID and has no index", async () => {
    const { stub } = await newMatch(120);
    const rows = await itemRows(stub);
    const map = TEST_MAP;
    // Each slot is rolled separately (75% each), so a building holds nothing, one item or both: gear first, then the consumable.
    expect(rows.length).toBeLessThanOrEqual(2 * map.count);
    expect(rows.map((r) => r.id)).toEqual(Array.from({ length: rows.length }, (_, i) => i + 1));
    for (let b = 0; b < map.count; b++) {
      const here = rows.filter((r) => r.building === b);
      const gearFirst = here.map((r) => r.kind === "weapon" || r.kind === "armor");
      expect(gearFirst.length).toBeLessThanOrEqual(2);
      expect(gearFirst.filter(Boolean).length).toBeLessThanOrEqual(1);
      expect(gearFirst).toEqual([...gearFirst].sort((x, y) => Number(y) - Number(x)));
      expect(here.every((r) => r.owner === null)).toBe(true);
    }
    for (const r of rows) {
      if (r.kind === "weapon") expect([1, 2, 3]).toContain(r.value);
      else if (r.kind === "armor") expect([1, 2]).toContain(r.value);
      else expect(r.value).toBe(0);
    }
    const { definition, indexes } = await runInDurableObject(stub, (_room, state) => ({
      definition: (
        state.storage.sql.exec("SELECT sql FROM sqlite_master WHERE name = 'items'").toArray()[0] as { sql: string }
      ).sql,
      indexes: state.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'items' AND name NOT LIKE 'sqlite_%'")
        .toArray(),
    }));
    expect(definition).toMatch(/WITHOUT ROWID/i);
    expect(indexes).toEqual([]);
  });

  test("nobody is given the loot of the building they start in; arriving later takes it", async () => {
    const { stub } = await parkedMatch(120);
    await seedItems(stub, [
      [1, "armor", 2, null, 9], // where a stands
      [2, "armor", 1, null, 5],
      [3, "haste", 0, null, 5],
    ]);
    await arrive(stub, "a", at(1, 1));
    expect(await ownedBy(stub, "a")).toEqual([2, 3]);
    expect(await inBuilding(stub, 9)).toEqual([1]);
    expect(await bonusesOf(stub, "a")).toEqual({ weapon: 0, armor: 1 });
    // Going back to the first building now takes what was left there.
    await arrive(stub, "a", PARKED[0]);
    expect(await ownedBy(stub, "a")).toEqual([1, 2, 3]);
    expect(await bonusesOf(stub, "a")).toEqual({ weapon: 0, armor: 3 });
  });

  test("what would pass a bonus or a stack stays in the building", async () => {
    const { stub } = await parkedMatch(120);
    await setBonuses(stub, "a", 6, 0);
    await seedItems(stub, [
      [1, "weapon", 3, null, 5],
      [2, "weapon", 1, null, 5],
      [3, "chicken", 0, "a", null],
      [4, "chicken", 0, "a", null],
      [5, "chicken", 0, null, 5],
    ]);
    await arrive(stub, "a", at(1, 1));
    expect(await inBuilding(stub, 5)).toEqual([1, 5]); // +3 would make 9; a third chicken does not fit (2 at most)
    expect(await ownedBy(stub, "a")).toEqual([2, 3, 4]);
    expect(await bonusesOf(stub, "a")).toEqual({ weapon: 7, armor: 0 });
  });

  test("an arrival that starts a duel does not take the loot: a duel comes first", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "b", at(1, 1), Date.now() - 1_000); // b is waiting there
    await seedItems(stub, [
      [1, "weapon", 2, null, 5],
      [2, "haste", 0, null, 5],
    ]);
    await arrive(stub, "a", at(1, 1));
    const battle = await battleRow(stub);
    expect(battle).toMatchObject({ building_id: 5, arriver_id: "a", uses_json: "[]" });
    expect(await inBuilding(stub, 5)).toEqual([1, 2]);
    expect(await bonusesOf(stub, "a")).toEqual({ weapon: 0, armor: 0 });
  });

  test("the winner who arrived takes the building's loot first, then what is drawn from the loser; a drawn item that does not fit is left behind and the rest is lost", async () => {
    const { stub } = await parkedMatch(120);
    await setBonuses(stub, "a", 6, 0);
    await seedItems(stub, [
      [1, "armor", 2, null, 5], // lying in the building
      [2, "weapon", 3, "b", null], // the loser's weapon: a would pass +7
      [3, "armor", 1, "b", null],
      [4, "haste", 0, "b", null],
      [5, "chicken", 0, "b", null],
      [6, "heal_minor", 0, "b", null],
    ]);
    await runInDurableObject(stub, (room, state) => {
      const r = room as unknown as ItemInternals;
      r.rng = seededRandom(1);
      state.storage.transactionSync(() => r.shareOutItemsInTx("b", 5, "a", "a"));
    });
    const mine = await ownedBy(stub, "a");
    expect(mine).toContain(1); // the loot that was in the building
    expect(mine).toContain(3); // the loser's only armor
    expect(mine).not.toContain(2); // the weapon would overcap, so it stays in the building
    expect(mine.filter((id) => id >= 4)).toHaveLength(2); // two of the three consumables
    // The consumable that was not drawn is lost: not taken, not left in the building, and out of reach on b's row.
    const lost = (await ownedBy(stub, "b"))[0];
    expect(await ownedBy(stub, "b")).toHaveLength(1);
    expect(lost).toBeGreaterThanOrEqual(4);
    expect(mine).not.toContain(lost);
    expect(await inBuilding(stub, 5)).toEqual([2]); // only the drawn weapon that did not fit
    expect(await bonusesOf(stub, "a")).toEqual({ weapon: 6, armor: 3 });
  });

  test("a winner who did not arrive leaves the building's own loot alone", async () => {
    const { stub } = await parkedMatch(120);
    await seedItems(stub, [
      [1, "armor", 2, null, 5],
      [2, "haste", 0, "b", null],
    ]);
    await runInDurableObject(stub, (room, state) => {
      const r = room as unknown as ItemInternals;
      r.rng = seededRandom(1);
      state.storage.transactionSync(() => r.shareOutItemsInTx("b", 5, "a", null));
    });
    expect(await ownedBy(stub, "a")).toEqual([2]);
    expect(await inBuilding(stub, 5)).toEqual([1]);
  });

  test("a player who forfeits leaves what is drawn from their items in the building, the rest is lost; the last elimination moves nothing", async () => {
    const { stub } = await parkedMatch(120);
    await seedItems(stub, [
      [1, "weapon", 2, "a", null],
      [2, "haste", 0, "a", null],
      [3, "chicken", 0, "b", null],
    ]);
    await runInDurableObject(stub, (room, state) => {
      state.storage.transactionSync(() => (room as unknown as ItemInternals).eliminateInTx("a", Date.now()));
    });
    expect(await inBuilding(stub, 9)).toEqual([1, 2]); // a was in building 9
    expect(await ownedBy(stub, "b")).toEqual([3]);
    // Two are left: b going out now ends the match, and nobody can use what b held, so it is not moved.
    await runInDurableObject(stub, (room, state) => {
      state.storage.transactionSync(() => (room as unknown as ItemInternals).eliminateInTx("b", Date.now()));
    });
    expect(await ownedBy(stub, "b")).toEqual([3]);
  });

  test("using items in a duel: a heal works at once, one item a round, haste decides who strikes first, chicken leaves the duel", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "b", at(1, 1), Date.now() - 1_000);
    await runInDurableObject(stub, (room, state) => {
      forgetRosterRows(room);
      state.storage.sql.exec("UPDATE roster SET hp_half = 20 WHERE player_id = 'a'"); // a is hurt: 10 of 34 hit points
    });
    await seedItems(stub, [
      [1, "heal_minor", 0, "a", null],
      [2, "haste", 0, "a", null],
      [3, "chicken", 0, "a", null],
      [4, "haste", 0, "b", null],
    ]);
    await arrive(stub, "a", at(1, 1));
    await useRng(stub, noDamage);
    const use = async (kind: string, round = 1) => {
      const battle = (await battleRow(stub))!;
      await runInDurableObject(stub, (room) => {
        const r = room as unknown as ItemInternals;
        r.useItem(r.rosterRow("a"), { type: "USE_ITEM", battleId: battle.id, round, kind });
      });
    };

    // Round 1: a heals. Three fours make 12 hit points, 24 half-points: 20 + 24 = 44.
    await useRng(stub, { nextInt: () => 3 });
    await use("heal_minor", 2); // a round that is not the current one is ignored
    expect(await ownedBy(stub, "a")).toEqual([1, 2, 3]);
    await use("heal_minor");
    expect((await battleRow(stub))!.hp2_half).toBe(44); // a arrived last, so a is the second fighter
    expect(JSON.parse((await battleRow(stub))!.uses_json as string)).toEqual([
      { playerId: "a", kind: "heal_minor", healedHalf: 24, hpHalf: 44 },
    ]);
    expect(await ownedBy(stub, "a")).toEqual([2, 3]);
    await use("haste"); // a second item in the same round is refused and kept
    expect(await ownedBy(stub, "a")).toEqual([2, 3]);
    await useRng(stub, noDamage);
    vi.setSystemTime(Date.now() + 3_100);
    await runDurableObjectAlarm(stub);
    let battle = (await battleRow(stub))!;
    expect(battle).toMatchObject({ round: 2, uses_json: "[]", hp2_half: 43 }); // the heal, then one half-point of damage
    const rounds = JSON.parse(battle.rounds_json as string);
    expect(rounds[0].uses).toEqual([{ playerId: "a", kind: "heal_minor", healedHalf: 24, hpHalf: 44 }]);
    expect(rounds[0].attacks.every((x: object) => !("attackRoll" in x))).toBe(true);

    // Round 2: haste makes a strike first (b is the first fighter, so the coin would have given b the first attack).
    await use("haste", 2);
    vi.setSystemTime(Date.now() + 3_100);
    await runDurableObjectAlarm(stub);
    battle = (await battleRow(stub))!;
    expect(JSON.parse(battle.rounds_json as string)[1]).toMatchObject({
      firstAttackerId: "a",
      uses: [{ kind: "haste" }],
    });

    // Round 3: chicken. a is out of the duel without being hit, on a trip to a neighbouring building.
    await use("chicken", 3);
    vi.setSystemTime(Date.now() + 3_100);
    await runDurableObjectAlarm(stub);
    expect(await battleRow(stub)).toBeUndefined();
    const a = (await whereabouts(stub)).players.find((p) => p.id === "a")!;
    expect(a.travelTo).not.toBeNull();
    expect(a.hp).toBe(42); // 44 after the heal, 1 lost in each of rounds 1 and 2, nothing in the chicken round
    expect(await ownedBy(stub, "a")).toEqual([]);
  });

  test("haste locks Attack in and chicken locks Flee in: a later choice in the same round is ignored", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "b", at(1, 1), Date.now() - 1_000);
    await seedItems(stub, [
      [1, "haste", 0, "a", null],
      [2, "chicken", 0, "b", null],
    ]);
    await arrive(stub, "a", at(1, 1));
    await runInDurableObject(stub, (_room, state) => {
      state.storage.sql.exec("UPDATE battles SET round = 3"); // Flee opens in round 3
    });
    const act = async (id: string, action: string) => {
      const battle = (await battleRow(stub))!;
      await runInDurableObject(stub, (room) => {
        const r = room as unknown as ItemInternals;
        r.recordDuelAction(r.rosterRow(id), { type: "DUEL_ACTION", battleId: battle.id, round: 3, action });
      });
    };
    const use = async (id: string, kind: string) => {
      const battle = (await battleRow(stub))!;
      await runInDurableObject(stub, (room) => {
        const r = room as unknown as ItemInternals;
        r.useItem(r.rosterRow(id), { type: "USE_ITEM", battleId: battle.id, round: 3, kind });
      });
    };
    await act("a", "FLEE");
    expect((await battleRow(stub))!.action2).toBe("FLEE"); // a arrived last, so a is the second fighter
    await use("a", "haste");
    expect((await battleRow(stub))!.action2).toBe("ATTACK"); // haste writes Attack over the earlier choice
    await act("a", "FLEE");
    expect((await battleRow(stub))!.action2).toBe("ATTACK"); // and a later change is ignored
    await use("b", "chicken");
    expect((await battleRow(stub))!.action1).toBe("FLEE");
    await act("b", "ATTACK");
    expect((await battleRow(stub))!.action1).toBe("FLEE");
  });

  test("a choice of Attack over an empty choice is not written, but Attack over Flee is", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "b", at(1, 1), Date.now() - 1_000);
    await arrive(stub, "a", at(1, 1));
    await runInDurableObject(stub, (_room, state) => {
      state.storage.sql.exec("UPDATE battles SET round = 3"); // Flee opens in round 3
    });
    const battle = (await battleRow(stub))!;
    const act = (action: string) =>
      runInDurableObject(stub, (room) => {
        const r = room as unknown as ItemInternals;
        r.recordDuelAction(r.rosterRow("a"), { type: "DUEL_ACTION", battleId: battle.id, round: 3, action });
      });
    await act("ATTACK");
    expect((await battleRow(stub))!.action2).toBeNull(); // no choice already means Attack
    await act("FLEE");
    expect((await battleRow(stub))!.action2).toBe("FLEE");
    await act("ATTACK");
    expect((await battleRow(stub))!.action2).toBe("ATTACK"); // a change back to Attack must be stored
  });

  test("a choice to Flee is refused before round 3, but a chicken works in round 1", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "b", at(1, 1), Date.now() - 1_000);
    await seedItems(stub, [[1, "chicken", 0, "a", null]]);
    await arrive(stub, "a", at(1, 1));
    const battle = (await battleRow(stub))!;
    await runInDurableObject(stub, (room) => {
      const r = room as unknown as ItemInternals;
      r.recordDuelAction(r.rosterRow("a"), { type: "DUEL_ACTION", battleId: battle.id, round: 1, action: "FLEE" });
    });
    expect((await battleRow(stub))!.action2).toBeNull();
    await runInDurableObject(stub, (room) => {
      const r = room as unknown as ItemInternals;
      r.useItem(r.rosterRow("a"), { type: "USE_ITEM", battleId: battle.id, round: 1, kind: "chicken" });
    });
    expect((await battleRow(stub))!.action2).toBe("FLEE");
  });

  test("a heal at full health is refused and the item is kept; an item the player does not have does nothing", async () => {
    const { stub } = await parkedMatch(120);
    await putIn(stub, "b", at(1, 1), Date.now() - 1_000);
    await seedItems(stub, [[1, "heal_large", 0, "a", null]]);
    await arrive(stub, "a", at(1, 1));
    const battle = (await battleRow(stub))!;
    await runInDurableObject(stub, (room) => {
      const r = room as unknown as ItemInternals;
      r.useItem(r.rosterRow("a"), { type: "USE_ITEM", battleId: battle.id, round: 1, kind: "heal_large" });
      r.useItem(r.rosterRow("a"), { type: "USE_ITEM", battleId: battle.id, round: 1, kind: "chicken" });
      r.useItem(r.rosterRow("a"), { type: "USE_ITEM", battleId: battle.id, round: 1, kind: "not-an-item" });
    });
    expect(await ownedBy(stub, "a")).toEqual([1]);
    expect((await battleRow(stub))!.uses_json).toBe("[]");
  });

  test("a room that was evicted keeps its items", async () => {
    const { stub } = await newMatch(120);
    const before = await itemRows(stub);
    await evictDurableObject(stub);
    expect(await itemRows(stub)).toEqual(before);
  });
});
