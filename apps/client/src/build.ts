/**
 * Notices when the page is older than the server. The game is a single-page app, so a tab opened before a deploy keeps
 * running its old code, which cannot play against a newer server (messages and screens change). The deploy scripts give
 * the client bundle (`VITE_BUILD_ID`) and the Worker (`BUILD_ID`) the same id; the server sends its id with every API
 * answer (the `X-Build-Id` header) and when a socket connects (`SYNC_STATE.buildId`), and `report` compares it with the
 * client's own. When they differ the page reloads itself (`UpdateRequired`), once per server build: if it comes back
 * still out of date for the same build (an old bundle served from a cache, say), it shows a Reload button instead of
 * reloading again (`shouldAutoReload`). A build with no id (local development) or a server that sends none never counts
 * as out of date.
 */

export type BuildWatch = {
  /** Tells the watch which build the server runs (null or empty means unknown: it changes nothing). */
  report(serverBuildId: string | null | undefined): void;
  /** Whether the server has been seen running a different build. Once true it stays true: only a reload clears it. */
  outdated(): boolean;
  /** The build the server was seen running when the page became out of date (null until then). */
  serverBuildId(): string | null;
  subscribe(listener: () => void): () => void;
};

export function createBuildWatch(clientBuildId: string | undefined): BuildWatch {
  let outdated = false;
  let seen: string | null = null;
  const listeners = new Set<() => void>();
  return {
    report(serverBuildId) {
      if (outdated || !clientBuildId || !serverBuildId || serverBuildId === clientBuildId) return;
      outdated = true;
      seen = serverBuildId;
      for (const listener of [...listeners]) listener();
    },
    outdated: () => outdated,
    serverBuildId: () => seen,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** The id this bundle was built with (empty when it was built without one, as in development). */
export const CLIENT_BUILD_ID: string = import.meta.env.VITE_BUILD_ID ?? "";

/** The page's own watch, fed by the API client and the room connection. */
export const buildWatch = createBuildWatch(CLIENT_BUILD_ID);

/** Where the page notes the server build it last reloaded for (per tab: `sessionStorage`). */
export const RELOADED_FOR_KEY = "bhvr:reloadedFor";

type TabStorage = Pick<Storage, "getItem" | "setItem">;

/**
 * Whether the page should reload by itself to pick up the server's build `serverBuildId`. It may, once: the first time
 * it notes the build in `storage` and says yes. If the page is still out of date for the same build after that reload,
 * reloading again would loop, so it says no and the page shows the Reload button. Without working storage it cannot
 * guard against a loop, so it says no as well. The answer is kept for the life of the page, so asking twice (React
 * runs effects twice in development) gives the same answer.
 */
export function shouldAutoReload(serverBuildId: string, storage: TabStorage | null): boolean {
  const known = decisions.get(serverBuildId);
  if (known !== undefined) return known;
  let answer = false;
  try {
    if (storage && storage.getItem(RELOADED_FOR_KEY) !== serverBuildId) {
      storage.setItem(RELOADED_FOR_KEY, serverBuildId);
      answer = true;
    }
  } catch {
    answer = false;
  }
  decisions.set(serverBuildId, answer);
  return answer;
}
const decisions = new Map<string, boolean>();

/** Forgets the answers given so far (tests only). */
export function resetAutoReloadDecisions(): void {
  decisions.clear();
}
