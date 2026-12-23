/**
 * RuleBrain — rule-based BrainAdapter (Phase 1 Step 6).
 *
 * Deterministic rules for the three pilot scenarios (AR/CG/RC).
 * Modeled on Minecraft's GameRuleBrain: stateful, tick-driven, proposals only.
 *
 * Rule thresholds live here (Brain code), not in $Q[schema]. A value is promoted
 * to $Q[schema] only if a second Brain implementation needs to read the same
 * threshold (PILOT_DATA.md §11, "Brain write surface"). The per-agent baseline
 * below is the prime candidate for that promotion (deferred to a follow-up).
 *
 * Thresholds are PER-AGENT and learned, not a single global bar. A global 0.80
 * sits only ~1.9σ above a legitimately-low-baseline agent (agent-B at 0.88, with
 * window σ≈0.04), so production noise crosses it ~2.6%/tick and produced spurious
 * regressions during quiet baseline (verified: ~30% of seeds fired falsely).
 * Instead each agent gets an EWMA baseline of its own healthy pass rate;
 * "regression" means a drop of BASELINE_DELTA below *that agent's* learned normal.
 * agent-B's low rate is its baseline, not a perpetual regression.
 * (See ROADMAP_BRIEF 2026-06-11 静穏テスト異議.)
 *
 * Three rules:
 *   AR  — agent pass rate drops under its threshold (learned baseline − delta, or the
 *          exact-tail line if lower; TAIL_ALPHA) for REGRESSION_TICKS → emit rerouteSchema proposal for that agent
 *   CG  — a domain's coverage gap persists for GAP_TICKS consecutive ticks
 *          → emit schemaUpdate proposal
 *   RC  — an agent pass rate briefly dips into [BRIEF_DIP_FLOOR, agentThreshold)
 *          then recovers above its threshold
 *          → emit replayRequest so RetentionBuffer is re-observed at fine window
 *          Rationale: the coarse live window averages away short dips; fine replay
 *          recovers the burst shape. Trigger on recovery (not on dip) so it fires
 *          exactly when the live view declares "all clear" — the moment that
 *          retroactive re-observation adds the most information.
 */

import type { BrainAdapter, BrainDecision } from "./brain-adapter.js";
import type { STSnapshot, AgentStats, DomainStats } from "./testor-adapter.js";
import type { QRegistry } from "./q-registry.js";

const SCHEMA_ID = "test_result:v1";

// ── Per-agent baseline (learned) ──────────────────────────────────────────────

const BASELINE_ALPHA = 0.05;         // EWMA weight for the learned baseline.
                                     // Long memory (half-life ≈ 13 ticks) so a real
                                     // regression cannot quickly drag the baseline down
                                     // with it. Baseline is additionally FROZEN while an
                                     // agent is below its threshold (see updateBaselines).
const BASELINE_DELTA = 0.10;         // regression threshold = learned baseline − this.
                                     // agent-C(0.95)→0.85, agent-B(0.88)→0.78. agent-B's
                                     // window noise (σ≈0.04) is >2σ from 0.78 → quiet.
                                     // Fallback only — if a registry is wired in, the live
                                     // value comes from $Q[schema:test_result:v1].baseline_delta
                                     // (ROADMAP L2-1). Kept as a constant so RuleBrain works
                                     // standalone (no registry) in tests and other callers.
export const TAIL_ALPHA = 2e-6;      // the threshold is also never closer to the baseline than
                                     // the pass count whose EXACT binomial lower tail under the
                                     // baseline, at THIS tick's window size n, is below TAIL_ALPHA:
                                     //   threshold = min(baseline − delta, (k*+1)/n),
                                     //   k* = largest k with P(X ≤ k | n, baseline) < TAIL_ALPHA.
                                     // A fixed delta is a fixed tail only at one event rate (at
                                     // ~32 evt/s instead of 50 the quiet false reroutes went from
                                     // 0.004/min to 0.37/min, 2026-09-27 review, finding 1).
                                     // C58 (2026-12-24): the earlier 3.5σ normal line sat at an
                                     // exact tail of ~1e-3, not 2.3e-4 (the binomial is skewed
                                     // near 1), and two consecutive ticks were not two samples —
                                     // a 5 s window read every 1 s holds the same failures for 5
                                     // ticks (the next tick was under the line 38% of the time).
                                     // Pure baseline fired on 34% of seeds over 600 s. TAIL_ALPHA
                                     // is a budget, not a fit: 0.1% false alarms per 600 s over
                                     // 4 agents, Šidák over the 480 non-overlapping 5 s windows.
                                     // Its cost: at n≈62 the line falls from 0.850 to 0.774 for
                                     // agent-A/C (0.736→0.645 B, 0.767→0.677 D). (ROADMAP_BRIEF
                                     // 2026-12-24.)
const WARMUP_TICKS = 10;             // ticks observed before an agent's threshold is trusted.
                                     // No AR/RC firing during warmup (no baseline yet).
const MIN_OBS_COUNT = 3;             // events required in a tick's window for that tick to
                                     // count toward baseline learning (ROADMAP L1-3, field
                                     // finding B4). Orthogonal to WARMUP_TICKS: warmup only
                                     // counts ticks, not whether each tick's window had enough
                                     // events to be a trustworthy sample of pass rate. Without
                                     // this, sparse/empty windows (eventCount low or 0) feed the
                                     // EWMA and can collapse the baseline toward whatever a thin
                                     // window happened to show.
const THRESHOLD_FLOOR = 0;           // absolute floor for the regression threshold (field
                                     // finding B5: relative thresholds need a floor). Pass rate
                                     // is a bounded measure [0,1], so additive baseline−delta is
                                     // the right threshold shape (unlike an unbounded/multiplicative
                                     // quantity), but it must not go negative when baseline itself
                                     // is already low — a negative threshold can never fire.

// ── Thresholds ──────────────────────────────────────────────────────────────

const REGRESSION_TICKS = 1;          // consecutive sub-threshold ticks before AR fires.
                                     // 1 since C58 (was 2): a 5 s window read every 1 s
                                     // re-reads the same failures, so a second tick is not a
                                     // second sample, and with the exact-tail line it only cost
                                     // latency. Over seeds 1–200, AR (agent-C 0.95→0.70) within
                                     // §10's 5 s: 2 ticks 61%, 1 tick 87% (the 3.5σ line before
                                     // C58: 93%). Pure-baseline false alarms: 2 ticks 0/200,
                                     // 1 tick 2/200 seeds. The per-agent threshold keeps a
                                     // low-baseline agent from false-firing (异议).
const REARM_TICKS = 3;               // consecutive healthy ticks before a rerouted agent can
                                     // be rerouted again. 1 (the old behaviour) let a single
                                     // noisy tick above threshold in the middle of one 30s
                                     // regression re-arm it, so AR rerouted agent-C twice for
                                     // one regression (2026-09-27 review, finding 5).
const GAP_THRESHOLD = 4;             // bits: gap larger than this triggers CG
const GAP_TICKS = 5;                 // gap must persist for N ticks

// RC: brief dip zone is [BRIEF_DIP_FLOOR, agentThreshold).
// Below BRIEF_DIP_FLOOR the dip is too severe (AR handles the sustained case);
// at/above the agent's threshold the agent is healthy. The trigger fires on
// *recovery* from the dip zone, not on entry — so the live view says "all clear"
// and we retroactively inspect the buffer to see what caused the dip.
const BRIEF_DIP_FLOOR = 0.40;        // absolute catastrophe floor: a drop this deep is too
                                     // severe to be a "brief dip" regardless of agent baseline
const DIP_REQUIRE_TICKS = 2;         // min consecutive ticks in dip zone to confirm a brief dip
                                     // guards against single-tick statistical noise (agent-B σ≈0.04)
const DIP_MAX_TICKS = 7;             // if dip persists > this many ticks, it is AR territory not RC.
                                     // 7 (not 4): a 2s burst seen through the 5s adapter window
                                     // depresses the windowed pass rate for ~6–7 ticks, and the
                                     // per-agent threshold widened the dip zone — a legitimate RC
                                     // burst now spans ~6 ticks. A genuinely sustained AR regression
                                     // does not recover, so it never reaches the RC recovery branch
                                     // regardless of this cap.
const REPLAY_FINE_WINDOW_MS = 1000;
const REPLAY_PADDING_MS = 5000;      // margin added on both sides of the tracked dip
                                     // interval before proposing it as replay fromTs/toTs
                                     // (ROADMAP L2-2). The coarse adapter window (5s) smears
                                     // the true burst, so the tick where RuleBrain *observes*
                                     // entry/recovery lags the actual burst edges — padding by
                                     // that same window keeps the interval from clipping it.

// ── RuleBrain ───────────────────────────────────────────────────────────────

export class RuleBrain implements BrainAdapter {
  /** EWMA of each agent's healthy pass rate. Frozen while the agent is below threshold. */
  private readonly agentBaseline = new Map<string, number>();
  /** Ticks observed per agent, for warmup gating. */
  private readonly agentObsCount = new Map<string, number>();

  /** Consecutive tick count per agent below regression threshold. */
  private readonly agentRegressionTicks = new Map<string, number>();
  /** Agents for which rerouteSchema has already been emitted (avoid spam). */
  private readonly rerouted = new Set<string>();
  /** Consecutive healthy ticks per rerouted agent, toward REARM_TICKS. */
  private readonly agentHealthyTicks = new Map<string, number>();

  /** Consecutive tick count per domain with coverage gap. */
  private readonly domainGapTicks = new Map<string, number>();
  /** Domains for which schemaUpdate has already been emitted. */
  private readonly gapAlerted = new Set<string>();

  /** Consecutive tick count per agent currently in the brief-dip zone. */
  private readonly agentDipTicks = new Map<string, number>();
  /** Agents with a confirmed brief dip (dipTicks in [DIP_REQUIRE_TICKS, DIP_MAX_TICKS]). */
  private readonly agentDipActive = new Set<string>();
  /** ts of the tick where each agent's current dip zone was first entered. */
  private readonly agentDipStartTs = new Map<string, number>();
  /** Agents for which replayRequest has already been emitted this session. */
  private readonly agentReplayEmitted = new Set<string>();

  private lastSnapshot: STSnapshot | null = null;
  private pendingDecisions: BrainDecision[] = [];

  constructor(private readonly registry?: QRegistry) {}

  /**
   * Current AR/RC threshold delta. Reads $Q[schema:test_result:v1].baseline_delta
   * when a registry is wired in (ROADMAP L2-1, "Brain write surface"); falls back
   * to the BASELINE_DELTA constant so RuleBrain works standalone.
   */
  private baselineDelta(): number {
    return this.registry?.getSchema(SCHEMA_ID)?.baseline_delta ?? BASELINE_DELTA;
  }

  observe(snapshot: STSnapshot): void {
    this.lastSnapshot = snapshot;
    this.pendingDecisions = [];
    // A tick with no events at all is blindness, not a reading: every domain
    // shows 0 bits covered and every rule would judge a stream that is not
    // there. /demo/stop produces exactly this, and CG answered it with a
    // schemaUpdate for all four domains (2026-09-27 review, finding 3c) — the
    // curator, at the same moment, correctly logged "reference UNUSABLE".
    // Judge nothing and FREEZE every counter (not reset): a gap or a dip that
    // was building before the outage is still building after it.
    if (snapshot.agents.every((a) => a.eventCount === 0)) return;
    this.updateBaselines(snapshot.agents);
    this.checkAR(snapshot.agents);
    this.checkCG(snapshot.domains);
    this.checkRC(snapshot.agents);
  }

  decide(): BrainDecision[] {
    return [...this.pendingDecisions];
  }

  describe(): string {
    return "RuleBrain v1 (AR/CG/RC rules)";
  }

  /**
   * Reset per-scenario DETECTION state so each scenario run can fire again
   * (e.g. RC in a second scenario). The learned per-agent baselines are
   * deliberately NOT cleared: an agent's normal pass rate is long-lived
   * knowledge, not per-scenario state. Clearing it would force a 10-tick
   * re-warmup on every /demo/start — longer than a scenario's baseline phase —
   * and re-seed the baseline from the anomaly itself, masking the regression.
   */
  reset(): void {
    this.agentRegressionTicks.clear();
    this.rerouted.clear();
    this.agentHealthyTicks.clear();
    this.domainGapTicks.clear();
    this.gapAlerted.clear();
    this.agentDipTicks.clear();
    this.agentDipActive.clear();
    this.agentDipStartTs.clear();
    this.agentReplayEmitted.clear();
    this.pendingDecisions = [];
  }

  // ── Per-agent baseline learning ───────────────────────────────────────────
  //
  // Each agent's healthy pass rate is tracked with an EWMA. The baseline is
  // FROZEN while the agent sits below its threshold, so a regression cannot drag
  // its own baseline down (which would silently re-normalize the regression and
  // suppress detection). During warmup the baseline is seeded/updated freely.

  private updateBaselines(agents: AgentStats[]): void {
    for (const a of agents) {
      // Validity gate (orthogonal to warmup): a tick whose window saw too few
      // events is not a trustworthy sample of this agent's pass rate — skip it
      // entirely rather than let a thin/empty window pull the EWMA around.
      if (a.eventCount < MIN_OBS_COUNT) continue;

      const obs = this.agentObsCount.get(a.agentId) ?? 0;
      const prev = this.agentBaseline.get(a.agentId);

      if (prev === undefined) {
        // First observation: seed the baseline with it.
        this.agentBaseline.set(a.agentId, a.passRate);
      } else if (obs < WARMUP_TICKS) {
        // Warmup: a plain running MEAN, not the EWMA. EWMA from a one-tick seed
        // keeps 0.95^10 ≈ 60% of its weight on that single first reading after
        // warmup, so one lucky tick set agent-A's baseline at 97.8% (true 95%)
        // and the threshold 1.7σ from its mean — the boot-time false reroutes
        // (2026-09-27 review, finding 1).
        this.agentBaseline.set(a.agentId, prev + (a.passRate - prev) / (obs + 1));
      } else {
        // Learn only from ticks within the effect-size band (baseline − delta), not from
        // everything above the firing line. The two were the same line until C58; the
        // exact-tail line sits further down (0.774 for agent-A/C at n≈62), and learning
        // down to it let a regression still filling the window drag its own baseline
        // with it (live AR, 200 ms ticks: 0.92 → 0.78, never fired).
        const healthy = a.passRate >= Math.max(prev - this.baselineDelta(), THRESHOLD_FLOOR);
        if (healthy) {
          this.agentBaseline.set(
            a.agentId,
            BASELINE_ALPHA * a.passRate + (1 - BASELINE_ALPHA) * prev,
          );
        }
        // else: below the band — freeze baseline.
      }
      this.agentObsCount.set(a.agentId, obs + 1);
    }
  }

  /**
   * Per-agent regression threshold = learned baseline − BASELINE_DELTA, floored
   * at THRESHOLD_FLOOR. Returns null while the agent is still in warmup
   * (threshold not yet trusted).
   */
  private thresholdFor(agentId: string, n: number): number | null {
    if ((this.agentObsCount.get(agentId) ?? 0) < WARMUP_TICKS) return null;
    const baseline = this.agentBaseline.get(agentId);
    return baseline === undefined ? null : this.thresholdAt(baseline, n);
  }

  /** min(baseline − delta, exact-tail line), floored — see TAIL_ALPHA for why both terms. */
  private thresholdAt(baseline: number, n: number): number {
    const line = Math.min(baseline - this.baselineDelta(), binomialTailLine(n, baseline, TAIL_ALPHA));
    return Math.max(line, THRESHOLD_FLOOR);
  }

  // ── AR: agent regression ──────────────────────────────────────────────────

  private checkAR(agents: AgentStats[]): void {
    for (const a of agents) {
      // Same validity gate as baseline learning: a thin window's pass rate is
      // not a reading, so it neither advances nor resets the regression count.
      if (a.eventCount < MIN_OBS_COUNT) continue;
      const threshold = this.thresholdFor(a.agentId, a.eventCount);
      if (threshold === null) continue; // warmup: no baseline to judge against yet

      if (a.passRate < threshold) {
        const ticks = (this.agentRegressionTicks.get(a.agentId) ?? 0) + 1;
        this.agentRegressionTicks.set(a.agentId, ticks);
        this.agentHealthyTicks.set(a.agentId, 0);

        if (ticks >= REGRESSION_TICKS && !this.rerouted.has(a.agentId)) {
          this.rerouted.add(a.agentId);
          const baseline = this.agentBaseline.get(a.agentId)!;
          this.pendingDecisions.push({
            type: "rerouteSchema",
            reason: `Agent ${a.agentId} pass rate ${(a.passRate * 100).toFixed(1)}% dropped below its learned baseline ${(baseline * 100).toFixed(1)}% (threshold ${(threshold * 100).toFixed(1)}%) for ${ticks} tick(s)`,
            qProposal: {
              scope: `schema:test_result:v1`,
              params: { reroute_agent: a.agentId, destination: "audit" },
            },
            meta: { agentId: a.agentId, passRate: a.passRate, baseline, threshold, ticks },
          });
        }
      } else {
        // Recovery: reset the tick count at once, but re-enable future alerts
        // only after REARM_TICKS healthy ticks in a row (hysteresis).
        this.agentRegressionTicks.set(a.agentId, 0);
        if (this.rerouted.has(a.agentId)) {
          const healthy = (this.agentHealthyTicks.get(a.agentId) ?? 0) + 1;
          this.agentHealthyTicks.set(a.agentId, healthy);
          if (healthy >= REARM_TICKS) {
            this.rerouted.delete(a.agentId);
            this.agentHealthyTicks.delete(a.agentId);
          }
        }
      }
    }
  }

  // ── CG: coverage gap ──────────────────────────────────────────────────────

  private checkCG(domains: DomainStats[]): void {
    for (const d of domains) {
      if (d.gap > GAP_THRESHOLD) {
        const ticks = (this.domainGapTicks.get(d.domain) ?? 0) + 1;
        this.domainGapTicks.set(d.domain, ticks);

        if (ticks >= GAP_TICKS && !this.gapAlerted.has(d.domain)) {
          this.gapAlerted.add(d.domain);
          this.pendingDecisions.push({
            type: "schemaUpdate",
            reason: `Coverage gap in domain "${d.domain}": ${d.coveredBits}/${d.requiredBits} bits covered, gap=${d.gap}, persisting for ${ticks} ticks`,
            qProposal: {
              scope: `schema:test_result:v1`,
              params: { coverage_alert_domain: d.domain, gap: d.gap },
            },
            meta: { domain: d.domain, coveredBits: d.coveredBits, requiredBits: d.requiredBits, ticks },
          });
        }
      } else {
        this.domainGapTicks.set(d.domain, 0);
        this.gapAlerted.delete(d.domain);
      }
    }
  }

  // ── RC: retroactive re-observation trigger ────────────────────────────────
  //
  // Fires when an agent's pass rate briefly dips into [BRIEF_DIP_FLOOR,
  // agentThreshold) and then recovers above its threshold. The dip-zone upper
  // bound is the same per-agent threshold AR uses; the lower bound is an absolute
  // catastrophe floor. The coarse live window smears the dip over several ticks;
  // the fine-window replay of the RetentionBuffer reveals the original burst shape.

  private checkRC(agents: AgentStats[]): void {
    for (const a of agents) {
      if (a.eventCount < MIN_OBS_COUNT) continue; // validity gate, as in checkAR
      const threshold = this.thresholdFor(a.agentId, a.eventCount);
      if (threshold === null) continue; // warmup

      const inDipZone =
        a.passRate >= BRIEF_DIP_FLOOR && a.passRate < threshold;

      if (inDipZone) {
        const ticks = (this.agentDipTicks.get(a.agentId) ?? 0) + 1;
        this.agentDipTicks.set(a.agentId, ticks);
        if (ticks === 1) {
          // First tick observed in the dip zone — anchor the replay interval here.
          this.agentDipStartTs.set(a.agentId, this.lastSnapshot!.ts);
        }

        if (ticks >= DIP_REQUIRE_TICKS && ticks <= DIP_MAX_TICKS) {
          // Confirmed brief dip (not noise, not AR-length)
          this.agentDipActive.add(a.agentId);
        } else if (ticks > DIP_MAX_TICKS) {
          // Sustained: not "brief" anymore — AR territory, cancel RC tracking
          this.agentDipActive.delete(a.agentId);
        }
      } else if (
        a.passRate >= threshold &&
        this.agentDipActive.has(a.agentId)
      ) {
        // Recovery from confirmed brief dip: emit replayRequest once per session
        this.agentDipTicks.set(a.agentId, 0);
        this.agentDipActive.delete(a.agentId);
        const dipStartTsForCleanup = this.agentDipStartTs.get(a.agentId);
        this.agentDipStartTs.delete(a.agentId);
        if (!this.agentReplayEmitted.has(a.agentId)) {
          this.agentReplayEmitted.add(a.agentId);
          // Interval-specified replay (ROADMAP L2-2): bound the re-observation to
          // the tracked dip interval (padded) instead of replaying the whole
          // retention buffer. dipStartTs is set the moment RuleBrain first noticed
          // the dip; the current tick (this.lastSnapshot.ts) is when it noticed
          // recovery. Both lag the true burst edges by up to one coarse window,
          // hence REPLAY_PADDING_MS on both sides.
          const dipStartTs = dipStartTsForCleanup ?? this.lastSnapshot!.ts;
          const fromTs = dipStartTs - REPLAY_PADDING_MS;
          const toTs = this.lastSnapshot!.ts + REPLAY_PADDING_MS;
          this.pendingDecisions.push({
            type: "replayRequest",
            reason: `Agent ${a.agentId} recovered from a brief pass-rate dip — requesting fine-window, per-agent re-observation to recover the burst shape averaged away by the coarse mixed window`,
            qProposal: {
              scope: "observe:test_result:v1#fine",
              // Two stages of the lens chain are being operated here, not one.
              // window_ms recovers the burst from time-averaging; group_by
              // recovers it from AGENT-averaging, which the narrower window
              // alone does not touch: one of four agents dropping to 0.20
              // still reads as (3×0.92 + 0.20)/4 ≈ 0.74 in the mixed stream —
              // about a quarter of the real depth, which is what left the dip
              // sitting on the detection threshold (ROADMAP_BRIEF.md
              // 2026-07-25). Scored inside its own group it is a 0.20 against
              // that agent's own ~0.95 baseline.
              //
              // align:"epoch" because this row REPLACES #fine's (index.ts
              // declares it on the epoch grid), and because the variogram null
              // reads lags between windows of separate replays, which only an
              // absolute grid lines up (ROADMAP_BRIEF.md 2026-10-14 (10)).
              params: {
                window_ms: REPLAY_FINE_WINDOW_MS,
                align: "epoch",
                group_by: ["agentId"],
                fromTs,
                toTs,
              },
            },
            meta: {
              agentId: a.agentId,
              targetWindowMs: REPLAY_FINE_WINDOW_MS,
              groupBy: ["agentId"],
              fromTs,
              toTs,
            },
          });
        }
      } else {
        // Below BRIEF_DIP_FLOOR (too severe) or healthy without active dip: reset state
        this.agentDipTicks.set(a.agentId, 0);
        this.agentDipActive.delete(a.agentId);
        this.agentDipStartTs.delete(a.agentId);
      }
    }
  }
}

/**
 * The pass rate a window of n events must fall below for its pass count to sit
 * in the exact binomial lower tail under rate p at level alpha (C58):
 * (k* + 1) / n, with k* the largest k such that P(X ≤ k | n, p) < alpha.
 * 0 when even k = 0 is not that rare (n too small to judge: never fires).
 * The pmf runs in log space so a large n does not underflow (1 − p)^n.
 */
export function binomialTailLine(n: number, p: number, alpha: number): number {
  if (n < 1 || p <= 0) return 0;
  if (p >= 1) return 1; // any failure is impossible under the baseline: only n passes is not rare
  const logRatio = Math.log(p / (1 - p));
  let logPmf = n * Math.log(1 - p); // k = 0
  let cdf = 0;
  for (let k = 0; k <= n; k++) {
    if (k > 0) logPmf += Math.log((n - k + 1) / k) + logRatio;
    cdf += Math.exp(logPmf);
    if (cdf >= alpha) return k / n; // k is the first count that is NOT rare: k* = k − 1
  }
  return 1;
}
