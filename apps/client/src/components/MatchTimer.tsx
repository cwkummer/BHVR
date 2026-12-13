/**
 * The time left in the match, counting down to its limit (`MatchInfo.endsAt`, on the server's clock, so `clockOffsetMs`
 * puts it on this page's). It turns red for the last two minutes. When it reaches 0:00 the match ends as soon as the duels
 * still being played are over.
 */
import { useEffect, useState } from "react";
import { clockText, isLowOnTime } from "../screen-text";

type Props = {
  /** When the match ends, on the server's clock (epoch ms). */
  endsAt: number;
  clockOffsetMs: number;
  /** A smaller version, for over the duel screen. */
  compact?: boolean;
  className?: string;
};

export function MatchTimer({ endsAt, clockOffsetMs, compact = false, className = "" }: Props) {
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
      className={`text-center rounded-lg border bg-slate-950 ${low ? "border-rose-500" : "border-slate-600"} ${compact ? "px-3 py-1" : "px-5 py-2"} ${className}`}
    >
      <div className="text-[11px] uppercase tracking-widest text-slate-400">Match time left</div>
      <div
        className={`font-mono font-bold leading-tight ${compact ? "text-2xl" : "text-4xl"} ${low ? "text-rose-400" : "text-white"}`}
      >
        {clockText(left)}
      </div>
    </div>
  );
}
