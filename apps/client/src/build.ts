/**
 * Notices when the page is older than the server. The game is a single-page app, so a tab opened before a deploy keeps
 * running its old code, which cannot play against a newer server (messages and screens change). The deploy scripts give
 * the client bundle (`VITE_BUILD_ID`) and the Worker (`BUILD_ID`) the same id; the server sends its id with every API
 * answer (the `X-Build-Id` header) and when a socket connects (`SYNC_STATE.buildId`), and `report` compares it with the
 * client's own. When they differ the page shows a reload prompt (`UpdateRequired`). A build with no id (local
 * development) or a server that sends none never counts as out of date.
 */

export type BuildWatch = {
  /** Tells the watch which build the server runs (null or empty means unknown: it changes nothing). */
  report(serverBuildId: string | null | undefined): void;
  /** Whether the server has been seen running a different build. Once true it stays true: only a reload clears it. */
  outdated(): boolean;
  subscribe(listener: () => void): () => void;
};

export function createBuildWatch(clientBuildId: string | undefined): BuildWatch {
  let outdated = false;
  const listeners = new Set<() => void>();
  return {
    report(serverBuildId) {
      if (outdated || !clientBuildId || !serverBuildId || serverBuildId === clientBuildId) return;
      outdated = true;
      for (const listener of [...listeners]) listener();
    },
    outdated: () => outdated,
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
