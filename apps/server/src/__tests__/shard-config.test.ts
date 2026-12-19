/**
 * Region codes and match ids, which the Worker router, the lobby and the room share.
 */
import { describe, expect, test } from "bun:test";
import { CONTINENTS, isContinent, newMatchId, parseMatchId, randomHex } from "shared/shard-config";
import { MATCH_CONFIG, matchConfigFromEnv } from "../match-config";

describe("isContinent", () => {
  test("accepts exactly the supported region codes", () => {
    for (const c of CONTINENTS) expect(isContinent(c)).toBe(true);
    for (const bad of ["", "NA", "an", "antarctica", "na-1"]) expect(isContinent(bad)).toBe(false);
  });
});

describe("match ids", () => {
  test("a new id is region-prefixed, parses back and is not repeated", () => {
    const ids = new Set<string>();
    for (const c of CONTINENTS) {
      const id = newMatchId(c);
      expect(id).toMatch(new RegExp(`^${c}-[0-9a-f]{12}$`));
      expect(parseMatchId(id)).toEqual({ continent: c });
      ids.add(id);
    }
    expect(ids.size).toBe(CONTINENTS.length);
    expect(new Set(Array.from({ length: 50 }, () => newMatchId("na"))).size).toBe(50);
  });

  test("rejects anything that is not a well-formed match id", () => {
    for (const bad of [
      "",
      "na",
      "na-",
      "na-overworld-1",
      "overworld-1",
      "xx-0123456789ab",
      "na-0123456789a",
      "na-0123456789abc",
      "NA-0123456789ab",
      "na-0123456789AB",
      "na-0123456789ag",
      " na-0123456789ab",
      "na-0123456789ab\n",
    ]) {
      expect(parseMatchId(bad)).toBeNull();
    }
  });
});

describe("matchConfigFromEnv", () => {
  test("defaults: a 20-player game that starts 10 seconds after it is full", () => {
    expect(matchConfigFromEnv({})).toEqual(MATCH_CONFIG);
    expect(MATCH_CONFIG).toMatchObject({
      matchSize: 20,
      maxPlayers: 20,
      minPlayers: 20,
      startWaitSeconds: 10,
    });
  });

  test("MATCH_SIZE is 10 or 20 and moves both player limits; anything else keeps the default", () => {
    expect(matchConfigFromEnv({ MATCH_SIZE: "20" })).toMatchObject({ matchSize: 20, maxPlayers: 20, minPlayers: 20 });
    expect(matchConfigFromEnv({ MATCH_SIZE: "10" })).toMatchObject({ matchSize: 10, maxPlayers: 10, minPlayers: 10 });
    for (const bad of ["15", "0", "abc", "", "20.5"]) {
      expect(matchConfigFromEnv({ MATCH_SIZE: bad })).toEqual(MATCH_CONFIG);
    }
    // The player limits are test settings that win over the size.
    expect(matchConfigFromEnv({ MATCH_SIZE: "20", MATCH_MAX_PLAYERS: "3", MATCH_MIN_PLAYERS: "2" })).toMatchObject({
      matchSize: 20,
      maxPlayers: 3,
      minPlayers: 2,
    });
  });

  test("applies valid overrides", () => {
    expect(
      matchConfigFromEnv({
        MATCH_MAX_PLAYERS: "8",
        MATCH_MIN_PLAYERS: "3",
        MATCH_START_WAIT_SECONDS: "1",
        MATCH_MAX_MINUTES: "5",
        MATCH_NO_SHOW_SECONDS: "10",
        MATCH_ABSENT_SECONDS: "20",
        MATCH_SOCKET_SILENCE_MS: "1500",
        MATCH_LIVENESS_CHECK_MS: "500",
        MATCH_FINALIZE_RETRY_MS: "600",
        MATCH_NITRO_MS: "4000",
        MATCH_TRAVEL_STEP_MS: "200",
        MATCH_TRIP_ANNOUNCE_MS: "50",
        MATCH_DUEL_AVOID_DELAY_MS: "300",
        MATCH_ALARM_TICK_MS: "250",
        MATCH_BUILDINGS_PER_PLAYER: "2",
        MATCH_ORDERED_START: "1",
      }),
    ).toEqual({
      matchSize: 20,
      maxPlayers: 8,
      minPlayers: 3,
      startWaitSeconds: 1,
      maxMinutes: 5,
      noShowSeconds: 10,
      absentSeconds: 20,
      socketSilenceMs: 1500,
      livenessCheckMs: 500,
      finalizeRetryMs: 600,
      nitroMs: 4000,
      travelStepMs: 200,
      tripAnnounceMs: 50,
      duelAvoidDelayMs: 300,
      alarmTickMs: 250,
      buildingsPerPlayer: 2,
      orderedStart: true,
    });
  });

  test("ignores invalid values and never lets the minimum exceed the maximum or drop below 2", () => {
    expect(matchConfigFromEnv({ MATCH_MAX_PLAYERS: "abc", MATCH_START_WAIT_SECONDS: "-1" })).toEqual(MATCH_CONFIG);
    expect(matchConfigFromEnv({ MATCH_BUILDINGS_PER_PLAYER: "0" }).buildingsPerPlayer).toBe(6);
    expect(matchConfigFromEnv({ MATCH_MIN_PLAYERS: "1" }).minPlayers).toBe(MATCH_CONFIG.minPlayers);
    expect(matchConfigFromEnv({ MATCH_MAX_PLAYERS: "4", MATCH_MIN_PLAYERS: "9" }).minPlayers).toBe(4);
    expect(matchConfigFromEnv({ MATCH_MAX_PLAYERS: "21" }).maxPlayers).toBe(MATCH_CONFIG.maxPlayers); // 20 is the most
    expect(matchConfigFromEnv({ MATCH_MAX_PLAYERS: "20" }).maxPlayers).toBe(20);
    expect(matchConfigFromEnv({ MATCH_START_WAIT_SECONDS: "0" }).startWaitSeconds).toBe(0);
    for (const bad of ["abc", "5", "100000", "1.5", ""]) {
      expect(matchConfigFromEnv({ MATCH_TRAVEL_STEP_MS: bad }).travelStepMs).toBe(5000);
    }
    expect(matchConfigFromEnv({ MATCH_TRIP_ANNOUNCE_MS: "1000" }).tripAnnounceMs).toBe(1000); // batches of a second
    expect(matchConfigFromEnv({}).tripAnnounceMs).toBe(0); // the default announces at once
    for (const bad of ["abc", "-1", "60001", "1.5", ""]) {
      expect(matchConfigFromEnv({ MATCH_TRIP_ANNOUNCE_MS: bad }).tripAnnounceMs).toBe(0);
    }
    expect(matchConfigFromEnv({ MATCH_DUEL_AVOID_DELAY_MS: "0" }).duelAvoidDelayMs).toBe(0); // 0 turns the delay off
    for (const bad of ["abc", "-1", "60001", "1.5", ""]) {
      expect(matchConfigFromEnv({ MATCH_DUEL_AVOID_DELAY_MS: bad }).duelAvoidDelayMs).toBe(3000);
    }
    expect(matchConfigFromEnv({ MATCH_ALARM_TICK_MS: "100" }).alarmTickMs).toBe(100); // a tick can be switched on
    expect(matchConfigFromEnv({ MATCH_ALARM_TICK_MS: "0" }).alarmTickMs).toBe(0);
    for (const bad of ["abc", "-1", "5001", "1.5", ""]) {
      expect(matchConfigFromEnv({ MATCH_ALARM_TICK_MS: bad }).alarmTickMs).toBe(0); // the default: no tick
    }
    for (const bad of ["abc", "199", "300001", "1.5", ""]) {
      expect(matchConfigFromEnv({ MATCH_SOCKET_SILENCE_MS: bad }).socketSilenceMs).toBe(15_000);
    }
    for (const bad of ["abc", "49", "60001", "1.5", ""]) {
      expect(matchConfigFromEnv({ MATCH_LIVENESS_CHECK_MS: bad }).livenessCheckMs).toBe(5_000);
      expect(matchConfigFromEnv({ MATCH_FINALIZE_RETRY_MS: bad }).finalizeRetryMs).toBe(5_000);
    }
    expect(matchConfigFromEnv({ MATCH_ORDERED_START: "0" }).orderedStart).toBe(false);
    expect(matchConfigFromEnv({ MATCH_ORDERED_START: "yes" }).orderedStart).toBe(false);
  });

  test("a real game takes 5 seconds a step, has no alarm tick and starts players in random buildings", () => {
    expect(MATCH_CONFIG).toMatchObject({
      travelStepMs: 5000,
      tripAnnounceMs: 0,
      duelAvoidDelayMs: 3000,
      alarmTickMs: 0,
      orderedStart: false,
    });
  });
});

describe("randomHex", () => {
  test("gives the asked number of lowercase hex digits, different each time", () => {
    expect(randomHex(8)).toMatch(/^[0-9a-f]{8}$/);
    expect(randomHex(12)).toMatch(/^[0-9a-f]{12}$/);
    expect(randomHex(12)).not.toBe(randomHex(12));
  });
});
