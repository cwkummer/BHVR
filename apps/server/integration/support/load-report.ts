/**
 * The measurements behind the full-match load test's report: how late trips and rounds reached the players, how long each
 * match ran, and what the rooms counted themselves (`[match-stats]` lines, see `src/match-stats.ts`). Kept apart from the
 * test so it reads as the run and its checks.
 */
import type { ServerMessage } from "shared/protocol";
import type { GameClient } from "./client";

/** How long after its arrival time each trip's arrival reached the player (the test and the Worker share a clock). */
export function arrivalLateness(c: GameClient): number[] {
  const late: number[] = [];
  const trips = new Map<string, number>();
  c.messages.forEach((m, i) => {
    // A reconnect starts afresh: an arrival missed while offline must not be matched with a later message.
    if (m.type === "SYNC_STATE") trips.clear();
    if (m.type === "SELF_UPDATE" && m.self.trip) trips.set(`${m.self.trip.to}`, m.self.trip.arrivesAt);
    if (m.type === "SELF_UPDATE" && m.self.buildingId !== null) {
      const due = trips.get(`${m.self.buildingId}`);
      if (due !== undefined) {
        late.push(c.receivedAt[i] - due);
        trips.delete(`${m.self.buildingId}`);
      }
    }
  });
  return late;
}

/** How late each round resolved after its deadline plus the grace period `graceMs`, as seen by one client. */
export function roundLateness(c: GameClient, graceMs: number): number[] {
  const deadline = new Map<string, number>();
  const late: number[] = [];
  for (const m of c.messages as ServerMessage[]) {
    if (m.type === "BATTLE_STARTED") deadline.set(m.battle.id, m.battle.roundEndsAt);
    if (m.type === "SYNC_STATE" && m.battle) deadline.set(m.battle.id, m.battle.roundEndsAt);
    if (m.type === "ROUND_RESOLVED") {
      const due = deadline.get(m.battleId);
      if (due !== undefined) late.push(m.serverNow - (due + graceMs));
      if (m.next) deadline.set(m.battleId, m.next.endsAt);
    }
  }
  return late;
}

/** When the first of a match's players heard that it was over (epoch ms), or undefined if none did. */
export function firstGameOverAt(members: GameClient[]): number | undefined {
  const times = members.flatMap((c) => {
    const i = c.messages.findIndex((m) => m.type === "GAME_OVER");
    return i < 0 ? [] : [c.receivedAt[i]];
  });
  return times.length === 0 ? undefined : Math.min(...times);
}

/** The numbers each room logs as its match ends (`[match-stats]`). */
export type RoomSummary = Record<
  | "wsSent"
  | "wsReceived"
  | "storageStatements"
  | "storageRowsRead"
  | "storageRowsWritten"
  | "alarmRowsWritten"
  | "trips"
  | "duels"
  | "rounds"
  | "seconds",
  number
> & {
  writesBy?: Record<string, { runs: number; rowsWritten: number }>;
  readsBy?: Record<string, { runs: number; rowsRead: number }>;
};

/** Every `[match-stats]` summary in the Worker's log. */
export function roomSummaries(logs: string): RoomSummary[] {
  return [...logs.matchAll(/\[match-stats\] (\{.*\})/g)].map((m) => JSON.parse(m[1]) as RoomSummary);
}

/** Runs and rows per SQL statement, totalled over the matches. */
export type PerStatement = Map<string, { runs: number; rows: number }>;

/** Rows written and rows read per statement, totalled over the summaries. */
export function rowsByStatement(summaries: RoomSummary[]): { writesBy: PerStatement; readsBy: PerStatement } {
  const writesBy: PerStatement = new Map();
  const readsBy: PerStatement = new Map();
  const add = (into: PerStatement, sql: string, runs: number, n: number) => {
    const total = into.get(sql) ?? { runs: 0, rows: 0 };
    into.set(sql, { runs: total.runs + runs, rows: total.rows + n });
  };
  for (const s of summaries) {
    for (const [sql, w] of Object.entries(s.writesBy ?? {})) add(writesBy, sql, w.runs, w.rowsWritten);
    for (const [sql, r] of Object.entries(s.readsBy ?? {})) add(readsBy, sql, r.runs, r.rowsRead);
  }
  return { writesBy, readsBy };
}

/** The report's table of one `PerStatement`, most rows first, as per-game averages over `games` matches. */
export function perStatementLines(what: string, by: PerStatement, games: number): string[] {
  const perGame = (n: number) => (games === 0 ? 0 : Math.round(n / games));
  return [
    `    ${what} by statement (per game: rows, runs, rows per run):`,
    ...[...by]
      .sort((a, b) => b[1].rows - a[1].rows)
      .map(
        ([sql, w]) =>
          `      ${String(perGame(w.rows)).padStart(6)} ${String(perGame(w.runs)).padStart(6)} ${(w.rows / w.runs).toFixed(1).padStart(5)}  ${sql}`,
      ),
  ];
}
