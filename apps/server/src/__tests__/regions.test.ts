/**
 * Mapping a request's continent to a region and a Durable Object location hint.
 */
import { describe, expect, test } from "bun:test";
import { CONTINENTS } from "shared/shard-config";
import { locationHintFor, resolveContinent } from "../regions";

describe("resolveContinent", () => {
  test("keeps a supported code, in any letter case", () => {
    for (const c of CONTINENTS) {
      expect(resolveContinent(c)).toBe(c);
      expect(resolveContinent(c.toUpperCase())).toBe(c);
    }
  });

  test("falls back to na for a missing, unknown or non-text value", () => {
    for (const bad of [undefined, null, "", "an", "antarctica", 5, {}]) expect(resolveContinent(bad)).toBe("na");
  });
});

describe("locationHintFor", () => {
  test("gives every region its own hint", () => {
    const hints = CONTINENTS.map(locationHintFor);
    expect(new Set(hints).size).toBe(CONTINENTS.length);
    expect(locationHintFor("na")).toBe("wnam");
    expect(locationHintFor("eu")).toBe("weur");
  });
});
