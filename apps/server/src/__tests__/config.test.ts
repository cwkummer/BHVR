import { Database } from "bun:sqlite";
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

  test("duel pausing is on in dev and absent from prod", () => {
    expect(config.vars).toEqual({ DUEL_PAUSE_ENABLED: "1" });
    expect(prod.vars).toBeUndefined();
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

describe("Durable Object migrations", () => {
  // Drizzle's schema cannot express WITHOUT ROWID, so the migration is edited by hand, and a later
  // generated migration that rebuilds a table would silently lose it (see docs/decisions.md). Apply every migration
  // in order to an empty database and check what the room would really end up with.
  const dir = new URL("../../drizzle-do/migrations/", import.meta.url);
  const journal = JSON.parse(readFileSync(new URL("meta/_journal.json", dir), "utf8")) as {
    entries: { tag: string }[];
  };

  test("every table the migrations leave behind is WITHOUT ROWID", () => {
    const db = new Database(":memory:");
    for (const { tag } of journal.entries) {
      for (const statement of readFileSync(new URL(`${tag}.sql`, dir), "utf8").split("--> statement-breakpoint")) {
        db.run(statement);
      }
    }
    const tables = db.query("SELECT name, sql FROM sqlite_master WHERE type = 'table'").all() as {
      name: string;
      sql: string;
    }[];
    expect(tables.map((table) => table.name).sort()).toEqual(["battles", "items", "match_state", "rockets", "roster"]);
    for (const { name, sql } of tables) {
      expect(sql, `${name} must be WITHOUT ROWID`).toMatch(/WITHOUT ROWID\s*$/i);
    }
  });
});
