/** The match timer on the main screen: its time, its offset to the server's clock and its red warning. */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MatchTimer } from "../components/MatchTimer";

const render = (leftMs: number, extra: { offset?: number; compact?: boolean } = {}) =>
  renderToStaticMarkup(
    <MatchTimer
      endsAt={Date.now() + leftMs + (extra.offset ?? 0)}
      clockOffsetMs={extra.offset ?? 0}
      compact={extra.compact}
    />,
  );

describe("MatchTimer", () => {
  test("shows the time left as minutes and seconds under a label", () => {
    const html = render(14 * 60_000 + 31_500);
    expect(html).toContain("Match time left");
    expect(html).toMatch(/14:3[12]/);
    expect(html).toContain('role="timer"');
  });

  test("is white until the last two minutes, then red", () => {
    expect(render(5 * 60_000)).not.toContain("text-rose-400");
    expect(render(5 * 60_000)).toContain("text-white");
    const low = render(90_000);
    expect(low).toContain("text-rose-400");
    expect(low).toContain("border-rose-500");
  });

  test("uses the server's clock: a page whose clock is behind still shows the server's time left", () => {
    // The server says the match ends 10 minutes from its now; this page's clock is 3 minutes behind the server's.
    const html = renderToStaticMarkup(
      <MatchTimer endsAt={Date.now() + 3 * 60_000 + 10 * 60_000} clockOffsetMs={3 * 60_000} />,
    );
    expect(html).toMatch(/(9:5\d|10:00)/);
  });

  test("stops at 0:00 once the time is up", () => {
    const html = render(-30_000);
    expect(html).toContain("0:00");
    expect(html).toContain("text-rose-400");
  });

  test("has a smaller form for over the duel screen", () => {
    expect(render(600_000, { compact: true })).toContain("text-2xl");
    expect(render(600_000)).toContain("text-4xl");
  });
});
