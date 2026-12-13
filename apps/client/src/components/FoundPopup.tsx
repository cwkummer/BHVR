/**
 * What the player picked up on arriving in a building, over the match screen until they press Exit (or Escape).
 * Pickups made while it is open are added to it. Loot won in a duel is shown on the duel screen instead.
 */
import { useEffect, useRef } from "react";
import type { GainedItem } from "shared/protocol";
import { itemText } from "../screen-text";

type Props = { items: readonly GainedItem[]; onExit: () => void };

export function FoundPopup({ items, onExit }: Props) {
  const exitRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    exitRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onExit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onExit]);
  return (
    <div className="fixed inset-0 z-40 bg-slate-950/80 flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="found-title"
        data-testid="found-popup"
        className="bg-slate-900 border border-emerald-500/60 rounded-xl p-6 w-full max-w-sm text-white shadow-2xl"
      >
        <h2 id="found-title" className="text-2xl font-bold text-emerald-300">
          You found
        </h2>
        <ul className="mt-3 flex flex-col gap-2">
          {items.map((item, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the list only grows, and equal items are interchangeable
            <li key={i} className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-lg font-semibold">
              {itemText(item)}
            </li>
          ))}
        </ul>
        <button
          type="button"
          ref={exitRef}
          onClick={onExit}
          className="mt-5 w-full py-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xl font-bold cursor-pointer"
        >
          Exit
        </button>
      </div>
    </div>
  );
}
