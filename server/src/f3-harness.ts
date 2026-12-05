/**
 * F3's harness (ROADMAP C47, ROADMAP_BRIEF.md 2026-12-05 (5)): on a recorded
 * stream, does the announcement "the pessimistic scenario falls below L" come
 * before the curator's first dip on a planted ramp, and how often does it
 * announce a crossing that never comes?
 *
 * Every rule is C47's, fixed before the data was read:
 *  - 60 s windows, the forecast from the last 60 windows at horizons 1, 5, 15,
 *    γ̂ from the 24 hours (plus the recent span) ending at the origin — F2's
 *    60 s arm. Origins one window apart.
 *  - L = median of the 60 s window means over the 24 hours before the origin − 0.10.
 *  - Announce when any horizon's pessimistic end lies below L.
 *  - Plants: one ramp (F3_RAMP) per 3-hour slot at a seeded position, each on
 *    its own copy so no other plant reaches its history or L. A position whose
 *    preceding 60 windows hold a rate under the ramp's depth is not planted
 *    (counted). Origins p + 1 … p + 45 windows are read.
 *  - The curator is stage 4's V-a (60 s windows, 60-minute reference, the
 *    variogram null with 24 hours of history), moved along the origins:
 *    observation = the 60 windows before the origin, reference = the 60 before those.
 *  - Attribution: an announcement (or a dip / step_down tile on a planted
 *    window) counts for the plant only when the unplanted copy at the same
 *    origin has none.
 *  - A false announcement: announced on the unplanted stream, and none of the
 *    15 windows from the origin was realized below L.
 */
import { forecastRow } from "./forecast.js";
import {
  F3_DELTA,
  F3_RAMP,
  announceBelow,
  rampShift,
  scenariosOf,
  targetLevel,
  type RampShape,
  type ScenarioRow,
} from "./forecast-scenarios.js";
import type { LensResult, WindowStat } from "./lens.js";
import { flipBinaryWindow, scoringCurator, windowedStream, type GapSpan, type LoadedStream } from "./real-data-harness.js";
import { mulberry32 } from "./calibration.js";
import { isScorable, type SnapshotPackage } from "./snapshot-curator.js";

const HOUR = 3_600_000;

export interface ScenarioCheckOptions {
  /** First origin considered (aligned up to the stream's grid). */
  obsFromTs: number;
  /** Origins before this. */
  obsToTs: number;
  windowMs?: number;
  recentWindows?: number;
  horizons?: readonly number[];
  /** γ̂'s history before the recent span (F2's arm: 24 hours). */
  historyMs?: number;
  /** The span L's median reads (24 hours). */
  levelMs?: number;
  delta?: number;
  level?: number;
  ramp?: RampShape;
  slotMs?: number;
  /** Origins read after a plant's start (45). */
  followWindows?: number;
  /** K1's reach: caught when the first attributed announcement is at most this many windows after the start (30). */
  catchWindows?: number;
  /** The curator's reference span in windows (V-a: 60) and its variogram history (24 hours). */
  curatorRefWindows?: number;
  curatorHistoryMs?: number;
  /** false: count announcements only (the shuffled control). */
  plants?: boolean;
  /** false: skip the curator (tests). */
  curator?: boolean;
  seed?: number;
}

export interface PlantOutcome {
  start: number;
  /** Windows after the start of the first attributed announcement / dip; undefined when none within followWindows. */
  f3First?: number;
  curatorFirst?: number;
}

export interface ScenarioCheckResult {
  /** Origins read on the unplanted stream (gap-free, L defined). */
  origins: number;
  /** Origins touching a collection gap. */
  blind: number;
  /** Origins with too little history for L. */
  noLevel: number;
  announced: number;
  /** Announced, and no window of the next `max(horizons)` was realized below L. */
  falseAnnounced: number;
  /** Announced, but none of those windows could be scored. */
  unjudged: number;
  /** Origins where a realized window of the next `max(horizons)` fell below L (announced or not). */
  crossed: number;
  /** Announcements by the horizon that triggered them (an announcement may count under several). */
  byHorizon: Record<number, number>;
  plants: {
    slots: number;
    lowRate: number;
    blind: number;
    evaluated: PlantOutcome[];
  };
}

/** Windows on one grid, sorted, sliceable by time, with per-copy overrides. */
class WindowIndex {
  readonly windows: WindowStat[];
  constructor(lensResult: LensResult) {
    this.windows = lensResult.windows;
  }
  private lower(ts: number): number {
    let lo = 0;
    let hi = this.windows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.windows[mid].windowStart < ts) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  slice(from: number, to: number, overrides?: ReadonlyMap<number, WindowStat>): WindowStat[] {
    const out: WindowStat[] = [];
    for (let i = this.lower(from); i < this.windows.length && this.windows[i].windowStart < to; i++) {
      const w = this.windows[i];
      if (w.windowEnd > to) continue;
      out.push(overrides?.get(w.windowStart) ?? w);
    }
    return out;
  }
  at(start: number): WindowStat | undefined {
    const i = this.lower(start);
    return i < this.windows.length && this.windows[i].windowStart === start ? this.windows[i] : undefined;
  }
}

const overlaps = (gaps: readonly GapSpan[], from: number, to: number) => gaps.some((g) => g.toTs > from && g.fromTs < to);

const DIP_TAGS = new Set(["dip", "step_down"]);

export function runScenarioCheck(stream: LoadedStream, opts: ScenarioCheckOptions): ScenarioCheckResult {
  const w = opts.windowMs ?? 60_000;
  const K = opts.recentWindows ?? 60;
  const horizons = opts.horizons ?? [1, 5, 15];
  const maxH = Math.max(...horizons);
  const historyMs = opts.historyMs ?? 24 * HOUR;
  const levelMs = opts.levelMs ?? 24 * HOUR;
  const delta = opts.delta ?? F3_DELTA;
  const level = opts.level ?? 0.95;
  const ramp = opts.ramp ?? F3_RAMP;
  const slotMs = opts.slotMs ?? 3 * HOUR;
  const follow = opts.followWindows ?? 45;
  const curRef = opts.curatorRefWindows ?? 60;
  const curHistoryMs = opts.curatorHistoryMs ?? 24 * HOUR;
  const plantSpan = ramp.rampWindows + ramp.holdWindows;
  if (slotMs % w !== 0) throw new RangeError(`slotMs ${slotMs} must be a multiple of the window ${w}`);
  if (follow + 2 >= slotMs / w) throw new RangeError("a plant and its follow-up must fit in one slot");

  const out: ScenarioCheckResult = {
    origins: 0, blind: 0, noLevel: 0, announced: 0, falseAnnounced: 0, unjudged: 0, crossed: 0, byHorizon: {},
    plants: { slots: 0, lowRate: 0, blind: 0, evaluated: [] },
  };
  if (stream.events.length === 0) return out;
  const g0 = stream.events[0].ts;
  const index = new WindowIndex(windowedStream(stream, { window_ms: w }).slice(-Infinity, Infinity));
  const align = (ts: number) => g0 + Math.ceil((ts - g0) / w) * w;

  const scenarios = (o: number, ov?: ReadonlyMap<number, WindowStat>): ScenarioRow[] => {
    const recent = index.slice(o - K * w, o, ov);
    const history = index.slice(o - K * w - historyMs, o, ov);
    const rows: ScenarioRow[] = [];
    for (const h of horizons) {
      const row = forecastRow(recent, history, { window_ms: w, horizon: h, origin: o, level });
      if (row !== undefined) rows.push(scenariosOf(row));
    }
    return rows;
  };
  const levelAt = (o: number, ov?: ReadonlyMap<number, WindowStat>) => targetLevel(index.slice(o - levelMs, o, ov), delta);
  const announcedAt = (o: number, ov?: ReadonlyMap<number, WindowStat>) => {
    const L = levelAt(o, ov);
    if (L === undefined) return { L, a: undefined };
    const rows = scenarios(o, ov);
    return { L, a: rows.length > 0 ? announceBelow(rows, L) : undefined };
  };

  // The unplanted stream: every origin, kept for attribution.
  const unplanted = new Map<number, boolean>();
  const from = align(opts.obsFromTs);
  for (let o = from; o < opts.obsToTs; o += w) {
    if (overlaps(stream.gaps, o - K * w, o + maxH * w)) {
      out.blind++;
      continue;
    }
    const { L, a } = announcedAt(o);
    if (L === undefined) {
      out.noLevel++;
      continue;
    }
    out.origins++;
    unplanted.set(o, a !== undefined);
    const ahead = index.slice(o, o + maxH * w).filter(isScorable);
    const crossed = ahead.some((x) => x.mean < L);
    if (crossed) out.crossed++;
    if (a === undefined) continue;
    out.announced++;
    for (const h of a.horizons) out.byHorizon[h] = (out.byHorizon[h] ?? 0) + 1;
    if (ahead.length === 0) out.unjudged++;
    else if (!crossed) out.falseAnnounced++;
  }
  if (opts.plants === false) return out;

  const rng = mulberry32(opts.seed ?? 1);
  const curator = opts.curator === false ? undefined : scoringCurator("variogram");
  const lens = (ws: WindowStat[]): LensResult => ({ window_ms: w, windows: ws });
  const curatorHit = (o: number, ov: ReadonlyMap<number, WindowStat> | undefined, p: number): boolean => {
    const pkg: SnapshotPackage = curator!.curate(
      lens(index.slice(o - K * w, o, ov)),
      lens(index.slice(o - (K + curRef) * w, o - K * w, ov)),
      { history: lens(index.slice(o - (K + curRef) * w - curHistoryMs, o - K * w, ov)) },
    );
    return pkg.tiles.some((t) => DIP_TAGS.has(t.shapeTag) && t.regionStart < p + plantSpan * w && t.regionEnd > p);
  };

  // Slots are counted on the clock (one per whole slotMs of the range) and only their starts are aligned to
  // the grid; the position keeps two windows of margin so the follow-up never leaves the slot.
  const slotWindows = slotMs / w;
  const slotCount = Math.floor((opts.obsToTs - opts.obsFromTs) / slotMs);
  for (let k = 0; k < slotCount; k++) {
    const s = align(opts.obsFromTs + k * slotMs);
    out.plants.slots++;
    const p = s + Math.floor(rng() * (slotWindows - follow - 2)) * w;
    const lookFrom = Math.min(p - K * w - historyMs, curator !== undefined ? p - (K + curRef) * w - curHistoryMs : Infinity);
    if (overlaps(stream.gaps, p - (K + curRef) * w, p + (follow + maxH) * w) || lookFrom < g0) {
      out.plants.blind++;
      continue;
    }
    const before = index.slice(p - K * w, p).filter(isScorable);
    const n = before.reduce((a, x) => a + x.count, 0);
    const rate = n > 0 ? before.reduce((a, x) => a + x.mean * x.count, 0) / n : 0;
    if (!(rate >= ramp.depth)) {
      out.plants.lowRate++;
      continue;
    }
    const ov = new Map<number, WindowStat>();
    for (let k = 0; k < plantSpan; k++) {
      const win = index.at(p + k * w);
      if (win === undefined) continue;
      const planted = flipBinaryWindow(win, rampShift(k, ramp), rate, rng);
      if (planted !== undefined) ov.set(win.windowStart, planted.window);
    }
    const outcome: PlantOutcome = { start: p };
    for (let j = 1; j <= follow; j++) {
      const o = p + j * w;
      if (outcome.f3First === undefined && unplanted.get(o) === false && announcedAt(o, ov).a !== undefined) outcome.f3First = j;
      if (curator !== undefined && outcome.curatorFirst === undefined && curatorHit(o, ov, p) && !curatorHit(o, undefined, p)) {
        outcome.curatorFirst = j;
      }
      if (outcome.f3First !== undefined && (curator === undefined || outcome.curatorFirst !== undefined)) break;
    }
    out.plants.evaluated.push(outcome);
  }
  return out;
}

/** K1–K3 from pooled results, with the figures behind them. */
export function scenarioVerdict(r: ScenarioCheckResult, catchWindows = 30): {
  k1: { caught: number; of: number; rate: number; holds: boolean };
  k2: { both: number; medianLead: number | undefined; f3Earlier: number; holds: boolean };
  k3: { falseAnnounced: number; of: number; rate: number; holds: boolean };
} {
  const ev = r.plants.evaluated;
  const caught = ev.filter((x) => x.f3First !== undefined && x.f3First <= catchWindows).length;
  const both = ev.filter((x) => x.f3First !== undefined && x.curatorFirst !== undefined);
  const leads = both.map((x) => x.curatorFirst! - x.f3First!).sort((a, b) => a - b);
  const medianLead = leads.length === 0 ? undefined
    : leads.length % 2 === 1 ? leads[leads.length >> 1] : (leads[leads.length / 2 - 1] + leads[leads.length / 2]) / 2;
  const k1Rate = ev.length > 0 ? caught / ev.length : 0;
  const k3Rate = r.origins > 0 ? r.falseAnnounced / r.origins : 0;
  return {
    k1: { caught, of: ev.length, rate: k1Rate, holds: ev.length > 0 && k1Rate >= 0.8 },
    k2: { both: both.length, medianLead, f3Earlier: leads.filter((x) => x > 0).length, holds: medianLead !== undefined && medianLead >= 1 },
    k3: { falseAnnounced: r.falseAnnounced, of: r.origins, rate: k3Rate, holds: r.origins > 0 && k3Rate <= 0.05 },
  };
}

/** Pool `b` into `a` (chunks of a report). */
export function addScenarioResult(a: ScenarioCheckResult, b: ScenarioCheckResult): void {
  a.origins += b.origins;
  a.blind += b.blind;
  a.noLevel += b.noLevel;
  a.announced += b.announced;
  a.falseAnnounced += b.falseAnnounced;
  a.unjudged += b.unjudged;
  a.crossed += b.crossed;
  for (const [h, c] of Object.entries(b.byHorizon)) a.byHorizon[Number(h)] = (a.byHorizon[Number(h)] ?? 0) + c;
  a.plants.slots += b.plants.slots;
  a.plants.lowRate += b.plants.lowRate;
  a.plants.blind += b.plants.blind;
  a.plants.evaluated.push(...b.plants.evaluated);
}

export const emptyScenarioResult = (): ScenarioCheckResult => ({
  origins: 0, blind: 0, noLevel: 0, announced: 0, falseAnnounced: 0, unjudged: 0, crossed: 0, byHorizon: {},
  plants: { slots: 0, lowRate: 0, blind: 0, evaluated: [] },
});
