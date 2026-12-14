/**
 * The two errors `useGameRoom` tells apart by `name`: the names must stay what the hook (and tests that raise the
 * errors without importing the classes) expect.
 */
import { describe, expect, test } from "bun:test";
import { AUTH_EXPIRED_ERROR, AuthExpiredError, ROOM_UNAVAILABLE_ERROR, RoomUnavailableError } from "../api/errors";

describe("api errors", () => {
  test("AuthExpiredError is recognised by its name and has a default message", () => {
    const e = new AuthExpiredError();
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe(AUTH_EXPIRED_ERROR);
    expect(e.name).toBe("AuthExpiredError");
    expect(e.message).toContain("sign in");
    expect(new AuthExpiredError("custom").message).toBe("custom");
  });

  test("RoomUnavailableError is recognised by its name and has a default message", () => {
    const e = new RoomUnavailableError();
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe(ROOM_UNAVAILABLE_ERROR);
    expect(e.name).toBe("RoomUnavailableError");
    expect(e.message).toBe("Room unavailable");
    expect(new RoomUnavailableError("gone").message).toBe("gone");
  });
});
