/**
 * The check the bot tests run on every finished match (`expectMatchesFinished`), on made-up results: strict for a local
 * Worker, and with `allowOthers` for a deployed one, where people may be put in a bot match.
 */
import { describe, expect, test } from "bun:test";
import type { MatchResults, ServerMessage } from "shared/protocol";
import { expectMatchesFinished } from "../../integration/support/bot-matches";
import type { GameClient } from "../../integration/support/client";
import { FAST_PACE, paceAt } from "../../integration/support/pace";

const results = (placements: [string, number][], over: Partial<MatchResults> = {}): MatchResults => ({
  matchId: "m1",
  winnerId: placements.find(([, place]) => place === 1)?.[0] ?? null,
  endedBy: "last_standing",
  placements: placements.map(([playerId, place]) => ({ playerId, username: playerId.toUpperCase(), place })),
  ...over,
});

/** A bot that heard `over` at the end and was told its elimination `place` (none for the winner). */
const bot = (userId: string, over: MatchResults, eliminatedAt?: number) =>
  ({
    userId,
    all: (type: string) =>
      type === "GAME_OVER"
        ? [{ type: "GAME_OVER", results: over } as ServerMessage]
        : type === "ELIMINATED" && eliminatedAt !== undefined
          ? [{ type: "ELIMINATED", place: eliminatedAt, playersTotal: over.placements.length } as ServerMessage]
          : [],
  }) as unknown as GameClient;

const room = (r: MatchResults, ...ids: string[]) =>
  new Map([["room", ids.map((id) => bot(id, r, r.placements.find((p) => p.playerId === id)?.place))]]);

describe("expectMatchesFinished", () => {
  const exact = results([
    ["b0", 1],
    ["b1", 2],
    ["b2", 3],
  ]);

  test("accepts a match with exactly the expected players, each placed once", () => {
    expect(expectMatchesFinished(room(exact, "b0", "b1", "b2"), 3, ["last_standing"])).toEqual([exact]);
  });

  test("a local match with an extra player is refused", () => {
    const withExtra = results([
      ["b0", 1],
      ["b1", 2],
      ["b2", 3],
      ["alice", 4],
    ]);
    expect(() => expectMatchesFinished(room(withExtra, "b0", "b1", "b2"), 3, ["last_standing"])).toThrow();
  });

  test("with others allowed, extra players are accepted, whether they come first or last", () => {
    const people = results([
      ["alice", 1],
      ["b0", 2],
      ["b1", 3],
      ["bob", 4],
    ]);
    expect(expectMatchesFinished(room(people, "b0", "b1"), 2, ["last_standing"], true)).toEqual([people]);
  });

  test("with others allowed, a bot missing from the results is still refused", () => {
    const missing = results([
      ["alice", 1],
      ["b0", 2],
    ]);
    expect(() => expectMatchesFinished(room(missing, "b0", "b1"), 2, ["last_standing"], true)).toThrow();
  });

  test("with others allowed, a player placed twice is still refused", () => {
    const twice = results([
      ["b0", 1],
      ["alice", 2],
      ["alice", 3],
    ]);
    expect(() => expectMatchesFinished(room(twice, "b0"), 1, ["last_standing"], true)).toThrow();
  });

  test("a bot told a place the results do not give it is refused", () => {
    const wrong = new Map([["room", [bot("b0", exact), bot("b1", exact, 3), bot("b2", exact, 3)]]]);
    expect(() => expectMatchesFinished(wrong, 3, ["last_standing"])).toThrow();
  });

  test("a match nobody heard end is refused", () => {
    const silent = new Map([["room", [{ userId: "b0", all: () => [] } as unknown as GameClient]]]);
    expect(() => expectMatchesFinished(silent, 1, ["last_standing"], true)).toThrow();
  });
});

describe("the test pace", () => {
  test("the fast pace is a tenth of production, with the floors that keep sockets and polls healthy", () => {
    expect(FAST_PACE).toEqual({
      scale: 0.1,
      stepMs: 500,
      roundMs: 275,
      graceMs: 25,
      tripAnnounceMs: 0,
      duelAvoidDelayMs: 300,
      matchMinutes: 2,
      noShowSeconds: 3,
      absentSeconds: 6,
      pingMs: 1_000,
      socketSilenceMs: 3_000,
      livenessCheckMs: 1_000,
      finalizeRetryMs: 500,
      nitroMs: 3_000,
      lobbyPollMs: 1_000,
      incomingWaitMs: 1_100,
    });
  });

  test("the production pace is the server's own defaults", () => {
    expect(paceAt(1)).toMatchObject({
      stepMs: 5_000,
      roundMs: 2_750,
      graceMs: 250,
      tripAnnounceMs: 0,
      matchMinutes: 20,
      noShowSeconds: 30,
      absentSeconds: 60,
      pingMs: 5_000,
      socketSilenceMs: 15_000,
      livenessCheckMs: 5_000,
      finalizeRetryMs: 5_000,
      nitroMs: 30_000,
      lobbyPollMs: 1_000,
    });
  });
});
