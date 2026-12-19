/**
 * The optional per-match diagnostics (`MATCH_STATS=1`): the switch, the D1 statement lines and the room's counters.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { d1DrizzleOptions, logD1, RoomStats, statsEnabled } from "../match-stats";

afterEach(() => {
  spyOn(console, "log").mockRestore();
});

describe("the switch", () => {
  test("is on only for MATCH_STATS=1", () => {
    expect(statsEnabled({ MATCH_STATS: "1" })).toBe(true);
    expect(statsEnabled({ MATCH_STATS: "0" })).toBe(false);
    expect(statsEnabled({ MATCH_STATS: "true" })).toBe(false);
    expect(statsEnabled({})).toBe(false);
  });
});

describe("D1 statement lines", () => {
  test("a select is a read and everything else a write, one line per statement", () => {
    const log = spyOn(console, "log").mockImplementation(() => undefined);
    logD1(
      { MATCH_STATS: "1" },
      "SELECT 1",
      "  select id from users",
      "UPDATE users SET a = 1",
      "INSERT INTO t VALUES (1)",
    );
    expect(log.mock.calls.map((c) => c[0])).toEqual(["[d1] read", "[d1] read", "[d1] write", "[d1] write"]);
  });

  test("nothing is logged when the switch is off", () => {
    const log = spyOn(console, "log").mockImplementation(() => undefined);
    logD1({}, "SELECT 1", "UPDATE users SET a = 1");
    expect(log).not.toHaveBeenCalled();
  });

  test("the drizzle options carry a logger only when the switch is on, and it logs each query", () => {
    expect(d1DrizzleOptions({})).toEqual({});
    const log = spyOn(console, "log").mockImplementation(() => undefined);
    const options = d1DrizzleOptions({ MATCH_STATS: "1" });
    options.logger?.logQuery("select * from users");
    options.logger?.logQuery("delete from users");
    expect(log.mock.calls.map((c) => c[0])).toEqual(["[d1] read", "[d1] write"]);
  });
});

describe("the room's counters", () => {
  const cursor = (rowsRead: number, rowsWritten: number) => ({ rowsRead, rowsWritten });
  const fakeStorage = () => {
    const calls: unknown[][] = [];
    const sql = {
      exec: (...args: unknown[]) => {
        calls.push(args);
        return calls.length === 1 ? cursor(5, 0) : cursor(2, 3);
      },
      databaseSize: 42,
      bump() {
        return 7;
      },
    };
    const storage = { sql, transactionSync: (fn: () => number) => fn(), id: "room" };
    return { storage: storage as unknown as DurableObjectStorage, calls };
  };

  test("every statement run through the wrapped storage is counted and its rows are totalled", () => {
    const stats = new RoomStats();
    const { storage, calls } = fakeStorage();
    const wrapped = stats.wrap(storage);
    wrapped.sql.exec("SELECT 1");
    wrapped.sql.exec("UPDATE t SET a = ?", 1);
    wrapped.sql.exec("UPDATE t\n  SET a = ?", 2);
    expect(calls).toEqual([["SELECT 1"], ["UPDATE t SET a = ?", 1], ["UPDATE t\n  SET a = ?", 2]]);
    stats.trips = 3;
    stats.duels = 2;
    stats.rounds = 5;
    stats.wsReceived = 9;
    const summary = stats.summary("na-1", 20, 100, stats.startedAt + 12_345);
    expect(summary).toEqual({
      matchId: "na-1",
      players: 20,
      seconds: 12.3,
      wsSent: 100,
      wsReceived: 9,
      storageStatements: 3,
      storageRowsRead: 9,
      storageRowsWritten: 6,
      alarmRowsWritten: 0,
      // Statements that wrote, keyed by their text with whitespace collapsed; reads are left out.
      writesBy: { "UPDATE t SET a = ?": { runs: 2, rowsWritten: 6 } },
      readsBy: { "SELECT 1": { runs: 1, rowsRead: 5 }, "UPDATE t SET a = ?": { runs: 2, rowsRead: 4 } },
      trips: 3,
      nitros: 0,
      arrivalWritesSkipped: 0,
      duels: 2,
      rounds: 5,
    });
  });

  test("alarm sets and clears are listed with the writes and totalled apart from the SQL rows", () => {
    const stats = new RoomStats();
    const summary = stats.summary("na-1", 20, 0, stats.startedAt, { sets: 5, deletes: 2 });
    expect(summary.alarmRowsWritten).toBe(7);
    expect(summary.storageRowsWritten).toBe(0);
    expect(summary.writesBy).toEqual({
      "(alarm) setAlarm": { runs: 5, rowsWritten: 5 },
      "(alarm) deleteAlarm": { runs: 2, rowsWritten: 2 },
    });
  });

  test("the wrapped storage still behaves like the real one for everything else", () => {
    const stats = new RoomStats();
    const { storage } = fakeStorage();
    const wrapped = stats.wrap(storage);
    expect(wrapped.sql.databaseSize).toBe(42);
    expect((wrapped.sql as unknown as { bump(): number }).bump()).toBe(7);
    expect(wrapped.transactionSync(() => 11)).toBe(11);
    expect((wrapped as unknown as { id: string }).id).toBe("room");
  });
});
