/**
 * The match map: a grid of buildings the player can travel between, with the trips in progress drawn on top.
 * Nobody can see who is inside a building; the only moving things on the map are travellers (public), each shown
 * between the two buildings of their trip from the server's departure and arrival times. The player's own
 * building is outlined. Each square of the grid is a button (clicking it starts the trip there), with no border or
 * gap between squares; the building itself is drawn smaller, centred in its square. From the `sm` breakpoint (anything wider
 * than a phone) only the building takes clicks, not the empty part of its square.
 *
 * Rockets in flight are public like trips and are drawn the same way, as a small marker between the two buildings
 * from the firing to the end of its flight (it has already hit; the flight is only for show). While the player is
 * aiming a rocket (`targeting`), only the buildings within its range are clickable and a click fires the rocket there
 * instead of starting a trip.
 */
import { memo, useEffect, useState } from "react";
import {
  type BuildingMap as BuildingMapSize,
  buildingLabel,
  distanceBetween,
  positionAlong,
  stepsBetween,
  TRAVEL_STEP_MS,
  tripDurationMs,
} from "shared/building-map";
import { ITEM_CONFIG } from "shared/item-config";
import type { Rocket, Trip } from "shared/protocol";

/** Seconds a trip from `from` to `to` takes, to a tenth of a second (5, 7.1, 14.1, …); in stealth it takes longer. */
export const tripSeconds = (map: BuildingMapSize, from: number, to: number, stealth = false, nitro = false) =>
  Math.round(tripDurationMs(distanceBetween(map, from, to), TRAVEL_STEP_MS, { stealth, nitro }) / 100) / 10;

type GridProps = {
  map: BuildingMapSize;
  /** The building the player is in; null while travelling. */
  here: number | null;
  /** The destination of the player's own trip, if any. */
  heading: number | null;
  canTravel: boolean;
  onTravel: (to: number) => void;
  /** The buildings where a duel is running: drawn red, flashing every 5 seconds. */
  duelBuildings: readonly number[];
  /** True while the player is aiming a rocket: the click target is a building within range. */
  targeting: boolean;
  onFireRocket: (to: number) => void;
  /** True while the player has chosen Stealth: the trip times shown are the longer ones. */
  stealth: boolean;
  /** True while the player's Nitro runs: the trip times shown are the shorter ones. */
  nitro: boolean;
};

const Grid = memo(function Grid({
  map,
  here,
  heading,
  canTravel,
  onTravel,
  duelBuildings,
  targeting,
  onFireRocket,
  stealth,
  nitro,
}: GridProps) {
  const cells = Array.from({ length: map.cols * map.rows }, (_, id) => id);
  return (
    <div
      className="grid w-full h-full"
      style={{
        gridTemplateColumns: `repeat(${map.cols}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${map.rows}, minmax(0, 1fr))`,
      }}
    >
      {cells.map((id) => {
        if (id >= map.count) return <div key={id} aria-hidden="true" />;
        const label = buildingLabel(map, id);
        const isHere = id === here;
        const isHeading = id === heading;
        const seconds = here !== null && !isHere ? tripSeconds(map, here, id, stealth, nitro) : null;
        const hasDuel = duelBuildings.includes(id);
        const inRocketRange =
          targeting && here !== null && !isHere && stepsBetween(map, here, id) <= ITEM_CONFIG.ROCKET.RANGE_STEPS;
        const tone = hasDuel
          ? `border-red-500 bg-red-900/70 duel-flash${isHere ? " ring-2 ring-sky-400" : ""}`
          : isHere
            ? "border-sky-400 bg-sky-900/50"
            : isHeading
              ? "border-sky-400/70 border-dashed bg-slate-800"
              : "border-amber-400/50 bg-slate-800 group-enabled:group-hover:bg-slate-700";
        const aim = inRocketRange ? " ring-2 ring-orange-400" : "";
        return (
          <button
            key={id}
            type="button"
            disabled={targeting ? !inRocketRange : !canTravel || isHere}
            onClick={() => (targeting ? onFireRocket(id) : onTravel(id))}
            title={`${isHere ? `${label} (you are here)` : seconds === null ? label : `${label} · ${seconds} s`}${hasDuel ? ", a duel is on" : ""}`}
            aria-label={`${
              inRocketRange
                ? `Fire a rocket at building ${label}`
                : isHere
                  ? `Building ${label}, you are here`
                  : seconds === null
                    ? `Building ${label}`
                    : `${targeting ? "Building" : "Travel to building"} ${label}, ${seconds} seconds`
            }${hasDuel ? ", a duel is on" : ""}`}
            className="group flex items-center justify-center enabled:cursor-pointer disabled:cursor-default sm:pointer-events-none"
          >
            <span
              className={`flex h-[55%] w-[55%] sm:pointer-events-auto lg:h-[38%] lg:w-[38%] items-center justify-center rounded border text-[10px] leading-none text-amber-200 ${tone}${aim}`}
            >
              {label}
            </span>
          </button>
        );
      })}
    </div>
  );
});

/**
 * Travellers, drawn over the grid and moved every frame from their trip's timestamps.
 *
 * The player's own dot comes from their own trip (`ownTrip`, sent to them the moment they leave), not from the
 * public announcement, which the room batches and may send up to a second later. It is drawn for the whole trip and
 * waits at the destination until the server says they are inside, so the player always sees where they are. It is
 * drawn last, on top of anyone else's.
 */
function Travellers({
  map,
  trips,
  selfId,
  ownTrip,
  clockOffsetMs,
}: {
  map: BuildingMapSize;
  trips: Trip[];
  selfId: string | null;
  ownTrip: Trip | null;
  clockOffsetMs: number;
}) {
  const [now, setNow] = useState(() => Date.now() + clockOffsetMs);
  const others = trips.filter((t) => t.playerId !== selfId);
  const mine = ownTrip ?? trips.find((t) => t.playerId === selfId) ?? null;
  // The dots move until the last trip arrives; after that nothing changes, so the frames stop (the map would otherwise
  // redraw 60 times a second for the rest of the match).
  const lastArrival = Math.max(0, mine?.arrivesAt ?? 0, ...others.map((t) => t.arrivesAt));
  useEffect(() => {
    if (lastArrival === 0) return;
    let frame = 0;
    const tick = () => {
      const t = Date.now() + clockOffsetMs;
      setNow(t);
      if (t < lastArrival) frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [lastArrival, clockOffsetMs]);

  // Other travellers disappear on arrival; the player's own trip stays until it is replaced by their building.
  const shown = others.filter((t) => now < t.arrivesAt);
  if (mine && (ownTrip !== null || now < mine.arrivesAt)) shown.push(mine);

  return (
    <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
      {shown.map((t) => {
        const { col, row } = positionAlong(map, t, now);
        const mine = t.playerId === selfId;
        return (
          <div
            key={t.playerId}
            data-testid={`traveller-${t.playerId}`}
            className="absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center"
            style={{ left: `${((col + 0.5) / map.cols) * 100}%`, top: `${((row + 0.5) / map.rows) * 100}%` }}
          >
            <span
              className={`block w-3 h-3 rounded-full ${mine ? "bg-sky-400" : "bg-rose-500"}${t.stealth ? " opacity-60 ring-2 ring-dashed ring-sky-200" : ""}`}
              {...(t.stealth ? { "data-stealth": "true" } : {})}
            />
            <span className="text-[10px] text-white bg-slate-950/70 rounded px-1 whitespace-nowrap">{t.username}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Rockets in flight, moved every frame from their firing and strike times. */
function RocketMarkers({
  map,
  rockets,
  clockOffsetMs,
}: {
  map: BuildingMapSize;
  rockets: readonly Rocket[];
  clockOffsetMs: number;
}) {
  const [now, setNow] = useState(() => Date.now() + clockOffsetMs);
  const lastStrike = Math.max(0, ...rockets.map((r) => r.strikesAt));
  useEffect(() => {
    if (lastStrike === 0) return;
    let frame = 0;
    const tick = () => {
      const t = Date.now() + clockOffsetMs;
      setNow(t);
      if (t < lastStrike) frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [lastStrike, clockOffsetMs]);
  return (
    <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
      {rockets
        .filter((r) => now < r.strikesAt)
        .map((r) => {
          const { col, row } = positionAlong(
            map,
            { from: r.from, to: r.to, departedAt: r.firedAt, arrivesAt: r.strikesAt },
            now,
          );
          return (
            <span
              key={r.id}
              data-testid={`rocket-${r.id}`}
              className="absolute -translate-x-1/2 -translate-y-1/2 block w-2 h-2 rotate-45 bg-orange-400 shadow-[0_0_6px_2px_rgba(251,146,60,0.8)]"
              style={{ left: `${((col + 0.5) / map.cols) * 100}%`, top: `${((row + 0.5) / map.rows) * 100}%` }}
            />
          );
        })}
    </div>
  );
}

type Props = {
  map: BuildingMapSize;
  selfId: string | null;
  here: number | null;
  ownTrip: Trip | null;
  trips: Trip[];
  clockOffsetMs: number;
  canTravel: boolean;
  onTravel: (to: number) => void;
  /** The buildings where a duel is running (public). Default none. */
  duelBuildings?: readonly number[];
  /** Rockets in flight (public). Default none. */
  rockets?: readonly Rocket[];
  /** True while the player is aiming a rocket. */
  targeting?: boolean;
  onFireRocket?: (to: number) => void;
  /** True while the player has chosen Stealth, so the trip times shown are the longer ones. Default false. */
  stealth?: boolean;
  /** True while the player's Nitro is active, so the trip times shown are the shorter ones. Default false. */
  nitro?: boolean;
};

const NO_DUELS: readonly number[] = [];
const NO_ROCKETS: readonly Rocket[] = [];
const NOOP = () => {};

export function BuildingMap({
  map,
  selfId,
  here,
  ownTrip,
  trips,
  clockOffsetMs,
  canTravel,
  onTravel,
  duelBuildings = NO_DUELS,
  rockets = NO_ROCKETS,
  targeting = false,
  onFireRocket = NOOP,
  stealth = false,
  nitro = false,
}: Props) {
  return (
    // The map takes the space left under the panel above it (a size container), and the grid is as large as fits in
    // it, keeping its shape. It is never narrower than 16rem; on a very short window the page scrolls instead.
    <div className="w-full min-w-0 flex-1 min-h-0 flex flex-col items-center lg:justify-center [container-type:size]">
      <div
        className="relative"
        style={{
          aspectRatio: `${map.cols} / ${map.rows}`,
          width: `min(100cqw, calc(100cqh * ${map.cols / map.rows}))`,
          minWidth: "16rem",
        }}
      >
        <Grid
          map={map}
          here={here}
          heading={ownTrip?.to ?? null}
          canTravel={canTravel}
          onTravel={onTravel}
          duelBuildings={duelBuildings}
          targeting={targeting}
          onFireRocket={onFireRocket}
          stealth={stealth}
          nitro={nitro}
        />
        <RocketMarkers map={map} rockets={rockets} clockOffsetMs={clockOffsetMs} />
        <Travellers map={map} trips={trips} selfId={selfId} ownTrip={ownTrip} clockOffsetMs={clockOffsetMs} />
      </div>
    </div>
  );
}
