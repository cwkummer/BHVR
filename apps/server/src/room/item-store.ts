/**
 * The match's items in the room's SQLite (`items` table, see `db/do-schema.ts`), with a copy in memory. There is one row
 * per item and the table has no index, so asking SQLite "what is in building 7" would read every row each time and rows
 * read are billed; the copy answers those questions, is filled by one read of the whole table the first time it is
 * needed (again after a restart), and every write goes to SQLite and the copy together. SQLite stays the source of truth.
 * The statements are exported so a test can compare the table with what the store answers.
 */
import type { ItemKind } from "shared/item-config";
import type { ItemRow } from "./items";

type Row = Record<string, SqlStorageValue>;

export const ITEM_SQL = {
  all: "SELECT id, kind, value, owner_id, building_id, dropped_at FROM items",
  give: "UPDATE items SET owner_id = ?, building_id = NULL WHERE id = ?",
  drop: "UPDATE items SET owner_id = NULL, building_id = ?, dropped_at = ? WHERE id = ?",
  remove: "DELETE FROM items WHERE id = ?",
} as const;

/** Rows per INSERT: SQLite in a Durable Object accepts at most 100 bound parameters, and each row takes five. */
const ROWS_PER_INSERT = 20;
const insertSql = (rows: number) =>
  `INSERT INTO items (id, kind, value, owner_id, building_id) VALUES ${Array.from({ length: rows }, () => "(?, ?, ?, ?, ?)").join(", ")}`;

const toItem = (r: Row): ItemRow => ({
  id: r.id as number,
  kind: r.kind as ItemKind,
  value: r.value as number,
  ownerId: r.owner_id as string | null,
  buildingId: r.building_id as number | null,
  droppedAt: r.dropped_at as number,
});

export class ItemStore {
  private items: Map<number, ItemRow> | null = null;

  constructor(private readonly sql: SqlStorage) {}

  private all(): Map<number, ItemRow> {
    if (!this.items) {
      this.items = new Map();
      for (const r of this.sql.exec(ITEM_SQL.all).toArray()) this.items.set(r.id as number, toItem(r));
    }
    return this.items;
  }

  /** The items lying in a building; with `droppedBy`, only those that were there at that time (not put down later). */
  inBuilding(buildingId: number, droppedBy = Number.POSITIVE_INFINITY): ItemRow[] {
    return [...this.all().values()].filter((i) => i.buildingId === buildingId && (i.droppedAt ?? 0) <= droppedBy);
  }

  /** The items a player carries. */
  ownedBy(playerId: string): ItemRow[] {
    return [...this.all().values()].filter((i) => i.ownerId === playerId);
  }

  /** Writes the loot of a new match (call once, when the room is created). */
  insertAll(items: readonly ItemRow[]): void {
    for (let i = 0; i < items.length; i += ROWS_PER_INSERT) {
      const batch = items.slice(i, i + ROWS_PER_INSERT);
      this.sql.exec(insertSql(batch.length), ...batch.flatMap((x) => [x.id, x.kind, x.value, x.ownerId, x.buildingId]));
    }
    this.items = new Map(items.map((x) => [x.id, x]));
  }

  /** A player takes an item (it leaves its building). */
  give(id: number, playerId: string): void {
    this.sql.exec(ITEM_SQL.give, playerId, id);
    const item = this.all().get(id);
    if (item) this.all().set(id, { ...item, ownerId: playerId, buildingId: null });
  }

  /** An item is put down in a building at `at` (it leaves its owner, if it had one). */
  drop(id: number, buildingId: number, at: number): void {
    this.sql.exec(ITEM_SQL.drop, buildingId, at, id);
    const item = this.all().get(id);
    if (item) this.all().set(id, { ...item, ownerId: null, buildingId, droppedAt: at });
  }

  /** An item is used up. */
  remove(id: number): void {
    this.sql.exec(ITEM_SQL.remove, id);
    this.all().delete(id);
  }

  /** Forgets the copy (the next question reads the table again). */
  clear(): void {
    this.items = null;
  }
}
