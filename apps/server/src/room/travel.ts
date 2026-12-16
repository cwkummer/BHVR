/**
 * The choices a room makes about the map: where each player starts and where a fleeing fighter runs to. Pure given
 * the random source (which only decides who starts where, and where a fleeing fighter runs), so they are unit tested
 * with a seeded one.
 */
import { type BuildingMap, cellOf, neighbours } from "shared/building-map";
import type { RandomSource } from "../duel/random";

/**
 * Where each of `players` starts: a distinct building each, spread evenly across the map (see `spreadBuildings`), with
 * a random player on each spot, or buildings 0, 1, 2… in order when `ordered` (a test knob that lets a test know who
 * stands where).
 */
export function startingBuildings(map: BuildingMap, players: number, rng: RandomSource, ordered: boolean): number[] {
  if (ordered) return Array.from({ length: map.count }, (_, i) => i).slice(0, players);
  const spots = spreadBuildings(map, players);
  // Fisher–Yates: every assignment of players to the spots is equally likely.
  for (let i = spots.length - 1; i > 0; i--) {
    const j = rng.nextInt(i + 1);
    [spots[i], spots[j]] = [spots[j], spots[i]];
  }
  return spots;
}

/**
 * `n` positions along a line of `length` cells, a whole number of cells apart (the same gap between every two),
 * as close to `length / n` apart as fits, and centred: the margins at the two ends differ by at most one cell.
 */
function evenPositions(length: number, n: number): number[] {
  if (n === 1) return [Math.floor((length - 1) / 2)];
  const gap = Math.max(1, Math.min(Math.round(length / n), Math.floor((length - 1) / (n - 1))));
  const first = Math.floor((length - 1 - (n - 1) * gap) / 2);
  return Array.from({ length: n }, (_, i) => first + i * gap);
}

/**
 * `players` distinct buildings spread evenly over the map: the players are split into rows, as evenly as the grid
 * allows, the rows are spaced evenly down the map (`evenPositions`: one whole-cell gap between every two rows), and
 * the players of a row are spaced evenly along it the same way. For 20 players on the 9 by 9 map that is four rows of
 * five, two cells apart; on the 11 by 11 map of 6 buildings per player, rows 3 apart and columns 2 apart. A spot that
 * does not exist (the last row of the grid may be short) or is taken goes to the nearest building that is free, the
 * lowest number first. The same map and number of players always give the same spots.
 */
export function spreadBuildings(map: BuildingMap, players: number): number[] {
  const count = Math.min(players, map.count);
  const rowsOfPlayers = Math.max(1, Math.min(map.rows, count, Math.round(Math.sqrt((count * map.rows) / map.cols))));
  const taken = new Set<number>();
  const spots: number[] = [];
  const rowCells = evenPositions(map.rows, rowsOfPlayers);
  for (let r = 0; r < rowsOfPlayers; r++) {
    const inRow = Math.floor((count * (r + 1)) / rowsOfPlayers) - Math.floor((count * r) / rowsOfPlayers);
    const colCells = evenPositions(map.cols, inRow);
    for (let j = 0; j < inRow; j++) {
      const spot = nearestFree(map, rowCells[r], colCells[j], taken);
      taken.add(spot);
      spots.push(spot);
    }
  }
  return spots;
}

/** The building not in `taken` nearest to the cell (`row`, `col`) by steps, the lowest number on a tie. */
function nearestFree(map: BuildingMap, row: number, col: number, taken: Set<number>): number {
  let best = -1;
  let bestSteps = Number.POSITIVE_INFINITY;
  for (let id = 0; id < map.count; id++) {
    if (taken.has(id)) continue;
    const cell = cellOf(map, id);
    const steps = Math.max(Math.abs(cell.row - row), Math.abs(cell.col - col));
    if (steps < bestSteps) {
      best = id;
      bestSteps = steps;
    }
  }
  return best;
}

/**
 * Where each fleeing fighter runs to: a random building next to the one they fled from. When both flee, they get
 * different buildings (if the building has enough neighbours).
 */
export function fleeDestinations(map: BuildingMap, from: number, fighters: number, rng: RandomSource): number[] {
  const options = neighbours(map, from);
  const chosen: number[] = [];
  for (let i = 0; i < fighters; i++) {
    const free = options.filter((o) => !chosen.includes(o));
    const pool = free.length > 0 ? free : options;
    chosen.push(pool[rng.nextInt(pool.length)]);
  }
  return chosen;
}
