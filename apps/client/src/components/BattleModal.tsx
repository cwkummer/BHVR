/**
 * Duel screen shown while the local player is in an active duel. Every round lasts a few seconds (the bar at
 * the top vanishes over the round): each player picks Attack or Flee, and a player who picks nothing attacks.
 * The room resolves the round when the time is up and sends the result, which is added to the log. The deadline
 * comes from the server's clock (`clockOffsetMs`, corrected by the connection's one-way delay `latencyMs`), so a
 * reconnect lands mid-round with the right time left. The bar ends when a choice made at that moment would still
 * reach the room in time, and the buttons lock then.
 *
 * Each fighter's health is a tall bar on their own side of the duel (the player's on the left, the other fighter's on the
 * right; side by side across the top on a narrow screen). The number beside a bar is a whole number, rounded down; the
 * log, the heals and the header show the real values (halves included).
 *
 * When the player defeats the other fighter the screen stays open on the final state (`over`): Attack, Flee and the round
 * bar are inert, and where the consumables were it shows the result, what the player took (from the building and from the
 * loser) and an Exit button. The player leaves when they choose (`onExit`); if a new duel starts first, it replaces this one.
 *
 * Under the Attack and Flee buttons the player's consumables are always listed, each as a large button: a heal works at
 * once (hit points change on the spot), haste makes the user strike first and twice this round (and locks Attack), and chicken makes
 * them flee this round without being hit (and locks Flee). One may be used per round. Both fighters see what was used. Neither fighter sees the other's
 * gear, and an attack shows only its damage: the dice and totals stay on the server.
 *
 * Dev only: when the room lets this player pause (`onPause` is set; see `DUEL_PAUSE_ENABLED`), a Pause button sits by the
 * round number. A paused duel (`battle.pausedAt`) holds the round's clock where it stopped and locks every choice for both
 * fighters, until either of them (a real player) resumes it.
 */
import { useEffect, useRef, useState } from "react";
import { DUEL_CONFIG } from "shared/duel-config";
import { effectiveRoundEnd, hpNow, roundTimeLeft } from "shared/duel-playback";
import { CONSUMABLE_KINDS, type ConsumableKind, type Inventory, ITEM_LABELS } from "shared/item-config";
import type { BattleState, DuelAction, DuelAttack } from "shared/protocol";
import type { DuelOver } from "../hooks/useGameRoom";
import { duelHintText, halfText, hpBarColor, itemText, itemUseText, wholeHp } from "../screen-text";
import { MatchTimer } from "./MatchTimer";

type Props = {
  myId: string;
  battle: BattleState;
  /** The duel's building, as the map names it (like "C4"). */
  where: string;
  clockOffsetMs: number;
  /** Estimated one-way delay to the server in ms. */
  latencyMs: number;
  onAction: (action: DuelAction) => void;
  /** The consumables the player carries. */
  inventory: Inventory;
  onUseItem: (kind: ConsumableKind) => void;
  /** Dev only: pauses or resumes the duel. Absent when this player may not (production, or a bot). */
  onPause?: (paused: boolean) => void;
  /** When the match ends (the server's clock), for the match timer shown over the duel. */
  endsAt?: number;
  /** Set when the player has just defeated the other fighter: the screen shows the result and waits for `onExit`. */
  over?: DuelOver | null;
  /** The player chooses to leave the finished duel. */
  onExit?: () => void;
};

export function BattleModal({
  myId,
  battle,
  where,
  clockOffsetMs,
  latencyMs,
  onAction,
  inventory,
  onUseItem,
  onPause,
  endsAt,
  over = null,
  onExit,
}: Props) {
  const { fighters, rounds, round, roundStartedAt, roundEndsAt } = battle;
  // The bar runs to the last moment a choice can still count; the clock is the server's, as seen one trip late.
  const barEnd = effectiveRoundEnd(roundEndsAt, latencyMs, DUEL_CONFIG.ACTION_GRACE_MS);
  const pausedAt = battle.pausedAt ?? null;
  // While paused the clock stands at the moment of the pause (on the server's clock).
  const serverClock = () => pausedAt ?? Date.now() + clockOffsetMs + latencyMs;
  const timeLeft = () => roundTimeLeft(roundStartedAt, barEnd, serverClock());
  const [left, setLeft] = useState(timeLeft);
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const attackRef = useRef<HTMLButtonElement | null>(null);
  const exitRef = useRef<HTMLButtonElement | null>(null);

  // Focus moves into the duel when it opens (to Attack), and to Exit once the player has won, so the keyboard works
  // without a click and does not stay on a button behind the screen.
  useEffect(() => {
    attackRef.current?.focus();
  }, []);
  const finished = over !== null;
  useEffect(() => {
    if (finished) exitRef.current?.focus();
  }, [finished]);

  // Redraw every frame so the bar drains smoothly.
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      setLeft(roundTimeLeft(roundStartedAt, barEnd, pausedAt ?? Date.now() + clockOffsetMs + latencyMs));
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [roundStartedAt, barEnd, clockOffsetMs, latencyMs, pausedAt]);

  const hp = hpNow(fighters, rounds, battle.uses);
  const nameOf = (id: string) => fighters.find((f) => f.id === id)?.username ?? "?";
  const describe = (a: DuelAttack) =>
    `${nameOf(a.attackerId)} hits ${nameOf(a.defenderId)} for ${halfText(a.damageHalf)} damage.`;
  // One consumable per round: this round's uses decide what is still allowed and how the round will go for me.
  const myUse = battle.uses.find((u) => u.playerId === myId && u.kind !== "rocket");
  // Haste locks in Attack and chicken locks in Flee: the choice cannot be changed for the rest of the round.
  const choiceLocked = myUse?.kind === "chicken" || myUse?.kind === "haste";
  const choice: DuelAction =
    myUse?.kind === "chicken" ? "FLEE" : myUse?.kind === "haste" ? "ATTACK" : (battle.myAction ?? "ATTACK");
  const secondsLeft = Math.max(0, Math.ceil((left * (barEnd - roundStartedAt)) / 1000));
  // Out of time: a choice made now would arrive too late, so the buttons lock until the next round.
  const paused = pausedAt !== null;
  const locked = left <= 0 || over !== null || paused;
  const me = fighters.find((f) => f.id === myId);
  const myHpHalf = Math.max(0, hp[myId] ?? 0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the lengths are the trigger; scroll to the newest entry when one is added
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [rounds.length, battle.uses.length]);

  // Flee opens in round `FLEE_FROM_ROUND`; the first attempt works `FLEE_FIRST_CHANCE_PCT` percent of the time and one after a
  // failed attempt always does. (A chicken works in any round and does not go through this button.)
  const fleeOpen = battle.round >= DUEL_CONFIG.FLEE_FROM_ROUND;
  const failedToFlee = rounds.some((r) => r.failedFleeIds?.includes(myId));
  const fleeLabel = !fleeOpen
    ? `Flee (from round ${DUEL_CONFIG.FLEE_FROM_ROUND})`
    : failedToFlee
      ? "Flee (100%)"
      : `Flee (${DUEL_CONFIG.FLEE_FIRST_CHANCE_PCT}%)`;

  const actionButton = (action: DuelAction, label: string, tone: string, closed = false) => (
    <button
      type="button"
      ref={action === "ATTACK" ? attackRef : undefined}
      onClick={() => onAction(action)}
      disabled={locked || choiceLocked || closed}
      aria-pressed={choice === action}
      className={`flex-1 py-5 rounded-lg font-bold text-2xl cursor-pointer disabled:cursor-not-allowed disabled:opacity-70 border ${
        choice === action
          ? `${tone} text-slate-950 border-transparent`
          : "bg-slate-800 text-slate-200 border-slate-600 hover:bg-slate-700"
      }`}
    >
      {label}
    </button>
  );

  /** A fighter's health: a tall bar (a wide one on a narrow screen), with the whole-number hit points beside it. */
  const healthBar = (f: BattleState["fighters"][number], mine: boolean) => {
    const hpHalf = Math.max(0, hp[f.id] ?? f.startHpHalf);
    const pct = Math.round((hpHalf / f.maxHpHalf) * 100);
    return (
      <div className="flex flex-col items-center gap-2 min-w-0" data-testid={mine ? "my-health" : "their-health"}>
        <div className={`font-bold text-base text-center break-words ${mine ? "text-white" : "text-rose-200"}`}>
          {f.username}
          {mine ? " (you)" : ""}
        </div>
        <div
          className="flex w-full h-6 sm:h-auto sm:w-16 sm:flex-1 sm:min-h-72 items-stretch sm:items-end rounded-lg border-2 border-slate-600 bg-slate-950 overflow-hidden"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          aria-label={`${f.username} health`}
        >
          <div
            className={`w-[var(--pct)] sm:h-[var(--pct)] sm:w-full transition-all duration-300 ${hpBarColor(pct)}`}
            style={{ "--pct": `${pct}%` } as React.CSSProperties}
          />
        </div>
        <div className={`font-mono text-2xl font-bold ${mine ? "text-emerald-300" : "text-rose-300"}`}>
          {`${wholeHp(hpHalf)} / ${wholeHp(f.maxHpHalf)}`}
          <span className="ml-1 text-sm font-normal text-slate-400">HP</span>
        </div>
      </div>
    );
  };

  const duelHint = (announce: boolean) =>
    duelHintText({
      over: over !== null,
      usedItem: myUse ? (myUse.kind === "chicken" || myUse.kind === "haste" ? myUse.kind : "other") : null,
      locked,
      myAction: battle.myAction,
      secondsLeft,
      paused,
      announce,
    });

  const [first, second] = fighters;
  const mineFirst = first.id === myId;
  const mineBar = healthBar(mineFirst ? first : second, true);
  const theirBar = healthBar(mineFirst ? second : first, false);

  return (
    <div className="fixed inset-0 bg-black/75 flex items-start sm:items-center justify-center z-50 p-2 sm:p-4 overflow-y-auto">
      {endsAt !== undefined && (
        <MatchTimer endsAt={endsAt} clockOffsetMs={clockOffsetMs} compact className="fixed top-3 right-3 z-10" />
      )}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="battle-title"
        className="bg-slate-900 border border-amber-400/50 rounded-xl p-4 sm:p-6 w-full max-w-4xl text-white shadow-2xl mt-14 sm:mt-0"
      >
        <div className="flex items-center justify-between gap-2 mb-3">
          <h2 id="battle-title" className="text-2xl sm:text-3xl font-bold text-amber-400">
            Duel in building {where}
          </h2>
          <div className="flex items-center gap-2">
            {onPause && !over && (
              <button
                type="button"
                data-testid="pause-button"
                onClick={() => onPause(!paused)}
                aria-pressed={paused}
                className="px-3 py-1 rounded text-base font-bold border border-slate-500 bg-slate-800 text-slate-100 hover:bg-slate-700 cursor-pointer"
              >
                {paused ? "Resume" : "Pause"}
              </button>
            )}
            <span className="px-3 py-1 rounded text-base font-mono font-bold border bg-slate-800 text-amber-300 border-amber-400/40">
              Round {round}
            </span>
          </div>
        </div>

        {/* The round timer: full at the start of the round, gone when it ends. */}
        <div
          data-testid="round-timer"
          role="progressbar"
          aria-label="Time left in this round"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={over ? 0 : Math.round(left * 100)}
          className="h-2.5 mb-4 rounded bg-slate-950 overflow-hidden"
        >
          <div className="h-full bg-amber-400" style={{ width: `${over ? 0 : left * 100}%` }} />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-[9rem_1fr_9rem] gap-4 sm:gap-6">
          {mineBar}
          <div className="col-span-2 sm:col-span-1 order-last sm:order-none flex flex-col gap-4 min-w-0">
            <div className="flex gap-3">
              {actionButton("ATTACK", "Attack", "bg-rose-400")}
              {actionButton("FLEE", fleeLabel, "bg-sky-400", !fleeOpen)}
            </div>

            {over ? (
              <section
                aria-label="Result"
                data-testid="duel-result"
                className="flex flex-col gap-3 rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-4"
              >
                <div>
                  <div className="text-3xl font-bold text-emerald-300">Victory!</div>
                  <div className="text-slate-300">You defeated {over.opponentName ?? "your opponent"}.</div>
                </div>
                <div>
                  <div className="mb-1 text-xs uppercase tracking-widest text-slate-400">Loot</div>
                  {over.loot.length === 0 ? (
                    <p className="text-slate-300">You took nothing.</p>
                  ) : (
                    <ul className="space-y-0.5 text-slate-200">
                      {over.loot.map((g) => (
                        <li key={g.source}>
                          {g.source === "defeated"
                            ? `Taken from ${over.opponentName ?? "your opponent"}: `
                            : "Found in the building: "}
                          <span className="font-bold text-amber-300">{g.items.map(itemText).join(", ")}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <button
                  type="button"
                  ref={exitRef}
                  onClick={onExit}
                  className="rounded-lg bg-amber-500 py-4 text-2xl font-bold text-slate-950 hover:bg-amber-400 cursor-pointer"
                >
                  Exit
                </button>
              </section>
            ) : (
              <fieldset className="min-w-0 border-0 p-0">
                <legend className="mb-1.5 text-xs uppercase tracking-widest text-slate-400">Items</legend>
                <div className="grid grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {CONSUMABLE_KINDS.filter((k) => k !== "rocket" && k !== "nitro").map((kind) => {
                    const count = inventory[kind] ?? 0;
                    const fullHealth = kind.startsWith("heal_") && me !== undefined && myHpHalf >= me.maxHpHalf;
                    return (
                      <button
                        type="button"
                        key={kind}
                        onClick={() => onUseItem(kind)}
                        disabled={locked || count === 0 || myUse !== undefined || fullHealth}
                        className="flex flex-col gap-0.5 rounded-lg border border-slate-600 bg-slate-800 px-3 py-3 text-left text-slate-100 hover:bg-slate-700 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <span className="flex items-baseline justify-between gap-2 text-lg font-bold">
                          {ITEM_LABELS[kind].name}
                          <span className="text-amber-300">×{count}</span>
                        </span>
                        <span className="text-xs font-normal text-slate-400">{ITEM_LABELS[kind].text}</span>
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            )}

            {/* The hint counts down in seconds, so a screen reader is given the same line without the number */}
            <p className="text-sm text-slate-400">{duelHint(false)}</p>
            <p className="sr-only" role="status" aria-live="polite">
              {duelHint(true)}
            </p>

            <div
              role="log"
              aria-live="polite"
              className="bg-slate-950 rounded-lg p-3 h-32 overflow-y-auto text-sm space-y-0.5 font-mono text-slate-300"
            >
              {rounds.length === 0 && battle.uses.length === 0 && (
                <div className="text-slate-500">Choose Attack or Flee...</div>
              )}
              {rounds.map((r) => (
                <div key={r.round}>
                  {r.uses.map((u) => (
                    <div key={`u${u.playerId}`}>
                      R{r.round}: {itemUseText(nameOf(u.playerId), u)}
                    </div>
                  ))}
                  {r.attacks.map((a, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: each round's attack list is append-only and never reordered
                    <div key={i}>
                      R{r.round}: {describe(a)}
                    </div>
                  ))}
                  {r.fledIds.map((id) => (
                    <div key={id}>
                      R{r.round}: {nameOf(id)} flees.
                    </div>
                  ))}
                  {(r.failedFleeIds ?? []).map((id) => (
                    <div key={`f${id}`}>
                      R{r.round}: {nameOf(id)} tried to flee but failed.
                    </div>
                  ))}
                  {Object.entries(r.actions)
                    .filter(([id, a]) => a === "FLEE" && !r.fledIds.includes(id) && !r.failedFleeIds?.includes(id))
                    .map(([id]) => (
                      <div key={`d${id}`}>
                        R{r.round}: {nameOf(id)} tried to flee but was defeated.
                      </div>
                    ))}
                </div>
              ))}
              {battle.uses.map((u) => (
                <div key={`now${u.playerId}`}>
                  R{round}: {itemUseText(nameOf(u.playerId), u)}
                </div>
              ))}
              <div ref={logEndRef} />
            </div>
          </div>
          {theirBar}
        </div>
      </div>
    </div>
  );
}
