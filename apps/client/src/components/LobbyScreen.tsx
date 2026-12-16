/**
 * Waiting room shown while the player is queued for a game. The server starts a match when enough players
 * have queued and a countdown has run out; this screen only displays that and the parent keeps polling.
 */
import { useState } from "react";
import type { CoreStats } from "shared/duel-config";
import type { LobbyStatus } from "shared/protocol";
import { useNow } from "../hooks/useNow";

type Props = {
  lobby: LobbyStatus;
  /** `Date.now()` when `lobby` arrived, to tell how much of the countdown is already gone. */
  receivedAt: number;
  onSignOut: () => void;
  /** The build the player queued with, if known. */
  build: CoreStats | null;
  /** Opens the build picker; the player stays queued. */
  onChangeBuild: () => void;
  /** Leaves the queue; rejects with a readable error message. */
  onLeave: () => Promise<void>;
  /** Fills the queue with bots (admins only: shown when the lobby says `canAddBots`); rejects with a readable error message. */
  onAddBots: () => Promise<void>;
};

export function LobbyScreen({ lobby, receivedAt, onSignOut, build, onChangeBuild, onLeave, onAddBots }: Props) {
  const now = useNow(250);
  const [leaving, setLeaving] = useState(false);
  const [addingBots, setAddingBots] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const addBots = async () => {
    if (addingBots) return;
    setAddingBots(true);
    setError(null);
    try {
      await onAddBots();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add bots");
    } finally {
      setAddingBots(false);
    }
  };

  const leave = async () => {
    if (leaving) return;
    setLeaving(true);
    setError(null);
    try {
      await onLeave();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not leave the queue");
      setLeaving(false);
    }
  };

  // `startsAt` is on the server's clock: compare it with how far the server's clock had got when this arrived.
  const secondsLeft =
    lobby.startsAt === null
      ? null
      : Math.max(0, Math.ceil((lobby.startsAt - lobby.serverNow - (now - receivedAt)) / 1000));
  const needed = Math.max(0, lobby.minPlayers - lobby.queued);

  return (
    <main className="w-full h-screen bg-slate-950 text-white flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-amber-400/50 rounded-xl p-8 sm:p-12 w-full max-w-3xl text-center shadow-2xl">
        <h1 className="text-3xl sm:text-4xl font-bold text-amber-400">Waiting for players</h1>
        {/* What a screen reader announces: only changes in the queue or the start of the countdown, never each second. */}
        <p role="status" aria-live="polite" className="sr-only">
          {`${lobby.queued} of ${lobby.maxPlayers} players in the lobby. `}
          {secondsLeft !== null
            ? "The game is about to start."
            : `Waiting for ${needed} more player${needed === 1 ? "" : "s"} to start.`}
        </p>
        <p className="mt-8 text-6xl font-mono">
          {lobby.queued}
          <span className="text-slate-500 text-3xl"> / {lobby.maxPlayers}</span>
        </p>
        <p className="text-base text-slate-400">players in the lobby</p>
        <p className="mt-8 text-xl text-slate-200">
          {secondsLeft !== null
            ? `Game starts in ${secondsLeft}s`
            : `Waiting for ${needed} more player${needed === 1 ? "" : "s"} to start`}
        </p>
        {build && (
          <p className="mt-6 text-lg font-mono text-slate-300">
            Your build: ATK {build.attack} · DEF {build.defense} · STA {build.stamina}
          </p>
        )}
        <p className="mt-4 text-base text-slate-500">The last player standing wins. Lose a duel and you are out.</p>
        <p className="mt-2 text-base text-slate-500">
          Keep this tab open and visible. If it sits in the background you may be removed from the queue.
        </p>
        {error && (
          <p role="alert" className="mt-4 text-base text-rose-400">
            {error}
          </p>
        )}
        <div className="mt-8 flex items-center justify-center gap-3">
          <button
            type="button"
            onClick={onChangeBuild}
            disabled={leaving}
            className="px-5 py-3 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-100 text-base border border-slate-600 cursor-pointer"
          >
            Change build
          </button>
          <button
            type="button"
            onClick={() => void leave()}
            disabled={leaving}
            className="px-5 py-3 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-100 text-base border border-slate-600 cursor-pointer"
          >
            {leaving ? "Leaving..." : "Leave queue"}
          </button>
        </div>
        <div className="mt-3 flex items-center justify-center gap-3">
          {lobby.canAddBots && lobby.queued < lobby.maxPlayers && (
            <button
              type="button"
              onClick={() => void addBots()}
              disabled={addingBots || leaving}
              className="px-5 py-3 rounded bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-40 text-amber-200 text-base border border-amber-400/60 cursor-pointer"
            >
              {addingBots ? "Adding bots..." : "Fill with bots"}
            </button>
          )}
          <button
            type="button"
            onClick={onSignOut}
            className="px-5 py-3 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 text-base border border-rose-400/60 cursor-pointer"
          >
            Sign out
          </button>
        </div>
      </div>
    </main>
  );
}
