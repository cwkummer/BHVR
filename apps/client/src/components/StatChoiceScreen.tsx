/**
 * Shown every time the player joins a lobby: they pick one build (an assignment of 5/4/3 or 4/4/4 to Attack,
 * Defense and Stamina) for that game only. The next lobby asks again.
 */
import { useState } from "react";
import { type CoreStats, DUEL_CONFIG, statArrays } from "shared/duel-config";
import { NameEditor } from "./NameEditor";

type Props = {
  /** Sends the choice; rejects with a readable error message. */
  onChoose: (stats: CoreStats) => Promise<void>;
  onSignOut: () => void;
  /** When changing the build while queued: goes back to the lobby without changing anything. */
  onCancel?: () => void;
  /** The build the player has now, preselected when they change it. */
  current?: CoreStats | null;
  /** The player's name, shown with a way to change it (given with `onRename`; left out when changing a queued build). */
  username?: string;
  /** Saves a new name; rejects with a readable message. */
  onRename?: (username: string) => Promise<void>;
  /** Why the player is back here, such as being dropped from the queue; shown above the builds. */
  notice?: string | null;
};

const builds = statArrays();
const hp = (stamina: number) => DUEL_CONFIG.HP_BASE + DUEL_CONFIG.HP_PER_STAMINA * stamina;
const dr = (stamina: number) => stamina / DUEL_CONFIG.DR_STAMINA_DIVISOR - DUEL_CONFIG.DR_OFFSET;

export function StatChoiceScreen({ onChoose, onSignOut, onCancel, current, username, onRename, notice }: Props) {
  const currentIndex = current
    ? builds.findIndex(
        (b) => b.attack === current.attack && b.defense === current.defense && b.stamina === current.stamina,
      )
    : -1;
  // With no current build, 4/4/4 is preselected so "Join lobby" works right away.
  const balancedIndex = builds.findIndex((b) => b.attack === 4 && b.defense === 4 && b.stamina === 4);
  const [selected, setSelected] = useState<number | null>(currentIndex >= 0 ? currentIndex : balancedIndex);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const build = selected === null ? null : builds[selected];

  const confirm = async () => {
    if (!build || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onChoose(build);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not join the lobby");
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-950 flex items-center justify-center z-50 p-4 overflow-y-auto">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="stat-title"
        className="bg-slate-900 border border-amber-400/50 rounded-xl p-6 sm:p-10 w-full max-w-5xl max-h-full overflow-y-auto text-white shadow-2xl"
      >
        <h2 id="stat-title" className="text-3xl font-bold text-amber-400">
          {onCancel ? "Change your build" : "Choose your build"}
        </h2>
        <p className="mt-2 text-base text-slate-400">
          This build is for this game only; you choose again next time. Stamina sets your health and damage reduction.
        </p>
        {notice && (
          <p
            role="status"
            className="mt-3 rounded border border-amber-400/40 bg-amber-400/10 p-2 text-sm text-amber-200"
          >
            {notice}
          </p>
        )}
        {username !== undefined && onRename && <NameEditor username={username} onRename={onRename} />}
        <div
          className="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"
          role="radiogroup"
          aria-label="Builds"
        >
          {builds.map((b, i) => (
            // biome-ignore lint/a11y/useSemanticElements: a card-style radio built from a button inside a radiogroup is valid ARIA
            <button
              type="button"
              key={`${b.attack}/${b.defense}/${b.stamina}`}
              role="radio"
              aria-checked={selected === i}
              onClick={() => setSelected(i)}
              className={`text-left rounded-lg border p-5 cursor-pointer ${selected === i ? "border-amber-400 bg-slate-800" : "border-slate-700 bg-slate-900 hover:bg-slate-800"}`}
            >
              <div className="font-mono text-lg">
                ATK {b.attack} · DEF {b.defense} · STA {b.stamina}
              </div>
              <div className="text-sm text-slate-400 mt-2">
                HP {hp(b.stamina)} · Damage reduction {dr(b.stamina)}
              </div>
            </button>
          ))}
        </div>
        {error && (
          <p role="alert" className="mt-4 text-base text-rose-400">
            {error}
          </p>
        )}
        <div className="mt-8 flex items-center justify-between">
          {onCancel ? (
            <button
              type="button"
              onClick={onCancel}
              className="text-base text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              Back to lobby
            </button>
          ) : (
            <button
              type="button"
              onClick={onSignOut}
              className="text-base text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              Sign out
            </button>
          )}
          <button
            type="button"
            disabled={!build || busy}
            onClick={() => void confirm()}
            className="py-3 px-8 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-bold text-base cursor-pointer"
          >
            {busy ? (onCancel ? "Saving..." : "Joining...") : onCancel ? "Save build" : "Join lobby"}
          </button>
        </div>
      </div>
    </div>
  );
}
