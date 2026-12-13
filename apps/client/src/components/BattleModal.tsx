/**
 * Duel screen shown while the local player is in an active duel. Every round lasts a few seconds (the bar at
 * the top vanishes over the round): each player picks Attack or Flee, and a player who picks nothing attacks.
 * The room resolves the round when the time is up and sends the result, which is added to the log. The deadline
 * comes from the server's clock (`clockOffsetMs`, corrected by the connection's one-way delay `latencyMs`), so a
 * reconnect lands mid-round with the right time left. The bar ends when a choice made at that moment would still
 * reach the room in time, and the buttons lock then.
 *
 * Under the Attack and Flee buttons the player's consumables are listed. One may be used per round, free: a heal works
 * at once (hit points change on the spot), haste makes the user strike first this round, and chicken makes them flee
 * this round without being hit. Both fighters see what was used. Neither fighter sees the other's gear, and an attack
 * shows only its damage: the dice and totals stay on the server.
 */
import { useEffect, useRef, useState } from "react";
import { DUEL_CONFIG } from "shared/duel-config";
import { effectiveRoundEnd, hpNow, roundTimeLeft } from "shared/duel-playback";
import { CONSUMABLE_KINDS, type ConsumableKind, type Inventory, ITEM_LABELS } from "shared/item-config";
import type { BattleState, DuelAction, DuelAttack } from "shared/protocol";
import { itemUseText } from "../screen-text";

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
};

const half = (n: number) => (n % 2 === 0 ? String(n / 2) : (n / 2).toFixed(1));

export function BattleModal({ myId, battle, where, clockOffsetMs, latencyMs, onAction, inventory, onUseItem }: Props) {
  const { fighters, rounds, round, roundStartedAt, roundEndsAt } = battle;
  // The bar runs to the last moment a choice can still count; the clock is the server's, as seen one trip late.
  const barEnd = effectiveRoundEnd(roundEndsAt, latencyMs, DUEL_CONFIG.ACTION_GRACE_MS);
  const timeLeft = () => roundTimeLeft(roundStartedAt, barEnd, Date.now() + clockOffsetMs + latencyMs);
  const [left, setLeft] = useState(timeLeft);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  // Redraw every frame so the bar drains smoothly.
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      setLeft(roundTimeLeft(roundStartedAt, barEnd, Date.now() + clockOffsetMs + latencyMs));
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [roundStartedAt, barEnd, clockOffsetMs, latencyMs]);

  const hp = hpNow(fighters, rounds, battle.uses);
  const nameOf = (id: string) => fighters.find((f) => f.id === id)?.username ?? "?";
  const describe = (a: DuelAttack) =>
    `${nameOf(a.attackerId)} attacks ${nameOf(a.defenderId)}: ` +
    (a.damageHalf > 0 ? `${half(a.damageHalf)} damage` : "blocked");
  // One consumable per round: this round's uses decide what is still allowed and how the round will go for me.
  const myUse = battle.uses.find((u) => u.playerId === myId);
  const choice: DuelAction = myUse?.kind === "chicken" ? "FLEE" : (battle.myAction ?? "ATTACK");
  const secondsLeft = Math.max(0, Math.ceil((left * (barEnd - roundStartedAt)) / 1000));
  // Out of time: a choice made now would arrive too late, so the buttons lock until the next round.
  const locked = left <= 0;
  const me = fighters.find((f) => f.id === myId);
  const myHpHalf = Math.max(0, hp[myId] ?? 0);
  const usable = CONSUMABLE_KINDS.filter((k) => (inventory[k] ?? 0) > 0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the lengths are the trigger; scroll to the newest entry when one is added
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [rounds.length, battle.uses.length]);

  const actionButton = (action: DuelAction, label: string, tone: string) => (
    <button
      type="button"
      onClick={() => onAction(action)}
      disabled={locked || myUse?.kind === "chicken"}
      aria-pressed={choice === action}
      className={`flex-1 py-2 rounded font-bold text-sm cursor-pointer disabled:cursor-not-allowed disabled:opacity-70 border ${
        choice === action
          ? `${tone} text-slate-950 border-transparent`
          : "bg-slate-800 text-slate-200 border-slate-600 hover:bg-slate-700"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="fixed inset-0 bg-black/75 flex items-center justify-center z-50">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="battle-title"
        className="bg-slate-900 border border-amber-400/50 rounded-xl p-6 w-full max-w-md text-white shadow-2xl"
      >
        <div className="flex items-center justify-between gap-2 mb-3">
          <h2 id="battle-title" className="text-xl font-bold text-amber-400">
            Duel in building {where}
          </h2>
          <span className="px-2.5 py-1 rounded text-xs font-mono font-bold border bg-slate-800 text-amber-300 border-amber-400/40">
            Round {round}
          </span>
        </div>

        {/* The round timer: full at the start of the round, gone when it ends. */}
        <div
          data-testid="round-timer"
          role="progressbar"
          aria-label="Time left in this round"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(left * 100)}
          className="h-2 mb-4 rounded bg-slate-950 overflow-hidden"
        >
          <div className="h-full bg-amber-400" style={{ width: `${left * 100}%` }} />
        </div>

        <div className="grid grid-cols-2 gap-4 mb-4">
          {fighters.map((f) => {
            const hpHalf = Math.max(0, hp[f.id] ?? f.startHpHalf);
            const pct = Math.round((hpHalf / f.maxHpHalf) * 100);
            return (
              <div key={f.id} className="bg-slate-800 p-3 rounded-lg">
                <div className="font-semibold">
                  {f.username}
                  {f.id === myId ? " (you)" : ""}
                </div>
                <div className="text-xs text-slate-400 mt-0.5 font-mono">
                  ATK {f.attack} · DEF {f.defense} · STA {f.stamina}
                </div>
                <div
                  className="mt-2 h-2 rounded bg-slate-950 overflow-hidden"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pct}
                  aria-label={`${f.username} health`}
                >
                  <div className="h-full bg-emerald-500 transition-all duration-300" style={{ width: `${pct}%` }} />
                </div>
                <div className="text-xs text-emerald-400 font-mono mt-1">
                  HP {half(hpHalf)} / {half(f.maxHpHalf)}
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex gap-2">
          {actionButton("ATTACK", "Attack", "bg-rose-400")}
          {actionButton("FLEE", "Flee", "bg-sky-400")}
        </div>
        {usable.length > 0 && (
          <fieldset className="mt-2 min-w-0 border-0 p-0">
            <legend className="sr-only">Items</legend>
            <div className="flex flex-wrap gap-2">
              {usable.map((kind) => {
                const isHeal = kind.startsWith("heal_");
                const fullHealth = isHeal && me !== undefined && myHpHalf >= me.maxHpHalf;
                return (
                  <button
                    type="button"
                    key={kind}
                    onClick={() => onUseItem(kind)}
                    disabled={locked || myUse !== undefined || fullHealth}
                    title={ITEM_LABELS[kind].text}
                    className="px-2 py-1 rounded text-xs border bg-slate-800 text-slate-200 border-slate-600 hover:bg-slate-700 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {ITEM_LABELS[kind].name} ×{inventory[kind]}
                  </button>
                );
              })}
            </div>
            <p className="mt-1 text-xs text-slate-500">One item per round, and it costs nothing else.</p>
          </fieldset>
        )}
        <p className="mt-1 text-xs text-slate-400" aria-live="polite">
          {myUse?.kind === "chicken"
            ? "You will flee at the end of this round and nothing can hit you."
            : myUse?.kind === "haste"
              ? "You will strike first this round."
              : locked
                ? `Locked in: you will ${choice === "FLEE" ? "flee" : "attack"} this round.`
                : battle.myAction === null
                  ? `No choice yet: you will attack in ${secondsLeft}s.`
                  : battle.myAction === "ATTACK"
                    ? "You will attack this round."
                    : "You will flee at the end of this round (the enemy may still hit you)."}
        </p>

        <div
          role="log"
          aria-live="polite"
          className="mt-3 bg-slate-950 rounded p-3 h-32 overflow-y-auto text-xs space-y-1 font-mono text-slate-300"
        >
          {rounds.length === 0 && battle.uses.length === 0 && (
            <div className="text-slate-500">Choose Attack or Flee...</div>
          )}
          {rounds.map((r) => (
            <div key={r.round}>
              {r.uses.map((u) => (
                <div key={`u${u.playerId}`}>
                  &gt; R{r.round}: {itemUseText(nameOf(u.playerId), u)}
                </div>
              ))}
              {r.attacks.map((a, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: each round's attack list is append-only and never reordered
                <div key={i}>
                  &gt; R{r.round}: {describe(a)}
                </div>
              ))}
              {r.fledIds.map((id) => (
                <div key={id}>
                  &gt; R{r.round}: {nameOf(id)} flees
                </div>
              ))}
              {Object.entries(r.actions)
                .filter(([id, a]) => a === "FLEE" && !r.fledIds.includes(id))
                .map(([id]) => (
                  <div key={`d${id}`}>
                    &gt; R{r.round}: {nameOf(id)} tried to flee but was defeated
                  </div>
                ))}
            </div>
          ))}
          {battle.uses.map((u) => (
            <div key={`now${u.playerId}`}>
              &gt; R{round}: {itemUseText(nameOf(u.playerId), u)}
            </div>
          ))}
          <div ref={logEndRef} />
        </div>
      </div>
    </div>
  );
}
