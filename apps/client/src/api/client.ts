/**
 * Typed HTTP/RPC client helpers for communicating with the Hono server worker.
 * Uses Hono's `hc<AppType>` client so request paths, JSON payloads, and response types
 * stay synchronized with the backend route definitions without duplicating schemas.
 */
import { hc, type InferResponseType } from "hono/client";
import type { AppType } from "../../../server/src/index";
import { buildWatch } from "../build";

/**
 * `fetch` that also reports which build the server runs (its `X-Build-Id` header) to `buildWatch`, so a page left open
 * across a deploy finds out (see `build.ts`). Every request the page makes to the API goes through it.
 */
export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const res = await globalThis.fetch(input, init);
  buildWatch.report(res.headers.get("X-Build-Id"));
  return res;
}

/**
 * Creates a Hono RPC client targeting the same origin ("/").
 * When `authToken` is provided, attaches a `Bearer` Authorization header to every request
 * so session-authenticated endpoints (/api/join, /api/username, /api/lobby/leave, /api/match/leave) can verify identity.
 */
export function createApiClient(authToken?: string) {
  return hc<AppType>("/", {
    headers: (): Record<string, string> => (authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    fetch: apiFetch,
  });
}

/**
 * Unauthenticated RPC client instance used for public endpoints such as `/api/auth/google`.
 */
export const publicApiClient = createApiClient();

/** What `/api/join` answers: the player's match (with a ticket), the results of a finished match, or the lobby. */
export type JoinSuccess = InferResponseType<typeof publicApiClient.api.join.$post, 200>;

/**
 * The parts of a response the app reads. The typed client's responses (`ClientResponse`) have them, as do `fetch`'s,
 * whichever `Response` type the compiler is using (the browser's or Bun's).
 */
export type ApiResponse = Pick<Response, "ok" | "status" | "json" | "text">;

/** The longest plain-text error body shown to the player as it is. */
const MAX_PLAIN_ERROR_LENGTH = 200;

/**
 * Extracts a human-readable error message from a failed `fetch`/Hono `Response`.
 * Attempts to parse a JSON `{ error: string }` payload first, then uses a short plain-text body as it is. An empty
 * body, a long one or an HTML page (a proxy's or the edge's error page, not the server's own answer) gives the
 * caller-supplied `fallback`, so a player never reads markup.
 */
export async function readApiError(res: Pick<Response, "text">, fallback: string): Promise<string> {
  const text = await res.text();
  if (!text) return fallback;
  try {
    const parsed = JSON.parse(text) as { error?: unknown };
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      return parsed.error;
    }
  } catch {
    // Response body is not valid JSON; judged as plain text below.
  }
  const plain = text.trim();
  return plain.length > MAX_PLAIN_ERROR_LENGTH || plain.startsWith("<") ? fallback : text;
}
