/**
 * Lobby tests that run inside the Workers runtime (see `vitest.config.mts`). They call the Durable Object directly
 * and control the clock, so they can reach states a real request cannot, such as an alarm firing on a lobby that was
 * never used or a match start that fails halfway. The test config (`vitest.config.mts`) allows at most 3 players per match, 2 to start and
 * a 15 second countdown; a silent player counts as gone after 3 seconds, as in the game.
 */
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { usernameKey } from "shared/username";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { d1Run, storageGet, storageGetAlarm, storageList } from "../src/cf-async";
import type { Lobby } from "../src/lobby";
import { LOBBY_STALE_MS } from "../src/lobby-config";
import { useFakeClock } from "./clock";

const COUNTDOWN_MS = Number(env.MATCH_START_WAIT_SECONDS) * 1_000;
const STATS = { attack: 5, defense: 4, stamina: 3, weaponBonus: 0, armorBonus: 0 };

let lobbyNumber = 0;
let userNumber = 0;
const clock = useFakeClock();
let START = 0;
beforeEach(() => {
  START = clock.start();
});

/** A lobby no other test has touched. */
const freshLobby = () => env.LOBBY.get(env.LOBBY.idFromName(`lobby-${++lobbyNumber}`));
/** A lobby with no countdown that waits for a full queue, for the tests of how a match is made: it starts as soon as the queue is full. */
const lobbyThatStartsWhenFull = async () => {
  const stub = freshLobby();
  await runInDurableObject(stub, (lobby) => {
    const holder = lobby as unknown as {
      config: { maxPlayers: number; minPlayers?: number; startWaitSeconds?: number };
    };
    holder.config = { ...holder.config, minPlayers: holder.config.maxPlayers, startWaitSeconds: 0 };
  });
  return stub;
};
const advance = clock.advance;

/** Creates `n` players in D1 (a match start assigns them) and returns their ids. */
async function newPlayers(n: number): Promise<{ userId: string; username: string }[]> {
  const players = Array.from({ length: n }, () => {
    const id = `u${++userNumber}`;
    return { userId: id, username: `User${id}` };
  });
  for (const p of players) {
    await d1Run(env.DB, {
      sql: "INSERT INTO users (id, google_sub, email, username, username_key) VALUES (?, ?, ?, ?, ?)",
      params: [p.userId, `sub-${p.userId}`, `${p.userId}@example.test`, p.username, usernameKey(p.username)],
    });
  }
  return players;
}

const matchOf = async (userId: string) =>
  (await d1Run(env.DB, { sql: "SELECT match_id AS m FROM users WHERE id = ?", params: [userId] })).results[0] as {
    m: string | null;
  };

/** The saved lobby state and the time its alarm is armed for. */
const inspect = (stub: DurableObjectStub<Lobby>) =>
  runInDurableObject(stub, async (_lobby, state) => ({
    saved: await storageGet<{
      queue: { userId: string; username: string; stats: typeof STATS }[];
      startsAt: number | null;
      pending: unknown;
    }>(state.storage, "state"),
    alarm: await storageGetAlarm(state.storage),
  }));

describe("the test setup", () => {
  test("the D1 migrations were applied", async () => {
    const result = await d1Run(env.DB, {
      sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'matches') ORDER BY name",
      params: [],
    });
    expect(result.results.map((r) => (r as { name: string }).name)).toEqual(["matches", "users"]);
  });
});

describe("Lobby.alarm", () => {
  test("on a lobby that was never used does nothing and stores nothing", async () => {
    const keys = await runInDurableObject(freshLobby(), async (lobby, state) => {
      await lobby.alarm();
      return [...(await storageList(state.storage)).keys()];
    });
    expect(keys).toEqual([]);
  });
});

describe("queueing", () => {
  test("a player with no stats who is not queued is not added", async () => {
    const [a] = await newPlayers(1);
    const stub = freshLobby();
    expect(await stub.join("na", a, null)).toBeNull();
    expect((await inspect(stub)).saved).toBeUndefined();
  });

  test("one player waits with no countdown, and the alarm is set for when they would count as gone", async () => {
    const [a] = await newPlayers(1);
    const stub = freshLobby();
    const status = await stub.join("na", a, STATS);
    expect(status).toMatchObject({ queued: 1, minPlayers: 2, maxPlayers: 3, startsAt: null, serverNow: START });
    expect((await inspect(stub)).alarm).toBe(START + LOBBY_STALE_MS + 50);
  });

  test("a second player starts the countdown; the early alarm is kept and moves to the countdown's end when it goes off", async () => {
    const [a, b] = await newPlayers(2);
    const stub = freshLobby();
    await stub.join("na", a, STATS);
    advance(1_000);
    const status = await stub.join("na", b, STATS);
    expect(status).toMatchObject({ queued: 2, startsAt: START + 1_000 + COUNTDOWN_MS });
    // The alarm set for A is earlier than the countdown's end, so it stays (an early alarm only sets the next one).
    expect((await inspect(stub)).alarm).toBe(START + LOBBY_STALE_MS + 50);
    advance(LOBBY_STALE_MS - 1_000 + 50);
    await stub.join("na", a, null);
    await stub.join("na", b, null);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await inspect(stub)).alarm).toBe(START + 1_000 + COUNTDOWN_MS);
  });

  test("polling again refreshes the player and never adds them twice", async () => {
    const [a] = await newPlayers(1);
    const stub = freshLobby();
    await stub.join("na", a, STATS);
    advance(2_000);
    const status = await stub.join("na", { ...a, username: "Renamed" }, { ...STATS, attack: 9 });
    expect(status?.queued).toBe(1);
    const { saved } = await inspect(stub);
    expect(saved?.queue).toEqual([{ ...a, username: "Renamed", stats: { ...STATS, attack: 9 } }]);
  });

  test("polling again keeps the player from being dropped, though nothing about them is saved", async () => {
    const [a] = await newPlayers(1);
    const stub = freshLobby();
    await stub.join("na", a, STATS);
    advance(2_000);
    await stub.join("na", a, null);
    advance(2_000); // 4 s since the join, but only 2 s since the last poll
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await inspect(stub)).saved?.queue).toHaveLength(1);
  });

  test("polling again with no stats keeps the stats the player already chose", async () => {
    const [a] = await newPlayers(1);
    const stub = freshLobby();
    await stub.join("na", a, STATS);
    expect((await stub.join("na", a, null))?.queued).toBe(1);
    expect((await inspect(stub)).saved?.queue[0].stats).toEqual(STATS);
  });
});

describe("Lobby.poll (a queued player's poll, without reading their account)", () => {
  test("a player who is not queued gets null, and an unused lobby stays unused", async () => {
    const [a, b] = await newPlayers(2);
    const stub = freshLobby();
    expect(await stub.poll(a.userId)).toBeNull();
    expect((await inspect(stub)).saved).toBeUndefined();
    await stub.join("na", b, STATS);
    expect(await stub.poll(a.userId)).toBeNull(); // someone else is queued, not this player
    expect((await inspect(stub)).saved?.queue).toHaveLength(1);
  });

  test("a queued player gets the lobby's status, and the poll keeps them from being dropped", async () => {
    const [a] = await newPlayers(1);
    const stub = freshLobby();
    await stub.join("na", a, STATS);
    advance(2_000);
    expect(await stub.poll(a.userId)).toMatchObject({ queued: 1, minPlayers: 2, maxPlayers: 3, startsAt: null });
    advance(2_000); // 4 s since the join, but only 2 s since the poll
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await inspect(stub)).saved?.queue).toHaveLength(1);
  });

  test("polling writes nothing and does not re-arm the alarm", async () => {
    const [a] = await newPlayers(1);
    const stub = freshLobby();
    await stub.join("na", a, STATS);
    advance(1_000);
    const counts = await runInDurableObject(stub, async (lobby, state) => {
      const put = vi.spyOn(state.storage, "put");
      const setAlarm = vi.spyOn(state.storage, "setAlarm");
      await lobby.poll(a.userId);
      return { puts: put.mock.calls.length, alarms: setAlarm.mock.calls.length };
    });
    expect(counts).toEqual({ puts: 0, alarms: 0 });
  });

  test("a poll that starts the match says so, and an ordinary poll does not", async () => {
    const players = await newPlayers(3);
    const stub = freshLobby();
    await stub.join("na", players[0], STATS);
    await stub.join("na", players[1], STATS);
    expect((await stub.poll(players[0].userId))?.matched).toBeUndefined();
    // Both keep polling while the countdown runs; the poll that finds it over starts the match.
    let told: string | null = null;
    for (let i = 0; i < 7 && !told; i++) {
      advance(2_500);
      for (const p of [players[0], players[1]]) {
        if ((await stub.poll(p.userId))?.matched) told = p.userId;
      }
    }
    expect(told).not.toBeNull();
    expect((await matchOf(told as string)).m).not.toBeNull();
  });

  test("a name changed while queued is the name the match is made with", async () => {
    const players = await newPlayers(3);
    const stub = await lobbyThatStartsWhenFull();
    await stub.join("na", players[0], STATS);
    await stub.join("na", players[1], STATS);
    await d1Run(env.DB, { sql: "UPDATE users SET username = ? WHERE id = ?", params: ["NewName", players[0].userId] });
    await stub.poll(players[0].userId); // a poll does not read the account, so the queue still has the old name
    await stub.join("na", players[2], STATS); // the queue is full: the match starts
    const { m } = await matchOf(players[0].userId);
    const room = env.GAME_ROOM.get(env.GAME_ROOM.idFromName(m as string));
    const names = await runInDurableObject(room, (_r, state) =>
      state.storage.sql
        .exec("SELECT username FROM roster ORDER BY username")
        .toArray()
        .map((r) => r.username),
    );
    expect(names).toContain("NewName");
    expect(names).not.toContain(players[0].username);
  });
});

describe("leaving and going quiet", () => {
  test("a player who leaves cancels a countdown that is left with too few", async () => {
    const [a, b] = await newPlayers(2);
    const stub = freshLobby();
    await stub.join("na", a, STATS);
    await stub.join("na", b, STATS);
    await stub.leave("na", b.userId);
    const { saved, alarm } = await inspect(stub);
    expect(saved).toMatchObject({ startsAt: null, queue: [{ userId: a.userId }] });
    expect(alarm).toBe(START + LOBBY_STALE_MS + 50);
  });

  test("leaving when not queued changes nothing", async () => {
    const [a] = await newPlayers(1);
    const stub = freshLobby();
    await stub.join("na", a, STATS);
    const before = await inspect(stub);
    await stub.leave("na", "someone-else");
    expect(await inspect(stub)).toEqual(before);
  });

  test("a player who stops polling is dropped when the alarm runs, and the countdown is cancelled", async () => {
    const [a, b] = await newPlayers(2);
    const stub = freshLobby();
    await stub.join("na", a, STATS);
    await stub.join("na", b, STATS);
    advance(LOBBY_STALE_MS - 1_000);
    await stub.join("na", a, null); // only A keeps polling
    advance(1_500); // B was last seen 3.5 seconds ago
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const { saved } = await inspect(stub);
    expect(saved).toMatchObject({ startsAt: null, queue: [{ userId: a.userId }] });
  });

  test("when everyone has gone the queue empties and no alarm is left armed", async () => {
    const [a] = await newPlayers(1);
    const stub = freshLobby();
    await stub.join("na", a, STATS);
    advance(LOBBY_STALE_MS + 100);
    await runDurableObjectAlarm(stub);
    const { saved, alarm } = await inspect(stub);
    expect(saved?.queue).toEqual([]);
    expect(alarm).toBeNull();
  });
});

describe("storage writes", () => {
  /** Counts the writes a callback makes to the lobby's storage. */
  const countWrites = (stub: DurableObjectStub<Lobby>, fn: (lobby: Lobby) => Promise<unknown>) =>
    runInDurableObject(stub, async (lobby, state) => {
      const put = vi.spyOn(state.storage, "put");
      const setAlarm = vi.spyOn(state.storage, "setAlarm");
      await fn(lobby);
      const counts = { puts: put.mock.calls.length, alarms: setAlarm.mock.calls.length };
      put.mockRestore();
      setAlarm.mockRestore();
      return counts;
    });

  test("a plain refresh of a queued player writes nothing and does not re-arm the alarm", async () => {
    const [a] = await newPlayers(1);
    const stub = freshLobby();
    await stub.join("na", a, STATS);
    advance(1_000);
    expect(await countWrites(stub, (l) => l.join("na", a, null))).toEqual({ puts: 0, alarms: 0 });
  });

  test("joining, changing stats or a name, and leaving each still save", async () => {
    const [a, b] = await newPlayers(2);
    const stub = freshLobby();
    expect((await countWrites(stub, (l) => l.join("na", a, STATS))).puts).toBe(1);
    expect((await countWrites(stub, (l) => l.join("na", a, { ...STATS, attack: 9 }))).puts).toBe(1);
    expect((await countWrites(stub, (l) => l.join("na", { ...a, username: "New" }, null))).puts).toBe(1);
    expect((await countWrites(stub, (l) => l.join("na", b, STATS))).puts).toBe(1); // starts the countdown
    expect((await countWrites(stub, (l) => l.leave("na", b.userId))).puts).toBe(1);
  });

  test("an alarm that goes off early saves nothing and sets the next one", async () => {
    const [a, b] = await newPlayers(2);
    const stub = freshLobby();
    await stub.join("na", a, STATS);
    await stub.join("na", b, STATS);
    advance(LOBBY_STALE_MS - 100);
    await stub.join("na", a, null);
    await stub.join("na", b, null);
    advance(200); // the alarm set at the start is now due, but both players were seen a moment ago
    const counts = await countWrites(stub, (l) => l.alarm());
    expect(counts.puts).toBe(0);
    expect((await inspect(stub)).alarm).toBe(START + COUNTDOWN_MS);
  });

  test("after a restart saved players count as just seen, and the ones who are gone are dropped soon after", async () => {
    const [a] = await newPlayers(1);
    const stub = freshLobby();
    await stub.join("na", a, STATS);
    advance(LOBBY_STALE_MS - 100);
    // A restart: nothing but storage is remembered.
    await runInDurableObject(stub, async (lobby) => {
      Object.assign(lobby as unknown as Record<string, unknown>, {
        loaded: null,
        seen: new Map(),
        savedJson: null,
        armedAt: undefined,
      });
    });
    advance(2_000); // 5 s after the join: stale by the old clock, but the restart counted them as seen
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await inspect(stub)).saved?.queue).toHaveLength(1);
    advance(LOBBY_STALE_MS + 100);
    await runDurableObjectAlarm(stub);
    expect((await inspect(stub)).saved?.queue).toEqual([]);
  });
});

describe("starting a match", () => {
  test("with no countdown, a full queue starts a match at once and assigns every player to it", async () => {
    const players = await newPlayers(3);
    const stub = await lobbyThatStartsWhenFull();
    await stub.join("na", players[0], STATS);
    await stub.join("na", players[1], STATS);
    expect((await stub.join("na", players[1], STATS))?.matched).toBeUndefined(); // still queued: not matched
    const status = await stub.join("na", players[2], STATS);
    expect(status).toMatchObject({ queued: 0, startsAt: null, matched: true }); // their call started the match
    const ids = await Promise.all(players.map(async (p) => (await matchOf(p.userId)).m));
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).toMatch(/^na-[0-9a-f]{12}$/);
    const match = await d1Run(env.DB, { sql: "SELECT status, region FROM matches WHERE id = ?", params: [ids[0]] });
    expect(match.results).toEqual([{ status: "ACTIVE", region: "na" }]);
    const { saved, alarm } = await inspect(stub);
    expect(saved).toMatchObject({ queue: [], startsAt: null, pending: null });
    expect(alarm).toBeNull();
  });

  test("the countdown ending starts a match with whoever is queued, and the match room exists", async () => {
    const players = await newPlayers(2);
    const stub = freshLobby();
    await stub.join("na", players[0], STATS);
    await stub.join("na", players[1], STATS);
    // Both keep polling, every 3 seconds, until just before the countdown ends.
    for (let i = 0; i < 4; i++) {
      advance(3_000);
      await stub.join("na", players[0], null);
      await stub.join("na", players[1], null);
    }
    advance(2_500);
    await stub.join("na", players[0], null);
    await stub.join("na", players[1], null);
    expect((await matchOf(players[0].userId)).m).toBeNull(); // 14.5 s in: still counting down
    advance(600); // 15.1 s in: the countdown is over, and both were seen 0.6 s ago
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const matchId = (await matchOf(players[0].userId)).m;
    expect(matchId).not.toBeNull();
    expect((await matchOf(players[1].userId)).m).toBe(matchId);
    // The room was created with this roster.
    const room = env.GAME_ROOM.get(env.GAME_ROOM.idFromName(matchId as string));
    const players_ = await runInDurableObject(room, async (_r, state) =>
      state.storage.sql.exec("SELECT player_id AS id FROM roster ORDER BY player_id").toArray(),
    );
    expect(players_.map((r) => r.id)).toEqual(players.map((p) => p.userId).sort());
  });

  test("a start that fails keeps the roster, retries after 2 seconds, and completes once it can", async () => {
    const players = await newPlayers(3);
    const stub = await lobbyThatStartsWhenFull();
    await runInDurableObject(stub, (lobby) => {
      // Make the room unreachable, as if the Durable Object platform were failing.
      const holder = lobby as unknown as { env: object };
      const real = holder.env;
      holder.env = {
        ...real,
        GAME_ROOM: {
          idFromName: () => {
            throw new Error("room unavailable");
          },
        },
        __real: real,
      };
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await stub.join("na", players[0], STATS);
    await stub.join("na", players[1], STATS);
    // The match is not recorded yet, so the player whose call filled the queue is not told they have one.
    expect((await stub.join("na", players[2], STATS))?.matched).toBeUndefined();
    const failed = await inspect(stub);
    expect(failed.saved?.pending).toMatchObject({
      players: [{ id: players[0].userId }, { id: players[1].userId }, { id: players[2].userId }],
    });
    expect(failed.alarm).toBe(START + 2_000);
    expect((await matchOf(players[0].userId)).m).toBeNull();

    // The platform recovers; the retry alarm finishes the start with the same roster.
    const pendingMatch = (failed.saved?.pending as { matchId: string } | null | undefined)?.matchId;
    expect(pendingMatch).toMatch(/^na-/);
    await runInDurableObject(stub, (lobby) => {
      const holder = lobby as unknown as { env: { __real: object } };
      holder.env = holder.env.__real as { __real: object };
    });
    advance(2_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    for (const p of players) expect((await matchOf(p.userId)).m).toBe(pendingMatch);
    expect((await inspect(stub)).saved?.pending).toBeNull();
  });
});

describe("players whose match is being made", () => {
  const breakRoom = (stub: DurableObjectStub<Lobby>) =>
    runInDurableObject(stub, (lobby) => {
      const holder = lobby as unknown as { env: object };
      const real = holder.env;
      holder.env = {
        ...real,
        GAME_ROOM: {
          idFromName: () => {
            throw new Error("room unavailable");
          },
        },
        __real: real,
      };
    });
  const fixRoom = (stub: DurableObjectStub<Lobby>) =>
    runInDurableObject(stub, (lobby) => {
      const holder = lobby as unknown as { env: { __real: object } };
      holder.env = holder.env.__real as { __real: object };
    });

  test("keep waiting while the start is retried: poll and join answer, nobody is queued again or may leave", async () => {
    const players = await newPlayers(3);
    const stub = await lobbyThatStartsWhenFull();
    await breakRoom(stub);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const p of players) await stub.join("na", p, STATS);
    const pending = (await inspect(stub)).saved?.pending;
    expect(pending).not.toBeNull();

    const polled = await stub.poll(players[0].userId);
    expect(polled).not.toBeNull();
    expect(polled?.matched).toBeUndefined();
    expect((await stub.join("na", players[0], STATS))?.matched).toBeUndefined();
    expect((await stub.join("na", players[0], null))?.matched).toBeUndefined();
    expect(await stub.leave("na", players[0].userId)).toBe(false);
    const after = await inspect(stub);
    expect(after.saved?.queue).toEqual([]);
    expect(after.saved?.pending).toEqual(pending);

    await fixRoom(stub);
    advance(2_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    for (const p of players) expect((await matchOf(p.userId)).m).toBe((pending as { matchId: string }).matchId);
    // Once the match is recorded the lobby no longer holds them: the Worker reads the assignment from D1.
    expect(await stub.poll(players[0].userId)).toBeNull();
  });

  test("a player who already has a match is not put in a second one; the others return to the queue", async () => {
    const players = await newPlayers(3);
    const stub = await lobbyThatStartsWhenFull();
    await d1Run(env.DB, {
      sql: "INSERT INTO matches (id, region, status, created_at) VALUES ('old', 'na', 'ACTIVE', 0)",
      params: [],
    });
    await d1Run(env.DB, {
      sql: "UPDATE users SET match_id = 'old' WHERE id IN (?, ?)",
      params: [players[0].userId, players[1].userId],
    });
    for (const p of players) await stub.join("na", p, STATS);
    // Only one player is free, fewer than the 2 a match needs: no match is made and they wait in the queue.
    expect((await matchOf(players[2].userId)).m).toBeNull();
    const state = await inspect(stub);
    expect(state.saved?.pending).toBeNull();
    expect(state.saved?.queue.map((e) => e.userId)).toEqual([players[2].userId]);
    expect((await matchOf(players[0].userId)).m).toBe("old");
  });
});

describe("admin bots", () => {
  const botsInQueue = async (stub: DurableObjectStub<Lobby>) =>
    (((await inspect(stub)).saved?.queue ?? []) as { userId: string; username: string; bot?: true }[]).filter(
      (e) => e.bot,
    );

  test("only a queued admin can add bots; anyone else gets null and the queue is unchanged", async () => {
    const [admin, other] = await newPlayers(2);
    const stub = freshLobby();
    expect(await stub.addBots("na", admin.userId)).toBeNull(); // not queued
    await stub.join("na", other, STATS);
    expect(await stub.addBots("na", other.userId)).toBeNull(); // queued, not an admin
    expect(await botsInQueue(stub)).toHaveLength(0);
    expect((await stub.join("na", other, STATS))?.canAddBots).toBeUndefined();
  });

  test("an admin's own answer offers the button; it fills the queue to the match size and starts the match", async () => {
    const [admin] = await newPlayers(1);
    const stub = await lobbyThatStartsWhenFull();
    expect(await stub.join("na", { ...admin, admin: true }, STATS)).toMatchObject({ canAddBots: true });
    const reply = await stub.addBots("na", admin.userId);
    expect(reply).toMatchObject({ matched: true });
    const matchId = (await matchOf(admin.userId)).m;
    expect(matchId).toMatch(/^na-[0-9a-f]{12}$/);
  });

  test("bots stay queued past the stale time while the admin keeps polling, and the countdown runs", async () => {
    const [admin] = await newPlayers(1);
    const stub = freshLobby();
    await stub.join("na", { ...admin, admin: true }, STATS);
    await stub.addBots("na", admin.userId);
    for (let i = 0; i < 4; i++) {
      advance(LOBBY_STALE_MS / 2); // 6 s in all, twice the stale time; the admin polls every 1.5 s, bots never do
      await stub.join("na", { ...admin, admin: true }, STATS);
    }
    expect(await botsInQueue(stub)).toHaveLength(2);
    expect((await inspect(stub)).saved?.startsAt).not.toBeNull();
  });

  test("a real player who joins after the bots filled the queue gets a place; the bot that no longer fits is dropped", async () => {
    const [admin, late] = await newPlayers(2);
    const stub = freshLobby();
    await stub.join("na", { ...admin, admin: true }, STATS);
    await stub.addBots("na", admin.userId); // the queue is full (3): the countdown runs
    await stub.join("na", late, STATS); // a fourth in the queue, behind the bots
    const startsAt = (await inspect(stub)).saved?.startsAt as number;
    while (Date.now() < startsAt) {
      advance(Math.min(LOBBY_STALE_MS / 2, startsAt - Date.now())); // the humans keep polling; the bots never do
      await stub.join("na", { ...admin, admin: true }, STATS);
      await stub.join("na", late, STATS);
    }
    const matchId = (await matchOf(late.userId)).m as string;
    expect(matchId).toMatch(/^na-[0-9a-f]{12}$/);
    expect((await matchOf(admin.userId)).m).toBe(matchId);
    const room = env.GAME_ROOM.get(env.GAME_ROOM.idFromName(matchId));
    const bots = await runInDurableObject(room, (_r, state) =>
      state.storage.sql
        .exec("SELECT is_bot AS bot FROM roster ORDER BY player_id")
        .toArray()
        .map((r) => r.bot),
    );
    expect(bots.filter((b) => b === 0)).toHaveLength(2); // both humans play
    expect(bots.filter((b) => b === 1)).toHaveLength(1); // one of the two bots
    expect(await botsInQueue(stub)).toHaveLength(0); // the other was dropped, not kept for the next match
  });

  test("bots are never written to the users table, and a lobby with no human left drops them", async () => {
    const [admin] = await newPlayers(1);
    const stub = freshLobby();
    await stub.join("na", { ...admin, admin: true }, STATS);
    await stub.addBots("na", admin.userId);
    await stub.leave("na", admin.userId);
    expect(await botsInQueue(stub)).toHaveLength(0);
    const rows = await d1Run(env.DB, { sql: "SELECT COUNT(*) AS n FROM users WHERE id LIKE 'bot-%'", params: [] });
    expect(rows.results[0]).toEqual({ n: 0 });
  });
});
