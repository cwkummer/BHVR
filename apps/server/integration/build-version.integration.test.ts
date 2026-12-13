/**
 * The build id (`BUILD_ID`, set by the deploy scripts), against a real Worker started with one: every API answer
 * carries it in `X-Build-Id`, and so does the first message on a room socket (`SYNC_STATE.buildId`), so that a page loaded
 * before a deploy can tell it is out of date (the client side is `apps/client/src/build.ts`).
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GameClient, sleep } from "./support/client";
import { startServer, type TestServer } from "./support/server";

const BUILD_ID = "abc123def456-test";
let server: TestServer;
let clients: GameClient[] = [];

beforeAll(async () => {
  server = await startServer(
    ["ver1", "ver2"].map((id) => ({ id, username: id.toUpperCase() })),
    { vars: { BUILD_ID } },
  );
}, 120_000);

afterEach(async () => {
  await Promise.all(clients.map((c) => c.close()));
  clients = [];
  await sleep(150);
});

afterAll(async () => {
  await server?.stop();
});

test("every API answer, whatever its status, carries the build id", async () => {
  const health = await fetch(`${server.baseUrl}/api/health`);
  expect(health.status).toBe(200);
  expect(health.headers.get("X-Build-Id")).toBe(BUILD_ID);
  const refused = await fetch(`${server.baseUrl}/api/join`, { method: "POST", body: "{}" }); // no session: 401
  expect(refused.status).toBe(401);
  expect(refused.headers.get("X-Build-Id")).toBe(BUILD_ID);
  const signedIn = await fetch(`${server.baseUrl}/api/join`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await server.token("ver1")}` },
  });
  expect(signedIn.headers.get("X-Build-Id")).toBe(BUILD_ID);
});

test("the room tells a connecting player which build it runs", async () => {
  const players = await GameClient.joinMatch(server, ["ver1", "ver2"]);
  clients.push(...players);
  for (const c of players) expect(c.all("SYNC_STATE")[0].buildId).toBe(BUILD_ID);
});
