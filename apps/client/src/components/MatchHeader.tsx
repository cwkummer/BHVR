/**
 * The match panel, left of the map on a desktop and above it on a narrower screen: the player's name, a large health bar
 * with their hit points and weapon and armor bonuses under it, the match timer with how many players are left in its
 * box, the Move switch (Rapid or Stealth), a badge for each of the seven consumables (greyed when the player has none;
 * the heals, then haste, chicken, rocket and nitro; the name on the left, the count on the right) with a "?" button that
 * shows the rules, and the kill feed. A connection problem shows as a line of its own (with "Play in this tab" when
 * another tab took the match over); a good connection shows nothing.
 */
import { useState } from "react";
import { MOVEMENT } from "shared/building-map";
import { DUEL_CONFIG } from "shared/duel-config";
import { CONSUMABLE_KINDS, ITEM_CONFIG, ITEM_LABELS } from "shared/item-config";
import type { MatchInfo, SelfState } from "shared/protocol";
import { useDialogFocus } from "../hooks/useDialogFocus";
import type { Announcement } from "../hooks/useGameRoom";
import { useNow } from "../hooks/useNow";
import { connectionStatusText, hpBarColor, timeOfDayText, wholeHp } from "../screen-text";
import { MatchTimer } from "./MatchTimer";

type Props = {
  self: SelfState | null;
  matchInfo: MatchInfo | null;
  clockOffsetMs: number;
  announcements: readonly Announcement[];
  connected: boolean;
  superseded: boolean;
  onReconnect: () => void;
  /** Starts (or, while aiming, cancels) aiming a rocket; absent while a rocket cannot be fired (in a duel or on a trip). */
  onAimRocket?: () => void;
  /** True while the player is choosing a building to fire a rocket at. */
  aiming?: boolean;
  /** Uses a Nitro; absent while one cannot be used (none carried, one already active, or in a duel). */
  onUseNitro?: () => void;
  /** True while the player's Nitro runs: its badge shows the time left (from `self.nitroUntil`) instead of a button. */
  nitroActive?: boolean;
  /** How the player moves: Stealth (true) or Rapid (false, the default). */
  stealth?: boolean;
  onStealthChange?: (stealth: boolean) => void;
};

/** The Nitro badge while it runs: the seconds left, counting down. It alone re-renders every quarter second. */
function NitroCountdown({ until, clockOffsetMs }: { until: number; clockOffsetMs: number }) {
  const now = useNow(250);
  // `until` is the server's time, put on this page's clock.
  const seconds = Math.max(0, Math.ceil((until - (now + clockOffsetMs)) / 1000));
  return (
    <div
      className="flex items-center justify-center px-1 py-2 text-center text-xs leading-tight bg-yellow-400 text-slate-950 font-bold"
      data-testid="nitro-active"
    >
      Nitro {seconds}s
    </div>
  );
}

/** What the "?" button shows. */
export const RULES_TEXT =
  "You are inside a building and nobody can see which. Travel to another building: if another player is there, you fight. Lose a duel and you are out; flee and you run to a building next door.";

/** The heals' dice as the screens write them, "3D4, 6D4 and 9D4", from the item settings. */
const HEAL_DICE_TEXT = (() => {
  const dice = (["heal_minor", "heal_medium", "heal_large"] as const).map(
    (k) => `${ITEM_CONFIG.HEAL_DICE[k]}D${ITEM_CONFIG.HEAL_DIE_SIDES}`,
  );
  return `${dice.slice(0, -1).join(", ")} and ${dice[dice.length - 1]}`;
})();

/** The sections of the help dialog under the opening paragraph: what to do, how fights and fleeing work, and each item. */
export const RULES_SECTIONS: readonly { title: string; text: string }[] = [
  {
    title: "Find loot by moving",
    text: "Buildings hold weapons, armor and items. You pick up whatever you can carry when you arrive, so keep moving: the more buildings you visit, the better your gear and the fuller your pack. You start with nothing from the building you begin in until you come back to it.",
  },
  {
    title: "Fights",
    text: "When you arrive where another player stands, you duel at once. Each round you choose Attack or Flee (the round is short, and no choice means Attack). An attack is a roll against the other fighter's defense roll; your weapon adds to your hits and your armor takes some off theirs. Lose all your hit points and you are out. The last player standing wins.",
  },
  {
    title: "Fleeing",
    text: `Flee opens in round ${DUEL_CONFIG.FLEE_FROM_ROUND}. The first try works ${DUEL_CONFIG.FLEE_FIRST_CHANCE_PCT}% of the time; if it fails you make no attack that round and still get hit, but your next try always works. A fighter who gets away runs to a building next door. Chicken (below) escapes at any round.`,
  },
  {
    title: "Heals",
    text: `${HEAL_DICE_TEXT} Heals restore hit points when you use them in a duel, never above your maximum. You can use one item per round, and it does not replace Attack or Flee.`,
  },
  {
    title: "Haste",
    text: "You attack first and strike twice that round. Using it locks your choice to Attack.",
  },
  {
    title: "Chicken",
    text: "You flee that round, always successfully, and nothing can hit you. Using it locks your choice to Flee.",
  },
  {
    title: "Rapid and Stealth",
    text: `The Move switch in the panel picks how you travel. Rapid is plain speed and everyone sees your trip. Stealth takes ${MOVEMENT.STEALTH_FACTOR} times as long, but nobody except you sees it, so nobody can aim for where you are going. Nothing else changes: if you arrive where a player stands, you still duel.`,
  },
  {
    title: "Nitro",
    text: `Tap the Nitro badge, from a building or on a trip, not in a duel. For 30 seconds your trips take two thirds of the time, and the trip you are on speeds up at once. Only one runs at a time. With Stealth it comes to normal speed.`,
  },
  {
    title: "Rocket",
    text: `Use it from a building, not in a duel: tap the Rocket badge, then a building up to ${ITEM_CONFIG.ROCKET.RANGE_STEPS} steps away. Everyone inside takes ${ITEM_CONFIG.ROCKET.DAMAGE_DICE}d${ITEM_CONFIG.ROCKET.DAMAGE_DIE_SIDES} damage the moment you fire, armor or not, and it can kill (you get the credit). Everyone sees it fly, but that is only for show: nobody can run from it.`,
  },
];

export function MatchHeader({
  self,
  matchInfo,
  clockOffsetMs,
  announcements,
  connected,
  superseded,
  onReconnect,
  onAimRocket,
  aiming = false,
  onUseNitro,
  nitroActive = false,
  stealth = false,
  onStealthChange,
}: Props) {
  const [showRules, setShowRules] = useState(false);
  const hpHalf = Math.max(0, self?.hpHalf ?? 0);
  const maxHalf = self?.maxHpHalf ?? 0;
  const pct = maxHalf > 0 ? Math.round((hpHalf / maxHalf) * 100) : 0;

  return (
    <div className="@container relative w-full max-w-3xl shrink-0 lg:w-[20.5rem] lg:max-w-none lg:self-stretch bg-slate-900/80 p-3 rounded-lg border border-slate-700 flex flex-col gap-3">
      {!connected && (
        <div className="flex items-center gap-2 text-sm" data-testid="connection-problem">
          <span>{connectionStatusText(connected, superseded)}</span>
          {superseded && (
            <button
              type="button"
              onClick={onReconnect}
              className="px-2 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold cursor-pointer"
            >
              Play in this tab
            </button>
          )}
        </div>
      )}

      {/*
        The name, the health bar and, under it, the whole-number hit points and the gear bonuses; and the match clock
        with how many players are left ("6 of 10"). On a wide screen the clock stands beside all three, as tall as them;
        on a narrow one the name and bar take the full width and the clock sits beside the hit points, to save height.
      */}
      <div className="grid grid-cols-[1fr_auto] gap-x-2 @lg:gap-x-3 gap-y-1">
        <div className="contents" data-testid="my-status">
          <div className="col-span-2 @lg:col-span-1 @lg:col-start-1 @lg:row-start-1 font-bold text-base text-center truncate">
            {self?.username ?? "Syncing..."}
          </div>
          <div
            className="col-span-2 @lg:col-span-1 @lg:col-start-1 @lg:row-start-2 h-7 rounded-lg border-2 border-slate-600 bg-slate-950 overflow-hidden"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            aria-label="Your health"
          >
            <div
              className={`h-full w-[var(--pct)] transition-all duration-300 ${hpBarColor(pct)}`}
              style={{ "--pct": `${pct}%` } as React.CSSProperties}
            />
          </div>
          <div className="col-start-1 row-start-3 self-center min-w-0 flex items-center justify-center gap-x-2 @lg:gap-x-4 gap-y-1 @lg:flex-wrap @lg:items-baseline">
            <span className="text-2xl font-bold tabular-nums whitespace-nowrap text-emerald-300" data-testid="my-hp">
              {self ? `${wholeHp(hpHalf)} / ${wholeHp(maxHalf)}` : "–"}
            </span>
            {/* Beside the hit points: stacked and centred in a narrow panel, on one line in a wide one */}
            <span className="flex flex-col items-center @lg:flex-row gap-x-3 text-base @lg:text-xl font-bold leading-tight [&>*]:whitespace-nowrap">
              <span className="text-amber-300" data-testid="my-weapon">
                Weapon +{self?.weaponBonus ?? 0}
              </span>
              <span className="text-sky-300" data-testid="my-armor">
                Armor +{self?.armorBonus ?? 0}
              </span>
            </span>
          </div>
        </div>

        {matchInfo && (
          <MatchTimer
            endsAt={matchInfo.endsAt}
            clockOffsetMs={clockOffsetMs}
            className="col-start-2 row-start-3 @lg:row-start-1 @lg:row-span-3 flex flex-col justify-center"
          >
            <div className="text-base @lg:text-lg font-semibold text-slate-300" data-testid="players-left">
              {matchInfo.playersAlive} of {matchInfo.playersTotal}
            </div>
          </MatchTimer>
        )}
      </div>

      {/* How the player moves: Rapid (plain speed) or Stealth (slower, and nobody else sees the trip) */}
      {onStealthChange && (
        <fieldset className="flex items-center gap-2" data-testid="movement-choice">
          <legend className="sr-only">Movement</legend>
          <span className="text-xs text-slate-400" aria-hidden="true">
            Move
          </span>
          <div className="flex flex-1 rounded-lg border border-slate-600 overflow-hidden text-sm font-semibold">
            {(
              [
                [false, "Rapid", `Plain speed; everyone sees your trip.`],
                [true, "Stealth", `${MOVEMENT.STEALTH_FACTOR}× the time, and only you see your trip.`],
              ] as const
            ).map(([value, label, hint]) => (
              <button
                key={label}
                type="button"
                aria-pressed={stealth === value}
                title={hint}
                onClick={() => onStealthChange(value)}
                className={`flex-1 px-2 py-1 cursor-pointer ${stealth === value ? (value ? "bg-sky-400 text-slate-950" : "bg-amber-400 text-slate-950") : "bg-slate-900 text-slate-300 hover:bg-slate-800"}`}
              >
                {label}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      {/* The consumables (in the side pane, the heals as the left column), with the kill feed beside them */}
      <div className="flex flex-col @lg:flex-row gap-3 lg:flex-1 lg:min-h-0">
        <ul
          className="grid grid-cols-3 lg:grid-cols-2 lg:grid-rows-4 lg:grid-flow-col gap-2 @lg:w-80 shrink-0"
          aria-label="Your items"
        >
          {CONSUMABLE_KINDS.map((kind) => {
            const count = self?.inventory[kind] ?? 0;
            const aimable = kind === "rocket" && count > 0 && onAimRocket !== undefined;
            return (
              <li
                key={kind}
                data-testid={`badge-${kind}`}
                className={`grid grid-cols-[2fr_1fr] items-stretch rounded-lg border overflow-hidden ${count > 0 ? "border-emerald-500/60 bg-slate-950" : "border-slate-700 bg-slate-900 opacity-40"}`}
              >
                {/* The name centred in the left two thirds, the count centred in the right third. The rocket's name is a
                    button that starts aiming. */}
                {kind === "nitro" && nitroActive && self?.nitroUntil ? (
                  <NitroCountdown until={self.nitroUntil} clockOffsetMs={clockOffsetMs} />
                ) : kind === "nitro" && count > 0 && onUseNitro !== undefined ? (
                  <button
                    type="button"
                    onClick={onUseNitro}
                    title={ITEM_LABELS[kind].text}
                    className="flex items-center justify-center px-1 py-2 text-center text-xs leading-tight cursor-pointer text-yellow-300 hover:bg-slate-800"
                  >
                    {ITEM_LABELS[kind].name}
                  </button>
                ) : aimable ? (
                  <button
                    type="button"
                    onClick={onAimRocket}
                    aria-pressed={aiming}
                    title={aiming ? "Cancel (Esc)" : ITEM_LABELS[kind].text}
                    className={`flex items-center justify-center px-1 py-2 text-center text-xs leading-tight cursor-pointer ${aiming ? "bg-orange-500 text-slate-950 font-bold" : "text-orange-300 hover:bg-slate-800"}`}
                  >
                    {aiming ? "Pick target" : ITEM_LABELS[kind].name}
                  </button>
                ) : (
                  <div className="flex items-center justify-center px-1 py-2 text-center text-xs leading-tight text-slate-300">
                    {ITEM_LABELS[kind].name}
                  </div>
                )}
                <div
                  className={`flex items-center justify-center border-l font-mono text-xl font-bold ${count > 0 ? "border-emerald-500/40" : "border-slate-700"}`}
                >
                  {count}
                </div>
              </li>
            );
          })}
        </ul>
        {/*
          The kill feed fills the space beside the items (two lines under them on a narrow screen) and never
          scrolls. The lines are laid out from the bottom up, newest first, so the newest is last in reading order; the box
          is as tall as its lines until it reaches that space. A line that does not fit whole wraps into a second
          column, off to the right and clipped, so only whole lines of the latest kills are shown.
        */}
        <div className="relative min-w-0 h-10 shrink-0 pr-9 @lg:h-auto @lg:flex-1 lg:h-auto lg:flex-1">
          <ul
            className="absolute inset-x-0 top-0 max-h-full overflow-hidden flex flex-col-reverse flex-wrap content-start text-sm leading-5 text-rose-300"
            aria-live="polite"
            aria-label="Recent kills"
          >
            {[...announcements].reverse().map((a) => (
              <li key={a.id} className="w-full h-5 truncate shrink-0">
                <span className="font-mono text-slate-400">{timeOfDayText(a.at)}</span> {a.text}
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* A small help button in the bottom right corner of the panel, next to the map */}
      <button
        type="button"
        onClick={() => setShowRules(true)}
        aria-label="How to play"
        className="absolute bottom-2 right-2 h-7 w-7 rounded-full border border-slate-600 bg-slate-800 hover:bg-slate-700 text-sm font-bold text-slate-200 cursor-pointer"
      >
        ?
      </button>

      {showRules && <RulesDialog onClose={() => setShowRules(false)} />}
    </div>
  );
}

/** The rules, over the match screen, until closed (the button or Escape). */
export function RulesDialog({ onClose }: { onClose: () => void }) {
  const closeRef = useDialogFocus(onClose);
  return (
    <div className="fixed inset-0 z-40 bg-slate-950/80 flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="rules-title"
        className="bg-slate-900 border border-slate-600 rounded-xl p-6 w-full max-w-md text-white shadow-2xl"
      >
        <h2 id="rules-title" className="text-lg font-bold">
          How to play
        </h2>
        <div className="mt-2 max-h-[70vh] overflow-y-auto pr-1 text-sm text-slate-300 space-y-3">
          <p>{RULES_TEXT}</p>
          {RULES_SECTIONS.map((section) => (
            <section key={section.title}>
              <h3 className="font-semibold text-slate-100">{section.title}</h3>
              <p>{section.text}</p>
            </section>
          ))}
        </div>
        <div className="mt-5 flex justify-end">
          <button
            type="button"
            ref={closeRef}
            onClick={onClose}
            className="px-4 py-2 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-sm cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
