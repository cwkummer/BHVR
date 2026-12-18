/**
 * Config for the Durable Object tests in `do-tests/`, which run inside the real Workers runtime (Miniflare) with the
 * bindings from `wrangler.jsonc`. Run them with `bun run test:do`. `.mts` because the server package is not ESM.
 */
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      // The D1 migrations are read here (in Node) and applied to the test database by `do-tests/setup.ts`.
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./drizzle-d1/migrations"),
          // A small match, so a full queue is three players.
          MATCH_MAX_PLAYERS: "3",
          MATCH_MIN_PLAYERS: "2",
          // A 15-second countdown (the game's is 10), so a test can tell it from a one-second step; `lobby.do.test.ts` reads it from here.
          MATCH_START_WAIT_SECONDS: "15",
          // 4 × 3 players is a 4-column, 3-row map of 12 buildings; `do-tests/room-support.ts` builds the test map from these.
          MATCH_BUILDINGS_PER_PLAYER: "4",
          // Players who never connect (the room tests have no sockets) forfeit after an hour, not 30 seconds.
          MATCH_NO_SHOW_SECONDS: "3600",
          // The alarm goes off at exactly the time wanted, so the tests can check it; one describe turns the tick on.
          MATCH_ALARM_TICK_MS: "0",
        },
      },
    })),
  ],
  test: { include: ["do-tests/**/*.test.ts"], setupFiles: ["./do-tests/setup.ts"] },
});
