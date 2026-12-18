/**
 * A small notice, not a dialog (the map stays usable and the player's dot keeps moving), that the trip they just started
 * is longer because they left a building where a duel was still running. Closed by the player, or when they arrive.
 */
type Props = { ms: number; onClose: () => void };

export function TravelDelayNotice({ ms, onClose }: Props) {
  const seconds = Math.round(ms / 100) / 10;
  return (
    <div
      role="status"
      data-testid="travel-delay-notice"
      className="fixed bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-red-500/60 bg-slate-900 px-4 py-2 text-sm text-white shadow-xl"
    >
      <span>Delayed avoiding the ongoing duel (+{seconds} s)</span>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close notice"
        className="cursor-pointer rounded px-2 text-slate-300 hover:text-white"
      >
        ×
      </button>
    </div>
  );
}
