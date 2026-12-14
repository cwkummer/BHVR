/** `requestSilentGoogleCredential`: how each answer of Google's One Tap ends the request (fake `window.google`). */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

type Moment = { notDisplayed?: boolean; skipped?: boolean; dismissed?: string };
type Callback = (r: { credential?: string }) => void;

let callback: Callback = () => {};
let onMoment: (m: unknown) => void = () => {};
let request: () => Promise<string | null>;
const saved: Record<string, unknown> = {};

const moment = (m: Moment) => ({
  isNotDisplayed: () => m.notDisplayed === true,
  isSkippedMoment: () => m.skipped === true,
  isDismissedMoment: () => m.dismissed !== undefined,
  getDismissedReason: () => m.dismissed ?? "",
});

beforeAll(async () => {
  saved.client = process.env.VITE_GOOGLE_CLIENT_ID;
  saved.window = (globalThis as Record<string, unknown>).window;
  process.env.VITE_GOOGLE_CLIENT_ID = "client-id";
  (globalThis as Record<string, unknown>).window = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    google: {
      accounts: {
        id: {
          initialize: (c: { callback: Callback }) => {
            callback = c.callback;
          },
          prompt: (fn: (m: unknown) => void) => {
            onMoment = fn;
          },
          cancel: () => {},
          renderButton: () => {},
        },
      },
    },
  };
  request = (await import("../auth/google")).requestSilentGoogleCredential;
});

afterAll(() => {
  process.env.VITE_GOOGLE_CLIENT_ID = saved.client as string | undefined;
  (globalThis as Record<string, unknown>).window = saved.window;
});

describe("requestSilentGoogleCredential", () => {
  test("resolves with the credential Google hands back", async () => {
    const p = request();
    callback({ credential: "jwt" });
    expect(await p).toBe("jwt");
  });

  test.each([
    ["not displayed", { notDisplayed: true }],
    ["skipped", { skipped: true }],
    ["dismissed by the player", { dismissed: "user_cancel" }],
  ])("resolves null at once when One Tap is %s", async (_name, m) => {
    const p = request();
    onMoment(moment(m));
    expect(await p).toBeNull();
  });

  test("a dismissal because the credential was returned does not lose the credential, in either order", async () => {
    const first = request();
    onMoment(moment({ dismissed: "credential_returned" }));
    callback({ credential: "jwt" });
    expect(await first).toBe("jwt");

    const second = request();
    callback({ credential: "jwt2" });
    onMoment(moment({ dismissed: "credential_returned" }));
    expect(await second).toBe("jwt2");
  });
});
