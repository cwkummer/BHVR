/**
 * The building map: its size, labels, distances, neighbours and where a traveller is along a trip.
 */
import { describe, expect, test } from "bun:test";
import {
  BUILDINGS_PER_PLAYER,
  buildingLabel,
  buildingMapFor,
  buildingMapOfSize,
  cellOf,
  distanceBetween,
  isBuildingId,
  neighbours,
  positionAlong,
  stepsBetween,
  TRAVEL_STEP_MS,
  travelDurationMs,
  tripDurationMs,
} from "shared/building-map";

describe("map size", () => {
  test("at least six buildings for every player, rounded up to fill the grid", () => {
    expect(BUILDINGS_PER_PLAYER).toBe(6);
    expect(buildingMapFor(2).count).toBe(12); // already 4 × 3
    expect(buildingMapFor(10).count).toBe(64); // 60, filled to 8 × 8
    expect(buildingMapFor(20).count).toBe(121); // 120, filled to 11 × 11
    expect(buildingMapFor(100).count).toBe(600); // already 25 × 24
    for (let players = 1; players <= 100; players++) {
      expect(buildingMapFor(players).count).toBeGreaterThanOrEqual(players * BUILDINGS_PER_PLAYER);
    }
  });

  test("a match's map has no incomplete row", () => {
    for (let players = 1; players <= 100; players++) {
      const m = buildingMapFor(players);
      expect(m.cols * m.rows).toBe(m.count);
    }
  });

  test("the grid is as square as it can be, and holds every building", () => {
    expect(buildingMapFor(2, 4)).toEqual({ count: 9, cols: 3, rows: 3 });
    expect(buildingMapFor(10)).toEqual({ count: 64, cols: 8, rows: 8 });
    expect(buildingMapFor(20)).toEqual({ count: 121, cols: 11, rows: 11 });
    expect(buildingMapOfSize(8)).toEqual({ count: 8, cols: 3, rows: 3 });
    expect(buildingMapOfSize(16)).toEqual({ count: 16, cols: 4, rows: 4 });
    for (let players = 1; players <= 100; players++) {
      const m = buildingMapFor(players);
      expect(m.cols * m.rows).toBeGreaterThanOrEqual(m.count);
      expect(m.cols * (m.rows - 1)).toBeLessThan(m.count); // no empty row
    }
  });

  test("a map never has fewer than the buildings of one player", () => {
    expect(buildingMapFor(0).count).toBe(6);
  });

  test("only whole numbers inside the map are buildings", () => {
    const m = buildingMapOfSize(8);
    expect(isBuildingId(m, 0)).toBe(true);
    expect(isBuildingId(m, 7)).toBe(true);
    expect(isBuildingId(m, 8)).toBe(false);
    expect(isBuildingId(m, -1)).toBe(false);
    expect(isBuildingId(m, 1.5)).toBe(false);
    expect(isBuildingId(m, "3")).toBe(false);
    expect(isBuildingId(m, null)).toBe(false);
    expect(isBuildingId(m, Number.NaN)).toBe(false);
  });
});

describe("labels and cells", () => {
  const m = buildingMapFor(20, 4); // 9 × 9
  test("a building's cell and label", () => {
    expect(cellOf(m, 0)).toEqual({ col: 0, row: 0 });
    expect(cellOf(m, 10)).toEqual({ col: 1, row: 1 });
    expect(buildingLabel(m, 0)).toBe("A1");
    expect(buildingLabel(m, 10)).toBe("B2");
    expect(buildingLabel(m, 79)).toBe("I8");
  });

  test("labels are unique across the biggest map", () => {
    const big = buildingMapFor(100);
    const labels = new Set(Array.from({ length: big.count }, (_, i) => buildingLabel(big, i)));
    expect(labels.size).toBe(big.count);
  });
});

describe("distance and trip time", () => {
  const m = buildingMapFor(20, 4); // 9 × 9
  test("steps are the larger of the column and row distances, so diagonals count once", () => {
    expect(stepsBetween(m, 0, 1)).toBe(1);
    expect(stepsBetween(m, 0, 10)).toBe(1); // diagonal neighbour
    expect(stepsBetween(m, 0, 2)).toBe(2);
    expect(stepsBetween(m, 0, 20)).toBe(2); // (2, 2)
    expect(stepsBetween(m, 0, 8)).toBe(8); // along a row
    expect(stepsBetween(m, 0, 79)).toBe(8); // the far corner
    expect(stepsBetween(m, 5, 5)).toBe(0);
    expect(stepsBetween(m, 3, 40)).toBe(stepsBetween(m, 40, 3));
  });

  test("the distance is the straight line between the centres of the buildings, in cells", () => {
    expect(distanceBetween(m, 0, 1)).toBe(1);
    expect(distanceBetween(m, 0, 9)).toBe(1); // straight down
    expect(distanceBetween(m, 0, 10)).toBeCloseTo(Math.SQRT2, 12); // diagonal neighbour
    expect(distanceBetween(m, 0, 2)).toBe(2);
    expect(distanceBetween(m, 0, 11)).toBeCloseTo(Math.hypot(2, 1), 12); // 2 across, 1 down
    expect(distanceBetween(m, 0, 79)).toBeCloseTo(Math.hypot(7, 8), 12);
    expect(distanceBetween(m, 5, 5)).toBe(0);
    expect(distanceBetween(m, 3, 40)).toBe(distanceBetween(m, 40, 3));
  });

  test("5 seconds a cell: next door in a row or column takes 5, a diagonal 5 × √2, to the millisecond", () => {
    expect(TRAVEL_STEP_MS).toBe(5_000);
    expect(travelDurationMs(distanceBetween(m, 0, 1))).toBe(5_000);
    expect(travelDurationMs(distanceBetween(m, 0, 9))).toBe(5_000);
    expect(travelDurationMs(distanceBetween(m, 0, 10))).toBe(7_071); // 7.0710678…
    expect(travelDurationMs(distanceBetween(m, 0, 2))).toBe(10_000);
    expect(travelDurationMs(distanceBetween(m, 0, 20))).toBe(14_142); // (2, 2)
    expect(travelDurationMs(distanceBetween(m, 0, 8))).toBe(40_000); // along a row
    expect(travelDurationMs(distanceBetween(m, 0, 79))).toBe(Math.round(Math.hypot(7, 8) * 5_000)); // 53,151
    expect(travelDurationMs(3, 100)).toBe(300);
  });

  test("a diagonal costs √2 times a straight step, so cutting the corner is shorter than going around but not free", () => {
    const diagonal = travelDurationMs(distanceBetween(m, 0, 10));
    const straight = travelDurationMs(distanceBetween(m, 0, 1));
    expect(diagonal / straight).toBeCloseTo(Math.SQRT2, 3);
    expect(diagonal).toBeLessThan(2 * straight); // shorter than along two sides
    expect(diagonal).toBeGreaterThan(straight);
    // the longest trip on the 9 × 9 map is the far corner, 8 × 8 cells: 8√2 cells
    const longest = Math.max(...Array.from({ length: m.count }, (_, id) => distanceBetween(m, 0, id)));
    expect(longest).toBeCloseTo(8 * Math.SQRT2, 12);
  });
});

describe("neighbours", () => {
  // 8 buildings in a 3 × 3 grid, the last cell empty: a match's map is always full, but the geometry handles any count.
  const m = buildingMapOfSize(8);
  test("a middle building has eight, a corner three", () => {
    expect(neighbours(m, 4)).toEqual([0, 1, 2, 3, 5, 6, 7]); // cell 8 does not exist
    expect(neighbours(m, 0)).toEqual([1, 3, 4]);
    expect(neighbours(buildingMapFor(20, 4), 40)).toEqual([30, 31, 32, 39, 41, 48, 49, 50]);
  });

  test("never includes the building itself, one that does not exist or one that wraps around a row", () => {
    for (let id = 0; id < m.count; id++) {
      const n = neighbours(m, id);
      expect(n).not.toContain(id);
      for (const o of n) {
        expect(isBuildingId(m, o)).toBe(true);
        expect(stepsBetween(m, id, o)).toBe(1);
      }
    }
    expect(neighbours(m, 2)).toEqual([1, 4, 5]); // the right edge does not reach the next row's first cell
  });

  test("every building has at least three neighbours, so two fleeing fighters can always part", () => {
    for (let players = 2; players <= 100; players++) {
      const map = buildingMapFor(players);
      for (let id = 0; id < map.count; id++) expect(neighbours(map, id).length).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("position along a trip", () => {
  const m = buildingMapFor(20, 4);
  const trip = { from: 0, to: 2, departedAt: 1_000, arrivesAt: 11_000 };
  test("starts at the origin, ends at the destination and is linear between", () => {
    expect(positionAlong(m, trip, 1_000)).toEqual({ col: 0, row: 0 });
    expect(positionAlong(m, trip, 6_000)).toEqual({ col: 1, row: 0 });
    expect(positionAlong(m, trip, 11_000)).toEqual({ col: 2, row: 0 });
  });

  test("is clamped before the departure and after the arrival", () => {
    expect(positionAlong(m, trip, 0)).toEqual({ col: 0, row: 0 });
    expect(positionAlong(m, trip, 99_000)).toEqual({ col: 2, row: 0 });
  });

  test("a trip with no length is already there", () => {
    expect(positionAlong(m, { ...trip, arrivesAt: 1_000 }, 1_000)).toEqual({ col: 2, row: 0 });
  });

  test("moves along a diagonal", () => {
    expect(positionAlong(m, { from: 0, to: 20, departedAt: 0, arrivesAt: 10 }, 5)).toEqual({ col: 1, row: 1 });
  });
});

describe("tripDurationMs", () => {
  test("Rapid is the plain duration and Stealth takes 1.5 times as long", () => {
    expect(tripDurationMs(1)).toBe(travelDurationMs(1));
    expect(tripDurationMs(1, 5_000, { stealth: true })).toBe(7_500);
    expect(tripDurationMs(Math.SQRT2, 5_000, { stealth: true })).toBe(Math.round(Math.SQRT2 * 7_500));
  });

  test("Nitro takes two thirds of the time, and with Stealth it comes to the plain duration", () => {
    expect(tripDurationMs(1, 5_000, { nitro: true })).toBe(3_333);
    expect(tripDurationMs(2, 5_000, { nitro: true })).toBe(6_667);
    for (const cells of [1, Math.SQRT2, 2, 3.7, 9.5])
      expect(tripDurationMs(cells, 5_000, { stealth: true, nitro: true })).toBe(tripDurationMs(cells, 5_000));
  });
});
