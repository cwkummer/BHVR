/**
 * Keeps the clients a test file opens, so the file's `afterEach` can close them all. `joinTogether` joins the given
 * users into one match and tracks the clients it returns.
 */
import { GameClient } from "./client";
import type { TestServer } from "./server";

export function trackedClients(getServer: () => TestServer) {
  let clients: GameClient[] = [];
  const track = <T extends GameClient>(c: T): T => (clients.push(c), c);
  return {
    track,
    joinTogether: async (userIds: string[]) => (await GameClient.joinMatch(getServer(), userIds)).map(track),
    closeAll: async () => {
      await Promise.all(clients.map((c) => c.close()));
      clients = [];
    },
  };
}
