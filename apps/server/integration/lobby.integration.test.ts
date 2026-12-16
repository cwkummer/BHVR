/**
 * The regional lobby: queueing, the countdown, a full queue counting down before it starts, fixed rosters and players who
 * stop waiting. The test server uses a 4 second wait and at most 3 players per match.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { LobbyStatus } from "shared/protocol";
import { LOBBY_STALE_MS } from "../src/lobby-config";
import { DEFAULT_STATS, GameClient, post, sleep, waitForMatch } from "./support/client";
import { startServer, type TestServer } from "./support/server";

/** The wait before a match starts, in seconds, as this file's server is set up. */
const START_WAIT_S = 4;

let server: TestServer;
const clients: GameClient[] = [];

const USERS = Array.from({ length: 22 }, (_, n) => `l${String(n).padStart(2, "0")}`);
let nextUser = 0;
const fresh = (n: number) => USERS.slice(nextUser, (nextUser += n));

beforeAll(async () => {
  server = await startServer(
    USERS.map((id) => ({ id, username: id.toUpperCase() })),
    {
      vars: { MATCH_MAX_PLAYERS: "3", MATCH_MIN_PLAYERS: "2", MATCH_START_WAIT_SECONDS: String(START_WAIT_S) },
    },
  );
}, 120_000);

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await server?.stop();
});

const lobbyOf = async (id: string): Promise<LobbyStatus> => {
  const res = await post(server, "/api/join", id, DEFAULT_STATS);
  expect(res.status).toBe(200);
  expect(res.json.status).toBe("lobby");
  return res.json.lobby;
};
const assigned = (id: string) =>
  (server.db.query("SELECT match_id AS m FROM users WHERE id = ?").get(id) as { m: string | null }).m;

describe("the lobby", () => {
  test("a queued player's poll is answered by the lobby alone, without reading their account", async () => {
    const [a] = fresh(1);
    await lobbyOf(a);
    server.db.run("DELETE FROM users WHERE id = ?", [a]); // a request that read the account would now get a 404
    const res = await post(server, "/api/join", a);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ status: "lobby", lobby: { queued: 1 } });
    await sleep(LOBBY_STALE_MS + 500); // the ghost stops polling and leaves the queue, so it cannot be matched with a later test's player
  });

  test("a lone player waits; a second one starts the countdown; both then land in the same match", async () => {
    const [a, b] = fresh(2);
    const alone = await lobbyOf(a);
    expect(alone).toMatchObject({ queued: 1, minPlayers: 2, maxPlayers: 3, startsAt: null });
    await sleep(1_000);
    expect((await lobbyOf(a)).queued).toBe(1); // still waiting: one player never starts a match

    const second = await lobbyOf(b);
    expect(second.queued).toBe(2);
    expect(second.startsAt).not.toBeNull();
    // The countdown is about the start wait from when the second player queued.
    expect(second.startsAt! - second.serverNow).toBeGreaterThan(START_WAIT_S * 1_000 - 1_500);
    expect(second.startsAt! - second.serverNow).toBeLessThanOrEqual(START_WAIT_S * 1_000);
    expect(assigned(a)).toBeNull();

    const [ma, mb] = await Promise.all([waitForMatch(server, a), waitForMatch(server, b)]);
    expect(ma.roomId).toBe(mb.roomId);
    expect(ma.roomId).toMatch(/^na-[0-9a-f]{12}$/);
    expect(assigned(a)).toBe(ma.roomId);
    expect(assigned(b)).toBe(ma.roomId);
    expect(server.db.query("SELECT status FROM matches WHERE id = ?").get(ma.roomId)).toEqual({ status: "ACTIVE" });

    // Assignment is sticky: asking again, any number of times, returns the same match.
    for (const id of [a, b, a]) {
      expect((await post(server, "/api/join", id)).json).toMatchObject({ status: "match", roomId: ma.roomId });
    }
    // Once a match has been made for a player they can no longer leave the queue: they must play it.
    expect((await post(server, "/api/lobby/leave", a)).status).toBe(409);
  }, 30_000);

  test("a full queue counts down before the match starts, and every player gets the same match", async () => {
    const trio = fresh(3);
    const t0 = Date.now();
    const matches = await Promise.all(trio.map((id) => waitForMatch(server, id, 10_000)));
    expect(new Set(matches.map((m) => m.roomId)).size).toBe(1);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(START_WAIT_S * 1_000 - 1_000);
  }, 30_000);

  test("a full queue is told the countdown, and the player whose poll ends it is sent straight to the match", async () => {
    const [a, b, c] = fresh(3);
    await lobbyOf(a);
    await lobbyOf(b);
    const third = await post(server, "/api/join", c, DEFAULT_STATS);
    expect(third.status).toBe(200);
    expect(third.json).toMatchObject({ status: "lobby", lobby: { queued: 3, startsAt: expect.any(Number) } });
    // They keep polling, as the client does; everyone gets the same match when the countdown ends.
    const [ma, mb, mc] = await Promise.all([waitForMatch(server, a), waitForMatch(server, b), waitForMatch(server, c)]);
    expect(new Set([ma.roomId, mb.roomId, mc.roomId]).size).toBe(1);
  }, 30_000);

  test("the roster is fixed: players beyond the maximum wait for the next match", async () => {
    const five = fresh(5);
    const t0 = Date.now();
    // One player of each room connects as soon as the room is known: a player who has not connected a few seconds
    // after the match starts forfeits, and the first room is known four seconds before the second.
    const connected = new Map<string, GameClient>();
    const found = await Promise.all(
      five.map(async (id) => {
        const match = { id, ...(await waitForMatch(server, id, 20_000)) };
        if (!connected.has(match.roomId)) {
          const c = new GameClient(server, id);
          connected.set(match.roomId, c);
          clients.push(c);
          await c.connect(match.roomId, match.wsTicket);
        }
        return match;
      }),
    );
    const byRoom = new Map<string, string[]>();
    for (const f of found) byRoom.set(f.roomId, [...(byRoom.get(f.roomId) ?? []), f.id]);
    expect([...byRoom.values()].map((v) => v.length).sort()).toEqual([2, 3]);
    // The three who fit started when the first countdown ended; the other two waited for the next one.
    expect(Date.now() - t0).toBeGreaterThanOrEqual(START_WAIT_S * 1_000 - 1_000);

    // The rooms really have those rosters.
    for (const [room, members] of byRoom) {
      expect(connected.get(room)?.all("SYNC_STATE")[0].match.playersTotal).toBe(members.length);
    }
  }, 40_000);

  test("a player who stops polling drops out of the queue", async () => {
    const [gone, stayer, later] = fresh(3);
    await lobbyOf(gone); // queues once, then never comes back
    await sleep(LOBBY_STALE_MS + 500); // longer than the lobby remembers a silent player
    const status = await lobbyOf(stayer);
    expect(status.queued).toBe(1);
    expect(status.startsAt).toBeNull();
    // A newcomer therefore does not start a match with the player who left... but with the one still waiting.
    const second = await lobbyOf(later);
    expect(second.queued).toBe(2);
    expect(assigned(gone)).toBeNull();
  }, 30_000);

  test("stats are chosen for each lobby join: no stats means choose first, bad stats are refused, a queued player may re-choose", async () => {
    await sleep(LOBBY_STALE_MS + 500); // let players left queued by the previous test expire, so they do not join this one
    const [p, q] = fresh(2);
    // Not queued and no stats: nothing happens except being asked to choose.
    expect((await post(server, "/api/join", p)).json).toMatchObject({ status: "choose_stats" });
    for (const bad of [
      {},
      { attack: 5, defense: 5, stamina: 3 },
      { attack: 0, defense: 0, stamina: 0 },
      { attack: "5", defense: 4, stamina: 3 },
      { attack: 5.5, defense: 4, stamina: 2.5 },
    ]) {
      const res = await post(server, "/api/join", p, bad);
      expect(res.status).toBe(400);
      expect(res.json.code).toBe("INVALID_STATS");
    }
    expect((await post(server, "/api/join", p)).json).toMatchObject({ status: "choose_stats" }); // still not queued
    // Choosing queues the player; later polls need no stats.
    expect((await post(server, "/api/join", p, { attack: 3, defense: 5, stamina: 4 })).json.status).toBe("lobby");
    expect((await post(server, "/api/join", p)).json.status).toBe("lobby");
    expect((await lobbyOf(q)).queued).toBe(2);
  }, 30_000);

  test("leaving the queue removes the player and cancels the countdown; they choose stats again to rejoin", async () => {
    await sleep(LOBBY_STALE_MS + 500); // let players left queued by the previous test expire, so they do not join this one
    const [p, q] = fresh(2);
    await lobbyOf(p);
    expect((await lobbyOf(q)).startsAt).not.toBeNull(); // two players: the countdown has started

    expect((await post(server, "/api/lobby/leave", q)).status).toBe(200);
    const left = await lobbyOf(p);
    expect(left.queued).toBe(1);
    expect(left.startsAt).toBeNull(); // too few players: the countdown is cancelled
    expect((await post(server, "/api/join", q)).json).toMatchObject({ status: "choose_stats" }); // no longer queued

    // Leaving when not queued is harmless.
    expect((await post(server, "/api/lobby/leave", q)).status).toBe(200);
    expect((await post(server, "/api/lobby/leave", p)).status).toBe(200); // tidy up: p leaves too
  }, 30_000);

  test("leaving a match when not in one is harmless", async () => {
    const [x] = fresh(1);
    expect((await post(server, "/api/match/leave", x)).status).toBe(200);
  });
});
