/**
 * Repairs a room's SQLite after a restart or hibernation wake-up.
 */

import { eq } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { battles, roster } from "../db/do-schema";

/**
 * Removes active duels whose participants are no longer both in the match. A duel that is still running (or overdue)
 * keeps its row: the alarm settles it. The roster does not store duels (a player's duel is read from the battles
 * table), so removing the duel is all it takes. All writes happen in a single transaction.
 */
export function recoverRoomState(db: DrizzleSqliteDODatabase, storage: DurableObjectStorage): void {
  const rows = db.select({ id: roster.playerId, place: roster.place }).from(roster).all();
  const alive = new Set(rows.filter((r) => r.place === null).map((r) => r.id));
  const activeBattles = db.select().from(battles).where(eq(battles.status, "ACTIVE")).all();

  storage.transactionSync(() => {
    for (const b of activeBattles) {
      if (!(alive.has(b.player1Id) && alive.has(b.player2Id))) db.delete(battles).where(eq(battles.id, b.id)).run();
    }
  });
}
