/**
 * $Q registry — observation-parameter store for the lighthouse layer.
 *
 * Lives entirely on the lighthouse side. The dcp-core core exposes only neutral
 * extension points (StCollector.setWindowMs, IngestionBus.tap,
 * PipelineControl.onExtraDecision) and never names $Q. This registry is the
 * thing $ST collectors and the ingestion bus read their lens parameters from.
 *
 * Row format (MODEL.md §"Row format"):
 *
 *   ["$Q", "<layer>:<target>", { ...parameters }]
 *
 *     <layer>  ::= "pipeline" | "observe" | "schema" | "compare" | "forecast"
 *     <target> ::= "*" | "<schema-id>" | "<schema-id>#<view-tag>"
 *
 * It does NOT ride on FieldMapping (path resolution only) — see MODEL.md §148.
 *
 * Importing lens.ts, comparison.ts and window-history.ts for their rules
 * introduces no cycle: their references back to this module are `import type`
 * only, which the compiler erases, so nothing they load at runtime depends on
 * q-registry.js.
 */

import { assertComparable } from "./comparison.js";
import { validateObserveParams } from "./lens.js";
import { summarizable } from "./window-history.js";
import type { NullModel } from "./snapshot-curator.js";

// ── Layer + scope ──────────────────────────────────────────────

export type QLayer = "pipeline" | "observe" | "schema" | "compare" | "forecast";

/** Parsed form of a scope string like "observe:test_result:v1#agents". */
export interface QScope {
  layer: QLayer;
  /** schema-id (may itself contain colons, e.g. "test_result:v1") or "*". */
  target: string;
  /** optional "#view-tag" suffix, without the leading "#". */
  view?: string;
}

// ── Per-layer parameter shapes ─────────────────────────────────

/**
 * Where a lens anchors its window boundaries (ROADMAP L4, lens-chain `origin`
 * stage).
 *
 *   "first_event" — the grid starts at the first event of whatever segment is
 *                   handed over. The original behaviour, and the default:
 *                   for a one-off "re-observe exactly this segment" request it
 *                   is the only anchor that needs no external agreement.
 *   "epoch"       — the grid is absolute, anchored at `origin` (default 0) and
 *                   stepping by window_ms. The same event always lands in the
 *                   same window regardless of which segment it arrived in.
 *
 * The distinction is not cosmetic. Under "first_event", two overlapping
 * segments of the same stream produce windows on *different* grids, so their
 * results cannot be compared window-by-window — the failure recorded as
 * "anchor が tick ごとに滑る" (ROADMAP_BRIEF.md 2026-07-29), where an
 * unchanging past burst flickered on and off across ticks and swung 2.6σ–5.3σ
 * purely because each tick's request re-anchored the grid. The dashboard
 * worked around it by quantizing its *requests*; declaring the grid in $Q is
 * the same fix stated where it belongs — as a property of the lens.
 */
export type WindowAlign = "first_event" | "epoch";

/**
 * What the decay stage measures age against (ROADMAP L4, lens-chain `decay`).
 *
 *   "segment_end" — the newest event in the segment handed to the lens. The
 *                   default, and the only anchor under which re-observing a
 *                   past segment is reproducible: the same events through the
 *                   same lens give the same windows whenever it is run.
 *   "now"         — wall-clock time at the moment applyLens is called. For a
 *                   live view whose segment ends at roughly now, this is what
 *                   MODEL.md §229's "drop everything older than 1 min" means
 *                   literally.
 *
 * The distinction is the same one `align` draws, and it exists for the same
 * reason. Retroactive re-observation is the model's whole point (MODEL.md §5),
 * and under a wall-clock anchor a segment from an hour ago decays to nothing —
 * the lens would answer differently every time it ran, which is the
 * anchor-slide failure (ROADMAP_BRIEF.md 2026-07-29) reappearing on the decay
 * stage instead of the window stage. So the reproducible anchor is the default
 * and the clock-dependent one has to be asked for.
 */
export type DecayAnchor = "segment_end" | "now";

/** $Q[observe] — how one schema's statistics are aggregated. */
export interface QObserveParams {
  window_ms?: number;
  /**
   * Window-grid anchoring policy. Defaults to "first_event", or to "epoch"
   * when `origin` is set (setting an origin and getting no grid would be a
   * silent no-op).
   */
  align?: WindowAlign;
  /**
   * Phase of the absolute grid, in the same epoch as LensEvent.ts. Only read
   * when the resolved alignment is "epoch"; 0 (the Unix epoch) gives the
   * plain `floor(ts / window_ms) * window_ms` grid.
   */
  origin?: number;
  /**
   * Recency weighting, in MODEL.md §228's syntax:
   *
   *   "step(cutoff=now-60s)"  — drop everything older than the cutoff
   *   "exp(tau=300s)"         — keep everything, weighted by exp(-age/τ)
   *
   * The exp form makes the windows WEIGHTED, so the comparator divides by a
   * Kish effective sample size instead of a raw count and the curator's
   * lattice correction switches itself off (a weighted mean of two-valued
   * data no longer sits on an evenly spaced lattice). Calibration is a
   * property of the lens, so this one is measured separately —
   * calibration.test.ts, and ROADMAP_BRIEF.md 2026-08-17.
   *
   * `now` in the string is symbolic: it names the anchor, and `decay_anchor`
   * says what the anchor actually is. See DecayAnchor.
   */
  decay?: string;
  /**
   * What "now" means for the decay stage. Defaults to "segment_end" — the
   * newest event in the segment being observed — so that re-observing a past
   * segment yields the same answer whenever it is run.
   */
  decay_anchor?: DecayAnchor;
  group_by?: string[];       // e.g. ["agentId", "area"]
  /**
   * Merge every N consecutive window_ms grid slots into one output window
   * (lens.ts's `downsample`), scaling the returned window_ms by N. A positive
   * integer; 1 (default) is a no-op. Sits after window_ms/group_by and before
   * decay/agg_func in the chain (MODEL.md §137's stage order) — it thins the
   * already-aggregated windows via pooled count/sum/sumSq, it does not change
   * which raw events land in which window.
   */
  downsample_factor?: number;
  /**
   * What each window's WindowStat summarises. Only "mean" (or omitting the
   * field) is implemented — WindowStat already IS {mean, count, sumSq}, so
   * that case needs no code path. Anything else is rejected by
   * validateObserveParams at write time: median/percentile cannot be pooled
   * from those sufficient statistics (a merged window's median is not a
   * function of its parts' medians), which conflicts with how
   * downsample_factor and the reference lens pool windows. See
   * ROADMAP_BRIEF.md 2026-08-18 (5) §C — the throw ships ahead of any partial
   * agg_func implementation, on the same "parse but throw" precedent as
   * decay's exp form before it existed.
   */
  agg_func?: string;
  /**
   * Which percentile (strictly 0-100, e.g. 95) when agg_func is "percentile";
   * rejected alongside any other agg_func. Percent, not fraction: 0.95 is a
   * valid p0.95, so the range check cannot catch the unit slip.
   */
  agg_percentile?: number;
}

/** $Q[pipeline] — retention / replay / rate, pipeline-wide. */
export interface QPipelineParams {
  stream_rate_cap?: number;
  retention_window_ms?: number;
  /**
   * Reference-zone width and thinning ratio (ROADMAP L5 dynamic config,
   * 2026-08-23). Only takes effect on a buffer whose reference zone was
   * already opted in at construction (RetentionBufferOptions.referenceWindowMs
   * / thinningRatio) — a $Q write cannot turn the zone on from cold, same
   * boundary RetentionBuffer.setReferenceWindowMs()/setThinningRatio() draw.
   */
  reference_window_ms?: number;
  reference_thinning_ratio?: number;
}

/** $Q[schema] — measurement-defining thresholds. */
export interface QSchemaParams {
  pass_rate_floor?: number;
  flaky_threshold?: number;
  /**
   * AR regression threshold = per-agent learned baseline − this delta
   * (ROADMAP L2-1, PILOT_DATA §11 "Brain write surface"). Lives here rather
   * than only as a RuleBrain constant so a second Brain implementation reads
   * the same value RuleBrain does, and so a write to this scope visibly
   * reconfigures RuleBrain's live threshold.
   */
  baseline_delta?: number;
}

/**
 * Where the reference a detection is scored against comes from.
 *
 *   "preceding" — the span immediately before the observation span, as long
 *                 as the observation (or `reference_windows` windows). The
 *                 only kind so far; the periodic reference (ROADMAP_BRIEF.md
 *                 2026-10-14 (2) item 3) is the next value here.
 */
export type ReferenceKind = "preceding";

/**
 * $Q[compare] — what a detection compares against, and under which null
 * (ROADMAP_BRIEF.md 2026-10-14 (2) item 2, (8)).
 *
 * A detection is (observation lens, reference lens, comparison) — 2026-07-25
 * "参照レンズ設計". The observation lens has been declared in $Q[observe]
 * since Step 1; the other two were not: the reference span was a formula in
 * whichever function called the curator, and the null model a constructor
 * argument. That is the "隠れレンズ" shape 07-25 removed once already, and it
 * stops being harmless the moment a second kind of reference or null is in
 * use — a tile could not say which comparison raised it. Scoped like
 * $Q[observe] ("compare:<schema>#<view>" pairs with "observe:<schema>#<view>"),
 * and deliberately NOT a stage of the lens chain: a lens is unary
 * (segment → observation), a comparison is binary.
 */
export interface QCompareParams {
  /** Default "preceding". */
  reference?: ReferenceKind;
  /**
   * Length of a "preceding" reference in windows of the observation lens
   * (window_ms × downsample_factor). Absent = as long as the observation span.
   */
  reference_windows?: number;
  /** The null the gate assumes (SnapshotCurator's `nullModel`). Default "independent". */
  null_model?: NullModel;
  /**
   * History before the reference's end that the variogram null estimates the
   * latent rate's drift from (CurationContext.history), in ms. Variogram only:
   * the other nulls ignore history, so declaring it there would be a row that
   * reads as if it mattered. Absent under "variogram" = no history (the
   * reference stands in, and the package says so).
   */
  history_ms?: number;
  /**
   * Leave the history's windows off ordinary volume out of γ̂ before the variogram
   * null reads it (ROADMAP C4, ROADMAP_BRIEF.md 2026-11-02 (9)): "median" = windows
   * whose volume is outside [0.8, 1.25]× the history's median window. A history that
   * holds the stream's make-up changing (a bot batch starting or stopping) widens γ̂
   * and makes the gate conservative at ordinary volume; this takes those windows
   * out. Absent = the history as recorded. Needs `history_ms`. A history of which
   * too large a share would be left out is used whole, and the package says so.
   */
  history_clean?: HistoryClean;
}

/** QCompareParams.history_clean's values. */
export const HISTORY_CLEANS = ["median"] as const;
export type HistoryClean = (typeof HISTORY_CLEANS)[number];

/**
 * $Q[forecast] — the `$F` rows a view publishes (ROADMAP_BRIEF.md 2026-10-22 (8),
 * forecast.ts): the predicted mean of windows not yet observed, with intervals.
 * Scoped like $Q[compare] ("forecast:<schema>#<view>" pairs with
 * "observe:<schema>#<view>"); the lens is the view's, read from window
 * summaries, so it must be one a summary can be kept for (epoch grid, no
 * decay, mean). A declaration, not a lens stage: a forecast reads a lens
 * output, it does not transform the stream.
 */
export interface QForecastParams {
  /** Windows the forecast weights: the last K whole windows before the origin. */
  recent_windows: number;
  /** Windows ahead to forecast; 1 = the window after the origin. */
  horizons: number[];
  /** History ending at the origin that γ̂ is estimated from, in ms. */
  history_ms: number;
  /** Central predictive interval level, in (0, 1). Default 0.95. */
  level?: number;
  /** Default "kriging"; "persistence" = the reference mean the comparison already uses. */
  method?: ForecastMethodName;
}

export type ForecastMethodName = "kriging" | "persistence";

export type QParams = QObserveParams | QPipelineParams | QSchemaParams | QCompareParams | QForecastParams;

// Records keyed by the unions, so adding a value to a type without adding it
// here is a compile error rather than a runtime refusal.
const REFERENCE_KINDS = Object.keys({ preceding: true } satisfies Record<ReferenceKind, true>) as ReferenceKind[];
const NULL_MODELS = Object.keys(
  { independent: true, overdispersed: true, variogram: true } satisfies Record<NullModel, true>,
) as NullModel[];

/**
 * The $Q[compare] rulebook, run on write like validateObserveParams. Unknown
 * values are refused rather than defaulted: a misspelt null model that fell
 * back to "independent" would score every package under a null the row does
 * not name.
 */
export function validateCompareParams(p: QCompareParams): void {
  if (p.reference !== undefined && !REFERENCE_KINDS.includes(p.reference)) {
    throw new RangeError(`compare: unknown reference "${String(p.reference)}" (${REFERENCE_KINDS.join(" | ")})`);
  }
  if (p.reference_windows !== undefined && !(Number.isInteger(p.reference_windows) && p.reference_windows >= 1)) {
    throw new RangeError(`compare: reference_windows must be a positive integer, got ${String(p.reference_windows)}`);
  }
  if (p.null_model !== undefined && !NULL_MODELS.includes(p.null_model)) {
    throw new RangeError(`compare: unknown null_model "${String(p.null_model)}" (${NULL_MODELS.join(" | ")})`);
  }
  if (p.history_ms !== undefined) {
    if ((p.null_model ?? "independent") !== "variogram") {
      throw new RangeError(`compare: history_ms is read only by null_model "variogram", not "${p.null_model ?? "independent"}"`);
    }
    if (!(Number.isFinite(p.history_ms) && p.history_ms > 0)) {
      throw new RangeError(`compare: history_ms must be a positive number of ms, got ${String(p.history_ms)}`);
    }
  }
  if (p.history_clean !== undefined) {
    if (!HISTORY_CLEANS.includes(p.history_clean)) {
      throw new RangeError(`compare: unknown history_clean "${String(p.history_clean)}" (${HISTORY_CLEANS.join(" | ")})`);
    }
    if (p.history_ms === undefined) {
      throw new RangeError(`compare: history_clean cleans the history, so it needs history_ms (null_model "variogram")`);
    }
  }
}

const FORECAST_METHODS = Object.keys({ kriging: true, persistence: true } satisfies Record<ForecastMethodName, true>) as ForecastMethodName[];

/** The $Q[forecast] rulebook, run on write. Like compare's, unknown values are refused, not defaulted. */
export function validateForecastParams(p: QForecastParams): void {
  if (!(Number.isInteger(p.recent_windows) && p.recent_windows >= 2)) {
    throw new RangeError(`forecast: recent_windows must be an integer ≥ 2, got ${String(p.recent_windows)}`);
  }
  if (!Array.isArray(p.horizons) || p.horizons.length === 0 || !p.horizons.every((h) => Number.isInteger(h) && h >= 1)) {
    throw new RangeError(`forecast: horizons must be a non-empty list of positive integers, got ${JSON.stringify(p.horizons)}`);
  }
  if (!(Number.isFinite(p.history_ms) && p.history_ms > 0)) {
    throw new RangeError(`forecast: history_ms must be a positive number of ms, got ${String(p.history_ms)}`);
  }
  if (p.level !== undefined && !(p.level > 0 && p.level < 1)) {
    throw new RangeError(`forecast: level must be in (0, 1), got ${String(p.level)}`);
  }
  if (p.method !== undefined && !FORECAST_METHODS.includes(p.method)) {
    throw new RangeError(`forecast: unknown method "${String(p.method)}" (${FORECAST_METHODS.join(" | ")})`);
  }
}

/**
 * A runtime check on writes to one layer, composed by whoever wires the
 * process (index.ts) — for what the static rulebook cannot know, such as
 * whether this process holds the history a declared null needs, or whether the
 * row agrees with what is stored at other scopes (`scope` says where it is
 * going). Throws to refuse; runs before the store, like the rulebook, so a
 * refused row leaves no trace.
 *
 * Must be a pure check (no counters, no state): check() runs it for rows that
 * are never written, and lensConstraintsOf probes through it several times per
 * deliberation (C53 review, 2026-12-20).
 */
export type QWriteGate = (params: QParams, scope: QScope) => void;

/** The layers one view's combination is read from (QRegistry.addCrossLayerGate). */
const VIEW_LAYERS: readonly QLayer[] = ["observe", "compare", "forecast"];

/** Canonical positional row as it appears in the swap-history stream. */
export type QRow = ["$Q", string, QParams];

// ── Registry ───────────────────────────────────────────────────

/** Notified after each set(). The seam an observation layer re-observes on. */
export type QChangeListener = (scope: QScope, params: QParams) => void;

export class QRegistry {
  /** keyed by canonical "<layer>:<target>[#view]" scope string. */
  private readonly store = new Map<string, QParams>();
  /** append-only swap history, in set() order, for the dashboard. */
  private readonly history: QRow[] = [];
  private readonly listeners: QChangeListener[] = [];
  private readonly gates = new Map<QLayer, QWriteGate[]>();

  /**
   * Set (or replace) the parameters at a scope.
   * Accepts either a parsed QScope or a raw "<layer>:<target>" string.
   * Each set is recorded in the swap history, even when it replaces a prior value,
   * then change listeners are notified.
   *
   * Observe-layer writes are validated against lens.ts's rulebook and REJECTED
   * here rather than at read time. The read-time alternative is not equivalent:
   * applyLens runs inside index.ts's tick loop and inside dashboard HTTP
   * handlers, so an unusable lens sitting in the registry threw on every
   * subsequent tick — a malformed `decay` string or a non-integer
   * `downsample_factor` is enough, and while the exp form was unimplemented,
   * MODEL.md §183's own example row was too: a $Q row copied straight out of
   * the design doc took the process down. Validating on write converts that
   * into a single failed write whose caller can report it.
   *
   * A rejected write leaves NO trace: validation runs before the store, the
   * history append and the listener notification, so the swap history can
   * never show a row that was not actually adopted. A history that lists
   * writes the registry refused would misdescribe what the observation layer
   * was configured with, which is the one thing that history exists to answer.
   */
  set(scope: QScope | string, params: QParams): void {
    const parsed = this.check(scope, params);
    const key = formatScope(parsed);
    this.store.set(key, params);
    this.history.push(["$Q", key, params]);
    for (const l of this.listeners) l(parsed, params);
  }

  /**
   * Everything set() would refuse, without writing: the layer's rulebook and
   * every write gate (the cross-layer one included), against the rows stored
   * now. Throws what set() would throw; returns the parsed scope. A caller that
   * judges a row before writing it (index.ts: refuseUnrunnableLens) asks this
   * instead of keeping its own copy of the gates (C52 review, 2026-12-20).
   */
  check(scope: QScope | string, params: QParams): QScope {
    const parsed = typeof scope === "string" ? parseScope(scope) : scope;
    if (parsed.layer === "observe") validateObserveParams(params as QObserveParams);
    if (parsed.layer === "compare") validateCompareParams(params as QCompareParams);
    if (parsed.layer === "forecast") validateForecastParams(params as QForecastParams);
    for (const g of this.gates.get(parsed.layer) ?? []) g(params, parsed);
    return parsed;
  }

  /**
   * Add a runtime write check for one layer (QWriteGate). Returns a remove
   * function. Rows already stored are not re-checked — add gates before the
   * rows they guard are written.
   */
  addWriteGate(layer: QLayer, gate: QWriteGate): () => void {
    const list = this.gates.get(layer) ?? [];
    list.push(gate);
    this.gates.set(layer, list);
    return () => {
      const i = list.indexOf(gate);
      if (i !== -1) list.splice(i, 1);
    };
  }

  /**
   * Close the contract between $Q[observe], $Q[compare] and $Q[forecast] at
   * write time (ROADMAP C52). Each row passes its own rulebook alone; what a
   * view reads is the three together, and an inconsistent set used to be stored
   * and fail later, in the tick or in /forecast. With this gate, a write to any
   * of the three is refused (RangeError) if a view whose effective rows it
   * changes would then fail assertComparable (with window summaries), or have
   * a forecast without an observe row a summary can be kept for
   * (summarizable). Views that inherit a view-less or "*" row are checked like
   * views with a row of their own, so the order of the writes does not matter.
   *
   * A gate like the others: add it before the first row it should guard.
   * Returns a remove function.
   */
  addCrossLayerGate(): () => void {
    const gate: QWriteGate = (params, scope) => this.checkViews(scope, params);
    const removes = VIEW_LAYERS.map((layer) => this.addWriteGate(layer, gate));
    return () => {
      for (const remove of removes) remove();
    };
  }

  /** The cross-layer check of one not-yet-stored row (addCrossLayerGate). */
  private checkViews(written: QScope, params: QParams): void {
    const writtenKey = formatScope(written);
    const scopes = [...new Set([...this.store.keys(), writtenKey])]
      .map(parseScope)
      .filter((s) => VIEW_LAYERS.includes(s.layer));
    const targets = new Set(written.target === "*" ? scopes.map((s) => s.target) : [written.target]);

    for (const target of targets) {
      const views = new Set(scopes.filter((s) => s.target === target).map((s) => s.view));
      views.add(undefined);
      for (const view of views) {
        // The row the view would read once this write lands, resolved like getObserve.
        const effective = (layer: QLayer): { key: string; params: QParams } | undefined => {
          const candidates = view ? [`${layer}:${target}#${view}`] : [];
          candidates.push(`${layer}:${target}`, `${layer}:*`);
          for (const key of candidates) {
            const p = key === writtenKey ? params : this.store.get(key);
            if (p) return { key, params: p };
          }
          return undefined;
        };
        if (effective(written.layer)?.key !== writtenKey) continue; // this view reads what it read before

        const name = `${target}${view !== undefined ? `#${view}` : ""}`;
        const lens = effective("observe")?.params as QObserveParams | undefined;
        const compare = effective("compare")?.params as QCompareParams | undefined;
        const forecast = effective("forecast")?.params as QForecastParams | undefined;
        if (lens === undefined) {
          // A view-less or "*" slot with something more specific under it is only the
          // fallback those inherit, not a view of its own: they are checked themselves.
          const fallbackOnly =
            view === undefined && (target === "*" ? targets.size > 1 : views.size > 1);
          if (forecast !== undefined && !fallbackOnly) {
            throw new RangeError(`$Q write "${writtenKey}": view "${name}" would have a forecast and no $Q[observe] row`);
          }
          continue;
        }
        try {
          if (compare !== undefined) assertComparable(lens, compare, true);
          if (forecast !== undefined) summarizable(lens);
        } catch (err) {
          if (!(err instanceof RangeError)) throw err;
          throw new RangeError(`$Q write "${writtenKey}" does not fit view "${name}": ${err.message}`);
        }
      }
    }
  }

  /** Register a listener fired after every set(). Returns an unregister function. */
  onChange(listener: QChangeListener): () => void {
    this.listeners.push(listener);
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i !== -1) this.listeners.splice(i, 1);
    };
  }

  /**
   * Read the observe-layer params for a schema. Resolution is most-specific
   * first: "observe:<schema>#<view>" → "observe:<schema>" → "observe:*".
   * Returns the first match, or undefined if none is set.
   */
  getObserve(schemaId: string, view?: string): QObserveParams | undefined {
    const candidates: string[] = [];
    if (view) candidates.push(`observe:${schemaId}#${view}`);
    candidates.push(`observe:${schemaId}`, "observe:*");
    for (const key of candidates) {
      const v = this.store.get(key);
      if (v) return v as QObserveParams;
    }
    return undefined;
  }

  /**
   * Read the comparison declared for a schema's view, resolved like
   * getObserve: "compare:<schema>#<view>" → "compare:<schema>" → "compare:*".
   */
  getCompare(schemaId: string, view?: string): QCompareParams | undefined {
    const candidates: string[] = [];
    if (view) candidates.push(`compare:${schemaId}#${view}`);
    candidates.push(`compare:${schemaId}`, "compare:*");
    for (const key of candidates) {
      const v = this.store.get(key);
      if (v) return v as QCompareParams;
    }
    return undefined;
  }

  /** Read the forecast declared for a schema's view, resolved like getCompare. */
  getForecast(schemaId: string, view?: string): QForecastParams | undefined {
    const candidates: string[] = [];
    if (view) candidates.push(`forecast:${schemaId}#${view}`);
    candidates.push(`forecast:${schemaId}`, "forecast:*");
    for (const key of candidates) {
      const v = this.store.get(key);
      if (v) return v as QForecastParams;
    }
    return undefined;
  }

  /** Read pipeline-layer params (target is typically "*"). */
  getPipeline(target = "*"): QPipelineParams | undefined {
    return this.store.get(`pipeline:${target}`) as QPipelineParams | undefined;
  }

  /** Read schema-layer params for a schema, falling back to "schema:*". */
  getSchema(schemaId: string): QSchemaParams | undefined {
    return (this.store.get(`schema:${schemaId}`)
      ?? this.store.get("schema:*")) as QSchemaParams | undefined;
  }

  /** Every row set so far, in order — the dashboard's swap-history view. */
  rows(): QRow[] {
    return [...this.history];
  }
}

// ── Scope parsing ──────────────────────────────────────────────

const LAYERS: readonly QLayer[] = ["pipeline", "observe", "schema", "compare", "forecast"];

/**
 * Parse "<layer>:<target>" where target may contain colons (schema ids like
 * "test_result:v1" do) and an optional "#view" suffix. Only the first segment
 * is taken as the layer; everything after the first colon is the target.
 */
export function parseScope(scope: string): QScope {
  const firstColon = scope.indexOf(":");
  if (firstColon === -1) {
    throw new Error(`invalid $Q scope (missing layer): "${scope}"`);
  }
  const layer = scope.slice(0, firstColon);
  if (!LAYERS.includes(layer as QLayer)) {
    throw new Error(`invalid $Q layer "${layer}" in scope "${scope}"`);
  }
  let rest = scope.slice(firstColon + 1);
  let view: string | undefined;
  const hash = rest.indexOf("#");
  if (hash !== -1) {
    view = rest.slice(hash + 1);
    rest = rest.slice(0, hash);
  }
  if (rest.length === 0) {
    throw new Error(`invalid $Q scope (empty target): "${scope}"`);
  }
  return view !== undefined
    ? { layer: layer as QLayer, target: rest, view }
    : { layer: layer as QLayer, target: rest };
}

/** Inverse of parseScope. */
export function formatScope(scope: QScope): string {
  const base = `${scope.layer}:${scope.target}`;
  return scope.view !== undefined ? `${base}#${scope.view}` : base;
}
