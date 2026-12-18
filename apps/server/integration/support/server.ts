/**
 * Starts a real `wrangler dev` Worker (with the GameRoom Durable Object and a local D1) against a
 * throwaway persistence directory, so integration tests exercise the actual runtime, routes, SQLite
 * and WebSockets without touching anyone's dev state or needing network access or secrets.
 *
 * Each test file starts its own server, so every file begins with an empty room and database.
 */
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { usernameKey } from "shared/username";
import { mintSessionToken, mintWsTicket } from "../../src/auth";
import { useClientPace } from "./client";
import { FAST_PACE, type Pace } from "./pace";

const SERVER_DIR = resolve(import.meta.dir, "../..");
const SECRET = "integration-test-secret-0123456789abcdef"; // must satisfy the 32-character minimum
const DB_NAME = "rpg-global-db-dev";
/** How long one step of a trip takes on the test server (a tenth of production's 5 seconds). */
export const STEP_MS = FAST_PACE.stepMs;

export type SeedUser = {
  id: string;
  username: string;
  /** The account's email; default `<id>@example.test`, which the room treats as a bot (a real player has their own address). */
  email?: string;
  /** Gear (stats are chosen per game when joining a lobby). */
  weaponBonus?: number;
  armorBonus?: number;
};

/** What bots need to play against a Worker: where it is and how to sign in as a seeded user. */
export type ServerEndpoint = {
  baseUrl: string;
  wsUrl: string;
  /** A valid session token for a seeded user. */
  token(userId: string): Promise<string>;
};

export type TestServer = ServerEndpoint & {
  /** A valid WebSocket ticket for `userId` and `roomId`, minted directly (the API only hands out a player's own). */
  wsTicket(userId: string, roomId: string): Promise<string>;
  /** Direct access to the Worker's local D1 database (for assertions and for changing a user's gear). */
  db: Database;
  /** The `wrangler dev` process (the Worker itself runs in a `workerd` process it started). */
  pid: number;
  /** Recent Worker log output, for diagnosing a failing test. */
  logs(): string;
  stop(): Promise<void>;
};

async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
  const port = probe.port as number;
  await probe.stop(true);
  return port;
}

function run(cmd: string[]): void {
  const r = Bun.spawnSync(cmd, { cwd: SERVER_DIR, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) {
    throw new Error(`${cmd.join(" ")} failed:\n${r.stdout.toString()}\n${r.stderr.toString()}`);
  }
}

type StartOptions = {
  vars?: Record<string, string>;
  keepAllLogs?: boolean;
  /** The timers the Worker runs at (and the test clients with it); default a tenth of production, see `pace.ts`. */
  pace?: Pace;
};

/** What a start-up has made so far, so that a failed one can be cleaned up. */
type Started = { stateDir: string; db?: Database; proc?: Bun.Subprocess };

/**
 * Boots a Worker with a fresh, migrated and seeded local database and resolves once it answers
 * `/api/health`. Call `stop()` in `afterAll`. A start-up that fails (a migration, wrangler exiting, no answer in time)
 * leaves no process, database handle or state directory behind.
 */
export async function startServer(users: SeedUser[], options: StartOptions = {}): Promise<TestServer> {
  const started: Started = { stateDir: mkdtempSync(join(tmpdir(), "bhvr-it-")) };
  try {
    return await boot(users, options, started);
  } catch (e) {
    started.proc?.kill("SIGKILL");
    started.db?.close();
    rmSync(started.stateDir, { recursive: true, force: true });
    throw e;
  }
}

async function boot(users: SeedUser[], options: StartOptions, started: Started): Promise<TestServer> {
  const pace = options.pace ?? FAST_PACE;
  useClientPace(pace);
  const { stateDir } = started;
  // wrangler refuses to start when the configured static-assets directory is missing, as on a fresh checkout
  // or in CI where the client has not been built. These tests never request a static file, so an empty one is fine.
  mkdirSync(join(SERVER_DIR, "../client/dist"), { recursive: true });

  run(["bunx", "wrangler", "d1", "migrations", "apply", DB_NAME, "--local", "--persist-to", stateDir]);

  const d1Dir = join(stateDir, "v3", "d1", "miniflare-D1DatabaseObject");
  const dbFile = readdirSync(d1Dir).find((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite");
  if (!dbFile) throw new Error(`No D1 database file found in ${d1Dir}`);
  const db = new Database(join(d1Dir, dbFile));
  started.db = db;
  db.run("PRAGMA busy_timeout = 5000");

  const insert = db.prepare(
    "INSERT INTO users (id, google_sub, email, username, username_key, weapon_bonus, armor_bonus) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  for (const u of users) {
    insert.run(
      u.id,
      `sub-${u.id}`,
      u.email ?? `${u.id}@example.test`,
      u.username,
      usernameKey(u.username),
      u.weaponBonus ?? 0,
      u.armorBonus ?? 0,
    );
  }

  const port = await freePort();
  const output: string[] = [];
  const proc = Bun.spawn(
    [
      "bunx",
      "wrangler",
      "dev",
      "--port",
      String(port),
      "--inspector-port",
      "0",
      "--persist-to",
      stateDir,
      "--var",
      `JWT_SECRET:${SECRET}`,
      "--var",
      "GOOGLE_CLIENT_ID:integration-test",
      // A match starts one second after two players have queued (production: 15 seconds). The other timers are a
      // tenth of production's (see `support/pace.ts`): rounds, the grace period for late choices, trip steps, the
      // trip announcement batch, the match time limit, the forfeit times for a player who never connects or stays away, and the liveness check
      // (ping, silence limit, check interval) and the finalize retry. Players start in the buildings 0, 1, 2… in roster order (production: random ones).
      // The player limits are 2 to 20 here (production launches 10 or 20 players, `MATCH_SIZE`), so tests can start small matches.
      // A test can override any of them.
      ...Object.entries({
        MATCH_MIN_PLAYERS: "2",
        MATCH_MAX_PLAYERS: "20",
        MATCH_START_WAIT_SECONDS: "1",
        DUEL_ROUND_MS: String(pace.roundMs),
        DUEL_ACTION_GRACE_MS: String(pace.graceMs),
        MATCH_TRAVEL_STEP_MS: String(pace.stepMs),
        MATCH_TRIP_ANNOUNCE_MS: String(pace.tripAnnounceMs),
        MATCH_DUEL_AVOID_DELAY_MS: String(pace.duelAvoidDelayMs),
        MATCH_NO_SHOW_SECONDS: String(pace.noShowSeconds),
        MATCH_ABSENT_SECONDS: String(pace.absentSeconds),
        MATCH_SOCKET_SILENCE_MS: String(pace.socketSilenceMs),
        MATCH_LIVENESS_CHECK_MS: String(pace.livenessCheckMs),
        MATCH_FINALIZE_RETRY_MS: String(pace.finalizeRetryMs),
        MATCH_MAX_MINUTES: String(pace.matchMinutes),
        MATCH_ORDERED_START: "1",
        ...options.vars,
      }).flatMap(([k, v]) => ["--var", `${k}:${v}`]),
      "--show-interactive-dev-session=false",
    ],
    { cwd: SERVER_DIR, stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" } },
  );
  const drain = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      output.push(decoder.decode(chunk));
      if (!options.keepAllLogs && output.length > 400) output.splice(0, output.length - 400);
    }
  };
  started.proc = proc;
  void drain(proc.stdout as ReadableStream<Uint8Array>);
  void drain(proc.stderr as ReadableStream<Uint8Array>);

  const baseUrl = `http://localhost:${port}`;
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      if ((await fetch(`${baseUrl}/api/health`)).ok) break;
    } catch {
      // Not listening yet.
    }
    if (proc.exitCode !== null) throw new Error(`wrangler dev exited early:\n${output.join("")}`);
    if (Date.now() > deadline) {
      proc.kill();
      throw new Error(`wrangler dev did not become healthy in time:\n${output.join("")}`);
    }
    await Bun.sleep(250);
  }

  return {
    baseUrl,
    wsUrl: `ws://localhost:${port}`,
    token: (userId) => mintSessionToken(SECRET, userId, userId),
    wsTicket: (userId, roomId) => mintWsTicket(SECRET, userId, roomId, Date.now()),
    db,
    pid: proc.pid,
    logs: () => output.join(""),
    async stop() {
      db.close();
      proc.kill();
      await Promise.race([proc.exited, Bun.sleep(8_000)]);
      if (proc.exitCode === null) proc.kill("SIGKILL");
      rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

/**
 * A deployed Worker to play against instead of a local one (the load test's `LOAD_TARGET`). Tokens are signed with
 * `secret`, which must be the Worker's own `JWT_SECRET`, and the users must already exist in its D1 database
 * (`scripts/remote-bots.sh seed`).
 */
export function remoteServer(baseUrl: string, secret: string): ServerEndpoint {
  const url = new URL(baseUrl);
  if (url.protocol !== "https:") throw new Error(`LOAD_TARGET must be an https URL: ${baseUrl}`);
  return {
    baseUrl: url.origin,
    wsUrl: `wss://${url.host}`,
    token: (userId) => mintSessionToken(secret, userId, userId),
  };
}
