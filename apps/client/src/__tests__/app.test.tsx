/**
 * The app shell (`App.tsx`) end to end against a fake server (`fetch`) in a fake browser: how the screens follow the
 * server's answers, how a failed lobby poll is handled, and how a sign-out in another tab reaches this one.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import App from "../App";
import { SESSION_STORAGE_KEY } from "../session-token";
import { button, click } from "./dom-support";

const GLOBALS = ["window", "document", "localStorage", "sessionStorage", "IS_REACT_ACT_ENVIRONMENT", "fetch"];
const saved: Record<string, unknown> = {};
const realFetch = globalThis.fetch;

/** A session token the app can read the player id from (the signature is never checked in the browser). */
const tokenFor = (sub: string) => `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, "")}.s`;

type Call = { path: string; token: string | undefined; body: string | null };
let calls: Call[] = [];
/** What `/api/join` answers, by the order of the poll (the first answer is the build choice, then the lobby). */
let pollAnswers: Array<() => Response> = [];
let win: Window;
let root: Root | null = null;
let host: HTMLElement;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const lobby = () =>
  json({
    status: "lobby",
    lobby: { queued: 1, minPlayers: 2, maxPlayers: 20, startsAt: null, serverNow: Date.now() },
  });
const failure = (message = "Server error") => json({ error: message }, 500);

beforeAll(() => {
  win = new Window({ url: "https://game.test/" });
  for (const k of GLOBALS) saved[k] = (globalThis as Record<string, unknown>)[k];
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    localStorage: win.localStorage,
    sessionStorage: win.sessionStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
});
afterAll(() => {
  for (const k of GLOBALS) {
    if (saved[k] === undefined) delete (globalThis as Record<string, unknown>)[k];
    else (globalThis as Record<string, unknown>)[k] = saved[k];
  }
});

beforeEach(() => {
  jest.useFakeTimers();
  calls = [];
  pollAnswers = [];
  win.localStorage.clear();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const path = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      "https://game.test",
    ).pathname;
    const body = typeof init?.body === "string" ? init.body : null;
    calls.push({ path, token: headers.get("Authorization")?.replace("Bearer ", "") ?? undefined, body });
    if (path !== "/api/join") return json({ error: "unexpected" }, 404);
    if (body) return lobby(); // the stats chosen for this game: queued
    const next = pollAnswers.shift();
    return next ? next() : json({ status: "choose_stats", username: "Me" });
  }) as typeof fetch;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  jest.useRealTimers();
  globalThis.fetch = realFetch;
});

/** Starts the app signed in with a saved session. */
async function start(token = tokenFor("p1")) {
  win.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ token }));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root?.render(<App />));
  await settle();
}
/** Lets pending promises (requests, state updates) finish. */
const settle = () => act(async () => void (await Promise.resolve()));
const advance = async (ms: number) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
  await settle();
  await settle();
};
const joinLobby = async () => {
  await click(button(host, "Join lobby"));
  await settle();
  await settle();
};
const storageEvent = (newValue: string | null) =>
  act(async () => {
    win.dispatchEvent(new win.StorageEvent("storage", { key: SESSION_STORAGE_KEY, newValue: newValue ?? undefined }));
  });

describe("App screens", () => {
  test("a player with no game is asked for a build, then waits in the lobby", async () => {
    await start();
    expect(host.textContent).toContain("Choose your build");
    await joinLobby();
    expect(host.textContent).toContain("Waiting for players");
  });

  test("without a saved session the sign-in screen is shown", async () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root?.render(<App />));
    expect(host.textContent).toContain("Sign in with your Google account");
  });
});

describe("a failed lobby poll", () => {
  test("is retried: the lobby stays up through two failures in a row, and a success starts the count again", async () => {
    await start();
    await joinLobby();
    pollAnswers = [() => failure(), () => failure(), lobby, () => failure(), () => failure(), lobby];
    for (let i = 0; i < 6; i++) {
      await advance(1000);
      expect(host.textContent).toContain("Waiting for players");
      expect(host.textContent).not.toContain("Something went wrong");
    }
    expect(pollAnswers).toHaveLength(0);
  });

  test("shows the error after three in a row, with Try again", async () => {
    await start();
    await joinLobby();
    pollAnswers = [() => failure("Server error"), () => failure("Server error"), () => failure("Server error")];
    await advance(1000);
    await advance(1000);
    expect(host.textContent).toContain("Waiting for players");
    await advance(1000);
    expect(host.textContent).toContain("Something went wrong");
    expect(host.textContent).toContain("Server error");
    expect(button(host, "Try again")).toBeDefined();
  });
});

describe("a sign-out in another tab", () => {
  test("signs this tab out without touching the saved session", async () => {
    await start();
    expect(host.textContent).toContain("Choose your build");
    win.localStorage.removeItem(SESSION_STORAGE_KEY);
    await storageEvent(null);
    expect(host.textContent).toContain("Sign in with your Google account");
  });

  test("a different account signing in there signs this tab out; the same account renewing it changes only the token", async () => {
    await start();
    const renewed = tokenFor("p1");
    await storageEvent(JSON.stringify({ token: `${renewed}x` }));
    expect(host.textContent).toContain("Choose your build");
    await joinLobby();
    expect(calls.at(-1)?.token).toBe(`${renewed}x`);

    await storageEvent(JSON.stringify({ token: tokenFor("someone-else") }));
    expect(host.textContent).toContain("Sign in with your Google account");
  });

  test("an unreadable saved session is treated as a sign-out", async () => {
    await start();
    await storageEvent("not json");
    expect(host.textContent).toContain("Sign in with your Google account");
  });
});
