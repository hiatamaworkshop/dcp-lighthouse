/**
 * Curated Brain (ROADMAP C46): the curator says WHEN, the LLM says only WHICH LENS.
 *
 * The plain ClaudeBrain reads raw 5-tick pass rates and decides for itself whether anything is
 * wrong; in the 2026-08-18 shadow run it proposed something on 10 of 27 QUIET deliberations. The
 * breakdown the same day found its assertive false alarms at 1/22 — the curator's design rate —
 * and most of the noise in reversible replayRequests, and showed that prose discipline does not
 * choose which channel quiets down. So the division of labour goes into code:
 *
 * - The curator, calibrated, decides that something is worth a look: a live package with a
 *   non-baseline tile or a relative failure burst. Nothing else starts a call.
 * - The model is shown the lens that produced the view, the span, what the buffer still holds,
 *   which axes it may change, what the current lens can and cannot detect (MDE), and whether the
 *   reference is healthy — and NOT the tiles, their z, σ, or shape. Handing it the verdict is the
 *   §12 transcription trap: the model copied the curator 9/9 and the measurement was of the curator.
 * - It may propose only decisions `reversibilityOf` calls reversible (and noAction). An assertive
 *   type in the answer is refused and counted (`outOfChannel`), never passed on.
 * - The span of the replay is the flagged one, set by code; the model only chooses the lens.
 *
 * It runs as ClaudeBrain's `planner`, so the spend guard, in-flight latch, reset() and the C45
 * log are the same ones, and as a shadow only (`BRAIN_MODE=curated`): RuleBrain keeps the wheel.
 */

import type { BrainDecisionType } from "./brain-adapter.js";
import { DECISION_REVERSIBILITY } from "./brain-adapter.js";
import type { BrainPlanner, DeliberationPlan } from "./claude-brain.js";
import { LENS_ANSWER_SCHEMA } from "./claude-brain.js";
import type { QObserveParams } from "./q-registry.js";
import type { SnapshotPackage } from "./snapshot-curator.js";
import type { STSnapshot } from "./testor-adapter.js";

/** The types the curated model may answer with: every type the declaration does not call assertive. */
export const CURATED_ALLOWED_TYPES: readonly BrainDecisionType[] = (
  Object.keys(DECISION_REVERSIBILITY) as BrainDecisionType[]
).filter((t) => DECISION_REVERSIBILITY[t] !== "assertive");

/**
 * The curator's "worth a look": a tile other than the baseline the curator always includes, or a
 * relative failure burst (C34/C39, test-stream only). A blind relative channel is not a burst.
 */
export function curatorFlagged(pkg: SnapshotPackage): boolean {
  return flaggedRegions(pkg).length > 0;
}

/**
 * The flagged regions by absolute start time: one key per non-baseline tile and per relative burst
 * window. Read by code only — the planner uses it to tell a new finding from one it already asked
 * about; none of it reaches the prompt.
 */
export function flaggedRegions(pkg: SnapshotPackage): string[] {
  const keys = pkg.tiles.filter((t) => t.shapeTag !== "baseline").map((t) => `tile:${t.regionStart}`);
  const rel = pkg.relativeFailures;
  if (rel !== undefined && !rel.blind) for (const b of rel.bursts) keys.push(`burst:${b.windowStart}`);
  return keys;
}

/** What the replay target refuses of an otherwise legal lens (ROADMAP C53). */
export interface LensConstraints {
  /** align must be "epoch": a lens without it is refused. */
  epochAlign: boolean;
  /** decay may be set. */
  decay: boolean;
  /** agg_func may be something other than the mean. */
  quantiles: boolean;
}

/**
 * The constraints a lens gate (index.ts: refuseUnrunnableLens) imposes, read by asking the gate
 * itself about one lens per restriction rather than restating its conditions here: the prompt
 * cannot then disagree with what the answer is judged by. A gate refuses with a RangeError;
 * anything else it throws is a defect and is passed on.
 *
 * The gate is called up to four times per deliberation with lenses nobody proposed, so it must be
 * a pure check: counting a refusal or changing state in it would count these probes too. Report
 * rejections where a proposal is judged (ClaudeBrain's gateRejected), not inside the gate.
 */
export function lensConstraintsOf(gate: (lens: QObserveParams) => void): LensConstraints {
  const passes = (extra: QObserveParams): boolean => {
    try {
      gate({ window_ms: 1_000, align: "epoch", ...extra });
      return true;
    } catch (err) {
      if (err instanceof RangeError) return false;
      throw err;
    }
  };
  return {
    epochAlign: !passes({ align: "first_event" }),
    decay: passes({ decay: "step(cutoff=now-60s)" }),
    quantiles: passes({ agg_func: "median" }) && passes({ agg_func: "percentile", agg_percentile: 95 }),
  };
}

/** Everything the curated prompt is allowed to say. Built by `curatedContext` from a package. */
export interface CuratedContext {
  /** The lens that produced the flagged view. */
  lens: QObserveParams;
  /** Its effective window. */
  windowMs: number;
  /** The flagged span: the replay covers exactly this. */
  span: { fromTs: number; toTs: number };
  /** How far back the buffer holds full-resolution raw events, and the thinned reference zone beyond. */
  retention: { freshMs: number; referenceMs?: number };
  /** Keys a group_by may name. */
  groupKeys: readonly string[];
  /** One-window minimum detectable shift of the current lens, per scoring unit (value units). */
  mde: Array<{ group?: string; down: number | null; up: number | null; typicalCount: number }>;
  reference: { usable: boolean; coverage?: number; unscoredGroups: string[] };
  /** The replay target's restrictions; absent = none are stated. */
  constraints?: LensConstraints;
}

export interface CuratedEnvironment {
  /** The live view's lens. */
  lens: () => QObserveParams;
  retention: () => { freshMs: number; referenceMs?: number };
  groupKeys: readonly string[];
  /** The replay target's restrictions, read at each ask: the rows behind them can be rewritten. */
  lensConstraints?: () => LensConstraints;
}

/** Reads a package down to what the prompt may carry. Null when the package names no span. */
export function curatedContext(pkg: SnapshotPackage, env: CuratedEnvironment): CuratedContext | null {
  if (pkg.spanMs === undefined) return null;
  return {
    lens: env.lens(),
    windowMs: pkg.window_ms,
    span: { fromTs: pkg.spanMs.start, toTs: pkg.spanMs.end },
    retention: env.retention(),
    groupKeys: env.groupKeys,
    mde: (pkg.sensitivity?.units ?? []).map((u) => ({
      ...(u.group !== undefined ? { group: u.group } : {}),
      down: u.dip?.median ?? null,
      up: u.spike?.median ?? null,
      typicalCount: u.typicalCount,
    })),
    reference: {
      usable: pkg.referenceUsable,
      ...(pkg.referenceCoverage !== undefined ? { coverage: pkg.referenceCoverage } : {}),
      unscoredGroups: [...(pkg.unscoredGroups ?? [])],
    },
    ...(env.lensConstraints !== undefined ? { constraints: env.lensConstraints() } : {}),
  };
}

/** The instructions, listing only the lens fields the replay target would accept. */
function preamble(limits: LensConstraints | undefined): string {
  const align = limits?.epochAlign === true
    ? `"epoch" (window grid fixed in absolute time). Set it in every lens: a lens without it is refused here`
    : `"epoch" (window grid fixed in absolute time) or "first_event" (grid starts at the first event; what an omitted align means)`;
  const fields = [
    `window_ms          positive ms per window (narrower separates short events; wider pools more events per window)`,
    `group_by           array of key names; one scored series per value instead of one pooled series`,
    `downsample_factor  positive integer; merge N consecutive windows into one`,
    `align              ${align}`,
    ...(limits?.decay === false
      ? []
      : [
          `decay              "step(cutoff=now-60s)" or "exp(tau=300s)"`,
          `decay_anchor       "segment_end" or "now"`,
        ]),
  ];
  const unavailable = [
    ...(limits?.decay === false ? ["decay", "decay_anchor"] : []),
    ...(limits?.quantiles === false ? ["agg_func (only the mean is available)"] : []),
  ];
  const refused = unavailable.length > 0
    ? `\nDo not set these, a lens that does is refused here: ${unavailable.join(", ")}.`
    : "";

  return `You choose how an observation pipeline re-observes data it has already kept.
The stream is automated test results; each event is pass=1 or fail=0, so a window's value is a pass rate.

A calibrated detector has already decided that the span below deserves a second look. You are not
asked whether it does, nor what is wrong. You are asked which LENS to re-observe that span through.
Re-observing is cheap and reversible: the retained raw events are read again, nothing is changed.

Lens ($Q[observe]) fields you may set:
${fields.map((f) => `  ${f}`).join("\n")}${refused}

Answer with decisions of type "replayRequest" (requires "lens") or a single "noAction".
Each decision gives the reason that names what in the context below drove the lens.`;
}

function fmtMs(ms: number): string {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000} h`;
  if (ms % 60_000 === 0) return `${ms / 60_000} min`;
  if (ms % 1000 === 0) return `${ms / 1000} s`;
  return `${ms} ms`;
}

/**
 * The curated prompt. Exported so the test can hold the invariant that matters most: nothing in
 * it is a verdict (no tiles, no z, no σ, no shape names).
 */
export function renderCuratedPrompt(ctx: CuratedContext): string {
  const mde = ctx.mde.length === 0
    ? "  (no window of the current lens could be scored: it cannot detect anything there)"
    : ctx.mde
        .map((u) => {
          const down = u.down === null ? "unreachable" : u.down.toFixed(3);
          const up = u.up === null ? "unreachable" : u.up.toFixed(3);
          return `  ${u.group ?? "(pooled)"}: down ${down}, up ${up} (typical ${u.typicalCount} events per window)`;
        })
        .join("\n");
  const ref = ctx.reference;
  const refLine = ref.usable
    ? `usable${ref.coverage !== undefined ? `, ${(ref.coverage * 100).toFixed(0)}% of its windows held events` : ""}`
    : "NOT usable: the current lens has nothing to compare against";
  const unscored = ref.unscoredGroups.length > 0 ? `\nSeries the current lens could not score: ${ref.unscoredGroups.join(", ")}` : "";
  const retention = ctx.retention.referenceMs !== undefined
    ? `last ${fmtMs(ctx.retention.freshMs)} at full resolution, then a thinned zone to ${fmtMs(ctx.retention.referenceMs)}`
    : `last ${fmtMs(ctx.retention.freshMs)} at full resolution`;

  return `${preamble(ctx.constraints)}

=== Context ===
Current lens: ${JSON.stringify(ctx.lens)} (effective window ${fmtMs(ctx.windowMs)})
Span to re-observe: ts ${ctx.span.fromTs} to ${ctx.span.toTs} (${fmtMs(ctx.span.toTs - ctx.span.fromTs)}), set by the pipeline
Retained raw events: ${retention}
Keys available to group_by: ${ctx.groupKeys.join(", ")}
Smallest one-window shift of the pass rate the current lens would catch:
${mde}
Reference: ${refLine}${unscored}`;
}

/** Response schema for `output_config.format`: only the allowed types, no subject, no span. */
export const CURATED_ANSWER_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["decisions"],
  properties: {
    decisions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["type", "reason", "lens"],
        properties: {
          type: { type: "string", enum: [...CURATED_ALLOWED_TYPES] },
          reason: { type: "string" },
          lens: LENS_ANSWER_SCHEMA,
        },
      },
    },
  },
};

export interface CuratedPlannerOptions extends CuratedEnvironment {
  /** The live package at a tick's ts (index.ts: `dashboard.livePackage`). */
  packageAt: (ts: number) => SnapshotPackage | null;
}

/**
 * Asks only when the curator flagged the live package, and only when it flags a region not asked
 * about before. The live span slides one window per grid step, so a finding stays in view for
 * several spans; keying on the span asked about one AR dip four times (stub run, 2026-12-03).
 */
export class CuratedPlanner implements BrainPlanner {
  /** Flagged regions already asked about, with their start time so the old ones can be let go. */
  private asked = new Map<string, number>();
  /** Ticks found unflagged; ticks whose every flagged region was already asked about; asks. */
  private counts = { quiet: 0, repeated: 0, planned: 0 };

  constructor(private readonly opts: CuratedPlannerOptions) {}

  plan(_history: readonly STSnapshot[], snapshot: STSnapshot): DeliberationPlan | null {
    const pkg = this.opts.packageAt(snapshot.ts);
    if (pkg === null || !curatorFlagged(pkg)) {
      this.counts.quiet++;
      return null;
    }
    const ctx = curatedContext(pkg, this.opts);
    if (ctx === null) {
      this.counts.quiet++;
      return null;
    }
    // A region that has slid out of the span can never come back into view.
    for (const [k, start] of this.asked) if (start < ctx.span.fromTs) this.asked.delete(k);
    const regions = flaggedRegions(pkg);
    if (regions.every((k) => this.asked.has(k))) {
      this.counts.repeated++;
      return null;
    }
    for (const k of regions) this.asked.set(k, Number(k.slice(k.indexOf(":") + 1)));
    this.counts.planned++;
    return { prompt: renderCuratedPrompt(ctx), allowedTypes: CURATED_ALLOWED_TYPES, span: ctx.span };
  }

  reset(): void {
    this.asked.clear();
  }

  /** Lifetime counts, for /brain. */
  status(): { quiet: number; repeated: number; planned: number } {
    return { ...this.counts };
  }

  describe(): string {
    return "curated planner (curator triggers, lens only)";
  }
}
