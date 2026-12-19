/**
 * Optional diagnostics, off unless `MATCH_STATS=1`. When on, each room counts what it did and logs one
 * `[match-stats]` line as the match ends (messages sent and received, Durable Object storage rows read and written,
 * in total and per SQL statement, trips, duels and rounds), and every D1 statement logs a `[d1] read` or `[d1] write` line. The load tests read these
 * lines to report what a game costs. Nothing here changes how the game behaves.
 */
export type StatsEnv = { MATCH_STATS?: string };

export const statsEnabled = (env: StatsEnv): boolean => env.MATCH_STATS === "1";

/** What a room has done so far. The counters are plain numbers and always kept; only the storage counting needs the switch. */
export class RoomStats {
  readonly startedAt = Date.now();
  wsReceived = 0;
  trips = 0;
  /** Nitros used. */
  nitros = 0;
  /** Arrivals into a building with nothing to pick up, whose row was not written. */
  arrivalWritesSkipped = 0;
  duels = 0;
  rounds = 0;
  private statements = 0;
  private readonly cursors: { sql: string; cursor: { rowsRead: number; rowsWritten: number } }[] = [];

  /** The storage with every SQL statement counted: its cursor is kept, and its rows are totalled when asked for. */
  wrap(storage: DurableObjectStorage): DurableObjectStorage {
    const sql = storage.sql;
    const exec = sql.exec.bind(sql);
    const countedSql = new Proxy(sql, {
      get: (target, prop) => {
        if (prop === "exec") {
          return (...args: Parameters<typeof exec>) => {
            const cursor = exec(...args);
            this.statements++;
            this.cursors.push({ sql: String(args[0]), cursor });
            return cursor;
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return new Proxy(storage, {
      get: (target, prop) => {
        if (prop === "sql") return countedSql;
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  /**
   * `alarms` is how often the room set and cleared its alarm: those writes do not go through SQL, so the statement
   * counters above never see them, yet each one is a row written (and billed). They are listed with the statements
   * and totalled in `alarmRowsWritten`; `storageRowsWritten` stays the SQL rows only.
   */
  summary(
    matchId: string,
    players: number,
    wsSent: number,
    now: number,
    alarms: { sets: number; deletes: number } = { sets: 0, deletes: 0 },
  ) {
    let rowsRead = 0;
    let rowsWritten = 0;
    // Per statement that read or wrote anything: how often it ran and the rows it read or wrote (as the runtime counts them).
    const writesBy: Record<string, { runs: number; rowsWritten: number }> = {};
    const readsBy: Record<string, { runs: number; rowsRead: number }> = {};
    for (const { sql, cursor } of this.cursors) {
      rowsRead += cursor.rowsRead;
      rowsWritten += cursor.rowsWritten;
      const key = statementKey(sql);
      if (cursor.rowsRead > 0) {
        const read = readsBy[key] ?? { runs: 0, rowsRead: 0 };
        readsBy[key] = { runs: read.runs + 1, rowsRead: read.rowsRead + cursor.rowsRead };
      }
      if (cursor.rowsWritten === 0) continue;
      const entry = writesBy[key] ?? { runs: 0, rowsWritten: 0 };
      writesBy[key] = { runs: entry.runs + 1, rowsWritten: entry.rowsWritten + cursor.rowsWritten };
    }
    if (alarms.sets > 0) writesBy["(alarm) setAlarm"] = { runs: alarms.sets, rowsWritten: alarms.sets };
    if (alarms.deletes > 0) writesBy["(alarm) deleteAlarm"] = { runs: alarms.deletes, rowsWritten: alarms.deletes };
    return {
      matchId,
      players,
      seconds: Math.round((now - this.startedAt) / 100) / 10,
      wsSent,
      wsReceived: this.wsReceived,
      storageStatements: this.statements,
      storageRowsRead: rowsRead,
      storageRowsWritten: rowsWritten,
      alarmRowsWritten: alarms.sets + alarms.deletes,
      writesBy,
      readsBy,
      trips: this.trips,
      nitros: this.nitros,
      arrivalWritesSkipped: this.arrivalWritesSkipped,
      duels: this.duels,
      rounds: this.rounds,
    };
  }
}

/** A statement's text with its whitespace collapsed, cut to 100 characters: enough to tell the room's statements apart. */
export function statementKey(sql: string): string {
  return sql.replace(/\s+/g, " ").trim().slice(0, 100);
}

/** Logs one line per D1 statement: a read or a write. */
export function logD1(env: StatsEnv, ...statements: string[]): void {
  if (!statsEnabled(env)) return;
  for (const sql of statements) console.log(`[d1] ${/^\s*select/i.test(sql) ? "read" : "write"}`);
}

/** Options for `drizzle(env.DB, ...)` that log each statement when the diagnostics are on. */
export function d1DrizzleOptions(env: StatsEnv): { logger?: { logQuery(query: string): void } } {
  return statsEnabled(env) ? { logger: { logQuery: (query) => logD1(env, query) } } : {};
}
