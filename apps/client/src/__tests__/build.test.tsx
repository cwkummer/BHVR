/**
 * The build version check (`build.ts`): when a page decides it is out of date, what tells it so (API answers and the
 * room's first message), and the reload it makes: once by itself, then a Reload button if that did not help.
 */
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { apiFetch, createApiClient } from "../api/client";
import {
  buildWatch,
  CLIENT_BUILD_ID,
  createBuildWatch,
  RELOADED_FOR_KEY,
  resetAutoReloadDecisions,
  shouldAutoReload,
} from "../build";
import { UpdateRequired } from "../components/UpdateRequired";

describe("createBuildWatch", () => {
  test("a server on another build makes the page out of date, once, and it stays so", () => {
    const w = createBuildWatch("abc");
    let calls = 0;
    w.subscribe(() => calls++);
    expect(w.outdated()).toBe(false);
    w.report("abc");
    expect(w.outdated()).toBe(false);
    expect(w.serverBuildId()).toBeNull();
    w.report("def");
    expect(w.outdated()).toBe(true);
    expect(w.serverBuildId()).toBe("def");
    w.report("def");
    w.report("abc"); // only a reload clears it
    expect(w.outdated()).toBe(true);
    expect(calls).toBe(1);
  });

  test("an unknown build never counts: no id here, no id from the server, or an empty one", () => {
    const noClientId = createBuildWatch("");
    noClientId.report("def");
    expect(noClientId.outdated()).toBe(false);
    expect(createBuildWatch(undefined).outdated()).toBe(false);
    const w = createBuildWatch("abc");
    w.report(null);
    w.report(undefined);
    w.report("");
    expect(w.outdated()).toBe(false);
  });

  test("a listener can leave", () => {
    const w = createBuildWatch("abc");
    let calls = 0;
    const leave = w.subscribe(() => calls++);
    leave();
    w.report("def");
    expect(calls).toBe(0);
  });

  test("the page's own id is the one the tests set up (the same name a deploy gives the bundle)", () => {
    expect(CLIENT_BUILD_ID).toBe("test-build");
  });
});

describe("what feeds the page's watch", () => {
  const realFetch = globalThis.fetch;
  const realReport = buildWatch.report;
  const heard: (string | null | undefined)[] = [];
  afterEach(() => {
    globalThis.fetch = realFetch;
    buildWatch.report = realReport;
    heard.length = 0;
  });

  test("every API answer is passed on with the build id the server sent", async () => {
    buildWatch.report = (id) => void heard.push(id);
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json", "X-Build-Id": "newer" },
      })) as unknown as typeof fetch;
    const res = await createApiClient("token").api.health.$get();
    expect(res.status).toBe(200);
    expect(heard).toEqual(["newer"]);
  });

  test("the join request, made with the shared fetch, passes on the build id too", async () => {
    buildWatch.report = (id) => void heard.push(id);
    globalThis.fetch = (async () =>
      new Response("{}", { headers: { "X-Build-Id": "newer" } })) as unknown as typeof fetch;
    await apiFetch("/api/join", { method: "POST" });
    expect(heard).toEqual(["newer"]);
  });

  test("an answer with no build id passes on nothing", async () => {
    buildWatch.report = (id) => void heard.push(id);
    globalThis.fetch = (async () =>
      new Response("{}", { headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;
    await createApiClient().api.health.$get();
    expect(heard).toEqual([null]);
  });
});

/** A stand-in for `sessionStorage`. */
const memoryStorage = (initial: Record<string, string> = {}) => {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
  };
};

describe("shouldAutoReload", () => {
  afterEach(() => resetAutoReloadDecisions());

  test("reloads once for a new server build and notes it", () => {
    const storage = memoryStorage();
    expect(shouldAutoReload("v2", storage)).toBe(true);
    expect(storage.items.get(RELOADED_FOR_KEY)).toBe("v2");
  });

  test("after reloading for a build, the page does not reload for it again (no loop)", () => {
    expect(shouldAutoReload("v2", memoryStorage({ [RELOADED_FOR_KEY]: "v2" }))).toBe(false);
  });

  test("a later deploy is reloaded for again", () => {
    expect(shouldAutoReload("v3", memoryStorage({ [RELOADED_FOR_KEY]: "v2" }))).toBe(true);
  });

  test("without working storage it cannot guard against a loop, so it does not reload by itself", () => {
    expect(shouldAutoReload("v2", null)).toBe(false);
    resetAutoReloadDecisions();
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {},
    };
    expect(shouldAutoReload("v2", broken)).toBe(false);
  });

  test("asking again in the same page gives the same answer", () => {
    const storage = memoryStorage();
    expect(shouldAutoReload("v2", storage)).toBe(true);
    expect(shouldAutoReload("v2", storage)).toBe(true);
  });
});

describe("UpdateRequired", () => {
  beforeAll(() => {
    const win = new Window({ url: "https://game.test/" });
    Object.assign(globalThis, { window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true });
  });
  afterEach(() => resetAutoReloadDecisions());

  const render = async (storage: ReturnType<typeof memoryStorage>) => {
    let reloads = 0;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(<UpdateRequired serverBuildId="v2" storage={storage} onReload={() => void reloads++} />),
    );
    return { host, root, reloads: () => reloads };
  };

  test("reloads by itself and says it is updating", async () => {
    const { host, root, reloads } = await render(memoryStorage());
    expect(reloads()).toBeGreaterThanOrEqual(1);
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(host.textContent).toContain("Updating to the new version");
    expect(host.textContent).toContain("you come back to it where you left off");
    expect(host.querySelector("button")).toBeNull();
    await act(async () => root.unmount());
  });

  test("if a reload for this build already happened, it explains and reloads only when asked", async () => {
    const { host, root, reloads } = await render(memoryStorage({ [RELOADED_FOR_KEY]: "v2" }));
    expect(reloads()).toBe(0);
    expect(host.textContent).toContain("A new version is available");
    expect(host.textContent).toContain("you come back to it where you left off");
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent === "Reload")!;
    await act(async () => button.click());
    expect(reloads()).toBe(1);
    await act(async () => root.unmount());
  });
});
