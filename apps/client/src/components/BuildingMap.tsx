/**
 * The match map: a grid of buildings the player can travel between, with the trips in progress drawn on top.
 * Nobody can see who is inside a building; the only moving things on the map are travellers (public), each shown
 * between the two buildings of their trip from the server's departure and arrival times. The player's own
 * building is outlined. Each square of the grid is a button (clicking it starts the trip there), with no border or
 * gap between squares; the building itself is drawn smaller, centred in its square. From the `sm` breakpoint (anything wider
 * than a phone) only the building takes clicks, not the empty part of its square.
 */
import { memo, useEffect, useState } from "react";
import {
  type BuildingMap as BuildingMapSize,
  buildingLabel,
  distanceBetween,
  positionAlong,
  travelDurationMs,
} from "shared/building-map";
import type { Trip } from "shared/protocol";

/** Seconds a trip from `from` to `to` takes, to a tenth of a second (5, 7.1, 14.1, …). */
export const tripSeconds = (map: BuildingMapSize, from: number, to: number) =>
  Math.round(travelDurationMs(distanceBetween(map, from, to)) / 100) / 10;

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
};

const Grid = memo(function Grid({ map, here, heading, canTravel, onTravel, duelBuildings }: GridProps) {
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
        const seconds = here !== null && !isHere ? tripSeconds(map, here, id) : null;
        const hasDuel = duelBuildings.includes(id);
        const tone = hasDuel
          ? `border-red-500 bg-red-900/70 duel-flash${isHere ? " ring-2 ring-sky-400" : ""}`
          : isHere
            ? "border-sky-400 bg-sky-900/50"
            : isHeading
              ? "border-sky-400/70 border-dashed bg-slate-800"
              : "border-amber-400/50 bg-slate-800 group-enabled:group-hover:bg-slate-700";
        return (
          <button
            key={id}
            type="button"
            disabled={!canTravel || isHere}
            onClick={() => onTravel(id)}
            title={`${isHere ? `${label} (you are here)` : seconds === null ? label : `${label} · ${seconds} s`}${hasDuel ? ", a duel is on" : ""}`}
            aria-label={`${
              isHere
                ? `Building ${label}, you are here`
                : seconds === null
                  ? `Building ${label}`
                  : `Travel to building ${label}, ${seconds} seconds`
            }${hasDuel ? ", a duel is on" : ""}`}
            className="group flex items-center justify-center enabled:cursor-pointer disabled:cursor-default sm:pointer-events-none"
          >
            <span
              className={`flex h-[55%] w-[55%] sm:pointer-events-auto lg:h-[38%] lg:w-[38%] items-center justify-center rounded border text-[10px] leading-none text-amber-200 ${tone}`}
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
            <span className={`block w-3 h-3 rounded-full ${mine ? "bg-sky-400" : "bg-rose-500"}`} />
            <span className="text-[10px] text-white bg-slate-950/70 rounded px-1 whitespace-nowrap">{t.username}</span>
          </div>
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
};

const NO_DUELS: readonly number[] = [];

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
        />
        <Travellers map={map} trips={trips} selfId={selfId} ownTrip={ownTrip} clockOffsetMs={clockOffsetMs} />
      </div>
    </div>
  );
}
