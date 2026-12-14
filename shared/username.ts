/**
 * The rules for a player's name, shared by the server (which enforces them) and the client (which uses them to give
 * feedback before saving). A name is what every opponent sees, so it is kept to plain visible characters: no emoji,
 * and no invisible or text-reversing characters that could be used to hide or fake a name.
 *
 *  - 3 to 20 characters, after cleaning up: Unicode-normalised (NFKC, which turns bold, script, fullwidth and similar
 *    letters into plain ones, so they cannot pass as a different name that looks the same), trimmed, and runs of
 *    spaces made into one.
 *  - Letters (any language), digits, combining marks (needed by many scripts), spaces, and `_ - . '`, but no character
 *    Unicode marks as default-ignorable (drawn as nothing), such as Hangul fillers and variation selectors.
 *  - At most 4 combining marks in a row (Burmese needs four), so a letter cannot be buried in accents that draw over the text around it.
 *  - It starts with a letter or digit and ends with one (which may carry combining marks).
 *
 * Names are also unique ignoring upper and lower case in every script (`usernameKey`); the server checks that against
 * the database.
 */

export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 20;
/** The most combining marks one letter may carry: Vietnamese needs two, Indic and Tibetan scripts three, Burmese four. */
export const USERNAME_MAX_MARKS_IN_A_ROW = 4;

/**
 * One character a name may contain. Characters Unicode marks as default-ignorable are left out even when they are
 * letters or marks: a Hangul filler is a letter and a variation selector a mark, but both are drawn as nothing, so
 * they could make a blank name or a copy of someone else's that looks the same.
 */
const ALLOWED_CHAR = /(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{M}\p{Nd} _.'-]/u;
const ALLOWED = new RegExp(`^(?:${ALLOWED_CHAR.source})+$`, "u");
const TOO_MANY_MARKS = new RegExp(`\\p{M}{${USERNAME_MAX_MARKS_IN_A_ROW + 1},}`, "u");
const EXTRA_MARKS = new RegExp(`(\\p{M}{${USERNAME_MAX_MARKS_IN_A_ROW}})\\p{M}+`, "gu");
const EDGE = /^[\p{L}\p{Nd}]/u;
/** The last letter or digit, with any combining marks on it: a mark on punctuation or a space does not count. */
const EDGE_END = /[\p{L}\p{Nd}]\p{M}*$/u;

/**
 * The number of code points after NFKC: a character outside the Basic Multilingual Plane counts once, and so does an
 * accented letter that NFKC composes, but a letter with a combining mark it cannot compose counts as two.
 */
const lengthOf = (s: string): number => Array.from(s).length;

/** Why a name was not accepted, in words fit to show the player. */
export type UsernameResult = { ok: true; username: string } | { ok: false; error: string };

/**
 * The name as compared for uniqueness: upper- then lower-cased, so `ß` meets `SS` and a final `ς` meets `σ`, and
 * normalised again because case changes can undo NFKC. Two names with the same key are the same name. The database
 * stores it next to the name: SQLite's `lower()` folds only `A` to `Z`, so it cannot do this itself.
 */
export function usernameKey(username: string): string {
  return username.toUpperCase().toLowerCase().normalize("NFKC");
}

/** Tidies a name the way it will be saved: NFKC, outer spaces removed, runs of whitespace made into one space. */
export function tidyUsername(raw: string): string {
  return raw.normalize("NFKC").replace(/\s+/g, " ").trim();
}

/** Checks a name a player typed. On success, `username` is the tidied name to save. */
export function checkUsername(raw: unknown): UsernameResult {
  if (typeof raw !== "string") return { ok: false, error: "Enter a name." };
  const username = tidyUsername(raw);
  const length = lengthOf(username);
  if (length < USERNAME_MIN_LENGTH) return { ok: false, error: `Use at least ${USERNAME_MIN_LENGTH} characters.` };
  if (length > USERNAME_MAX_LENGTH) return { ok: false, error: `Use at most ${USERNAME_MAX_LENGTH} characters.` };
  if (!ALLOWED.test(username)) {
    return { ok: false, error: "Use letters, numbers, spaces and _ - . ' only." };
  }
  if (TOO_MANY_MARKS.test(username)) {
    return { ok: false, error: `Use no more than ${USERNAME_MAX_MARKS_IN_A_ROW} accents on one letter.` };
  }
  if (!EDGE.test(username) || !EDGE_END.test(username)) {
    return { ok: false, error: "Start and end the name with a letter or number." };
  }
  return { ok: true, username };
}

/**
 * Cuts a name to at most `maxLength` characters (whole characters, never half of one) and takes off what the cut
 * leaves at either end: punctuation, spaces and the marks on them. Use it, not `slice`, to shorten a name.
 */
export function cutUsername(name: string, maxLength: number): string {
  const cut = Array.from(name).slice(0, maxLength).join("");
  return cut.replace(/^[^\p{L}\p{Nd}]+/u, "").replace(/(?:[^\p{L}\p{M}\p{Nd}]\p{M}*)+$/u, "");
}

/**
 * Turns the name Google gives us into a valid username, or null when nothing usable is left (an all-emoji name, or
 * under 3 characters once the unusable ones are removed). Characters that are not allowed are dropped, not
 * rejected, because the player did not choose this name yet (marks beyond the limit are dropped too); a name that is
 * too long is cut at 20 characters.
 */
export function usernameFromGoogleName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const kept = Array.from(tidyUsername(raw))
    .map((ch) => (ALLOWED_CHAR.test(ch) ? ch : " "))
    .join("");
  const fewerMarks = tidyUsername(kept).replace(EXTRA_MARKS, "$1");
  const result = checkUsername(cutUsername(fewerMarks, USERNAME_MAX_LENGTH));
  return result.ok ? result.username : null;
}
