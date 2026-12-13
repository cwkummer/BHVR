/**
 * The time left in the match (the number alone: its label is for screen readers), counting down to its limit (`MatchInfo.endsAt`, on the server's clock, so `clockOffsetMs`
 * puts it on this page's). It turns red for the last two minutes. When it reaches 0:00 the match ends as soon as the duels
 * still being played are over.
 */
import { type ReactNode, useEffect, useState } from "react";
import { clockText, isLowOnTime } from "../screen-text";

type Props = {
  /** When the match ends, on the server's clock (epoch ms). */
  endsAt: number;
  clockOffsetMs: number;
  /** A smaller version, for over the duel screen. */
  compact?: boolean;
  className?: string;
  /** Shown in the same box, under the time. */
  children?: ReactNode;
};

export function MatchTimer({ endsAt, clockOffsetMs, compact = false, className = "", children }: Props) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  const left = endsAt - (now + clockOffsetMs);
  const low = isLowOnTime(left);
  return (
    <div
      role="timer"
      aria-label="Match time left"
      data-testid="match-timer"
      className={`text-center rounded-lg border bg-slate-950 ${low ? "border-rose-500" : "border-slate-600"} ${compact ? "px-3 py-1" : "px-2 py-1 @lg:px-5 @lg:py-2"} ${className}`}
    >
      <div
        className={`font-mono font-bold leading-tight ${compact ? "text-2xl" : "text-3xl @lg:text-4xl"} ${low ? "text-rose-400" : "text-white"}`}
      >
        {clockText(left)}
      </div>
      {children}
    </div>
  );
}
