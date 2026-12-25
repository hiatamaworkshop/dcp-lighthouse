/**
 * dcp-lighthouse server entry point (Phase 1).
 *
 * Wires all Phase 0 mechanism layers + Phase 1 domain skin into a running pilot:
 *
 *   MockStreamGenerator → TestorAdapter → ObservationOverlay (LensViews)
 *                                       → RetentionBuffer (RC replay)
 *                                       → RuleBrain (tick decisions)
 *                                       → DashboardServer (SSE)
 *
 * $Q is the coordination bus: Brain writes $Q rows; ObservationOverlay's
 * LensViews react via onChange; DashboardServer streams $Q history.
 */

import { QRegistry, parseScope, type QCompareParams, type QForecastParams } from "./q-registry.js";
import { MockStreamGenerator } from "./mock-stream-generator.js";
import { TestorAdapter, testEventExtractor } from "./testor-adapter.js";
import { RetentionBuffer } from "./retention-buffer.js";
import { bindPipelineRetention } from "./q-retention-binding.js";
import { ObservationOverlay } from "./lens-view.js";
import type { QObserveParams } from "./q-registry.js";
import type { SnapshotPackage } from "./snapshot-curator.js";
import { Comparator } from "./comparison.js";
import { WindowHistory } from "./window-history.js";
import { resolveStreamProfile } from "./stream-profile.js";
import {
  CoarseReplayTrigger, COARSE_REPLAY_VIEW, describeAllPassNull, describeRelativeBurst, parseAllPassNull, parseRelativeBurst, replayComparator,
} from "./coarse-replay-trigger.js";
import { checkSourceProfile, loadProwLive, maxReplaySpeed, parsePersistHistory, prowEventExtractor, type ProwLiveSource, type ProwPersistenceFeed } from "./prow-live.js";
import { LiveBuildIngestor } from "./ingest-build.js";
import { IngestLog, parseIngestLogKeepHours, parseIngestLogPath, restoreFromLog } from "./ingest-log.js";
import { describeFlakyHistory, flakyTag, type FlakyHistoryDescription } from "./prow-persist.js";
import { DEFAULT_PROW_JOBS } from "./prow-import.js";
import { resolve as resolvePath } from "node:path";
import { Forecaster } from "./forecast.js";
import { ForecastMonitor } from "./forecast-monitor.js";
import { RuleBrain } from "./rule-brain.js";
import { BRAIN_ANSWER_SCHEMA, ClaudeBrain } from "./claude-brain.js";
import { ShadowBrain } from "./shadow-brain.js";
import { BrainLog, parseBrainLogPath } from "./brain-log.js";
import { CURATED_ANSWER_SCHEMA, CuratedPlanner, lensConstraintsOf } from "./curated-brain.js";
import { makeAnthropicAsk } from "./anthropic-ask.js";
import { DashboardServer, isReroutedAgentBacked, LIVE_REFERENCE_WINDOW_COUNT } from "./dashboard.js";
import type { ResettableBrain } from "./brain-adapter.js";
import type { TestEvent } from "./mock-stream-generator.js";

// ── $Q bootstrap ─────────────────────────────────────────────────────────────

const registry = new QRegistry();
// $Q[observe] / [compare] / [forecast] must agree per view at write time (ROADMAP C52).
// Added before the first row, so the rows declared below are checked too.
registry.addCrossLayerGate();

/**
 * The constants this process is wired with (stream-profile.ts, ROADMAP C19). Unset =
 * "mock", the configuration this file shipped before profiles existed. LIGHTHOUSE_PROFILE=test-stream
 * selects the one measured on CI test results; an unknown name throws here, at boot.
 */
const profile = resolveStreamProfile(process.env.LIGHTHOUSE_PROFILE);

/**
 * LIGHTHOUSE_SOURCE (ROADMAP C23) — "mock" (default: MockStreamGenerator) or "prow": a recorded stream of
 * imported Prow days (data/prow) played into this same chain at a virtual clock. Opt-in, and only with the
 * "test-stream" profile: the mock profile's 10 s / 1 s views are blind to this stream (C12), so the pair
 * would run and say nothing.
 *
 *   LIGHTHOUSE_PROFILE=test-stream LIGHTHOUSE_SOURCE=prow PROW_REPLAY_FROM=2026-10-26 PROW_REPLAY_TO=2026-11-15 npm start
 *
 * PROW_REPLAY_SPEED: virtual seconds per real second (default 3600 = an hour of the recording per second).
 * PROW_DIR: where the days were imported (default ../data/prow); PROW_JOBS: comma-separated (default the three C17 jobs).
 * LIGHTHOUSE_PERSIST_HISTORY=N (ROADMAP C36, opt-in): each persistence announcement carries the test's last N
 * outcomes before its failing run, and /persistence and SSE say how to read it — with values chosen on
 * Treeherder (C35), not measured on Prow. Unset: the announcements and payloads are exactly as before.
 * Every misconfiguration throws here, at boot, as an unknown profile does.
 */
/** Real ms between ticks of the loop below (Brain, dashboard broadcast, recorded-stream feed). */
const TICK_MS = 1000;
const LIGHTHOUSE_SOURCE = process.env.LIGHTHOUSE_SOURCE ?? "mock";
let prowLive: ProwLiveSource | undefined;
let prowPersistence: ProwPersistenceFeed | undefined;
const persistHistoryRuns = parsePersistHistory(process.env.LIGHTHOUSE_PERSIST_HISTORY, LIGHTHOUSE_SOURCE);
const persistHistory: FlakyHistoryDescription | undefined =
  persistHistoryRuns !== undefined
    ? describeFlakyHistory(persistHistoryRuns, LIGHTHOUSE_SOURCE === "ingest" ? "the ingested build stream" : "the recorded Prow stream")
    : undefined;
checkSourceProfile(LIGHTHOUSE_SOURCE, profile.name);
/**
 * LIGHTHOUSE_RELATIVE_BURST=1 (ROADMAP C39, opt-in, test-stream only): the live coarse package also counts
 * C34's relative failure bursts (against its 30 reference windows), and CoarseReplayTrigger replays their
 * windows grouped as it does the fixed 10. SSE and /status say the values were fixed on Treeherder and Prow,
 * not on this stream. Unset: packages, SSE, /status and the boot log are as before.
 */
const relativeBurstOn = parseRelativeBurst(process.env.LIGHTHOUSE_RELATIVE_BURST, profile.name);
const relativeBurst = relativeBurstOn
  ? describeRelativeBurst(
      LIGHTHOUSE_SOURCE === "ingest" ? "the ingested build stream" : LIGHTHOUSE_SOURCE === "prow" ? "Prow days outside 2026-08-19…11-15 (days inside it are the spent data the values were fixed on)" : "the mock stream",
    )
  : undefined;
/**
 * LIGHTHOUSE_ALL_PASS_NULL=1 (ROADMAP C41, opt-in, test-stream only): the automatic grouped replays
 * (`#regroup`) are scored with C18's `allPassBinaryNull`, so a job whose own reference held no failure is
 * scored instead of left in `unscoredGroups`. The live coarse view and RuleBrain's replays are scored as
 * before. SSE replay messages and /status say the line was fixed on Prow, not on this stream. Unset:
 * packages, SSE, /status and the boot log are as before.
 */
const allPassNullOn = parseAllPassNull(process.env.LIGHTHOUSE_ALL_PASS_NULL, profile.name);
const allPassNull = allPassNullOn
  ? describeAllPassNull(
      LIGHTHOUSE_SOURCE === "ingest" ? "the ingested build stream" : LIGHTHOUSE_SOURCE === "prow" ? "Prow days outside 2026-08-19…11-27 (days inside it are the spent data the line was fixed and confirmed on)" : "the mock stream",
    )
  : undefined;
/**
 * LIGHTHOUSE_INGEST_LOG=<path> (ROADMAP C37, opt-in, ingest only): every accepted build is appended
 * there and fed back at the next boot, so a restart does not leave the live view without its
 * 30 reference windows. Unset: memory only, as before.
 */
const ingestLogPath = parseIngestLogPath(process.env.LIGHTHOUSE_INGEST_LOG, LIGHTHOUSE_SOURCE);
/**
 * LIGHTHOUSE_INGEST_LOG_KEEP_HOURS=N (ROADMAP C38, opt-in): at boot, builds older than N hours are
 * folded into a checkpoint at the head of the log, so it stops growing without changing what is
 * announced. Unset: the whole log is kept.
 */
const ingestLogKeepMs = parseIngestLogKeepHours(process.env.LIGHTHOUSE_INGEST_LOG_KEEP_HOURS, ingestLogPath, profile.retentionMs);
if (LIGHTHOUSE_SOURCE === "prow") {
  const fromDay = process.env.PROW_REPLAY_FROM;
  const toDay = process.env.PROW_REPLAY_TO;
  if (fromDay === undefined || toDay === undefined) {
    throw new Error("LIGHTHOUSE_SOURCE=prow needs PROW_REPLAY_FROM and PROW_REPLAY_TO (YYYY-MM-DD, imported days)");
  }
  const speed = Number(process.env.PROW_REPLAY_SPEED ?? 3600); // virtual s per real s = virtual ms per real ms
  // Faster than the live view can follow and windows go unscored, with no sign (ROADMAP C26): refuse it.
  const coarseWindowMs = profile.coarse.window_ms;
  if (coarseWindowMs === undefined) throw new Error(`profile "${profile.name}" declares no coarse window`);
  const maxSpeed = maxReplaySpeed(coarseWindowMs, LIVE_REFERENCE_WINDOW_COUNT, TICK_MS);
  if (!(speed > 0) || speed > maxSpeed) {
    throw new Error(
      `PROW_REPLAY_SPEED=${speed} is outside (0, ${maxSpeed}]: the live view scores the last ` +
        `${LIVE_REFERENCE_WINDOW_COUNT} windows of ${coarseWindowMs} ms each ${TICK_MS} ms tick, so a faster playback skips windows`,
    );
  }
  const jobs = (process.env.PROW_JOBS ?? DEFAULT_PROW_JOBS.join(",")).split(",").filter((j) => j !== "");
  const loaded = loadProwLive({ dir: resolvePath(process.env.PROW_DIR ?? "../data/prow"), jobs, fromDay, toDay, speed, ...(persistHistoryRuns !== undefined ? { flakyHistory: { runs: persistHistoryRuns } } : {}) });
  prowLive = loaded.source;
  prowPersistence = loaded.persistence;
  const st = prowLive.status();
  console.log(`[lighthouse] LIGHTHOUSE_SOURCE=prow — ${fromDay}…${toDay}, ${jobs.join(", ")}: ${loaded.builds} builds (${loaded.missing} could not be read), ${st.total} events, ${speed}x`);
} else if (LIGHTHOUSE_SOURCE === "ingest") {
  console.log(`[lighthouse] LIGHTHOUSE_SOURCE=ingest — POST /ingest/build (JSON or JUnit XML), profile: ${profile.name}`);
} else if (LIGHTHOUSE_SOURCE !== "mock") {
  throw new Error(`LIGHTHOUSE_SOURCE must be "mock", "prow", or "ingest", got "${LIGHTHOUSE_SOURCE}"`);
}

/**
 * Bootstrap retention width. The literal appears exactly once: the $Q row below
 * is the live authority (bindPipelineRetention keeps the buffer following it),
 * and this constant only seeds the buffer's constructor before the bind runs.
 */
const RETENTION_WINDOW_MS = profile.retentionMs;

/**
 * Reference-zone width and thinning ratio (ROADMAP L5, 2026-08-22). Extends how
 * far a reference/replay request can reach past RETENTION_WINDOW_MS before
 * hitting referenceUsable:false, at reduced resolution instead of nothing.
 *
 * thinningRatio: 2 is the calibration-measured safe choice, not a round-number
 * guess (calibration.test.ts "under retention thinning" 2026-08-22) — at x2 the
 * false-alarm rate measured 4.0% against a 4.55% design target and power barely
 * moved; x5 already read 9.0% and x10 11.5%, because thinning trades reference
 * event count for weight and a small effective count overshoots design for the
 * same already-documented "thin windows" reason a small eventsPerSpan does
 * un-thinned. x2 was the ratio actually measured to sit near design, so it is
 * the one shipped — this is not extrapolated from the other rows.
 *
 * REFERENCE_WINDOW_MS: 10x the freshness zone (round number, not measured) —
 * generous enough to matter for a Brain reference request that reaches back
 * further than 120s, still time-bounded per this file's "nothing accumulates
 * unbounded" philosophy. These two only SEED the buffer's constructor (the
 * reference zone must be opted in there, or a later $Q write cannot turn it
 * on — see q-retention-binding.ts); once seeded, $Q[pipeline]'s
 * reference_window_ms/reference_thinning_ratio are the live authority, same
 * as retention_window_ms below (ROADMAP L5 dynamic config, 2026-08-23).
 */
const REFERENCE_WINDOW_MS = profile.referenceZoneMs;
const REFERENCE_THINNING_RATIO = profile.thinningRatio;

/**
 * How far back the window-summary history reaches (window-history.ts,
 * ROADMAP_BRIEF.md 2026-10-14 (10)): one hour, the span of the H3 60-minute
 * arm the variogram null was first measured against. A round number, not a
 * tuned one; it bounds what $Q[compare].history_ms may ask for.
 */
const HISTORY_WINDOW_MS = profile.historyMs;

// Default observe params: coarse live view + fine view for replay.
//
// Both declare align:"epoch" (ROADMAP L4 `origin` stage). The grid is then a
// property of the lens rather than of whichever segment happens to be handed
// over, so the same event lands in the same window on every tick — the
// anchor-slide that made an unchanging past burst flicker across ticks
// (ROADMAP_BRIEF.md 2026-07-29). dashboard.ts's liveSpans snaps its requests
// to this same grid via lens.ts's floorToWindow.
registry.set("observe:test_result:v1#coarse", { ...profile.coarse });
registry.set("observe:test_result:v1#fine",   { ...profile.fine });
// reference_window_ms/reference_thinning_ratio (ROADMAP L5 dynamic config,
// 2026-08-23): declared here too, not just passed to the buffer's
// constructor, so the $Q row is the live authority the same way
// retention_window_ms already is — bindPipelineRetention below keeps the
// buffer's reference zone in sync with whatever this scope says at runtime.
registry.set("pipeline:*", {
  retention_window_ms: RETENTION_WINDOW_MS,
  // A profile without a thinned reference zone declares none (the buffer cannot opt in later).
  ...(REFERENCE_WINDOW_MS !== undefined ? { reference_window_ms: REFERENCE_WINDOW_MS } : {}),
  ...(REFERENCE_THINNING_RATIO !== undefined ? { reference_thinning_ratio: REFERENCE_THINNING_RATIO } : {}),
});
// AR/RC regression threshold delta (ROADMAP L2-1, "Brain write surface" demo,
// PILOT_DATA.md §11). RuleBrain reads this live via QRegistry.getSchema — a
// write to this scope reconfigures its threshold without a restart.
registry.set("schema:test_result:v1", { baseline_delta: 0.10 });
// What every detection compares against, and under which null (ROADMAP_BRIEF.md
// 2026-10-14 (2) item 2, (8)): the span just before the observation, under the
// independent null — what the live view, the replay paths and the §A gate each
// hard-coded until now, so nothing scores differently; the row is now the
// authority instead of four formulas.
//
// The variogram null reads its history from window summaries kept for
// HISTORY_WINDOW_MS (2026-10-14 (10)), so a declaration must say how much of
// it to read, within what is kept. Refused HERE rather than in the rulebook:
// both limits are this process's wiring, not properties of the row. Without
// history_ms the reference would stand in for history (df 1) although this
// process has one.
registry.addWriteGate("compare", (p) => {
  const c = p as QCompareParams;
  if (c.null_model !== "variogram") return;
  if (c.history_ms === undefined) {
    throw new RangeError(`compare: null_model "variogram" needs history_ms here (this process keeps up to ${HISTORY_WINDOW_MS} ms of window summaries)`);
  }
  if (c.history_ms > HISTORY_WINDOW_MS) {
    throw new RangeError(`compare: history_ms ${c.history_ms} exceeds the ${HISTORY_WINDOW_MS} ms of window summaries this process keeps`);
  }
});
registry.set("compare:test_result:v1", { reference: "preceding", null_model: "independent" });
// A profile whose live view reads a longer reference (test-stream: 30 windows) declares it for coarse
// and for the automatic grouped replays' own view (ROADMAP C24/C27: a 1-hour replay needs the same
// 30-window reference or it is blind; its own view so the replays never rewrite the live #fine rows).
// The mock profile writes neither row, keeping its comparison unchanged.
if (profile.name !== "mock") {
  registry.set("compare:test_result:v1#coarse", { ...profile.coarseCompare });
  registry.set(`compare:test_result:v1#${COARSE_REPLAY_VIEW}`, { ...profile.coarseCompare });
}
// The `$F` rows each view publishes (ROADMAP_BRIEF.md 2026-10-22 (8), forecast.ts):
// kriging from the last windows, γ̂ from the window summaries. The history a row
// may ask for is bounded by what this process keeps, like $Q[compare]'s.
registry.addWriteGate("forecast", (p) => {
  const f = p as QForecastParams;
  if (f.history_ms > HISTORY_WINDOW_MS) {
    throw new RangeError(`forecast: history_ms ${f.history_ms} exceeds the ${HISTORY_WINDOW_MS} ms of window summaries this process keeps`);
  }
});
// Only where the profile measured them: no forecast was measured at 1-hour windows (GET /forecast then says so).
if (profile.forecast) {
  registry.set("forecast:test_result:v1#coarse", { recent_windows: 30, horizons: [1, 6, 30], history_ms: HISTORY_WINDOW_MS, level: 0.95, method: "kriging" });
  registry.set("forecast:test_result:v1#fine", { recent_windows: 10, horizons: [1, 5, 10], history_ms: 600_000, level: 0.95, method: "kriging" });
}

// ── Build layers ──────────────────────────────────────────────────────────────

const generator  = new MockStreamGenerator();
const adapter    = new TestorAdapter({ windowMs: 5_000 });
const buffer     = new RetentionBuffer<TestEvent>(LIGHTHOUSE_SOURCE !== "mock" ? prowEventExtractor : testEventExtractor, {
  retentionWindowMs: RETENTION_WINDOW_MS,
  ...(REFERENCE_WINDOW_MS !== undefined ? { referenceWindowMs: REFERENCE_WINDOW_MS } : {}),
  ...(REFERENCE_THINNING_RATIO !== undefined ? { thinningRatio: REFERENCE_THINNING_RATIO } : {}),
});
const overlay    = new ObservationOverlay(registry);
// Summaries are cut where events leave the freshness zone, before thinning.
// The two declared views are tracked from boot, so their history is already
// there when a variogram row is written; any other lens (a Brain's replay) is
// tracked from the first time it is compared under that null.
const windowHistory = new WindowHistory(buffer, { maxHistoryMs: HISTORY_WINDOW_MS });
for (const view of ["coarse", "fine"]) windowHistory.track(registry.getObserve("test_result:v1", view) ?? {});
// sensitivityPower: every package Brain and the dashboard read also states its
// reach — the one-window shift its gate would catch 80% of the time
// (ROADMAP_BRIEF.md 2026-11-02 (2)). A description: no score or tile moves.
// volumeChannel: the stream's make-up (how many events a window held) is judged
// in a channel of its own beside the rate tiles (ROADMAP C3). Opt-in and read
// by nothing that decides: gateComparator, which the §A claim check uses, has
// no volume channel, and no Brain reads it.
// failureCount (ROADMAP C19): only the test-stream profile counts failed tests per window and calls a
// burst; the mock stream's packages are unchanged.
// relativeFailureBurst (ROADMAP C39): only with LIGHTHOUSE_RELATIVE_BURST=1, C34's defaults.
const liveComparatorOptions = {
  spikeZThreshold: 2.0, includeBaseline: true, sensitivityPower: 0.8, volumeChannel: true,
  ...(profile.failureBurstAt !== undefined ? { failureCount: profile.failureBurstAt } : {}),
  ...(relativeBurstOn ? { relativeFailureBurst: true } : {}),
};
const comparator = new Comparator(liveComparatorOptions, windowHistory);
// allPassBinaryNull (ROADMAP C41): only with LIGHTHOUSE_ALL_PASS_NULL=1, and only for the `#regroup`
// replays — the same split prow-attribution.ts's `regroupOptions` made when C18 was measured.
const regroupComparator = allPassNullOn
  ? new Comparator({ ...liveComparatorOptions, allPassBinaryNull: true }, windowHistory)
  : undefined;
// The §A gate asks "did the curator flag this agent", which must not depend on
// how many tiles a reader is shown: maxTiles drops the smallest first, so with
// several agents alarming at once a real flag could be cut and the claim
// scored unbacked (2026-10-14 (9) review). Same scoring, no cap.
const gateComparator = new Comparator({ spikeZThreshold: 2.0, includeBaseline: true, maxTiles: Infinity }, windowHistory);
const forecaster = new Forecaster(windowHistory);
// The first reader of `$F`: scores each view's forecasts as their targets become whole and
// says whether the intervals keep their promise (ROADMAP C5). Read by GET /forecast and the
// dashboard; nothing that decides reads it.
const forecastMonitor = new ForecastMonitor(forecaster);
let forecastMonitorFailed = false;
const ruleBrain  = new RuleBrain(registry);
// Two-stage Lighthouse loop for test-stream (ROADMAP C24): watch combined in the 1-hour coarse
// window, and on any downward tile or concurrent-failure burst automatically replay that window
// grouped by job (`agentId`). Absent under `mock`, so mock RuleBrain (AR/CG/RC) is untouched.
const coarseReplayTrigger = profile.name !== "mock" ? new CoarseReplayTrigger({ groupBy: ["agentId"] }) : undefined;

/**
 * BRAIN_MODE (ROADMAP L3) — "rule" (default) or "claude".
 *
 * "claude" does NOT replace RuleBrain: it runs ClaudeBrain in shadow beside it
 * (see shadow-brain.ts). RuleBrain keeps the wheel, so a $Q write still comes
 * from a rule that has been calibrated, while the LLM's proposals are recorded
 * for comparison. Promoting the shadow to primary is a later, separate call
 * that should be made on evidence from these logs.
 *
 * A missing key fails at boot rather than on the first deliberation: the
 * failure would otherwise be a warning 15 seconds into a running server, which
 * reads as "the model had nothing to say".
 */
const BRAIN_MODE = process.env.BRAIN_MODE ?? "rule";
const CLAUDE_BRAIN_MODEL = process.env.CLAUDE_BRAIN_MODEL ?? "claude-sonnet-5";
/**
 * LIGHTHOUSE_BRAIN_LOG=<path> (ROADMAP C45, opt-in, BRAIN_MODE=claude on the mock source only): every
 * ClaudeBrain deliberation — prompt, raw answer, stop reason, decisions, error — is appended to this
 * JSONL so it can be re-read under another lens gate with no API call (brain-log.ts's replayBrainLog).
 * Refused at boot with any other mode or source, where nothing would write to it.
 */
const brainLogPath = parseBrainLogPath(process.env.LIGHTHOUSE_BRAIN_LOG, BRAIN_MODE, LIGHTHOUSE_SOURCE);
/** Floor between deliberations. 15s at TICK_MS=1000 is one call per 15 ticks. */
const CLAUDE_BRAIN_INTERVAL_MS = Number(process.env.CLAUDE_BRAIN_INTERVAL_MS ?? 15_000);

/**
 * lens.ts's static rulebook plus the one refusal only this file can make.
 *
 * `agg_func:"median"` is a legal DECLARATION (unweighted median is
 * implemented, ROADMAP §C) that throws at aggregation time the moment the
 * events it aggregates carry a weight — and in this process they do, because
 * REFERENCE_THINNING_RATIO above opts the buffer's reference zone in, so any
 * replay reaching past RETENTION_WINDOW_MS is handed thinned events. lens.ts
 * cannot see that: thinning is a property of which events the buffer hands
 * over, not of the lens, which is exactly why it carries a dynamic guard as
 * well as a static one.
 *
 * Making the refusal HERE keeps ROADMAP L3's invariant that the decision log
 * lists only actions the pipeline could really have taken — the gate is the
 * 関所, and index.ts's catch blocks are the last resort behind it, not the
 * screen in front. Refused outright rather than per-interval: a proposal
 * confined to the freshness zone would in fact run, but "would this particular
 * span reach the reference zone" is not knowable when the lens is judged, and
 * a gate that sometimes passes an unrunnable lens is not a gate.
 *
 * Likewise for the comparison a replay will run under: the declared
 * $Q[compare] row decides whether the lens must sit on the epoch grid and be
 * summarizable (the variogram null, 2026-10-14 (10)). Judged against the row
 * in force when the proposal is parsed; a later write can still make an
 * accepted lens fail at replay, which the replay's catch below logs.
 *
 * The rulebook, the comparison and the #fine forecast's summarizable() are
 * asked of the registry itself (registry.check on the row a replayRequest
 * writes), not restated here: a copy that checked compare#fine alone passed
 * first_event and decay lenses that registry.set then refused for
 * forecast#fine (C52 review, 2026-12-20).
 */
function refuseUnrunnableLens(lens: QObserveParams): void {
  registry.check("observe:test_result:v1#fine", lens);
  if (
    (lens.agg_func === "median" || lens.agg_func === "percentile") &&
    buffer.getThinningRatio() !== undefined
  ) {
    throw new RangeError(
      `agg_func "${lens.agg_func}" is unavailable in this process: its retention buffer thins the ` +
        `reference zone (ratio ${buffer.getThinningRatio()}), and weighted ${lens.agg_func} is not implemented`,
    );
  }
}

let shadowBrain: ShadowBrain | undefined;
/**
 * Hoisted out of the BRAIN_MODE=claude block below so the §A gate in the tick
 * loop's shadow-log block can report gate rejections back onto this Brain's
 * own stats (ClaudeBrainStats.gateRejected) — see recordGateRejection().
 */
let claudeBrainRef: ClaudeBrain | undefined;
let brain: ResettableBrain = ruleBrain;
/** Backs GET /brain. Left undefined under BRAIN_MODE=rule (see dashboard.ts). */
let brainDiagnostics: (() => unknown) | undefined;

/**
 * BRAIN_MODE=curated (ROADMAP C46): the same ClaudeBrain in the same shadow seat, with a planner —
 * the curator's live package decides when to ask (a non-baseline tile or a relative burst, once per
 * flagged span), the prompt carries the lens context but no verdict, and only reversible decisions
 * are accepted. Same model, key, spend guard and LIGHTHOUSE_BRAIN_LOG as `claude`.
 */
let curatedPlanner: CuratedPlanner | undefined;
if (BRAIN_MODE === "curated") {
  curatedPlanner = new CuratedPlanner({
    // `dashboard` is declared further down; this runs only from the tick loop, after it exists.
    packageAt: (ts) => dashboard.livePackage(ts),
    lens: () => registry.getObserve("test_result:v1", "coarse") ?? {},
    retention: () => {
      const referenceMs = buffer.getReferenceWindowMs();
      return { freshMs: buffer.getRetentionWindowMs(), ...(referenceMs !== undefined ? { referenceMs } : {}) };
    },
    // The keys testEventExtractor puts on every event.
    groupKeys: ["agentId", "domain"],
    // What the gate below would refuse, asked of that gate (ROADMAP C53).
    lensConstraints: () => lensConstraintsOf(refuseUnrunnableLens),
  });
}

if (BRAIN_MODE === "claude" || BRAIN_MODE === "curated") {
  // README の「opus を指定してはいけない」をコード側で強制する。claude-opus-5 は
  // このプロンプトを 11/11 で拒否する (2026-08-18) ので、指定を許すと 15 秒ごとに
  // 0 トークンの refusal を積むだけのサーバが立ち上がる。不正な BRAIN_MODE と同じく
  // 起動時に落とす — 走り出してからの警告は「モデルが何も言わなかった」に見える。
  if (CLAUDE_BRAIN_MODEL === "claude-opus-5") {
    throw new Error(
      `CLAUDE_BRAIN_MODEL="claude-opus-5" refuses this Brain prompt ` +
        `(stop_reason:"refusal", 11/11 on 2026-08-18). ` +
        `Use claude-sonnet-5 or claude-sonnet-4-6.`,
    );
  }
  // Declared before the askFn that reports into it: AskFn returns a bare string
  // by design, so `stop_reason` has to come back through this side channel, and
  // the channel's only possible destination is the Brain being built from it.
  // The closure runs per answer, long after the assignment below.
  let claudeBrain: ClaudeBrain | undefined;
  const askFn = makeAnthropicAsk({
    model: CLAUDE_BRAIN_MODEL,
    // effort:"low" + a 2048 budget: the Brain returns a short JSON decision, and
    // on Sonnet 5 / Opus 5 thinking is on by default and shares max_tokens with
    // the answer — an unbounded think can eat the budget and truncate the JSON.
    maxTokens: 2048,
    effort: "low",
    // The envelope is the schema's job now, not the preamble's (ROADMAP: the
    // prose "respond with ONLY a JSON object" was the pre-structured-outputs
    // form of this). parseBrainAnswer stays as it is: a refusal still arrives
    // as an empty string and has to be counted, schema or no schema.
    responseSchema: curatedPlanner !== undefined ? CURATED_ANSWER_SCHEMA : BRAIN_ANSWER_SCHEMA,
    // Without this a refusal — Opus 5 declines this prompt outright, 11/11 on
    // 2026-08-18 — arrives as an empty string and is counted as "the model
    // could not write JSON". Two very different findings, one indistinguishable
    // symptom, until the stop_reason travels with it.
    onMeta: (meta) => claudeBrain?.noteAnswerMeta(meta),
  });
  // Loaded once at boot so a damaged log refuses the start instead of being appended to, and an
  // unterminated last line is cut before the first new one lands after it.
  const brainLog =
    brainLogPath !== undefined
      ? new BrainLog(resolvePath(brainLogPath), {
          onError: (err) => console.warn(`[brain-log] write FAILED, this deliberation is not on disk: ${err.message}`),
        })
      : undefined;
  if (brainLog !== undefined) {
    const loaded = brainLog.load();
    console.log(
      `[brain-log] ${brainLog.path}: ${loaded.records.length} deliberation(s) on file` +
        (loaded.droppedTailBytes > 0 ? `, cut an unterminated last line (${loaded.droppedTailBytes} bytes)` : ""),
    );
  }
  claudeBrain = new ClaudeBrain({
    askFn,
    lensGate: refuseUnrunnableLens,
    lensConstraints: () => lensConstraintsOf(refuseUnrunnableLens),
    minIntervalMs: CLAUDE_BRAIN_INTERVAL_MS,
    onError: (err) => console.warn(`[shadow] deliberation failed: ${err.message}`),
    ...(brainLog !== undefined ? { onDeliberation: (t) => void brainLog.record(t) } : {}),
    ...(curatedPlanner !== undefined ? { planner: curatedPlanner } : {}),
  });
  claudeBrainRef = claudeBrain;
  shadowBrain = new ShadowBrain(ruleBrain, claudeBrain, {
    onShadowError: (err) => console.warn(`[shadow] ${err.message}`),
  });
  brain = shadowBrain;

  const shadow = shadowBrain;
  const llm = claudeBrain;
  brainDiagnostics = () => ({
    mode: BRAIN_MODE,
    /** BRAIN_MODE=curated (C46): ticks found quiet, flagged spans already asked about, spans asked. */
    ...(curatedPlanner !== undefined ? { planner: curatedPlanner.status() } : {}),
    model: CLAUDE_BRAIN_MODEL,
    minIntervalMs: CLAUDE_BRAIN_INTERVAL_MS,
    /** Lifetime counters — refusals/truncated/discarded do not reset per scenario. */
    llm: llm.getStats(),
    /** Run tallies for both sides. Only `primary` was ever applied. */
    tally: shadow.getSummary(),
    /** LIGHTHOUSE_BRAIN_LOG (C45): null when unset. */
    brainLog: brainLog?.status() ?? null,
    /** Newest first: the shape of what the model actually said, for eyeballing. */
    recent: llm
      .getDeliberations()
      .slice(-5)
      .reverse()
      .map((d) => ({
        snapshotTs: d.snapshotTs,
        latencyMs: d.latencyMs,
        stopReason: d.answerMeta?.stopReason ?? null,
        types: d.decisions.map((x) => x.type),
        error: d.error,
      })),
  });
  console.log(
    `[lighthouse] BRAIN_MODE=${BRAIN_MODE} — ${CLAUDE_BRAIN_MODEL} running in shadow ` +
      `beside RuleBrain, deliberating at most every ${CLAUDE_BRAIN_INTERVAL_MS}ms. ` +
      `Only RuleBrain's decisions are applied.`,
  );
} else if (BRAIN_MODE !== "rule") {
  throw new Error(`BRAIN_MODE must be "rule", "claude" or "curated", got "${BRAIN_MODE}"`);
}
// A recorded or ingested stream has no per-agent mock ticks for an LLM Brain to read;
// an LLM deliberating over empty snapshots would only spend.
if (LIGHTHOUSE_SOURCE !== "mock" && BRAIN_MODE !== "rule") {
  throw new Error(`LIGHTHOUSE_SOURCE=${LIGHTHOUSE_SOURCE} runs with BRAIN_MODE=rule only, got "${BRAIN_MODE}"`);
}

const ingestLog = ingestLogPath !== undefined ? new IngestLog(resolvePath(ingestLogPath)) : undefined;
const liveIngestor =
  LIGHTHOUSE_SOURCE === "ingest"
    ? new LiveBuildIngestor(
        (ev) => {
          const lensEv = prowEventExtractor(ev, "test_result:v1");
          if (lensEv !== null) overlay.push("test_result:v1", lensEv);
          buffer.observe(ev, "test_result:v1");
        },
        {
          ...(persistHistoryRuns !== undefined ? { flakyHistory: { runs: persistHistoryRuns } } : {}),
          ...(ingestLog !== undefined ? { log: ingestLog } : {}),
          onAnnouncement: (a) => {
            const h =
              a.history !== undefined && persistHistory !== undefined
                ? ` · history ${a.history.fails}/${a.history.runs} failed (${flakyTag(a.history, persistHistory.runs, persistHistory.quietMax)})`
                : "";
            console.log(`[persistence] ${a.job} · ${a.testId} (builds ${a.firstBuildId} → ${a.buildId} at ${new Date(a.atMs).toISOString()})${h}`);
          },
        },
      )
    : undefined;

const dashboard  = new DashboardServer(
  generator, adapter, brain, registry, comparator, overlay, buffer, brainDiagnostics, forecaster, forecastMonitor,
  prowLive !== undefined ? () => prowLive!.status() : undefined,
  prowPersistence !== undefined
    ? () => prowPersistence!.announcements()
    : liveIngestor !== undefined
      ? () => liveIngestor!.announcements()
      : undefined,
  persistHistory,
  liveIngestor,
  relativeBurst,
  allPassNull,
);

// Two parallel observation views
overlay.add("coarse", "test_result:v1", { view: "coarse" });
overlay.add("fine",   "test_result:v1", { view: "fine"   });

// $Q[pipeline] is now the live authority for retention width: a write to that
// scope resizes the freshness zone in place, the same way $Q[observe] reshapes
// a collector's window. Without this the row was set and never read.
bindPipelineRetention(registry, buffer);

// The ingest log (ROADMAP C37) is fed back only now, once the overlay's views exist and the buffer
// follows its $Q row: the restored events take the same path a POST's events take.
if (liveIngestor !== undefined && ingestLog !== undefined) {
  const boot = restoreFromLog(ingestLog, liveIngestor, ingestLogKeepMs);
  if (boot.droppedTailBytes > 0) {
    console.warn(`[ingest-log] ${ingestLog.path}: cut off an unterminated last line (${boot.droppedTailBytes} bytes) — a write the process did not finish`);
  }
  const fromCheckpoint = boot.checkpointBuilds > 0 ? ` + ${boot.checkpointBuilds} from its checkpoint` : "";
  console.log(
    `[ingest-log] ${ingestLog.path}: restored ${boot.replayedBuilds} builds${fromCheckpoint} (${liveIngestor.announcements().length} persistence announcements)`,
  );
  if (boot.folded > 0) console.log(`[ingest-log] folded the ${boot.folded} builds older than ${ingestLogKeepMs! / 3_600_000} h into the checkpoint`);
  if (boot.foldError !== undefined) console.warn(`[ingest-log] could not fold the old builds (${boot.foldError}); the log is kept whole`);
} else if (liveIngestor !== undefined) {
  console.log("[ingest-log] LIGHTHOUSE_INGEST_LOG unset — ingested builds live in memory only and are gone at restart");
}

// ── Wire event flow ───────────────────────────────────────────────────────────

// Only mock mode wires the mock generator; prow feeds on a virtual clock and ingest feeds via POST /ingest/build.
if (LIGHTHOUSE_SOURCE === "mock") generator.onEvent((event) => {
  // Domain adapter
  adapter.push(event);

  // Observation overlay (Phase 0 core). Built by the same extractor the
  // retention buffer uses, so the overlay and the replay path see identical
  // events — including the `keys` a group_by lens reads. Hand-rolling the
  // value mapping here is how the two drifted apart before.
  const lensEv = testEventExtractor(event, "test_result:v1");
  if (lensEv !== null) overlay.push("test_result:v1", lensEv);

  // Retention buffer (RC replay)
  buffer.observe(event, "test_result:v1");
});

// ── Tick loop (Brain + dashboard broadcast) ───────────────────────────────────
// TICK_MS is declared near the top: the recorded stream's speed check reads it at boot.

/** Highest ShadowEntry.seq already printed (see the shadow block below). */
let shadowLogCursor = -1;

setInterval(() => {
  // Calibration monitoring of `$F`: a failure here must cost the monitor, not the tick.
  // Logged once — a lens no window summary can be kept for fails every second.
  try {
    const views = (["coarse", "fine"] as const).flatMap((view) => {
      const lens = registry.getObserve("test_result:v1", view);
      const decl = registry.getForecast("test_result:v1", view);
      return lens !== undefined && decl !== undefined ? [{ view, lens, decl }] : [];
    });
    forecastMonitor.update(Date.now(), views);
  } catch (err) {
    if (!forecastMonitorFailed) {
      forecastMonitorFailed = true;
      console.warn(`[forecast-monitor] update failed (further failures are not logged): ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  // The recorded stream (ROADMAP C23): the events whose time has come go into the buffer — the one the live
  // view reads — and the tick carries the virtual time, so the view asks what prow-replay.ts asked at that
  // grid boundary. No per-agent window exists for it, so the Brain reads an empty snapshot and judges nothing.
  let snapshot: ReturnType<typeof adapter.snapshot>;
  if (prowLive !== undefined) {
    const vnow = prowLive.virtualNow(Date.now());
    prowLive.advanceTo(vnow, (e) => buffer.observe(e, "test_result:v1"));
    const newly = prowPersistence?.advanceTo(vnow) ?? [];
    for (const a of newly) {
      const h = a.history !== undefined && persistHistory !== undefined ? ` · history ${a.history.fails}/${a.history.runs} failed (${flakyTag(a.history, persistHistory.runs, persistHistory.quietMax)})` : "";
      console.log(`[persistence] ${a.job} · ${a.testId} (builds ${a.firstBuildId} → ${a.buildId} at ${new Date(a.atMs).toISOString()})${h}`);
    }
    snapshot = { ts: vnow, agents: [], domains: [], touchedBitsThisTick: [] };
  } else if (liveIngestor !== undefined) {
    snapshot = { ts: Date.now(), agents: [], domains: [], touchedBitsThisTick: [] };
  } else {
    snapshot = adapter.snapshot();
  }
  brain.observe(snapshot);
  const decisions = brain.decide();
  if (coarseReplayTrigger !== undefined) {
    const livePkg = dashboard.livePackage(snapshot.ts);
    if (livePkg !== null) decisions.push(...coarseReplayTrigger.evaluate(livePkg));
  }
  // Replay packages are sent AFTER this tick's decisions (see the broadcast at
  // the bottom): a replay is the answer to a replayRequest, and the SSE
  // decisions channel used to deliver the answer before the request that
  // asked for it (2026-09-27 review, finding 6a).
  const replays: SnapshotPackage[] = [];

  if (decisions.length > 0) {
    for (const d of decisions) {
      console.log(`[brain] ${d.type}: ${d.reason}`);
      // RC replayRequest: re-observe the retention buffer at the proposed fine window
      if (d.type === "replayRequest" && d.qProposal) {
        const proposedParams = d.qProposal.params as Record<string, unknown> & {
          window_ms?: number;
          fromTs?: number;
          toTs?: number;
        };
        // A Brain proposing an unusable lens must cost that Brain its proposal,
        // not cost everyone the process. registry.set validates observe-layer
        // writes (lens.ts's rulebook) and throws, and this call sits inside the
        // tick's setInterval callback, where an escaping exception reaches
        // uncaughtException and terminates the server. Rejecting the one
        // decision keeps every other failure loud: this catch is scoped to
        // applying a proposal, not wrapped around the tick.
        //
        // This matters more once BRAIN_MODE=claude lands (ROADMAP L3): an LLM
        // Brain writing $Q is exactly the caller most likely to propose a lens
        // the rulebook refuses.
        //
        // A proposal without a span is refused rather than scored against
        // itself, as it once was: the declared comparison is "the span before
        // this one", and there is no "before" without a span — a self-referenced
        // package would carry a comparison no $Q row names (2026-10-14 (8)).
        // Refused BEFORE the write, so a refused request leaves $Q untouched
        // (2026-10-14 (9) review).
        if (proposedParams.fromTs === undefined || proposedParams.toTs === undefined) {
          console.warn(`[brain] replay REFUSED — no fromTs/toTs, so no preceding reference to compare against`);
          continue;
        }
        try {
          registry.set(d.qProposal.scope, proposedParams);
        } catch (err) {
          console.warn(
            `[brain] proposal REJECTED for ${d.qProposal.scope}: ` +
              `${err instanceof Error ? err.message : String(err)}`,
          );
          continue;
        }
        // Interval-specified replay (ROADMAP L2-2): re-observe only the segment
        // RuleBrain flagged, not the whole retention buffer. fromTs/toTs select
        // the segment; everything else in the proposal is the lens and is handed
        // over unchanged (lens.ts's contract) — rebuilding a `{ window_ms }`
        // literal here would silently drop the rest of the chain once L4 adds
        // group_by and the later stages.
        const { fromTs, toTs, ...lens } = proposedParams as typeof proposedParams & { fromTs: number; toTs: number };
        // Explicit reference lens (ROADMAP_BRIEF.md 2026-07-25 "参照レンズ設計"):
        // score the flagged interval against the equal-length interval
        // immediately before it, replayed through the same lens — a declared,
        // bounded, reproducible baseline instead of the implicit self-reference
        // that drifted as more history accumulated (the "late-firing coarse
        // dip" finding — an old burst window would retroactively re-cross the
        // threshold as quiet windows piled up and shrank the population stdDev).
        // The formula now lives in $Q[compare] and comparison.ts, shared with
        // /control/replay, the live view and the §A gate (2026-10-14 (8)).
        //
        // APPLYING the lens is inside the guard too, not just writing it
        // (2026-08-25 review). registry.set runs lens.ts's STATIC rulebook,
        // which by construction cannot see every reason a lens will fail:
        // agg_func:"median" over reference-zone-thinned events is legal to
        // declare and throws at aggregation time, because the weighting comes
        // from which events the buffer handed over, not from the lens. A throw
        // here still reaches uncaughtException from inside setInterval and
        // still takes the server down — the exact outcome the narrower guard
        // was written to prevent, one call further along.
        const scope = parseScope(d.qProposal.scope);
        let pkg;
        try {
          // C41: the `#regroup` replays get their own comparator when LIGHTHOUSE_ALL_PASS_NULL=1.
          pkg = replayComparator(scope.view, comparator, regroupComparator)
            .compare(buffer, lens, registry.getCompare(scope.target, scope.view) ?? {}, { fromTs, toTs });
        } catch (err) {
          console.warn(
            `[brain] replay FAILED for ${JSON.stringify(lens)} over [${fromTs}, ${toTs}]: ` +
              `${err instanceof Error ? err.message : String(err)}`,
          );
          continue;
        }
        if (!pkg.referenceUsable) {
          // Blindness, not quiet: the preceding interval fell outside retention
          // (or was empty), so no comparison was possible. Without this line an
          // empty tile list would read as "the replay found nothing wrong".
          console.warn(
            `[brain] replay reference UNUSABLE (no comparison possible) — ` +
            `requested [${fromTs}, ${toTs}]`,
          );
        } else if (pkg.referenceCoverage !== undefined && pkg.referenceCoverage < 0.5) {
          // Usable is not the same as adequate: a reference that is mostly
          // empty (the stream was stopped, or had only just started) scores
          // the replay against a handful of events. Say so — an empty tile
          // list here is weak evidence of quiet, not strong evidence of it.
          // 0.5 only decides when to log; nothing is scored differently.
          console.warn(
            `[brain] replay reference THIN — ${(pkg.referenceCoverage * 100).toFixed(0)}% of ` +
              `its windows held events (${pkg.globalStats.eventCount} events) — requested [${fromTs}, ${toTs}]`,
          );
        }
        console.log(`[brain] replay snapshot: ${pkg.tiles.length} tiles, span ${JSON.stringify(pkg.spanMs)}`);
        // C41: which groups were scored only because the all-pass null read them, and which dips it held back.
        for (const u of pkg.allPassNull?.units ?? []) {
          const held = u.suppressed.length > 0
            ? `; ${u.suppressed.length} window(s) with fewer than ${pkg.allPassNull!.minFailures} failures raised no tile (${u.suppressed.map((s) => `${s.failed} failed, z ${s.gateZ.toFixed(2)}`).join(", ")})`
            : "";
          console.log(`[brain] replay all-pass null: ${u.group ?? "(all)"} scored against ${u.referenceEvents} passes${held}`);
        }
        replays.push(pkg);
      }
    }
  }

  // Shadow log (ROADMAP L3). Printed as it arrives rather than only summarised
  // at exit, so a shadow run can be watched live next to the applied decisions
  // above. These are PROPOSALS: nothing here reached registry.set.
  if (shadowBrain !== undefined) {
    // Keyed on ShadowEntry.seq, not on an array index: the log is bounded and
    // trims from the front, so an index-based cursor would stop matching new
    // entries after the first trim and the channel would silently go quiet.
    for (const e of shadowBrain.getLog()) {
      if (e.seq <= shadowLogCursor || e.source !== "shadow") continue;
      const q = e.decision.qProposal ? ` ${JSON.stringify(e.decision.qProposal.params)}` : "";

      // §A division-of-labor gate (ROADMAP_BRIEF.md 2026-08-18 (5) §A):
      // rerouteSchema/quarantine name one agentId, and the curator already
      // judges per-agent shape once grouped — so check whether the data at
      // the decision's own snapshotTs actually backs the claim. Diagnostic
      // only here (shadow decisions are never applied), but it is exactly
      // the measurement needed before ever considering ClaudeBrain primary.
      const d = e.decision;
      const agentId = d.meta?.agentId;
      const snapshotTs = d.meta?.snapshotTs;
      if (
        (d.type === "rerouteSchema" || d.type === "quarantine") &&
        typeof agentId === "string" &&
        typeof snapshotTs === "number"
      ) {
        const coarseLens = registry.getObserve("test_result:v1", "coarse") ?? {};
        // Same reasoning as the replay guard above: this re-aggregates the
        // buffer through whatever lens $Q[observe]#coarse currently holds, so
        // a lens that only fails at aggregation time would take the tick down.
        // A gate that cannot run is not a gate that says "backed" — an
        // unevaluable claim is left un-gated and logged as such, rather than
        // being scored either way on no evidence.
        let backed: boolean;
        try {
          backed = isReroutedAgentBacked(
            buffer, gateComparator, coarseLens, registry.getCompare("test_result:v1", "coarse") ?? {}, agentId, snapshotTs,
          );
        } catch (err) {
          console.warn(
            `[shadow] (not applied, gate UNAVAILABLE) ${d.type}${q}: gate threw — ` +
              `${err instanceof Error ? err.message : String(err)}`,
          );
          continue;
        }
        if (!backed) {
          claudeBrainRef?.recordGateRejection();
          console.log(`[shadow] (not applied, GATE REJECTED — unbacked) ${d.type}${q}: ${d.reason}`);
          continue;
        }
        console.log(`[shadow] (not applied, gate: backed) ${d.type}${q}: ${d.reason}`);
        continue;
      }

      console.log(`[shadow] (not applied) ${d.type}${q}: ${d.reason}`);
    }
    const newest = shadowBrain.getLog().at(-1);
    if (newest !== undefined) shadowLogCursor = newest.seq;
  }

  dashboard.broadcast(snapshot, decisions);
  for (const pkg of replays) dashboard.broadcastReplay(pkg);
}, TICK_MS);

// ── Start ─────────────────────────────────────────────────────────────────────

const PORT = process.env.PORT !== undefined ? Number(process.env.PORT) : 3001;
if (!(Number.isInteger(PORT) && PORT >= 0 && PORT <= 65535)) {
  throw new Error(`PORT must be an integer in 0..65535, got "${process.env.PORT}"`);
}
if (LIGHTHOUSE_SOURCE === "mock") generator.start({ rate: 50 });
dashboard.start({ port: PORT });

const sourceLabel =
  LIGHTHOUSE_SOURCE === "mock"
    ? "Generator: 50 evt/s"
    : LIGHTHOUSE_SOURCE === "prow"
      ? "Source: recorded Prow stream"
      : "Source: live build ingest (POST /ingest/build)";
console.log(`[lighthouse] Phase 1 pilot running. ${sourceLabel}, profile: ${profile.name}`);
if (LIGHTHOUSE_SOURCE === "mock") console.log("[lighthouse] POST /demo/start?scenario=AR|CG|RC to run a scenario");
if (relativeBurst !== undefined) {
  console.log(
    `[lighthouse] LIGHTHOUSE_RELATIVE_BURST=1 — relative failure bursts (z=${relativeBurst.zThreshold}, trim ${relativeBurst.trimTop}, ` +
      `≥${relativeBurst.minFailures} failures, ≥${relativeBurst.minRefWindows} reference windows) also replay grouped. ${relativeBurst.basis}`,
  );
}
if (allPassNull !== undefined) {
  console.log(
    `[lighthouse] LIGHTHOUSE_ALL_PASS_NULL=1 — #${allPassNull.view} replays score all-pass references on the exact two-level null ` +
      `(≥${allPassNull.minFailures} failures for a tile, exact tail at every size). ${allPassNull.basis}`,
  );
}
