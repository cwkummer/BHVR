import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { MIN_JWT_SECRET_LENGTH, requireGoogleClientId, requireJwtSecret } from "../config";

describe("required configuration", () => {
  test("JWT_SECRET must exist and be at least 32 characters", () => {
    expect(MIN_JWT_SECRET_LENGTH).toBe(32);
    expect(() => requireJwtSecret({})).toThrow("JWT_SECRET");
    expect(() => requireJwtSecret({ JWT_SECRET: "" })).toThrow();
    expect(() => requireJwtSecret({ JWT_SECRET: "short" })).toThrow();
    expect(() => requireJwtSecret({ JWT_SECRET: "12345678" })).toThrow(); // the old minimum
    expect(() => requireJwtSecret({ JWT_SECRET: "x".repeat(31) })).toThrow();
    expect(requireJwtSecret({ JWT_SECRET: "x".repeat(32) })).toBe("x".repeat(32));
  });

  test("surrounding whitespace does not count toward the length and is trimmed", () => {
    expect(() => requireJwtSecret({ JWT_SECRET: `  ${"x".repeat(20)}  ` })).toThrow();
    expect(requireJwtSecret({ JWT_SECRET: `\n${"y".repeat(40)} ` })).toBe("y".repeat(40));
  });

  test("GOOGLE_CLIENT_ID must exist and is trimmed", () => {
    expect(() => requireGoogleClientId({})).toThrow("GOOGLE_CLIENT_ID");
    expect(() => requireGoogleClientId({ GOOGLE_CLIENT_ID: "   " })).toThrow();
    expect(requireGoogleClientId({ GOOGLE_CLIENT_ID: " abc.apps.googleusercontent.com " })).toBe(
      "abc.apps.googleusercontent.com",
    );
  });
});

describe("wrangler.jsonc", () => {
  // Environments inherit almost nothing from the top level, so the prod copy of each setting must be kept in step by
  // hand. This catches the two drifting apart. Only the deliberate differences (names, ids, namespaces) may differ.
  const config = Bun.JSONC.parse(readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8")) as Record<
    string,
    any
  >;
  const prod = config.env.prod;

  test("prod repeats the top-level settings that environments do not inherit", () => {
    for (const key of ["rules", "observability", "assets", "durable_objects", "migrations", "preview_urls"]) {
      expect(prod[key], key).toEqual(config[key]);
    }
  });

  test("prod has the same D1 binding and rate limits, differing only in ids", () => {
    const strip = (list: Record<string, unknown>[], drop: string[]) =>
      list.map((entry) => Object.fromEntries(Object.entries(entry).filter(([k]) => !drop.includes(k))));
    expect(strip(prod.d1_databases, ["database_name", "database_id"])).toEqual(
      strip(config.d1_databases, ["database_name", "database_id"]),
    );
    expect(strip(prod.ratelimits, ["namespace_id"])).toEqual(strip(config.ratelimits, ["namespace_id"]));
  });
});
