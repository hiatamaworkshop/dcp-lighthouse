/**
 * F3 (ROADMAP C47, ROADMAP_BRIEF.md 2026-10-08 (F3), 2026-12-05 (5)): the
 * optimistic / base / pessimistic scenarios of DCP's predictive control pattern,
 * read off a `$F` row's predictive interval, and the advance announcement
 * "the pessimistic scenario falls below the target level".
 *
 * The scenarios are the row's interval ends and mean: nothing new is
 * forecast, so their calibration is the row's (F2, C5). Ordinary kriging
 * barely extrapolates a slope (its weights sum to 1), so an announcement reads
 * "the next windows may cross L, given where the rate sits and how wide the
 * interval is", not "a decline is coming".
 *
 * Virtual on its own axis (2026-10-08): every row and announcement says
 * `virtual: true`, and none of it is an observation.
 */
import { isScorable } from "./snapshot-curator.js";
import type { ForecastRow } from "./forecast.js";
import type { WindowStat } from "./lens.js";

export interface ScenarioRow {
  /** Always true: a scenario is a forecast, never an observation. */
  virtual: true;
  origin: number;
  targetStart: number;
  targetEnd: number;
  horizon: number;
  /** The interval level the ends are read at (0.95: each end is a one-sided 2.5% quantile). */
  level: number;
  /** Upper end of the row's central interval. */
  optimistic: number;
  /** The row's mean. */
  base: number;
  /** Lower end of the row's central interval. */
  pessimistic: number;
}

export function scenariosOf(row: ForecastRow): ScenarioRow {
  return {
    virtual: true,
    origin: row.origin,
    targetStart: row.targetStart,
    targetEnd: row.targetEnd,
    horizon: row.horizon,
    level: row.interval.level,
    optimistic: row.interval.hi,
    base: row.mean,
    pessimistic: row.interval.lo,
  };
}

/** C47's Δ: 0.10, about twice the 60 s one-window-ahead error (0.046) and 2.5 times its MDE (about 0.04). Fixed before any data was read. */
export const F3_DELTA = 0.1;

/** Fewer scorable windows than this in the level's history: no level (blind, not quiet). */
export const F3_MIN_LEVEL_WINDOWS = 30;

/**
 * The target level L: the median of the scorable window means in `history`
 * (C47: the 24 hours before the origin) minus `delta`. Relative to the stream's
 * own recent level, so no absolute line is drawn on a rate that has none.
 * Undefined with fewer than `minWindows` scorable windows.
 */
export function targetLevel(history: readonly WindowStat[], delta: number, minWindows = F3_MIN_LEVEL_WINDOWS): number | undefined {
  const means = history.filter(isScorable).map((w) => w.mean).sort((a, b) => a - b);
  if (means.length < minWindows || means.length === 0) return undefined;
  const mid = means.length >> 1;
  const median = means.length % 2 === 1 ? means[mid] : (means[mid - 1] + means[mid]) / 2;
  return median - delta;
}

export interface ScenarioAnnouncement {
  virtual: true;
  origin: number;
  /** The target level the pessimistic scenarios were read against. */
  level: number;
  /** Horizons whose pessimistic scenario lies below `level`, ascending. */
  horizons: number[];
}

/** C47's rule: announce when any horizon's pessimistic scenario lies below L. Undefined when none does. */
export function announceBelow(rows: readonly ScenarioRow[], level: number): ScenarioAnnouncement | undefined {
  const below = rows.filter((r) => r.pessimistic < level).map((r) => r.horizon).sort((a, b) => a - b);
  if (below.length === 0) return undefined;
  return { virtual: true, origin: rows[0].origin, level, horizons: below };
}

export interface RampShape {
  /** Windows over which the rate falls linearly to `depth`. */
  rampWindows: number;
  /** Windows it then stays at `depth` before returning. */
  holdWindows: number;
  /** The full drop (positive). */
  depth: number;
}

/** C47's planted ramp: down 0.15 over 15 windows, held 15 windows, then back. */
export const F3_RAMP: RampShape = { rampWindows: 15, holdWindows: 15, depth: 0.15 };

/**
 * The shift planted into the k-th window from the ramp's start (0-based):
 * −depth·(k+1)/rampWindows while falling (the last falling window reaches the
 * full depth), −depth while held, 0 before and after.
 */
export function rampShift(k: number, shape: RampShape = F3_RAMP): number {
  if (!(k >= 0) || k >= shape.rampWindows + shape.holdWindows) return 0;
  if (k < shape.rampWindows) return (-shape.depth * (k + 1)) / shape.rampWindows;
  return -shape.depth;
}
