/**
 * Shown over everything when the server runs a newer build than this page (see `build.ts`). The old page cannot play
 * against the new server, so it asks for a reload. A reload is safe in the middle of a match: the room keeps the player's
 * place and duel, and the page reconnects to them.
 */
type Props = {
  /** Reloads the page (replaced in tests). */
  onReload?: () => void;
};

export function UpdateRequired({ onReload = () => window.location.reload() }: Props) {
  return (
    <div className="fixed inset-0 z-[60] bg-slate-950/95 flex items-center justify-center p-4">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="update-title"
        aria-describedby="update-text"
        className="bg-slate-900 border border-amber-400/50 rounded-xl p-8 w-full max-w-md text-center text-white shadow-2xl"
      >
        <h2 id="update-title" className="text-2xl font-bold text-amber-400">
          A new version is available
        </h2>
        <p id="update-text" className="mt-3 text-slate-300">
          The game was updated while this page was open, and this page can no longer play it correctly. Reload to carry
          on: if you are in a match, you come back to it where you left off.
        </p>
        <button
          type="button"
          onClick={onReload}
          className="mt-6 px-8 py-3 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold cursor-pointer"
        >
          Reload
        </button>
      </div>
    </div>
  );
}
