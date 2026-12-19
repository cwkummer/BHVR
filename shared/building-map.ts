/**
 * The match map: a grid of buildings, and the trips between them. Players spend the match inside buildings and
 * travel from one to another; a trip takes `TRAVEL_STEP_MS` for every cell of straight-line distance across the grid, so
 * a diagonal to the next building takes √2 times as long as a straight one. Pure and shared, so the server (who may
 * travel where, and when they arrive) and the client (drawing and animating) agree.
 *
 * Buildings are numbered 0..count−1 along the rows of the grid. A match's map has at least `BUILDINGS_PER_PLAYER`
 * buildings for every player, laid out in a square-ish `cols × rows` grid that is always full: the count is rounded up
 * to fill the last row (at most `cols − 1` extra buildings). A step is one cell in any of the eight directions, so the
 * number of steps between two buildings is the larger of their column and row distances; it counts neighbourhoods (a
 * bot's one- and two-step moves, how far apart players start), not time. How long a trip takes comes from the
 * straight-line distance between the two buildings (`distanceBetween`).
 */

import { ITEM_CONFIG } from "./item-config";

export const BUILDINGS_PER_PLAYER = 6;
/** How long a trip takes per cell of straight-line distance (milliseconds): 5 seconds to a building next door in a row or column, about 7.07 to one diagonally next door. */
export const TRAVEL_STEP_MS = 5_000;

/** How a player may choose to move. Stealth makes a trip take `STEALTH_FACTOR` times as long, and only the traveller sees it. */
export const MOVEMENT = { STEALTH_FACTOR: 1.5 } as const;

export type BuildingMap = { count: number; cols: number; rows: number };

/**
 * The map for a match with `players` players: at least `perPlayer` buildings each (normally `BUILDINGS_PER_PLAYER`),
 * rounded up to fill the square-ish grid, so no row is short (40 buildings become 7 × 6 = 42, 80 become 9 × 9 = 81).
 */
export function buildingMapFor(players: number, perPlayer: number = BUILDINGS_PER_PLAYER): BuildingMap {
  const { cols, rows } = buildingMapOfSize(Math.max(1, Math.floor(players)) * perPlayer);
  return { count: cols * rows, cols, rows };
}

/**
 * A map with exactly `count` buildings (a square-ish grid; the last row may be short unless `count` fills it). The
 * client rebuilds the match's map from its building count with this; a count from `buildingMapFor` gives the same grid.
 */
export function buildingMapOfSize(count: number): BuildingMap {
  const cols = Math.ceil(Math.sqrt(count));
  return { count, cols, rows: Math.ceil(count / cols) };
}

export function isBuildingId(map: BuildingMap, value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < map.count;
}

export function cellOf(map: BuildingMap, id: number): { col: number; row: number } {
  return { col: id % map.cols, row: Math.floor(id / map.cols) };
}

/** A building's name on the map: its row as a letter and its column as a number, like "C4". */
export function buildingLabel(map: BuildingMap, id: number): string {
  const { col, row } = cellOf(map, id);
  return `${String.fromCharCode(65 + (row % 26))}${col + 1}`;
}

/** Whole steps between two buildings (diagonals count as one step); a count of neighbourhoods, not a travel time. */
export function stepsBetween(map: BuildingMap, a: number, b: number): number {
  const from = cellOf(map, a);
  const to = cellOf(map, b);
  return Math.max(Math.abs(from.col - to.col), Math.abs(from.row - to.row));
}

/** The straight-line distance between two buildings, in cells (the centres of adjacent cells are 1 apart, diagonal ones √2). */
export function distanceBetween(map: BuildingMap, a: number, b: number): number {
  const from = cellOf(map, a);
  const to = cellOf(map, b);
  return Math.hypot(from.col - to.col, from.row - to.row);
}

/** How long a trip of `cells` cells of straight-line distance takes, to the whole millisecond. */
export function travelDurationMs(cells: number, stepMs: number = TRAVEL_STEP_MS): number {
  return Math.round(cells * stepMs);
}

/** How a trip is made: the player's movement choice. Rapid (the default) is the plain `travelDurationMs`. */
export type TripMods = { stealth?: boolean; nitro?: boolean };

/** How long a trip of `cells` cells takes, to the whole millisecond, for the way the player chose to move. */
export function tripDurationMs(cells: number, stepMs: number = TRAVEL_STEP_MS, mods: TripMods = {}): number {
  return Math.round(
    cells * stepMs * (mods.stealth ? MOVEMENT.STEALTH_FACTOR : 1) * (mods.nitro ? ITEM_CONFIG.NITRO.TRAVEL_FACTOR : 1),
  );
}

/** The buildings one step from `id` (up to eight), in ascending order. */
export function neighbours(map: BuildingMap, id: number): number[] {
  const { col, row } = cellOf(map, id);
  const result: number[] = [];
  for (let r = row - 1; r <= row + 1; r++) {
    for (let c = col - 1; c <= col + 1; c++) {
      if (c < 0 || r < 0 || c >= map.cols || (r === row && c === col)) continue;
      const other = r * map.cols + c;
      if (other < map.count) result.push(other);
    }
  }
  return result;
}

/** A public trip: shown to everyone while it lasts. Times are epoch milliseconds on the server's clock. */
export type Trip = {
  playerId: string;
  username: string;
  from: number;
  to: number;
  departedAt: number;
  arrivesAt: number;
  /** Set only on a trip made in stealth, which is told to nobody but the traveller. */
  stealth?: true;
};

/** Where a traveller is on the grid (fractional cell coordinates) at `now`; clamped to the trip's ends. */
export function positionAlong(
  map: BuildingMap,
  trip: Pick<Trip, "from" | "to" | "departedAt" | "arrivesAt">,
  now: number,
): { col: number; row: number } {
  const span = trip.arrivesAt - trip.departedAt;
  const t = span <= 0 ? 1 : Math.min(1, Math.max(0, (now - trip.departedAt) / span));
  const a = cellOf(map, trip.from);
  const b = cellOf(map, trip.to);
  return { col: a.col + (b.col - a.col) * t, row: a.row + (b.row - a.row) * t };
}
