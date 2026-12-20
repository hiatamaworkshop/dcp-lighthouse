/**
 * Dashboard SSE bridge (Phase 1 Step 7).
 *
 * Exposes the observation layer output as Server-Sent Events so a browser UI
 * can display live shapes. Three channels:
 *
 *   GET /events/snapshot    — SnapshotPackage (Brain-facing curated tiles) + $Q history
 *   GET /events/decisions   — Brain decisions and replay snapshots
 *   GET /demo/start?scenario=AR|CG|RC  — trigger a scenario
 *   GET /demo/stop          — stop the generator
 *   GET /control/baseline-delta?value=N — write $Q[schema].baseline_delta
 *   GET /control/coarse-downsample?factor=N — write $Q[observe:...#coarse].downsample_factor
 *   GET /control/compare?null_model=&history_ms=&history_clean=median|none — write $Q[compare:test_result:v1]
 *   GET /control/forecast?view=&horizons=&recent_windows=&history_ms=&level=&method= — write $Q[forecast:test_result:v1#view]
 *   GET /control/replay?fromTs=&toTs=&window_ms=&align=&origin= — manual replay + reference score
 *   GET /forecast?view=coarse|fine[&at=ms] — the view's `$F` rows (virtual, from window summaries)
 *                                            and `scores`: rows already realized, judged against it
 *   GET /status             — current load
 *   GET /brain              — Brain diagnostics (shadow tally, LLM counters)
 *   GET /persistence        — per-test persistence announcements (domain layer, ROADMAP C22)
 *
 * SSE payload is always newline-delimited JSON ("data: {...}\n\n").
 * Mirrors the Minecraft dashboard SSE pattern.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { MockStreamGenerator } from "./mock-stream-generator.js";
import type { TestorAdapter, STSnapshot } from "./testor-adapter.js";
import type { ResettableBrain } from "./brain-adapter.js";
import type { QRegistry, QObserveParams, QCompareParams, QForecastParams } from "./q-registry.js";
import type { Comparator } from "./comparison.js";
import type { Forecaster } from "./forecast.js";
import type { ForecastMonitor } from "./forecast-monitor.js";
import type { ObservationOverlay } from "./lens-view.js";
import { floorToWindow, resolveAlign, type LensResult } from "./lens.js";
import type { BrainDecision } from "./brain-adapter.js";
import type { SnapshotPackage } from "./snapshot-curator.js";
import type { ProwLiveStatus } from "./prow-live.js";
import type { Announcement, FlakyHistoryDescription } from "./prow-persist.js";
import type { AllPassNullDescription, RelativeBurstDescription } from "./coarse-replay-trigger.js";

/** The grouped replays scored on the all-pass null so far (ROADMAP C41), as GET /status names them. */
export interface AllPassNullLive {
  /** Replay packages that carried `allPassNull` (the `#regroup` replays since boot). */
  replays: number;
  /** Groups those replays scored only because their reference was all-pass (summed over replays). */
  scoredGroups: number;
  /** Windows whose dip was held back for having fewer than `minFailures` failures (summed over replays). */
  suppressedWindows: number;
  /** The newest such replay: its span and the groups the all-pass null read. Null until one has run. */
  last: {
    spanMs: { start: number; end: number } | undefined;
    units: Array<{ group?: string; referenceEvents: number; scoredWindows: number; suppressed: Array<{ windowStart: number; failed: number; gateZ: number }> }>;
  } | null;
}

/** The live coarse package's relative failure-burst channel (ROADMAP C39), as SSE and GET /status name it. */
export interface RelativeBurstLive {
  /** The tick (virtual time under a recorded stream) the package was asked at. */
  at: number;
  /** Fewer than `minRefWindows` judged reference windows: no burst can be named, and that is not quiet. */
  blind: boolean;
  refWindows: number;
  refMean: number;
  threshold: number;
  bursts: Array<{ windowStart: number; windowEnd: number; failed: number }>;
}
import { DuplicateBuildError, MAX_INGEST_BODY_BYTES, type IngestBuildResult, type IngestJunitMeta, type IngestStatus } from "./ingest-build.js";

/** Surface DashboardServer needs for POST /ingest/build (ROADMAP C30). */
export interface IngestHandler {
  ingestJson(body: unknown): IngestBuildResult;
  ingestJunit(xml: string, meta: IngestJunitMeta): IngestBuildResult;
  status(): IngestStatus;
}

export interface DashboardOptions {
  port?: number;
}

/**
 * How many coarse windows the live snapshot's observation (and, doubled, its
 * reference) span. Bounds the periodic broadcast to a fixed recent window
 * instead of the coarse LensView's ever-growing accumulated history — see
 * broadcast() for why unbounded growth broke the reference lens.
 *
 * Kept small deliberately: observation + reference together must fit inside
 * RetentionBuffer's retention_window_ms ($Q[pipeline], 120s at bootstrap) or
 * the reference request falls outside what's retained and referenceUsable goes
 * false. At the default coarse window_ms=10_000, count=3 spans observation=30s
 * + reference=30s = 60s, half the shipped budget — margin for the process not
 * having run that long yet. checkRetentionBudget() below says so out loud when
 * a $Q write breaks the relation.
 */
export const LIVE_REFERENCE_WINDOW_COUNT = 3;

/** A half-open [fromTs, toTs] request against the retention buffer. */
export interface SpanRequest {
  fromTs: number;
  toTs: number;
}

/**
 * The span the live snapshot observes, plus the equal-length span immediately
 * before it that serves as its reference — both snapped to a fixed window grid.
 *
 * Grid quantization is the whole point, not a rounding nicety. applyLens
 * anchors its windows to the FIRST EVENT of whatever segment it is handed
 * (lens.ts, `origin = sorted[0].ts`), so asking for [now-span, now] on every
 * tick re-anchors the grid one tick further along each time. A fixed past
 * burst then slides across the window boundaries: sometimes it lands inside a
 * single window (full magnitude), sometimes it straddles two (half magnitude
 * each). Measured on the 2026-07-29 shape (50 evt/s, 2s burst, one agent of
 * four): a completely unchanging burst produced a dip tile that toggled
 * on/off/on/off across ticks and whose magnitude swung 2.6σ–5.3σ. That is the
 * same "明滅・遅延発火" the reference lens was meant to remove, re-entering
 * through the anchor instead of through a shrinking sigma.
 *
 * Snapping to the lens's window grid pins the boundaries to absolute time, so
 * they move in whole-window steps and a past burst keeps the same windowStart
 * for as long as it stays in range.
 *
 * The grid is now declared once, in $Q — `align:"epoch"` on the coarse view
 * (index.ts) — and both readers of it go through lens.ts's floorToWindow: this
 * function, choosing what to request, and applyLens, placing events into
 * windows. Until L4 those were two independent `floor` expressions that agreed
 * by inspection; a lens whose alignment said otherwise would have silently
 * desynchronized them. `origin` is the grid's phase (0 = the plain
 * `floor(ts/window)*window` grid).
 *
 * `toTs` is inclusive-exclusive-corrected: RetentionBuffer.segment() filters
 * `ts <= toTs` while lens windows are half-open, so passing the raw boundary
 * admits one event from the next window and yields a degenerate count=1
 * trailing window. That extra window is unscorable but still counts toward
 * the Šidák family size, making the effective threshold jitter with clock
 * luck (2.42σ at n=3 vs 2.52σ at n=4).
 */
export function liveSpans(
  nowTs: number,
  windowMs: number,
  windowCount: number = LIVE_REFERENCE_WINDOW_COUNT,
  origin = 0,
): { observation: SpanRequest; reference: SpanRequest } {
  const spanMs = windowMs * windowCount;
  const gridNow = floorToWindow(nowTs, windowMs, origin);
  return {
    observation: { fromTs: gridNow - spanMs, toTs: gridNow - 1 },
    reference: { fromTs: gridNow - 2 * spanMs, toTs: gridNow - spanMs - 1 },
  };
}

/**
 * Total history the live snapshot reaches back for: observation + reference.
 * The buffer must still be holding all of it, or the reference request lands
 * outside the freshness zone and the view goes blind.
 */
export function liveLookbackMs(
  windowMs: number,
  windowCount: number = LIVE_REFERENCE_WINDOW_COUNT,
  referenceWindows: number = windowCount,
): number {
  return windowMs * (windowCount + referenceWindows);
}

/** Largest coarse window_ms whose lookback still fits in a given retention. */
export function maxCoarseWindowMs(
  retentionMs: number,
  windowCount: number = LIVE_REFERENCE_WINDOW_COUNT,
  referenceWindows: number = windowCount,
): number {
  return Math.floor(retentionMs / (windowCount + referenceWindows));
}

/**
 * The window size a $Q[observe] lens actually produces, for span-sizing
 * purposes (liveSpans / checkRetentionBudget). Folds in `downsample_factor`
 * (ROADMAP L4 residual, wired 2026-08-17): lens.ts scales its returned
 * `window_ms` by exactly this factor (`outputWindowMs = window_ms * factor`),
 * so a caller sizing spans off the raw `lens.window_ms` alone would ask
 * liveSpans for LIVE_REFERENCE_WINDOW_COUNT slots of the *pre-downsample*
 * width while applyLens merges every `factor` of those slots into one —
 * fewer, wider windows than the span was sized for. That shrinks the
 * comparator's family size silently, the same class of grid mismatch the
 * `origin`/`align` work exists to prevent, just on the downsample stage
 * instead of the window stage.
 *
 * The two inputs are scaled DIFFERENTLY and that asymmetry is the whole
 * subtlety: `lens.window_ms` is the raw declared width and must be
 * multiplied, while `fallbackWindowMs` is a `LensResult.window_ms` that
 * applyLens has ALREADY multiplied. Multiplying the fallback too would apply
 * the stage twice — a lens of `{downsample_factor: 3}` with no declared
 * window_ms produces 3000ms windows but would be sized as 9000ms. Not
 * reachable from index.ts's bootstrap (which always declares window_ms), but
 * squarely reachable by the $Q writer L3 exists to enable: a Brain writing
 * `{downsample_factor: N}` alone is a legal row, and the registry's
 * `observe:*` fallback can supply one too.
 */
export function effectiveWindowMs(lens: QObserveParams, fallbackWindowMs: number): number {
  if (lens.window_ms === undefined) return fallbackWindowMs;
  return lens.window_ms * (lens.downsample_factor ?? 1);
}

/**
 * The RetentionBuffer surface the dashboard needs. Narrower than the class
 * itself so the constructor doesn't have to fight RetentionBuffer<T>'s
 * generic variance (neither method depends on T; observe() does, and the
 * dashboard never calls it).
 *
 * getRetentionWindowMs is here so the live view can check its own lookback
 * against the budget it actually has, rather than against the 120s that used
 * to be assumed in a comment. Retention is now $Q-writable
 * (q-retention-binding.ts), so the assumption could be false at any tick.
 */
export interface ReplaySource {
  replay(lens: QObserveParams, fromTs?: number, toTs?: number): LensResult;
  getRetentionWindowMs(): number;
}

// ── SSE helpers ──────────────────────────────────────────────────────────────

function sseHeaders(res: ServerResponse): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "Access-Control-Allow-Origin": "*",
  });
  res.flushHeaders();
}

function jsonHeaders(res: ServerResponse, status = 200): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  });
}

function sseWrite(res: ServerResponse, data: unknown): void {
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function parseQuery(url: string): URLSearchParams {
  return new URL(url, "http://x").searchParams;
}

/**
 * Does the curator's own judgment back a claim that `agentId` is anomalous
 * around `atTs`? (ROADMAP_BRIEF.md 2026-08-18 (5) §A — the division-of-labor
 * gate for the assertive channel.)
 *
 * Scoped to rerouteSchema/quarantine only: those are the decision types that
 * name one agentId, and the curator already judges per-agent pass-rate shape
 * (dip/spike/step) once grouped by agentId. schemaUpdate names a domain and
 * asks about area-bit coverage, a different signal the curator does not
 * compute at all (2026-08-23 finding) — gating it would need new judgment
 * logic, not just a new caller of this one, so it stays out of scope here.
 *
 * Deliberately does NOT reuse the always-on, ungrouped live coarse view
 * (DashboardServer.broadcast()'s `snapshotPkg`): a 2026-08-23 multi-trial
 * RC run showed that ungrouped view's own detection is inconsistent (fired
 * in 1 of 3 trials at the injected agent, absent in another) precisely
 * because mixing four agents together dilutes one agent's dip — the same
 * reason RuleBrain's replayRequest asks for group_by:["agentId"] at all.
 * Grouping on demand here, at gate-check time, is the same fix applied to
 * the same problem in the same place it already works.
 *
 * `atTs` is `meta.snapshotTs` — the tick whose data the decision is actually
 * about, not the (later) tick decide() drained it on (ROADMAP L3). Building
 * a fresh grouped replay/curate at that ts, on demand, needs no new held
 * state — RetentionBuffer already answers arbitrary [fromTs, toTs] within
 * its retained span, the same pattern liveSpans()/Comparator.compare
 * above already use.
 *
 * `comparator` must not cap tiles (`maxTiles: Infinity`): the answer is read
 * off the package's tiles, and a capped curator drops the smallest-magnitude
 * ones first — a named agent's real flag can be among them when several
 * agents alarm at once (2026-10-14 (9) review).
 */
export function isReroutedAgentBacked(
  buffer: ReplaySource,
  comparator: Comparator,
  coarseLens: QObserveParams,
  coarseCompare: QCompareParams,
  agentId: string,
  atTs: number,
): boolean {
  const windowMs = effectiveWindowMs(coarseLens, 10_000);
  const { observation } = liveSpans(atTs, windowMs, LIVE_REFERENCE_WINDOW_COUNT, coarseLens.origin ?? 0);
  const groupedLens: QObserveParams = { ...coarseLens, group_by: ["agentId"] };
  // The coarse view's own declared comparison: grouping is the only change.
  const pkg = comparator.compare(buffer, groupedLens, coarseCompare, observation);
  // Blind (no comparison possible) must not read as "backed" — that would
  // let a claim through on the strength of a yardstick that was never there,
  // the same silence-vs-blindness confusion SnapshotPackage exists to avoid.
  //
  // An unscorable package (aggFuncUnscored — the coarse lens declares a
  // statistic this curator has no model for) is a third state and lands the
  // same way, for a different reason: not "the data says no" but "no judgment
  // was available at all". Both deny the claim, because this gate only ever
  // grants one on positive curator evidence — but a caller counting
  // gateRejected should know the difference exists, since a run configured
  // this way would score every assertion as unbacked no matter what the
  // model said. Checked FIRST: referenceUsable is left false on such a
  // package without the reference ever having been consulted.
  if (pkg.aggFuncUnscored === true) return false;
  if (!pkg.referenceUsable) return false;
  return pkg.tiles.some((t) => t.group === agentId && t.shapeTag !== "baseline");
}

// ── DashboardServer ──────────────────────────────────────────────────────────

export class DashboardServer {
  private readonly snapshotSubs = new Set<ServerResponse>();
  private readonly decisionSubs = new Set<ServerResponse>();
  private readonly dashboardDir = resolve(import.meta.dirname, "../../dashboard");
  /** Edge-trigger state for reportReferenceBlindness(). */
  private referenceBlind = false;
  /** Edge-trigger state for reportReferenceBlindness()'s aggFuncUnscored branch. */
  private aggFuncUnscored = false;
  /** Edge-trigger state for checkRetentionBudget(): "<window_ms>/<retention_ms>". */
  private budgetCheckedFor = "";
  /** Edge-trigger state for checkGridAlignment(); starts true so only a lapse speaks. */
  private gridAligned = true;
  /** Only with `relativeBurst` (ROADMAP C39): the relative channel of the last live package, for GET /status. */
  private lastRelativeLive: RelativeBurstLive | null = null;
  /** Edge-trigger state for the relative channel's blindness; starts false so only a lapse speaks. */
  private relativeBlind = false;
  /** Only with `allPassNull` (ROADMAP C41): what the grouped replays' all-pass null has read, for GET /status. */
  private allPassLive: AllPassNullLive = { replays: 0, scoredGroups: 0, suppressedWindows: 0, last: null };
  /**
   * The last replay message, sent again to each decisions subscriber when it connects. Without it a
   * page opened after the replay (the usual case on a sparse ingest stream) said "No replay yet."
   * while one had been made — absence of delivery read as absence of a replay.
   */
  private lastReplayMessage: Record<string, unknown> | null = null;

  constructor(
    private readonly generator: MockStreamGenerator,
    private readonly adapter: TestorAdapter,
    // Widened from RuleBrain for ROADMAP L3: under BRAIN_MODE=claude this is a
    // ShadowBrain wrapping RuleBrain. reset() is all the dashboard ever used.
    private readonly brain: ResettableBrain,
    private readonly registry: QRegistry,
    private readonly comparator: Comparator,
    private readonly overlay: ObservationOverlay,
    private readonly buffer: ReplaySource,
    /**
     * Serialisable Brain diagnostics for GET /brain (ROADMAP L3).
     *
     * A callback rather than the Brain itself, so this module keeps knowing
     * nothing about ClaudeBrain or ShadowBrain — `reset()` stays the whole of
     * the Brain surface the dashboard depends on. index.ts owns the shape
     * because index.ts is what decided which Brains exist.
     *
     * It exists at all because the shadow's evidence had no reader: index.ts
     * says promotion is "a later call made on evidence from these logs", but
     * getSummary() and getStats() had no caller outside the tests, so the only
     * observable output was console lines — and a counter nobody can read is
     * how a refusal spent a whole run being reported as unparseable.
     */
    private readonly brainDiagnostics?: () => unknown,
    /** Makes the `$F` rows GET /forecast serves (ROADMAP_BRIEF.md 2026-10-22 (8)); absent = the route says so. */
    private readonly forecaster?: Forecaster,
    /** Reads whether the `$F` intervals keep their promise (ROADMAP C5); GET /forecast carries its report as `calibration`. */
    private readonly forecastMonitor?: ForecastMonitor,
    /**
     * Only when a recorded stream is played instead of the mock generator (ROADMAP C23): where the playback is.
     * Its presence says the generator is not the source — scenarios are refused, `streamRunning` follows the
     * playback and the payload carries `replay`. Absent: nothing here changes.
     */
    private readonly replayStatus?: () => ProwLiveStatus | undefined,
    /**
     * Per-test persistence announcements from the test-stream domain layer (ROADMAP C22).
     * Separate from SnapshotPackage (which is domain-independent); absent under mock mode,
     * so mock SSE payloads remain unchanged and GET /persistence reports `active: false`.
     */
    private readonly persistence?: () => readonly Announcement[] | undefined,
    /**
     * Only with LIGHTHOUSE_PERSIST_HISTORY (ROADMAP C36): how the announcements' `history` is to be read,
     * and that its values were not measured on this stream. Absent: /persistence and SSE are unchanged.
     */
    private readonly persistenceHistory?: FlakyHistoryDescription,
    /**
     * Only with LIGHTHOUSE_SOURCE=ingest (ROADMAP C30): real-time build ingestion handler for
     * POST /ingest/build. Absent under mock and prow, leaving their routes and payloads unchanged.
     */
    private readonly ingest?: IngestHandler,
    /**
     * Only with LIGHTHOUSE_RELATIVE_BURST (ROADMAP C39): the comparator counts C34's relative bursts, and
     * this says how to read them and that the values were not measured on this stream. SSE and /status
     * then carry `relativeBurst` (with whether the live channel is blind). Absent: both are unchanged.
     */
    private readonly relativeBurst?: RelativeBurstDescription,
    /**
     * Only with LIGHTHOUSE_ALL_PASS_NULL (ROADMAP C41): the `#regroup` replays are scored with C18's
     * all-pass null, and this says how to read it and that the line was not measured on this stream.
     * Replay messages that carry `allPassNull` and /status then name it. Absent: both are unchanged.
     */
    private readonly allPassNull?: AllPassNullDescription,
  ) {}

  /** The relative channel's state in one live package, as SSE and /status name it (ROADMAP C39). */
  private relativeLiveOf(pkg: SnapshotPackage | null, ts: number): RelativeBurstLive | null {
    const r = pkg?.relativeFailures;
    if (r === undefined) return null;
    return {
      at: ts,
      blind: r.blind,
      refWindows: r.refWindows,
      refMean: r.refMean,
      threshold: r.threshold,
      bursts: r.bursts.map((b) => ({ windowStart: b.windowStart, windowEnd: b.windowEnd, failed: b.failed })),
    };
  }

  /**
   * Start HTTP server and wire up SSE broadcast on each adapter tick.
   *
   * Returns the server so a caller can close it and — the reason it stopped
   * returning void — so a test can listen on port 0 and read back the port the
   * OS assigned. Without that, verifying the request path means binding a
   * fixed port, which collides with a dev server or with a parallel test file.
   */
  start(opts: DashboardOptions = {}): Server {
    const port = opts.port ?? 3001;
    const server = createServer((req, res) => this.handle(req, res));
    server.listen(port, () => {
      const bound = server.address();
      const actual = typeof bound === "object" && bound !== null ? bound.port : port;
      console.log(`[dashboard] listening on http://localhost:${actual}`);
    });
    return server;
  }

  /**
   * Called when Brain triggers a replayRequest and the buffer has been re-observed.
   * Pushes the fine-window SnapshotPackage to all decision subscribers so the
   * dashboard can render the "coarse hid this, fine reveals it" contrast.
   */
  broadcastReplay(pkg: SnapshotPackage): void {
    // C41: counted before the subscriber check, so /status says what was read even with no browser open.
    const ap = this.allPassNull !== undefined ? pkg.allPassNull : undefined;
    if (ap !== undefined) {
      this.allPassLive = {
        replays: this.allPassLive.replays + 1,
        scoredGroups: this.allPassLive.scoredGroups + ap.units.length,
        suppressedWindows: this.allPassLive.suppressedWindows + ap.units.reduce((s, u) => s + u.suppressed.length, 0),
        last: {
          spanMs: pkg.spanMs,
          units: ap.units.map((u) => ({
            ...(u.group !== undefined ? { group: u.group } : {}),
            referenceEvents: u.referenceEvents,
            scoredWindows: u.scoredWindows,
            suppressed: u.suppressed.map((s) => ({ ...s })),
          })),
        },
      };
    }
    this.lastReplayMessage = {
      type: "replay_snapshot", ts: pkg.generatedAt, replayPackage: pkg,
      // How to read the package's `allPassNull` (ROADMAP C41). Only on replays scored with it.
      ...(ap !== undefined ? { allPassNull: this.allPassNull } : {}),
    };
    for (const res of this.decisionSubs) sseWrite(res, this.lastReplayMessage);
  }

  /**
   * The live coarse view's package at `ts`: the last windows before the grid boundary at or before `ts`,
   * against the declared reference — what broadcast() puts in the payload's `snapshot`. Null without a
   * coarse view. Public so a test (and a recorded-stream check, ROADMAP C23) can ask the question the live
   * view asks at a chosen instant without a client attached.
   */
  livePackage(ts: number): SnapshotPackage | null {
    const coarseView = this.overlay.get("coarse");
    if (!coarseView) return null;
    const lens = this.registry.getObserve(coarseView.schemaId, coarseView.view) ?? {};
    const compare = this.registry.getCompare(coarseView.schemaId, coarseView.view) ?? {};
    const windowMs = effectiveWindowMs(lens, coarseView.current().window_ms);
    this.checkRetentionBudget(windowMs, compare.reference_windows ?? LIVE_REFERENCE_WINDOW_COUNT);
    this.checkGridAlignment(lens);
    const { observation } = liveSpans(ts, windowMs, LIVE_REFERENCE_WINDOW_COUNT, lens.origin ?? 0);
    const pkg = this.comparator.compare(this.buffer, lens, compare, observation);
    this.reportReferenceBlindness(pkg, windowMs, pkg.comparison!.reference);
    if (this.relativeBurst !== undefined) {
      this.lastRelativeLive = this.relativeLiveOf(pkg, ts);
      // Blind is not quiet (ROADMAP C39): say it once when the relative channel loses its reference.
      const blind = this.lastRelativeLive?.blind ?? false;
      if (blind && !this.relativeBlind) {
        console.warn(
          `[dashboard] relative failure-burst channel BLIND — ${this.lastRelativeLive!.refWindows} judged reference window(s), ` +
            `fewer than ${this.relativeBurst.minRefWindows}: no relative burst can be named, which is not quiet`,
        );
      } else if (!blind && this.relativeBlind) {
        console.log(`[dashboard] relative failure-burst channel has its reference again (${this.lastRelativeLive?.refWindows ?? 0} windows)`);
      }
      this.relativeBlind = blind;
    }
    return pkg;
  }

  /** Called by the tick loop — broadcasts snapshot + any decisions. */
  broadcast(snapshot: STSnapshot, decisions: BrainDecision[]): void {
    if (this.snapshotSubs.size === 0 && this.decisionSubs.size === 0) return;

    // Build SnapshotPackage for the live coarse angle, freshly replayed from
    // the retention buffer over a bounded recent span rather than read off
    // the coarse LensView's own accumulated window array (if available).
    //
    // Two compounding problems with the old `curator.curate(coarseView.current())`
    // (ROADMAP_BRIEF.md 2026-07-25 "参照レンズ設計" / 2026-07-29 residual):
    //  1. Self-reference — the observation was scored against itself, so a
    //     genuine dip's own data diluted the population stdDev it was judged
    //     against, delaying/flickering its own tile as more quiet history
    //     piled in behind it (the 07-25 "粗窓dip遅延発火" finding). Already
    //     fixed for the Brain-triggered replay path below (index.ts) via an
    //     explicit reference lens; this was the periodic live broadcast's turn.
    //  2. Unbounded growth — LensView.current() re-derives over every event
    //     held since the view was created, so window count N (and thus the
    //     Šidák-corrected family size, 対策A 2026-07-28) grew for as long as
    //     the process ran. An "equal-length interval immediately before" the
    //     observed span (the RC/AR fixture idiom) doesn't fix this: as the
    //     observed span itself grows without bound, its start marches back
    //     toward — and eventually past — the start of retention, making the
    //     reference request fall outside the buffer entirely.
    //
    // Bounding both observation and reference to a fixed recent span (the
    // buffer.replay pattern index.ts already uses for interval-specified
    // replay) fixes both: N stays capped, and the reference is always the
    // span immediately preceding a span retention can actually still hold.
    // liveSpans() carries the third requirement — a fixed grid, so the two
    // spans do not re-anchor under the data every tick. See its doc comment.
    //
    // The overlay answers "is a coarse angle attached?"; $Q answers "what is
    // that angle?". Reading window_ms back off the LensResult would flatten
    // the lens to its one implemented stage and silently drop the rest of the
    // chain (group_by, decay, agg) the moment those land — lens.ts states the
    // contract: callers hand the observeParams object over unchanged.
    // downsample_factor is the one stage that already changes the effective
    // window size, so it is folded in explicitly via effectiveWindowMs()
    // rather than read back off the LensResult.
    const snapshotPkg = this.livePackage(snapshot.ts);

    // A recorded stream (ROADMAP C23) or live ingest (ROADMAP C30) has no generator to ask.
    const replay = this.replayStatus?.();
    const ingest = this.ingest?.status();
    const persistence = this.persistence?.();
    const payload = {
      ts: snapshot.ts,
      agents: snapshot.agents,
      domains: snapshot.domains,
      snapshot: snapshotPkg,
      qHistory: this.registry.rows().slice(-20),
      activeScenario: replay !== undefined || ingest !== undefined ? null : this.generator.getCurrentLoad().activeScenario,
      // Whether events are flowing at all. /demo/stop halts the baseline too,
      // and the dashboard has no other way to tell a stopped stream from a
      // quiet one (2026-09-27 review, finding 3).
      streamRunning: replay !== undefined ? !replay.finished : ingest !== undefined ? true : this.generator.getCurrentLoad().running,
      // Only when a recorded stream is played: where the playback is. Absent otherwise, so the payload of
      // a process that does not select one is unchanged.
      ...(replay !== undefined ? { replay } : {}),
      // Only when live build ingestion is active (ROADMAP C30). Absent otherwise.
      ...(ingest !== undefined ? { ingest } : {}),
      // Domain-layer per-test persistence announcements (ROADMAP C22). Absent when not active, so
      // mock payloads are byte-for-byte unchanged.
      ...(persistence !== undefined ? { persistence } : {}),
      // How to read the announcements' `history` (ROADMAP C36). Absent unless LIGHTHOUSE_PERSIST_HISTORY is set.
      ...(persistence !== undefined && this.persistenceHistory !== undefined ? { persistenceHistory: this.persistenceHistory } : {}),
      // How to read the relative bursts, and whether the live channel is blind (ROADMAP C39). Absent unless
      // LIGHTHOUSE_RELATIVE_BURST is set.
      ...(this.relativeBurst !== undefined ? { relativeBurst: { ...this.relativeBurst, live: this.relativeLiveOf(snapshotPkg, snapshot.ts) } } : {}),
    };

    for (const res of this.snapshotSubs) sseWrite(res, payload);

    if (decisions.length > 0) {
      for (const res of this.decisionSubs) sseWrite(res, { ts: snapshot.ts, decisions });
    }
  }

  /**
   * Say it out loud when the live view loses its yardstick.
   *
   * An empty tile list means "quiet" only when a comparison was possible; with
   * referenceUsable=false it means "blind", and the two must never read the
   * same (the silence-vs-blindness field finding, and why SnapshotPackage
   * carries the flag at all). The Brain-triggered replay path in index.ts
   * already warns; the periodic broadcast used to fail silently.
   *
   * The realistic trigger is $Q tuning, not a bug: observation + reference
   * need (windowCount + reference windows) × window_ms of retained history, so
   * raising the coarse window_ms past retention_window_ms / (3 + 3) — 20s at
   * the shipped 120s with the default $Q[compare] — puts the reference outside what the buffer still
   * holds. Edge-triggered so a sustained blind period is one line, not one
   * line per tick.
   *
   * `aggFuncUnscored` is a THIRD reading of an empty tile list and gets its
   * own branch, read before `referenceUsable` (2026-08-25 review). The curator
   * leaves referenceUsable false on a median package because it returns before
   * ever looking at the reference — so without this branch, a coarse lens
   * carrying agg_func:"median" reports a missing yardstick when the yardstick
   * is fine and the STATISTIC is the thing that cannot be scored. Same
   * silence-vs-blindness discipline, one more state to keep apart.
   */
  private reportReferenceBlindness(
    pkg: SnapshotPackage,
    windowMs: number,
    reference: SpanRequest,
  ): void {
    if (pkg.aggFuncUnscored === true) {
      // Not blindness: hold referenceBlind where it is rather than clearing it
      // (this package never asked the reference question) so the latch still
      // reflects the last package that actually did.
      if (this.aggFuncUnscored) return;
      this.aggFuncUnscored = true;
      console.warn(
        `[dashboard] live coarse view is UNSCORABLE — its lens declares an agg_func ` +
          `the curator has no statistical model for (window_ms=${windowMs}). Empty tiles ` +
          `now mean "not judged", not quiet and not blind; the raw per-window values are ` +
          `still in the snapshot.`,
      );
      return;
    }
    this.aggFuncUnscored = false;

    if (pkg.referenceUsable) {
      this.referenceBlind = false;
      return;
    }
    if (this.referenceBlind) return;
    this.referenceBlind = true;
    console.warn(
      `[dashboard] live coarse reference UNUSABLE (no comparison possible) — ` +
        `window_ms=${windowMs}, reference [${reference.fromTs}, ${reference.toTs}], ` +
        `retention_window_ms=${this.buffer.getRetentionWindowMs()}. ` +
        `Empty tiles now mean blindness, not quiet.`,
    );
  }

  /**
   * Warn when the live view's lookback no longer fits in retention.
   *
   * The budget relation ((count + reference windows) × window_ms ≤ retention_window_ms) used to
   * live only in a comment, and both of its terms are now $Q-writable — a Brain
   * widening the coarse window or narrowing retention breaks it. Breaking it
   * does not fail loudly on its own: the reference request simply returns an
   * empty segment and the view goes blind, which without this reads as "the
   * coarse angle has nothing to report".
   *
   * Checked ahead of the replay rather than inferred from blindness afterwards,
   * because the two have different causes and want different fixes: an
   * overrunning budget is a misconfiguration (fix window_ms or retention),
   * while blindness at startup is just history not having accumulated yet and
   * resolves itself. Edge-triggered per (window_ms, retention) pair so a
   * sustained overrun is one line, and a later $Q write that changes either
   * term is reported again.
   */
  private checkRetentionBudget(windowMs: number, referenceWindows: number): void {
    const retentionMs = this.buffer.getRetentionWindowMs();
    const key = `${windowMs}/${referenceWindows}/${retentionMs}`;
    if (key === this.budgetCheckedFor) return;
    this.budgetCheckedFor = key;
    const lookback = liveLookbackMs(windowMs, LIVE_REFERENCE_WINDOW_COUNT, referenceWindows);
    if (lookback <= retentionMs) return;
    console.warn(
      `[dashboard] live coarse lookback ${lookback}ms exceeds retention ` +
        `${retentionMs}ms — the reference span is older than anything retained, ` +
        `so the live view will report no comparison. Lower coarse window_ms to ` +
        `${maxCoarseWindowMs(retentionMs, LIVE_REFERENCE_WINDOW_COUNT, referenceWindows)}ms or raise $Q[pipeline].retention_window_ms ` +
        `to ${lookback}ms.`,
    );
  }

  /**
   * Note when the live coarse lens leaves its grid undeclared.
   *
   * liveSpans always quantizes its requests, so a first_event-aligned lens
   * still lands close to the grid — applyLens anchors to the first event
   * inside the requested span, which on a 50 evt/s stream is within ~20ms of
   * the line. It is the *guarantee* that weakens, not (usually) the numbers:
   * on a sparse or bursty stream the first event can sit well inside the
   * window, and the two spans then sit on grids that differ by that offset —
   * the anchor-slide failure, re-entering through the lens instead of through
   * the request. Advisory rather than a fix, because a caller replaying one
   * specific segment legitimately wants first-event anchoring.
   */
  private checkGridAlignment(lens: QObserveParams): void {
    const declared = resolveAlign(lens) === "epoch";
    if (declared === this.gridAligned) return;
    this.gridAligned = declared;
    if (declared) return;
    console.warn(
      `[dashboard] live coarse lens does not declare a window grid ` +
        `(align:"first_event"). Spans are still request-quantized, but the lens ` +
        `re-anchors to the first event of each span, so window boundaries can ` +
        `drift by up to one inter-event gap. Set align:"epoch" on ` +
        `$Q[observe:...#coarse] to pin them.`,
    );
  }

  /**
   * Turn a throwing handler into a response instead of a dead process.
   *
   * Node routes an exception thrown synchronously inside a request handler to
   * `uncaughtException`, which with no listener terminates the process — so
   * before this, a single bad `/control/...` request could take the whole
   * observation layer down. A RangeError here is the lens rulebook rejecting
   * the caller's input (see validateObserveParams), which is a 400; anything
   * else is a defect on our side, which is a 500 and stays on the console.
   *
   * `headersSent` is checked because the SSE routes write their headers and
   * then keep the socket open: once the stream has begun there is no status
   * left to send, and calling writeHead again would throw from inside the
   * catch. Destroying the socket is the only honest signal left there.
   */
  private handle(req: IncomingMessage, res: ServerResponse): void {
    try {
      this.route(req, res);
    } catch (err) {
      const validation = err instanceof RangeError;
      console[validation ? "warn" : "error"](
        `[dashboard] ${req.method ?? "GET"} ${req.url ?? "/"} failed:`,
        err,
      );
      if (res.headersSent) {
        res.destroy();
        return;
      }
      jsonHeaders(res, validation ? 400 : 500);
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  }

  private route(req: IncomingMessage, res: ServerResponse): void {
    const url = req.url ?? "/";

    if (url.startsWith("/events/snapshot")) {
      sseHeaders(res);
      this.snapshotSubs.add(res);
      req.on("close", () => this.snapshotSubs.delete(res));
      return;
    }

    if (url.startsWith("/events/decisions")) {
      sseHeaders(res);
      this.decisionSubs.add(res);
      req.on("close", () => this.decisionSubs.delete(res));
      if (this.lastReplayMessage !== null) sseWrite(res, this.lastReplayMessage);
      return;
    }

    if (url === "/ingest/build" || url.startsWith("/ingest/build?")) {
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        });
        res.end();
        return;
      }
      if (req.method !== "POST") {
        jsonHeaders(res, 405);
        res.end(JSON.stringify({ error: "POST /ingest/build requires HTTP POST" }));
        return;
      }
      if (this.ingest === undefined) {
        jsonHeaders(res, 409);
        res.end(JSON.stringify({ error: "build ingestion is not active (start with LIGHTHOUSE_SOURCE=ingest)" }));
        return;
      }
      const handler = this.ingest;
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let tooLarge = false;
      req.on("data", (chunk: Buffer | string) => {
        if (tooLarge) return;
        const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        totalBytes += buf.length;
        if (totalBytes > MAX_INGEST_BODY_BYTES) {
          tooLarge = true;
          jsonHeaders(res, 413);
          res.end(JSON.stringify({ error: `request body exceeds ${MAX_INGEST_BODY_BYTES} bytes` }));
          req.resume();
          return;
        }
        chunks.push(buf);
      });
      req.on("error", (err) => {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        jsonHeaders(res, 400);
        res.end(JSON.stringify({ error: err.message }));
      });
      req.on("end", () => {
        if (tooLarge || res.headersSent) return;
        const text = Buffer.concat(chunks).toString("utf-8");
        const q = parseQuery(url);
        const contentType = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
        const isXml =
          q.get("format") === "junit" ||
          contentType === "application/xml" ||
          contentType === "text/xml" ||
          contentType === "application/junit+xml";
        try {
          let result: IngestBuildResult;
          if (isXml) {
            const numParam = (k: string): number | undefined => {
              const raw = q.get(k);
              return raw === null || raw === "" ? undefined : Number(raw);
            };
            result = handler.ingestJunit(text, {
              job: q.get("job") ?? "",
              ...(q.get("buildId") ? { buildId: q.get("buildId")! } : {}),
              ...(q.get("commit") ? { commit: q.get("commit")! } : {}),
              ...(numParam("scheduledMs") !== undefined ? { scheduledMs: numParam("scheduledMs") } : {}),
              ...(numParam("startedMs") !== undefined ? { startedMs: numParam("startedMs") } : {}),
              ...(numParam("finishedMs") !== undefined ? { finishedMs: numParam("finishedMs") } : {}),
            });
          } else {
            let parsed: unknown;
            try {
              parsed = JSON.parse(text);
            } catch (parseErr) {
              throw new RangeError(`invalid JSON body: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`);
            }
            result = handler.ingestJson(parsed);
          }
          jsonHeaders(res, 200);
          res.end(JSON.stringify(result));
        } catch (err) {
          const validation = err instanceof RangeError;
          const duplicate = err instanceof DuplicateBuildError;
          if (!validation && !duplicate) console.error("[dashboard] POST /ingest/build failed:", err);
          jsonHeaders(res, duplicate ? 409 : validation ? 400 : 500);
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
        }
      });
      return;
    }

    if (url.startsWith("/demo/start")) {
      // A recorded stream or live ingest is the source: scenarios drive the mock generator, which is not running here.
      if (this.replayStatus?.() !== undefined) {
        jsonHeaders(res, 409);
        res.end(JSON.stringify({ error: "a recorded stream is being played (LIGHTHOUSE_SOURCE=prow); scenarios drive the mock generator" }));
        return;
      }
      if (this.ingest !== undefined) {
        jsonHeaders(res, 409);
        res.end(JSON.stringify({ error: "live build ingestion is active (LIGHTHOUSE_SOURCE=ingest); scenarios drive the mock generator" }));
        return;
      }
      const scenario = parseQuery(url).get("scenario") as "AR" | "CG" | "RC" | null;
      if (!scenario || !["AR", "CG", "RC"].includes(scenario)) {
        jsonHeaders(res, 400);
        res.end(JSON.stringify({ error: "scenario must be AR|CG|RC" }));
        return;
      }
      // One scenario at a time. runScenario() already refuses a second one by
      // returning early, but it did so SILENTLY after this handler had reset
      // the Brain mid-scenario and answered {"started": ...} — a 200 for a
      // scenario that never ran (2026-09-27 review, finding 2). Refuse here,
      // before anything is touched. Truthiness, not `!== null`: the field is
      // what the generator reports, and "no scenario" is its only falsy value.
      const running = this.generator.getCurrentLoad().activeScenario;
      if (running) {
        jsonHeaders(res, 409);
        res.end(JSON.stringify({ error: `scenario ${running} is still running`, activeScenario: running }));
        return;
      }
      // Reset brain state so each scenario run starts fresh
      this.brain.reset();
      // /demo/stop clears the generator's tick timer entirely (baseline
      // included) and nothing else restarts it — a prior stop would
      // otherwise leave every downstream collector permanently starved of
      // events. start() is a no-op if the timer is already running.
      // ROADMAP_BRIEF.md 2026-08-22.
      this.generator.start();
      this.generator.runScenario(scenario).catch(console.error);
      jsonHeaders(res);
      res.end(JSON.stringify({ started: scenario }));
      return;
    }

    if (url.startsWith("/demo/stop")) {
      this.generator.stop();
      jsonHeaders(res);
      res.end(JSON.stringify({ stopped: true }));
      return;
    }

    if (url.startsWith("/control/baseline-delta")) {
      // Brain write surface demo (ROADMAP L2-1, PILOT_DATA §11): write
      // $Q[schema:test_result:v1].baseline_delta and RuleBrain's live AR/RC
      // threshold reconfigures on the next tick without a restart.
      const raw = parseQuery(url).get("value");
      const value = raw === null ? NaN : Number(raw);
      if (!Number.isFinite(value) || value < 0) {
        jsonHeaders(res, 400);
        res.end(JSON.stringify({ error: "value must be a non-negative number" }));
        return;
      }
      this.registry.set("schema:test_result:v1", { baseline_delta: value });
      jsonHeaders(res);
      res.end(JSON.stringify({ scope: "schema:test_result:v1", baseline_delta: value }));
      return;
    }

    if (url.startsWith("/control/coarse-downsample")) {
      // Brain/operator write surface for the downsample_factor lens stage
      // (ROADMAP L4 residual: implemented 2026-08-16, wired 2026-08-17). Merges
      // N consecutive coarse grid slots into one output window without
      // touching window_ms itself — the stage had no caller until now. Safe to
      // expose on the live path because broadcast() sizes its spans via
      // effectiveWindowMs(), which folds this factor in; see that function's
      // doc for the mismatch this would otherwise silently introduce.
      // Transport-level check only: was a number supplied at all. Whether that
      // number is an acceptable downsample_factor is the lens rulebook's call
      // (validateObserveParams, enforced by registry.set), and re-stating the
      // positive-integer rule here would put a second copy of it in a place
      // that goes stale the moment the rule moves. handle() turns the
      // resulting RangeError into a 400 carrying the rulebook's own message.
      const raw = parseQuery(url).get("factor");
      const factor = raw === null ? NaN : Number(raw);
      if (!Number.isFinite(factor)) {
        jsonHeaders(res, 400);
        res.end(JSON.stringify({ error: `factor must be a number, got ${JSON.stringify(raw)}` }));
        return;
      }
      const current = this.registry.getObserve("test_result:v1", "coarse") ?? {};
      this.registry.set("observe:test_result:v1#coarse", { ...current, downsample_factor: factor });
      jsonHeaders(res);
      res.end(JSON.stringify({ scope: "observe:test_result:v1#coarse", downsample_factor: factor }));
      return;
    }

    if (url.startsWith("/control/compare")) {
      // Operator write surface for $Q[compare:test_result:v1] (2026-10-14 (10)):
      // the declared null and its history. Same transport-only checking as
      // /control/coarse-downsample — whether the row is acceptable is the
      // rulebook's and index.ts's write gate's call, and their RangeError comes
      // back as a 400 (handle()).
      const q = parseQuery(url);
      const row: QCompareParams = { ...(this.registry.getCompare("test_result:v1") ?? {}) };
      const nullModel = q.get("null_model");
      if (nullModel !== null) row.null_model = nullModel as QCompareParams["null_model"];
      const historyRaw = q.get("history_ms");
      if (historyRaw !== null) {
        const history_ms = Number(historyRaw);
        if (!Number.isFinite(history_ms)) {
          jsonHeaders(res, 400);
          res.end(JSON.stringify({ error: `history_ms must be a number, got ${JSON.stringify(historyRaw)}` }));
          return;
        }
        row.history_ms = history_ms;
      } else if (row.null_model !== "variogram") {
        delete row.history_ms;
      }
      // history_clean=median cleans the history (ROADMAP C4); history_clean=none removes it.
      const clean = q.get("history_clean");
      if (clean === "none") delete row.history_clean;
      else if (clean !== null) row.history_clean = clean as QCompareParams["history_clean"];
      if (row.history_ms === undefined) delete row.history_clean;
      this.registry.set("compare:test_result:v1", row);
      jsonHeaders(res);
      res.end(JSON.stringify({ scope: "compare:test_result:v1", ...row }));
      return;
    }

    if (url.startsWith("/control/forecast")) {
      // Operator write surface for $Q[forecast:test_result:v1#<view>] (2026-10-22 (8)).
      // Transport-only checks; the rulebook (validateForecastParams) and index.ts's
      // write gate judge the row, and their RangeError comes back as a 400 (handle()).
      const q = parseQuery(url);
      const view = q.get("view") ?? "coarse";
      const row = { ...(this.registry.getForecast("test_result:v1", view) ?? {}) } as QForecastParams;
      const num = (name: string): number | undefined => {
        const raw = q.get(name);
        return raw === null ? undefined : Number(raw);
      };
      const horizons = q.get("horizons");
      if (horizons !== null) row.horizons = horizons.split(",").map(Number);
      const recent = num("recent_windows");
      if (recent !== undefined) row.recent_windows = recent;
      const history = num("history_ms");
      if (history !== undefined) row.history_ms = history;
      const level = num("level");
      if (level !== undefined) row.level = level;
      const method = q.get("method");
      if (method !== null) row.method = method as QForecastParams["method"];
      this.registry.set(`forecast:test_result:v1#${view}`, row);
      jsonHeaders(res);
      res.end(JSON.stringify({ scope: `forecast:test_result:v1#${view}`, ...row }));
      return;
    }

    if (url.startsWith("/control/replay")) {
      // Manual replay trigger (ROADMAP L5, 2026-08-22). Everything else that
      // replays a span is Brain-driven and has so far only ever
      // asked for a span inside the freshness zone (RC's replayRequest looks
      // back tens of seconds, not RETENTION_WINDOW_MS=120s+) — the reference
      // zone shipped in index.ts with no caller exercising it. This endpoint
      // lets fromTs/toTs be picked explicitly, including older than the
      // freshness zone, so the thinned reference zone actually gets read.
      const q = parseQuery(url);
      const fromTs = Number(q.get("fromTs"));
      const toTs = Number(q.get("toTs"));
      const windowRaw = q.get("window_ms");
      const window_ms = windowRaw === null ? 1_000 : Number(windowRaw);
      // Optional grid (ROADMAP C52): the variogram null refuses a lens off the epoch grid.
      // Unnamed, they stay off the lens; a bad value is the lens rulebook's to refuse.
      const lens: QObserveParams = { window_ms };
      const align = q.get("align");
      if (align !== null) lens.align = align as QObserveParams["align"];
      const originRaw = q.get("origin");
      // A blank origin is refused like a blank align, not read as Number("") = 0 (the epoch grid).
      if (originRaw !== null) lens.origin = originRaw.trim() === "" ? Number.NaN : Number(originRaw);
      if (!Number.isFinite(fromTs) || !Number.isFinite(toTs) || toTs <= fromTs) {
        jsonHeaders(res, 400);
        res.end(JSON.stringify({ error: "fromTs and toTs must be numbers with toTs > fromTs" }));
        return;
      }
      let pkg: SnapshotPackage;
      try {
        pkg = this.comparator.compare(this.buffer, lens, this.registry.getCompare("test_result:v1") ?? {}, { fromTs, toTs });
      } catch (err) {
        // validateObserveParams (lens.ts) rejects an unusable lens; same
        // rulebook-message-not-restated pattern as /control/coarse-downsample.
        jsonHeaders(res, 400);
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
        return;
      }
      this.broadcastReplay(pkg);
      jsonHeaders(res);
      res.end(JSON.stringify(pkg));
      return;
    }

    if (url.startsWith("/forecast")) {
      // The view's `$F` rows (2026-10-22 (8)): read-only, made on request from the
      // window summaries. Every row says `virtual: true` — a forecast is never an
      // observation, and a reader that shows one must show it as such (2026-10-08).
      const q = parseQuery(url);
      const view = q.get("view") ?? "coarse";
      const lens = this.registry.getObserve("test_result:v1", view);
      const decl = this.registry.getForecast("test_result:v1", view);
      if (this.forecaster === undefined || lens === undefined || decl === undefined) {
        jsonHeaders(res, 400);
        res.end(JSON.stringify({
          error: this.forecaster === undefined ? "this process has no forecaster"
            : lens === undefined ? `no $Q[observe] for view "${view}"` : `no $Q[forecast] declared for view "${view}"`,
        }));
        return;
      }
      const atRaw = q.get("at");
      const at = atRaw === null ? Date.now() : Number(atRaw);
      if (!Number.isFinite(at)) {
        jsonHeaders(res, 400);
        res.end(JSON.stringify({ error: `at must be a number of ms, got ${JSON.stringify(atRaw)}` }));
        return;
      }
      const rows = this.forecaster.forecast(lens, decl, at);
      // `scores`: the rows whose target window is already whole, judged against
      // what was realized (`against: "forecast"`). Empty for an `at` still ahead.
      const scores = this.forecaster.score(lens, decl, at, Date.now());
      jsonHeaders(res);
      // `calibration`: not about `at` — whether this view's forecasts, as their targets became
      // whole, landed where their intervals said (forecast-monitor.ts). Absent without a monitor.
      const calibration = this.forecastMonitor?.report(view, Date.now());
      res.end(JSON.stringify({ scope: `forecast:test_result:v1#${view}`, lens, declaration: decl, at, rows, scores, ...(calibration !== undefined ? { calibration } : {}) }));
      return;
    }

    if (url.startsWith("/brain")) {
      // `mode: "rule"` rather than a 404: "this build has no LLM Brain" is an
      // answer, and a 404 would read to a polling client as a broken route.
      const body = JSON.stringify(this.brainDiagnostics?.() ?? { mode: "rule" });
      jsonHeaders(res);
      res.end(body);
      return;
    }

    if (url.startsWith("/persistence")) {
      // Domain-layer per-test persistence announcements (ROADMAP C22). Same
      // convention as /brain: `active: false` rather than 404 when inactive.
      const list = this.persistence?.();
      const body = JSON.stringify({
        active: list !== undefined,
        announcements: list ?? [],
        ...(list !== undefined && this.persistenceHistory !== undefined ? { flakyHistory: this.persistenceHistory } : {}),
      });
      jsonHeaders(res);
      res.end(body);
      return;
    }

    if (url.startsWith("/status")) {
      // Body first, headers second. The reverse order commits a 200 before the
      // work that can fail has run, and handle()'s catch is then left with a
      // response it can no longer set a status on — its only remaining move is
      // to destroy the socket, which reaches the caller as a connection error
      // rather than a 500.
      const replay = this.replayStatus?.();
      const ingest = this.ingest?.status();
      // Under ingest (ROADMAP C37), expose whether the live coarse reference can actually
      // score right now so a quiet stream ("no alarms") can be told apart from a blind one
      // directly from /status. Omitted under mock and prow so their payloads stay unchanged.
      const livePkg = ingest !== undefined ? this.livePackage(Date.now()) : null;
      const liveReference =
        livePkg !== null
          ? {
              referenceUsable: livePkg.referenceUsable,
              ...(livePkg.aggFuncUnscored === true ? { aggFuncUnscored: true } : {}),
              ...(livePkg.referenceCoverage !== undefined ? { referenceCoverage: livePkg.referenceCoverage } : {}),
              window_ms: livePkg.window_ms,
              scoredWindowCount: livePkg.selection.scoredWindowCount,
            }
          : undefined;
      const status =
        replay !== undefined
          ? { ...this.generator.getCurrentLoad(), running: !replay.finished, replay }
          : ingest !== undefined
            ? {
                ...this.generator.getCurrentLoad(),
                running: true,
                ingest,
                ...(liveReference !== undefined ? { liveReference } : {}),
              }
            : this.generator.getCurrentLoad();
      // ROADMAP C39: the relative channel as of the last live package (the tick asks one every second; under
      // ingest the line above just did). `live: null` until a live package has been asked. Absent unless set.
      const withRelative =
        this.relativeBurst !== undefined ? { ...status, relativeBurst: { ...this.relativeBurst, live: this.lastRelativeLive } } : status;
      // ROADMAP C41: how the grouped replays' all-pass null is read, and what it has read since boot. Absent unless set.
      const body = JSON.stringify(
        this.allPassNull !== undefined ? { ...withRelative, allPassNull: { ...this.allPassNull, live: this.allPassLive } } : withRelative,
      );
      jsonHeaders(res);
      res.end(body);
      return;
    }

    if (url === "/" || url === "/index.html") {
      try {
        const html = readFileSync(resolve(this.dashboardDir, "index.html"), "utf-8");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Access-Control-Allow-Origin": "*" });
        res.end(html);
      } catch {
        res.writeHead(404);
        res.end("Dashboard HTML not found");
      }
      return;
    }

    if (url === "/app.js") {
      try {
        const js = readFileSync(resolve(this.dashboardDir, "app.js"), "utf-8");
        res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Access-Control-Allow-Origin": "*" });
        res.end(js);
      } catch {
        res.writeHead(404);
        res.end("App script not found");
      }
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  }
}
