/**
 * Unit tests for the client's pure logic: how a duel result is worded for each player, and how API
 * errors are read. No DOM or running services needed.
 */
import { describe, expect, test } from "bun:test";
import { createApiClient, readApiError } from "../api/client";
import { describeBattleResult } from "../components/BattleResultModal";

describe("describeBattleResult", () => {
  test("loser sees Defeat, winner sees Victory!", () => {
    const lost = describeBattleResult({ loserId: "me", fledIds: [] }, "me", "Bob");
    expect(lost).toMatchObject({ title: "Defeat", tone: "bad" });
    const won = describeBattleResult({ loserId: "bob", fledIds: [] }, "me", "Bob");
    expect(won).toMatchObject({ title: "Victory!", tone: "good" });
    expect(won.subtitle).toContain("Bob");
  });

  test("a duel ended by a rocket has no winner: the dead fighter is killed, the survivor only sees it end", () => {
    const dead = describeBattleResult({ outcome: "rocket", loserId: "me", fledIds: [] }, "me", "Bob");
    expect(dead).toMatchObject({ title: "Killed by a rocket", tone: "bad" });
    const alive = describeBattleResult({ outcome: "rocket", loserId: "bob", fledIds: [] }, "me", "Bob");
    expect(alive).toMatchObject({ title: "Duel ended", tone: "neutral" });
  });

  test("a defeat takes precedence even if the winner fled afterwards", () => {
    expect(describeBattleResult({ loserId: "bob", fledIds: ["me"] }, "me", "Bob").title).toBe("Victory!");
  });

  test("flee outcomes are neutral and worded from the viewer's side", () => {
    expect(describeBattleResult({ loserId: null, fledIds: ["me"] }, "me", "Bob")).toMatchObject({
      title: "You fled",
      tone: "neutral",
    });
    expect(describeBattleResult({ loserId: null, fledIds: ["bob"] }, "me", "Bob")).toMatchObject({
      title: "Opponent fled",
      tone: "neutral",
    });
    expect(describeBattleResult({ loserId: null, fledIds: ["me", "bob"] }, "me", "Bob")).toMatchObject({
      title: "Both fled",
      tone: "neutral",
    });
  });
});

describe("readApiError", () => {
  const res = (body: string) => new Response(body, { status: 400 });

  test("uses the JSON error message", async () => {
    expect(await readApiError(res(JSON.stringify({ error: "Invalid stats" })), "fallback")).toBe("Invalid stats");
  });

  test("falls back for an empty body and keeps plain text", async () => {
    expect(await readApiError(res(""), "fallback")).toBe("fallback");
    expect(await readApiError(res("Bad gateway"), "fallback")).toBe("Bad gateway");
  });

  test("uses the fallback for an HTML error page or a long text body", async () => {
    const page = "<!DOCTYPE html><html><body><h1>502 Bad Gateway</h1></body></html>";
    expect(await readApiError(res(page), "fallback")).toBe("fallback");
    expect(await readApiError(res(`  \n${page}`), "fallback")).toBe("fallback");
    expect(await readApiError(res("x".repeat(201)), "fallback")).toBe("fallback");
    expect(await readApiError(res("x".repeat(200)), "fallback")).toBe("x".repeat(200));
  });

  test("ignores a JSON body without a usable error string", async () => {
    const body = JSON.stringify({ error: "  " });
    expect(await readApiError(res(body), "fallback")).toBe(body);
  });
});

describe("createApiClient", () => {
  const realFetch = globalThis.fetch;
  const capture = async (client: ReturnType<typeof createApiClient>) => {
    let headers: Headers | undefined;
    globalThis.fetch = (async (input: Request | string, init?: RequestInit) => {
      headers = new Headers(input instanceof Request ? input.headers : init?.headers);
      return new Response("{}");
    }) as unknown as typeof fetch;
    try {
      await client.api.match.leave.$post();
    } finally {
      globalThis.fetch = realFetch;
    }
    return headers!;
  };

  test("sends the session token as a Bearer header", async () => {
    expect((await capture(createApiClient("tok123"))).get("Authorization")).toBe("Bearer tok123");
  });

  test("sends no Authorization header without a token", async () => {
    expect((await capture(createApiClient())).get("Authorization")).toBeNull();
  });
});
