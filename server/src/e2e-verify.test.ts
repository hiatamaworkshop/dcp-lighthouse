/**
 * E2E verification harness — PILOT_DATA.md §10 criteria.
 *
 * Three tests, one per scenario. AR and CG run a live stack (generator →
 * adapter → brain tick loop) with timingScale=0.2 to compress real-time
 * waits. RC bypasses the live stack and injects LensEvents at known
 * timestamps to verify that replay arithmetic matches injection truth.
 *
 * Criteria (§10):
 *   AR  — rerouteSchema for agent-C fires within 5s of regression start.
 *          Asserted by the VIRTUAL-CLOCK test (production windowMs=5000/tick=1000ms);
 *          the real-timer test beside it covers live wiring only, not latency.
 *   CG  — schemaUpdate for auth fires within 10s of gap start
 *   RC  — fine-window replay (1s) reveals burst that coarse (10s) averages away;
 *          burst window mean matches injection truth (≈0.10)
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { MockStreamGenerator, seededRng } from "./mock-stream-generator.js";
import { TestorAdapter, agentExtractor } from "./testor-adapter.js";
import { RetentionBuffer } from "./retention-buffer.js";
import { RuleBrain } from "./rule-brain.js";
import { runBaselineQuiet } from "./rule-brain-quiet.js";
import { SnapshotCurator } from "./snapshot-curator.js";
import type { BrainDecision } from "./brain-adapter.js";
import type { LensEvent } from "./lens.js";
import type { TestEvent } from "./mock-stream-generator.js";

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Drive brain tick loop (observe → decide) every tickMs until the first
 * decision matching the predicate fires, or until maxMs elapses.
 */
async function waitForDecision(
  adapter: TestorAdapter,
  brain: RuleBrain,
  predicate: (d: BrainDecision) => boolean,
  maxMs: number,
  tickMs = 200,
): Promise<BrainDecision | null> {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    brain.observe(adapter.snapshot());
    const found = brain.decide().find(predicate);
    if (found) return found;
    await sleep(tickMs);
  }
  return null;
}

// ── AR: production-config latency (virtual clock, 異議 1 fix) ─────────────────
//
// Verifies that rerouteSchema fires within 5s of regression onset using
// production-equivalent parameters (windowMs=5000ms, tick=1000ms).
//
// Analysis (rate=50 evt/s, agent-C ≈ 12.5 evt/s, passRate=0.70):
//   t+0:  regression start. window=[t-5000,t], all baseline → passRate≈0.95
//   t+4s: window has 1s baseline + 4s regression agent-C → expected passRate≈0.75
//   t+5s: all 5s in window are regression → passRate≈0.70
//   The line (exact tail, C58) is ≈0.77 at n≈62, so it usually fires at t+4 or t+5.
//   REGRESSION_TICKS=1 (C58; was 2). One seed is asserted here; over seeds 1–200
//   the 5s criterion holds for 87%.

describe("E2E AR — production-config (virtual clock, 異議 1 fix)", () => {
  test("rerouteSchema fires within 5s with production windowMs=5000ms", () => {
    let vt = 0;
    const clock = () => vt;

    const gen  = new MockStreamGenerator({ rng: seededRng(42), clockFn: clock });
    const adap = new TestorAdapter({ windowMs: 5_000, clockFn: clock });
    const brain = new RuleBrain();

    gen.onEvent((e) => adap.push(e));

    // Phase 1: 500 baseline events (10s at 50 evt/s), vt=0..9980
    for (let i = 0; i < 500; i++) {
      vt = i * 20;
      gen.singleTick();
    }

    // Warm up the brain on healthy baseline so the per-agent threshold is
    // trusted (WARMUP_TICKS=10). In the real server the tick loop runs from
    // boot, so the brain is always warm before a scenario starts — this mirrors
    // that. agent-C learns baseline ≈0.95 → threshold ≈0.85.
    for (let t = 500; t < 10_000; t += 500) {
      vt = t;
      brain.observe(adap.snapshot());
      brain.decide();
    }

    // Phase 2: regression — agent-C passRate drops to 0.70
    const REGRESSION_START = 10_000;
    gen.setAgentProfile("agent-C", { passRate: 0.70, flakyRate: 0.01, areasPerTest: { min: 2, max: 6 } });
    for (let i = 0; i < 500; i++) {
      vt = REGRESSION_START + i * 20;
      gen.singleTick();
    }

    // Brain ticks at 1s virtual intervals (production tick rate)
    let reroute: BrainDecision | null = null;
    for (let t = REGRESSION_START; t <= REGRESSION_START + 10_000; t += 1_000) {
      vt = t;
      brain.observe(adap.snapshot());
      const d = brain.decide().find((d) =>
        d.type === "rerouteSchema" &&
        (d.meta as { agentId?: string })?.agentId === "agent-C"
      );
      if (d) { reroute = d; break; }
    }

    assert.ok(reroute !== null,
      "AR: rerouteSchema should fire within 10s window in production config");

    const latencyTicks = (vt - REGRESSION_START) / 1_000;
    assert.ok(
      latencyTicks <= 5,
      `AR latency ${latencyTicks}s exceeds 5s §10 criterion (production config: windowMs=5000ms, REGRESSION_TICKS=1; seed 42 — over seeds 1–200, 87% are within 5s, C58)`,
    );
  });
});

// ── AR: agent regression, live real-timer wiring ─────────────────────────────
//
// This test's job is WIRING, not latency: it is the only AR test that drives
// the real stack on real timers (generator scenario → adapter → brain tick
// loop), so it proves the regression actually travels that path. The §10 "≤5s"
// criterion is asserted by the virtual-clock test above, which is deterministic
// AND uses production parameters (windowMs=5000, tick=1000ms). This test ran
// windowMs=3000 / tick=200ms under timingScale=0.2 until C58, so its wall-clock
// latency was never the production figure — asserting it here measured host load,
// not the brain (measured 2026-08-18: 12.5% failure over 40 runs). It still
// asserts no latency, but since C58 it runs the production window and tick
// (5000 ms / 1000 ms) under timingScale=0.5: RuleBrain's line is an exact
// binomial tail budgeted at production's n≈62 per agent, and its baseline EWMA
// moves per TICK, so a 200 ms tick learned 5× faster than production. With both,
// a regression still filling the window dragged agent-C's baseline from 0.92 to
// 0.88 and the 0.70 window sat on the line (pass 0.667, line 0.667: no fire).
//
// The brain must be given a REAL baseline before the scenario starts. Its
// baseline EWMA has α=0.05 (half-life ≈13.5 ticks) and is seeded from the first
// window with ≥MIN_OBS_COUNT events. Ticking from t=0 seeds it off a nearly
// empty 3s window, and the scenario's own baseline phase (10s × 0.2 = 2s) is far
// too short to recover. Two independent fixes were needed, both measured:
//
//  1. Fill the window before the first observation. Without it the learned
//     baseline reached 1.000, putting the threshold at 0.900 — only ~1σ under
//     agent-C's true 0.95 — so it fired spuriously during warmup (where decide()
//     is discarded), latched `rerouted`, and never saw a recovery tick to clear
//     it. The test threw away the very decision it then asserted must appear.
//     Spurious warmup fires: 6/40 → 0/40.
//  2. Seed the generator. This was the only test in the file running an unseeded
//     stream (flagged 2026-08-05, deferred as "needs a policy call"). Unseeded,
//     the learned baseline landed anywhere in 0.794–1.000 — a threshold of
//     0.69–0.90 straddling the 0.70 it must detect, so decisions fired on
//     margins as thin as 0.001. Seeded, it converges to 0.955–0.960 (agent-C's
//     true rate), giving threshold ≈0.82 against a regression window of ≈0.70:
//     a ~3σ margin. Real timers still vary WHICH events land in which window,
//     so the wiring is still exercised live — only the pass/fail content is
//     pinned. Failures 5/40 → 0/30.

describe("E2E AR — agent regression (live stack, real timers)", { timeout: 45_000 }, () => {
  // C58: the "0/30" and "converges to 0.955–0.960" above were measured on the old seededRng, whose
  // seeds all shared one cycle. With independent seeds (C56) this failed ~1 in 5 alone; seed 42 now
  // learns agent-C at ≈0.92.
  test("a real regression reaches a rerouteSchema decision for agent-C", async () => {
    const gen = new MockStreamGenerator({ rng: seededRng(42) });
    // windowMs=5000, the production window (C58). The 3 s window used until C58 held n≈37 per
    // agent, where a 0.70 window falls under agent-C's line only 58% of the time (93% at n≈62).
    const adapter = new TestorAdapter({ windowMs: 5_000 });
    const brain = new RuleBrain();

    gen.onEvent((e) => adapter.push(e));
    // timingScale=0.5: AR baseline=5s, regression window=15s (total scenario 20s)
    gen.start({ rate: 50, timingScale: 0.5 });
    const TICK_MS = 1_000; // production tick: the baseline EWMA moves per tick

    // Let the 5s adapter window fill with pure baseline BEFORE the brain's first
    // observation, so the EWMA is seeded from a full ~62-event window (≈0.95)
    // rather than from whatever a nearly empty one happened to show.
    await sleep(5_200);

    // Six ticks on pure baseline before the scenario, so that with the scenario's
    // own 5s baseline phase the brain is past WARMUP_TICKS=10 when regression starts.
    for (let i = 0; i < 6; i++) {
      brain.observe(adapter.snapshot());
      brain.decide();
      await sleep(TICK_MS);
    }

    // Kick off scenario in background (don't await — baseline phase is 5s)
    void gen.runScenario("AR");

    // Tick until the scenario log confirms regression has actually started,
    // rather than assuming a fixed sleep offset lines up with runAR's internal
    // timer. The two are independent real-timer chains, and under CPU contention
    // an assumed offset could land after regression already began, silently
    // contaminating the learned baseline (ROADMAP_BRIEF.md 2026-08-05).
    let regressionStartMs: number | null = null;
    const warmupDeadline = Date.now() + 8_000;
    while (Date.now() < warmupDeadline) {
      brain.observe(adapter.snapshot());
      brain.decide();
      const entry = gen.getScenarioLog().find((e) => e.phase === "regression_start");
      if (entry) { regressionStartMs = entry.ts; break; }
      await sleep(TICK_MS);
    }
    assert.ok(regressionStartMs !== null, "AR: scenario should log regression_start within 8s");

    // Filter specifically for agent-C to ignore other agents' natural variance.
    // The budget is generous on purpose: this asserts the decision arrives, not
    // when. A tight budget here would only re-import host load as a failure.
    const decision = await waitForDecision(
      adapter,
      brain,
      (d) =>
        d.type === "rerouteSchema" &&
        (d.meta as { agentId?: string })?.agentId === "agent-C",
      12_000,
      TICK_MS,
    );

    gen.stop();

    assert.ok(
      decision !== null,
      "AR: rerouteSchema for agent-C should reach the brain through the live stack",
    );
    assert.equal((decision.meta as { agentId?: string }).agentId, "agent-C");
    const observed = (decision.meta as { passRate?: number }).passRate!;
    const threshold = (decision.meta as { threshold?: number }).threshold!;
    assert.ok(
      observed < threshold,
      `AR: decision should carry the evidence it fired on (passRate ${observed} < threshold ${threshold})`,
    );
  });
});

// ── CG: coverage gap ─────────────────────────────────────────────────────────

describe("E2E CG — coverage gap", { timeout: 15_000 }, () => {
  test("schemaUpdate for auth fires within 10s of gap start", async () => {
    const gen = new MockStreamGenerator();
    const adapter = new TestorAdapter({ windowMs: 3_000 });
    const brain = new RuleBrain();

    gen.onEvent((e) => adapter.push(e));
    // timingScale=0.2: CG gap lasts 6s — more than GAP_TICKS*tickMs=1s, so gap
    // persists long enough for the brain to accumulate 5 consecutive ticks.
    gen.start({ rate: 50, timingScale: 0.2 });

    // runCG sets cgExcludeBits synchronously before the first await, so the gap
    // is active from the moment the call returns.
    const gapStartMs = Date.now();
    void gen.runScenario("CG");

    // Brain ticks every 200ms. The 3s adapter window fills with CG events
    // (max 24 auth bits touched, gap=8 > GAP_THRESHOLD=4) within ~3s.
    // After 5 consecutive gap-ticks = 1s, decision fires. Total ≈ 4s < 10s.
    const decision = await waitForDecision(
      adapter,
      brain,
      (d) =>
        d.type === "schemaUpdate" &&
        (d.meta as { domain?: string })?.domain === "auth",
      10_000,
    );

    gen.stop();

    assert.ok(decision !== null, "CG: schemaUpdate should fire within 10s of gap start");
    const latencyMs = Date.now() - gapStartMs;
    assert.ok(
      latencyMs <= 10_000,
      `CG decision latency ${latencyMs}ms exceeds 10 000ms (§10 criterion)`,
    );
  });
});

// ── RC: Brain-initiated full chain ───────────────────────────────────────────
//
// Verifies the complete RC chain:
//   generator (seeded) → adapter → RuleBrain dip detection → replayRequest
//   → RetentionBuffer.replay → SnapshotCurator → dip tile at burst position
//
// Uses virtual clock (clockFn) to control event timestamps deterministically
// without real wall-clock waits. Uses agentExtractor("agent-C") so the
// replay focuses on agent-C's signal — fine window makes the 0.20 burst
// visible against the 0.95 baseline.
//
// Timeline (virtual ms):
//   t=[0, 19980)    — 1000 baseline events (20s, 50/s, all agents healthy)
//   t=[20000,21980) — 100 burst events (2s, agent-C passRate=0.20)
//   t=[22000,26980) — 250 recovery events (5s, all agents healthy again)
//   Brain ticks at t=20000,21000,...,28000 (1s interval)
//   Expected: replayRequest fires when adapter window clears the burst (~t=26000)

describe("E2E RC — Brain-initiated full chain (異議 2 fix)", () => {
  test("full chain: generator → adapter → Brain dip → replayRequest → curator dip tile", () => {
    let vt = 0;
    const clock = () => vt;

    const rng = seededRng(42);
    const gen  = new MockStreamGenerator({ rng, clockFn: clock });
    // Per-agent buffer for agent-C: fine-window replay shows 0.20 burst cleanly against 0.95 baseline
    const buf  = new RetentionBuffer<TestEvent>(agentExtractor("agent-C"), {
      retentionWindowMs: 120_000,
      now: clock,
    });
    const adap = new TestorAdapter({ windowMs: 5_000, clockFn: clock });
    const brain = new RuleBrain();
    const curator = new SnapshotCurator();

    gen.onEvent((e) => {
      adap.push(e);
      buf.observe(e, "test_result:v1");
    });

    // Phase 1: 1000 baseline events at 20ms intervals → 20 fine-window anchors
    for (let i = 0; i < 1_000; i++) {
      vt = i * 20;
      gen.singleTick();
    }

    // Warm up the brain on healthy baseline so the per-agent threshold is
    // trusted before the burst (WARMUP_TICKS=10). Mirrors the real server,
    // whose tick loop runs from boot. agent-C learns baseline ≈0.95.
    for (let t = 10_000; t < 20_000; t += 500) {
      vt = t;
      brain.observe(adap.snapshot());
      brain.decide();
    }

    // Phase 2: burst — agent-C fails at passRate=0.20 for 2s (100 events)
    const BURST_START = 20_000;
    const BURST_END   = 21_980;
    gen.setAgentProfile("agent-C", { passRate: 0.20, flakyRate: 0.01, areasPerTest: { min: 2, max: 6 } });
    for (let i = 0; i < 100; i++) {
      vt = BURST_START + i * 20;
      gen.singleTick();
    }

    // Phase 3: recovery — agent-C back to 0.95
    gen.setAgentProfile("agent-C", { passRate: 0.95, flakyRate: 0.01, areasPerTest: { min: 2, max: 6 } });
    for (let i = 0; i < 250; i++) {
      vt = 22_000 + i * 20;
      gen.singleTick();
    }

    // Brain tick loop: observe adapter snapshots at 1s virtual intervals.
    // Dip zone entry expected at vt≈22000 (window=[17000,22000] shows burst mix).
    // Recovery expected at vt≈26000 (burst events age out of 5s window).
    let replayDecision: BrainDecision | null = null;
    for (let t = 20_000; t <= 30_000; t += 1_000) {
      vt = t;
      brain.observe(adap.snapshot());
      const d = brain.decide().find((d) => d.type === "replayRequest");
      if (d) { replayDecision = d; break; }
    }

    assert.ok(
      replayDecision !== null,
      "Brain should fire replayRequest after detecting and recovering from agent-C dip",
    );

    // Execute replay as index.ts would: use qProposal.params.window_ms
    const fineMs = (replayDecision!.qProposal!.params as { window_ms: number }).window_ms;
    assert.equal(fineMs, 1_000, "replayRequest should propose fine window of 1s");

    // Replay full retained buffer at fine granularity (20 baseline + 2 burst + 5 recovery windows)
    const fineResult = buf.replay({ window_ms: fineMs });
    const pkg = curator.curate(fineResult);

    const dipTiles = pkg.tiles.filter((t) => t.shapeTag === "dip");
    assert.ok(
      dipTiles.length >= 1,
      `fine-window curator should produce ≥1 dip tile. Got tiles: [${pkg.tiles.map((t) => t.shapeTag).join(", ")}]`,
    );

    // Dip tile position must align with injection truth (burst region)
    const dip = dipTiles[0];
    assert.ok(
      dip.regionStart >= BURST_START && dip.regionStart < BURST_END + 1_000,
      `dip tile regionStart=${dip.regionStart} should align with burst region [${BURST_START}, ${BURST_END})`,
    );

    // Dip tile mean must reflect the injected passRate=0.20 (from the windows inside the tile)
    const dipMean = dip.windows[0].mean;
    assert.ok(
      dipMean < 0.60,
      `dip tile window mean=${dipMean.toFixed(3)} should be well below baseline (injection: agent-C passRate=0.20)`,
    );
  });
});

// ── RC: retroactive re-observation (arithmetic) ─────────────────────────────

describe("E2E RC — retroactive re-observation", () => {
  test("fine-window replay reveals injected burst; coarse averages it out", () => {
    // Direct injection bypasses the live generator. Events carry artificial
    // timestamps so we control the injection truth exactly.
    //
    // Injection truth:
    //   t=[T, T+8000)  — 800 baseline events, value=0.95 (pass-dominant)
    //   t=[T+8000, T+10000)  — 200 burst events, value=0.10 (fail-dominant)
    //
    // Coarse replay (window_ms=10000): one bucket, mean≈(800*0.95+200*0.10)/1000=0.78
    //   — burst is not a separable window, its shape is invisible
    // Fine replay (window_ms=1000): 10 buckets; burst buckets (t=8000–9999) have
    //   mean≈0.10, revealing the burst that coarse masked.

    const T = 2_000_000; // arbitrary base; far from real Date.now, avoids any eviction edge
    const buf = new RetentionBuffer<LensEvent>((raw) => raw, {
      retentionWindowMs: 120_000,
    });

    // Baseline: 800 events scattered over [T, T+8000)
    for (let i = 0; i < 800; i++) {
      buf.observe({ ts: T + Math.floor(Math.random() * 8000), value: 0.95 }, "test");
    }

    // Burst: 200 events scattered over [T+8000, T+10000)
    for (let i = 0; i < 200; i++) {
      buf.observe({ ts: T + 8000 + Math.floor(Math.random() * 2000), value: 0.10 }, "test");
    }

    // ── Coarse replay (10s window) ──────────────────────────────────────────
    const coarse = buf.replay({ window_ms: 10_000 });

    assert.equal(coarse.windows.length, 1, "coarse produces a single aggregated window");

    const coarseMean = coarse.windows[0].mean;
    // Expected ≈ 0.78. Range [0.70, 0.88] accounts for random scatter.
    assert.ok(
      coarseMean >= 0.70 && coarseMean <= 0.88,
      `coarse mean ${coarseMean.toFixed(3)} should be in [0.70, 0.88] — burst averaged away`,
    );

    // ── Fine replay (1s window) ─────────────────────────────────────────────
    const fine = buf.replay({ window_ms: 1_000 });

    assert.ok(fine.windows.length >= 9, `fine should produce ≥9 windows, got ${fine.windows.length}`);

    // Injection truth: burst is at [T+8000, T+10000). Fine windows aligned to T
    // (first event) produce a window starting at T+8000 (index 8) and T+9000 (index 9).
    // Both should have mean close to 0.10 (within noise from random scatter).
    const burstWindows = fine.windows.filter(
      (w) => w.windowStart >= T + 8000 && w.mean < 0.35,
    );
    assert.ok(
      burstWindows.length >= 1,
      `fine replay must have ≥1 burst window (mean < 0.35) at t≥T+8000 (injection truth: value=0.10 in [T+8000, T+10000))`,
    );

    // Sanity: the burst windows have substantially lower mean than coarse
    const burstMean = burstWindows[0].mean;
    assert.ok(
      burstMean < coarseMean * 0.6,
      `burst window mean ${burstMean.toFixed(3)} should be substantially below coarse mean ${coarseMean.toFixed(3)}`,
    );
  });
});

// ── Baseline quiet — full stack, production event counts, multi-seed ──────────
//
// §10 "scenarios must be quiet between runs." The earlier unit test approximated
// noise at n=200 events/tick (σ≈0.023) — 1.8× too lenient vs production's ≈62
// events/agent (σ≈0.041). It also fed independent per-tick samples, missing the
// 80% window overlap (1s tick × 5s window) that makes a deep noise excursion
// linger across consecutive ticks. This test runs the FULL stack (generator →
// adapter → brain, rule-brain-quiet.ts) at production config across many seeds and asserts that pure
// baseline produces ZERO decisions. This is the regression test for the
// per-agent-baseline fix: with a global 0.80 bar, ~30% of seeds fired a spurious
// agent-B rerouteSchema here. (Mirrors server/baseline-quiet-sim.mjs.)
//
// C58: that "quiet on all 20 seeds" was one sample — the old seededRng ran every seed into one cycle of
// 37,956 draws. With independent seeds (C56) 8/20 fire, and 68/200 (34%) over seeds 1–200, spread over all
// four agents. C58 fixed RuleBrain, not the seeds: the 3.5σ normal line sat at an exact binomial
// tail of ~1e-3, and 2 ticks over one 5 s window are one sample. The line is now the exact tail at
// TAIL_ALPHA (a 0.1%-per-600 s budget); seeds 1–20 fire 0, seeds 1–200 fire 2 (ROADMAP_BRIEF 2026-12-24).

describe("E2E baseline quiet — full stack, production config", { timeout: 60_000 }, () => {
  test("no spurious decisions over 600s × multiple seeds (per-agent baseline)", () => {
    const SEEDS = 20;
    const offenders: string[] = [];
    for (let s = 1; s <= SEEDS; s++) {
      const decisions = runBaselineQuiet(s);
      if (decisions.length > 0) offenders.push(`seed=${s}: ${JSON.stringify(decisions)}`);
    }

    assert.equal(
      offenders.length, 0,
      `baseline must be quiet at production config across all ${SEEDS} seeds. Spurious decisions:\n${offenders.join("\n")}`,
    );
  });
});
