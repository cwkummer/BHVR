/** The load tests' settings reader: a setting that is set but invalid must stop the run, not fall back to its default. */
import { afterEach, describe, expect, test } from "bun:test";
import { choiceEnv, intEnv } from "../../integration/load/load-env";

const NAME = "LOAD_ENV_TEST_SETTING";
afterEach(() => {
  delete process.env[NAME];
});

describe("intEnv", () => {
  test("an unset or empty setting is the default", () => {
    expect(intEnv(NAME, 7, 1, 10)).toBe(7);
    process.env[NAME] = "";
    expect(intEnv(NAME, 7, 1, 10)).toBe(7);
  });

  test("a whole number in range is used, the ends included", () => {
    for (const v of ["1", "5", "10"]) {
      process.env[NAME] = v;
      expect(intEnv(NAME, 7, 1, 10)).toBe(Number(v));
    }
  });

  test("a value out of range, fractional or not a number throws and names the setting", () => {
    for (const v of ["0", "11", "2.5", "abc", " ", "1e1x"]) {
      process.env[NAME] = v;
      expect(() => intEnv(NAME, 7, 1, 10)).toThrow(`${NAME} must be a whole number from 1 to 10`);
    }
  });
});

describe("choiceEnv", () => {
  test("an unset or empty setting is the default; a listed value is used", () => {
    expect(choiceEnv(NAME, "lose", ["lose", "end"])).toBe("lose");
    process.env[NAME] = "";
    expect(choiceEnv(NAME, "lose", ["lose", "end"])).toBe("lose");
    process.env[NAME] = "end";
    expect(choiceEnv(NAME, "lose", ["lose", "end"])).toBe("end");
  });

  test("any other value throws and lists the choices", () => {
    process.env[NAME] = "prod";
    expect(() => choiceEnv(NAME, "lose", ["lose", "end"])).toThrow(`${NAME} must be one of lose, end`);
  });
});
