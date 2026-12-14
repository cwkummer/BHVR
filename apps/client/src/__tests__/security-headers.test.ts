/** Guards the security headers served with the client (public/_headers), which no other test exercises. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const file = readFileSync(new URL("../../public/_headers", import.meta.url), "utf8");
const header = (name: string) => file.match(new RegExp(`^\\s+${name}: (.+)$`, "m"))?.[1] ?? "";
const directive = (name: string) =>
  header("Content-Security-Policy")
    .split(";")
    .map((d) => d.trim())
    .find((d) => d.startsWith(`${name} `));

/** Every directive of the policy, by name. */
const policy = () =>
  Object.fromEntries(
    header("Content-Security-Policy")
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => [d.split(" ")[0], d.slice(d.indexOf(" ") + 1)]),
  );

describe("public/_headers", () => {
  test("the policy is exactly what the page needs: a new or wider directive fails here", () => {
    // The page has no images, workers or web fonts, so those directives are absent (they fall back to default-src).
    expect(policy()).toEqual({
      "default-src": "'self'",
      "script-src": "'self' https://accounts.google.com/gsi/client",
      "style-src": "'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
      "connect-src": "'self' https://accounts.google.com/gsi/",
      "frame-src": "https://accounts.google.com/gsi/",
      "img-src": "'self' data:",
      "object-src": "'none'",
      "base-uri": "'none'",
      "form-action": "'none'",
      "frame-ancestors": "'none'",
    });
  });

  test("applies to every path", () => {
    expect(file).toMatch(/^\/\*$/m);
  });

  test("scripts come only from this site and Google sign-in, with no inline code and no eval", () => {
    expect(directive("script-src")).toBe("script-src 'self' https://accounts.google.com/gsi/client");
    expect(header("Content-Security-Policy")).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline/);
  });

  test("the page cannot be framed, rebased or used to post forms elsewhere, and plugins are off", () => {
    expect(directive("frame-ancestors")).toBe("frame-ancestors 'none'");
    expect(directive("base-uri")).toBe("base-uri 'none'");
    expect(directive("form-action")).toBe("form-action 'none'");
    expect(directive("object-src")).toBe("object-src 'none'");
  });

  test("connections are limited to this site and Google sign-in", () => {
    expect(directive("connect-src")).toBe("connect-src 'self' https://accounts.google.com/gsi/");
  });

  test("the other protective headers are present", () => {
    expect(header("X-Content-Type-Options")).toBe("nosniff");
    expect(header("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(header("Permissions-Policy")).toContain("camera=()");
    expect(header("Cross-Origin-Opener-Policy")).toBe("same-origin-allow-popups");
  });
});
