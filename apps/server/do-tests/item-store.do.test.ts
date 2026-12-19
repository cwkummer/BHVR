/**
 * The room's item store against a real Durable Object SQLite: what it writes, what its in-memory copy answers, and
 * that the two never disagree (SQLite is the source of truth, and a restart rebuilds the copy from it).
 */
import { runInDurableObject } from "cloudflare:test";
import { ITEM_KINDS } from "shared/item-config";
import { describe, expect, test } from "vitest";
import { ITEM_SQL, ItemStore } from "../src/room/item-store";
import type { ItemRow } from "../src/room/items";
import { newMatch } from "./room-support";

type Stored = { id: number; kind: string; value: number; owner_id: string | null; building_id: number | null };

/** Runs `body` with an empty items table and a store on it, and returns what the table holds afterwards. */
async function withStore<T>(body: (store: ItemStore, table: () => Stored[]) => T) {
  const { stub } = await newMatch(60);
  return runInDurableObject(stub, (_room, state) => {
    state.storage.sql.exec("DELETE FROM items");
    const table = () => state.storage.sql.exec("SELECT * FROM items ORDER BY id").toArray() as Stored[];
    return body(new ItemStore(state.storage.sql), table);
  });
}

const item = (id: number, over: Partial<ItemRow> = {}): ItemRow => ({
  id,
  kind: ITEM_KINDS[id % ITEM_KINDS.length],
  value: id,
  ownerId: null,
  buildingId: id % 5,
  ...over,
});

describe("the item store", () => {
  test("inserting more rows than fit in one statement writes them all, and the copy matches the table", async () => {
    await withStore((store, table) => {
      const items = Array.from({ length: 45 }, (_, n) => item(n + 1));
      store.insertAll(items);
      expect(table()).toHaveLength(45);
      const fresh = new ItemStore((store as unknown as { sql: SqlStorage }).sql); // reads the table, not the copy
      expect(fresh.inBuilding(3).map((i) => i.id)).toEqual(store.inBuilding(3).map((i) => i.id));
      expect(store.inBuilding(0)).toEqual(items.filter((i) => i.buildingId === 0));
    });
  });

  test("giving, dropping and removing change the table and the answers together", async () => {
    await withStore((store, table) => {
      store.insertAll([item(1, { buildingId: 2 }), item(2, { buildingId: 2 }), item(3, { buildingId: 4 })]);

      store.give(1, "p1");
      expect(store.ownedBy("p1").map((i) => i.id)).toEqual([1]);
      expect(store.inBuilding(2).map((i) => i.id)).toEqual([2]);
      expect(table().find((r) => r.id === 1)).toMatchObject({ owner_id: "p1", building_id: null });

      store.drop(1, 4, 500);
      expect(store.ownedBy("p1")).toEqual([]);
      expect(
        store
          .inBuilding(4)
          .map((i) => i.id)
          .sort(),
      ).toEqual([1, 3]);
      expect(table().find((r) => r.id === 1)).toMatchObject({ owner_id: null, building_id: 4 });

      store.remove(3);
      expect(store.inBuilding(4).map((i) => i.id)).toEqual([1]);
      expect(table().map((r) => r.id)).toEqual([1, 2]);
    });
  });

  test("clearing the copy makes the next question read the table again", async () => {
    await withStore((store, table) => {
      store.insertAll([item(1, { buildingId: 2 })]);
      store.clear();
      // A row changed behind the store's back is seen after the copy is dropped, not before.
      (store as unknown as { sql: SqlStorage }).sql.exec(ITEM_SQL.give, "p9", 1);
      expect(table()[0]).toMatchObject({ owner_id: "p9" });
      expect(store.ownedBy("p9").map((i) => i.id)).toEqual([1]);
    });
  });

  test("an item that does not exist is ignored", async () => {
    await withStore((store, table) => {
      store.insertAll([item(1)]);
      store.give(99, "p1");
      store.drop(99, 1, 500);
      store.remove(99);
      expect(table().map((r) => r.id)).toEqual([1]);
      expect(store.ownedBy("p1")).toEqual([]);
    });
  });
});
