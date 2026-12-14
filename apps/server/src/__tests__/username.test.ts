/**
 * Unit tests for the naming rules shared by the server and the client: what a typed name must look like, and how a
 * name from Google becomes a starting name.
 */
import { describe, expect, test } from "bun:test";
import {
  checkUsername,
  cutUsername,
  tidyUsername,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  usernameFromGoogleName,
  usernameKey,
} from "shared/username";

const ok = (raw: string) => {
  const r = checkUsername(raw);
  if (!r.ok) throw new Error(`expected ${JSON.stringify(raw)} to be accepted: ${r.error}`);
  return r.username;
};
const why = (raw: unknown) => {
  const r = checkUsername(raw);
  return r.ok ? null : r.error;
};

describe("tidyUsername", () => {
  test("trims, makes runs of whitespace one space, and normalises to NFKC", () => {
    expect(tidyUsername("  Ann \t\n  Lee ")).toBe("Ann Lee");
    expect(tidyUsername("Ann\u2028\u00a0Lee")).toBe("Ann Lee"); // line separators and non-breaking spaces are spaces
    expect(tidyUsername("Café")).toBe("Café"); // e + combining accent becomes é
  });

  test("turns letters that only look different into the plain ones", () => {
    expect(tidyUsername("𝒜𝒷𝒸")).toBe("Abc"); // script letters
    expect(tidyUsername("𝐁𝐨𝐛")).toBe("Bob"); // bold letters
    expect(tidyUsername("Ｂｏｂ")).toBe("Bob"); // fullwidth letters
    expect(tidyUsername("Ann\u3000Lee")).toBe("Ann Lee"); // an ideographic space
    expect(ok("𝐁𝐨𝐛")).toBe("Bob"); // so it is the same name as Bob, and the uniqueness check sees that
  });
});

describe("checkUsername", () => {
  test("accepts ordinary names, in any language, and returns them tidied", () => {
    expect(ok("Alice")).toBe("Alice");
    expect(ok("  Mary   Jane  ")).toBe("Mary Jane");
    expect(ok("O'Brien")).toBe("O'Brien");
    expect(ok("jean-luc_9.1")).toBe("jean-luc_9.1");
    expect(ok("José")).toBe("José");
    expect(ok("Анна")).toBe("Анна");
    expect(ok("山田太郎")).toBe("山田太郎");
    expect(ok("नमस्ते")).toBe("नमस्ते"); // combining marks are part of the script
    expect(ok("007")).toBe("007");
  });

  test("the length limits count characters, not code units", () => {
    expect(ok("a".repeat(USERNAME_MAX_LENGTH))).toHaveLength(USERNAME_MAX_LENGTH);
    expect(why("a".repeat(USERNAME_MAX_LENGTH + 1))).toMatch(/at most 20/);
    expect(why("ab")).toMatch(/at least 3/);
    expect(why("   ab   ")).toMatch(/at least 3/); // spaces do not count
    expect(ok("𐐨𐐩𐐪")).toBe("𐐨𐐩𐐪"); // three letters outside the Basic Multilingual Plane, six code units
    expect(USERNAME_MIN_LENGTH).toBe(3);
  });

  test("rejects emoji, symbols and anything invisible or text-reversing", () => {
    // Invisible and direction-changing characters are built from code points so they stay visible in this file.
    const zeroWidthSpace = String.fromCodePoint(0x200b);
    const rightToLeftOverride = String.fromCodePoint(0x202e);
    const nul = String.fromCodePoint(0);
    for (const bad of [
      "Hero🎉",
      "a<b>c",
      `a${zeroWidthSpace}b c`,
      `ab${rightToLeftOverride}c`,
      `a${nul}bc`,
      "Ann@Lee",
      "a/b/c",
    ]) {
      expect(why(bad)).not.toBeNull();
    }
    expect(why("Hero🎉")).toMatch(/letters, numbers/);
  });

  test("rejects characters Unicode marks as drawn as nothing, even though they are letters or marks", () => {
    const hangulFiller = String.fromCodePoint(0x3164);
    const halfwidthHangulFiller = String.fromCodePoint(0xffa0);
    const variationSelector = String.fromCodePoint(0xfe0f);
    const graphemeJoiner = String.fromCodePoint(0x34f);
    const mongolianSelector = String.fromCodePoint(0x180b);
    for (const bad of [
      hangulFiller.repeat(3), // a blank name
      halfwidthHangulFiller.repeat(3),
      `Bob${variationSelector}`, // looks like "Bob", is not "Bob"
      `Bo${graphemeJoiner}b`,
      `Bo${hangulFiller}b`,
      `Bo${mongolianSelector}b`,
    ]) {
      expect(why(bad)).toMatch(/letters, numbers/);
    }
  });

  test("at most 4 combining marks in a row", () => {
    const acute = String.fromCodePoint(0x301);
    expect(ok(`Lex${acute.repeat(4)}`)).toBe(`Lex${acute.repeat(4)}`);
    expect(why(`Lex${acute.repeat(5)}`)).toMatch(/no more than 4 accents/);
    expect(why(`Zo${acute.repeat(18)}`)).toMatch(/no more than 4 accents/);
    for (const name of ["Nguyễn Văn", "שָׁלוֹם", "ਪੰਜਾਬੀ", "ကြွေး", "မောင်ကြွေး", "ज़िंदगी"])
      expect(ok(name)).toBe(name.normalize("NFKC")); // real scripts
  });

  test("must start and end with a letter or number", () => {
    for (const bad of ["-Alice", "Alice-", "_bob_", ".dot.", "'quote'", "ab c-"]) {
      expect(why(bad)).toMatch(/start and end/i);
    }
  });

  test("a combining mark counts only as part of the letter it is on", () => {
    const acute = String.fromCodePoint(0x301);
    expect(why(`Bob-${acute}`)).toMatch(/start and end/i); // a mark on punctuation does not make an end
    expect(why(`Bob ${acute}`)).toMatch(/start and end/i);
    expect(ok("नमस्ते")).toBe("नमस्ते"); // ends in a vowel sign, a mark on a letter
    expect(ok(`Zoe${acute}${acute}`)).toBe(`Zoe${acute}${acute}`.normalize("NFC"));
  });

  test("anything that is not text is refused", () => {
    for (const bad of [undefined, null, 42, {}, ["Alice"], true]) expect(why(bad)).toMatch(/Enter a name/);
  });
});

describe("usernameFromGoogleName", () => {
  test("keeps a normal name as it is", () => {
    expect(usernameFromGoogleName("Alice Smith")).toBe("Alice Smith");
    expect(usernameFromGoogleName("  Zoë   O'Brien ")).toBe("Zoë O'Brien");
  });

  test("drops characters a name cannot hold instead of refusing the whole name", () => {
    expect(usernameFromGoogleName("Pat 🎉 Lee")).toBe("Pat Lee");
    expect(usernameFromGoogleName(`A${String.fromCodePoint(0x202e)}bc`)).toBe("A bc");
    expect(usernameFromGoogleName("Dr. Smith (MD)")).toBe("Dr. Smith MD");
    expect(usernameFromGoogleName(`Bo${String.fromCodePoint(0x3164)}b Lee`)).toBe("Bo b Lee"); // an invisible letter
    expect(usernameFromGoogleName(`Bob Lee-${String.fromCodePoint(0x301)}`)).toBe("Bob Lee"); // a mark left on a dash
  });

  test("cuts a long name at 20 characters without leaving a dangling space or mark", () => {
    expect(usernameFromGoogleName("x".repeat(50))).toBe("x".repeat(20));
    expect(usernameFromGoogleName("Alexander Montgomery Smithson")).toBe("Alexander Montgomery");
    expect(usernameFromGoogleName("Alexandra Montgomeries Jr")).toBe("Alexandra Montgomeri");
    expect(usernameFromGoogleName("Alexandra Montgome- Smith")).toBe("Alexandra Montgome"); // the cut leaves "- "
  });

  test("drops marks beyond the limit and cuts by whole characters", () => {
    const acute = String.fromCodePoint(0x301);
    expect(usernameFromGoogleName(`Lex${acute.repeat(10)} Lee`)).toBe(`Lex${acute.repeat(4)} Lee`);
    expect(usernameFromGoogleName("Ｂｏｂ Lee")).toBe("Bob Lee");
    expect(usernameFromGoogleName("𐐨".repeat(30))).toBe("𐐨".repeat(20));
  });

  test("gives null when nothing usable is left, so the player gets a generated name", () => {
    for (const none of [undefined, null, 5, "", "   ", "🎉🎉🎉", "Al", "-.-", String.fromCodePoint(0x200b).repeat(3)]) {
      expect(usernameFromGoogleName(none)).toBeNull();
    }
  });
});

describe("usernameKey", () => {
  test("names that are the same ignoring case have the same key, in every script", () => {
    for (const [a, b] of [
      ["Alice", "ALICE"],
      ["Émile", "émile"],
      ["Ωmega", "ωMEGA"],
      ["Straße", "STRASSE"],
      ["Σίσυφος", "ΣΊΣΥΦΟΣ"], // a final sigma
      ["Иван", "иван"],
    ]) {
      expect(usernameKey(a)).toBe(usernameKey(b));
    }
  });

  test("different names have different keys", () => {
    expect(usernameKey("Alice")).not.toBe(usernameKey("Alicia"));
    expect(usernameKey("Bob 2")).not.toBe(usernameKey("Bob2"));
  });

  test("a key is a fixed point: folding it again changes nothing", () => {
    for (const name of ["İstanbul", "Straße", "ǅ", "Σίσυφος", "Ａｌｉｃｅ"]) {
      const key = usernameKey(name);
      expect(usernameKey(key)).toBe(key);
    }
  });
});

describe("cutUsername", () => {
  test("cuts by whole characters and takes off what the cut leaves at either end", () => {
    expect(cutUsername("Alexander Montgomery Smithson", 20)).toBe("Alexander Montgomery");
    expect(cutUsername("𐐨𐐩𐐪𐐫", 3)).toBe("𐐨𐐩𐐪"); // never half of a character
    expect(cutUsername("Ann-Marie", 4)).toBe("Ann"); // the dash the cut leaves
    expect(cutUsername(`Ann.${String.fromCodePoint(0x301)}Marie`, 5)).toBe("Ann"); // a dot with a mark on it
    expect(cutUsername("--Ann", 20)).toBe("Ann");
    expect(cutUsername("Ann", 20)).toBe("Ann");
  });
});
