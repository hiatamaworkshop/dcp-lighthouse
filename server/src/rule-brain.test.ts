/**
 * RuleBrain unit tests (Phase 1 Step 6).
 *
 * Verifies AR / CG / RC rule logic with synthetic snapshots.
 * No live generator or timers — snapshots are fed directly.
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { RuleBrain, binomialTailLine, TAIL_ALPHA } from "./rule-brain.js";
import { seededRng } from "./mock-stream-generator.js";
import { QRegistry } from "./q-registry.js";
import type { STSnapshot, AgentStats, DomainStats } from "./testor-adapter.js";

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeAgent(agentId: string, passRate: number, eventCount = 100): AgentStats {
  return { agentId, passRate, flakyRate: 0, eventCount };
}

function makeDomain(domain: string, gap: number): DomainStats {
  return { domain, coveredBits: 32 - gap, requiredBits: 32, gap };
}

function makeSnapshot(agents: AgentStats[], domains: DomainStats[] = []): STSnapshot {
  return { ts: Date.now(), agents, domains, touchedBitsThisTick: [] };
}

/** Feed N identical snapshots to the brain and return all decisions. */
function feedN(brain: RuleBrain, snap: STSnapshot, n: number) {
  const all = [];
  for (let i = 0; i < n; i++) {
    brain.observe(snap);
    all.push(...brain.decide());
  }
  return all;
}

/**
 * Establish a healthy per-agent baseline before a regression/dip scenario.
 * Per-agent thresholds (baseline − δ) require WARMUP_TICKS=10 healthy
 * observations before AR/RC fire; feed a margin over that.
 */
const WARMUP = 12;
function warmup(brain: RuleBrain, agents: AgentStats[], ticks = WARMUP) {
  feedN(brain, makeSnapshot(agents), ticks);
}

// ── AR rule ──────────────────────────────────────────────────────────────────

describe("RuleBrain — AR rule (per-agent baseline)", () => {
  test("rerouteSchema fires on the first tick below the line, and only once", () => {
    const brain = new RuleBrain();
    // Establish baseline ~0.95 → threshold ~0.85 at n=100
    warmup(brain, [makeAgent("agent-C", 0.95)]);
    const snap = makeSnapshot([makeAgent("agent-C", 0.70)]); // 0.70 < 0.85

    brain.observe(snap); // REGRESSION_TICKS=1 (C58)
    const d = brain.decide().find((d) => d.type === "rerouteSchema");
    assert.ok(d, "rerouteSchema should fire on the 1st sub-threshold tick");
    assert.equal((d!.meta as { agentId: string }).agentId, "agent-C");
    assert.equal(feedN(brain, snap, 3).filter((x) => x.type === "rerouteSchema").length, 0, "no repeat");
  });

  test("low-baseline agent does NOT fire just for being below the global 0.80", () => {
    // The core of the 静穏 fix: agent-B's 0.88 is its baseline, not a regression.
    // threshold ≈ 0.78, so steady 0.88 never fires.
    const brain = new RuleBrain();
    const snap = makeSnapshot([makeAgent("agent-B", 0.88)]);
    const decisions = feedN(brain, snap, 30);
    assert.equal(
      decisions.filter((d) => d.type === "rerouteSchema").length, 0,
      "a steady low-baseline agent must not be flagged as regressing",
    );
  });

  test("rerouteSchema does not fire while the agent stays at its baseline", () => {
    const brain = new RuleBrain();
    const snap = makeSnapshot([makeAgent("agent-A", 0.95)]);
    const decisions = feedN(brain, snap, 30);
    assert.equal(decisions.filter((d) => d.type === "rerouteSchema").length, 0);
  });

  test("rerouteSchema fires only once per regression (no spam)", () => {
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)]);
    const decisions = feedN(brain, makeSnapshot([makeAgent("agent-C", 0.70)]), 10);
    const reroutes = decisions.filter((d) => d.type === "rerouteSchema");
    assert.equal(reroutes.length, 1, "should fire exactly once per regression session");
  });

  test("rerouteSchema re-arms after recovery", () => {
    const brain = new RuleBrain();
    const low = makeSnapshot([makeAgent("agent-C", 0.70)]);
    const high = makeSnapshot([makeAgent("agent-C", 0.95)]);
    warmup(brain, [makeAgent("agent-C", 0.95)]);
    // Trigger regression
    feedN(brain, low, 3);
    // Recovery (baseline updates resume, stays ~0.95)
    feedN(brain, high, 3);
    // Second regression: should fire again
    const decisions = feedN(brain, low, 3);
    assert.ok(decisions.some((d) => d.type === "rerouteSchema"), "should re-arm after recovery");
  });

  test("no AR firing during warmup (baseline not yet trusted)", () => {
    const brain = new RuleBrain();
    // Drop immediately, before WARMUP_TICKS=10 — threshold is null, nothing fires.
    const decisions = feedN(brain, makeSnapshot([makeAgent("agent-C", 0.30)]), 8);
    assert.equal(
      decisions.filter((d) => d.type === "rerouteSchema").length, 0,
      "regression must not fire before the agent's baseline is established",
    );
  });
});

// ── Baseline validity gate + threshold floor (ROADMAP L1-3) ──────────────────

describe("RuleBrain — baseline validity gate (low-count ticks don't corrupt baseline)", () => {
  test("thin windows (eventCount below MIN_OBS_COUNT) do not move the learned baseline", () => {
    const brain = new RuleBrain();
    // Establish a solid baseline ~0.95 with full-count ticks.
    warmup(brain, [makeAgent("agent-C", 0.95, 100)]);
    // Flood with thin, noisy windows (eventCount=1, passRate=0) that would
    // collapse the baseline via the EWMA if not gated out.
    feedN(brain, makeSnapshot([makeAgent("agent-C", 0.0, 1)]), 50);
    // A healthy, full-count tick at the original baseline should not register
    // as a regression — if the thin windows had leaked in, threshold would
    // have collapsed toward 0 and this could misbehave in either direction,
    // but the direct check is: still-healthy passRate stays clear of AR.
    const decisions = feedN(brain, makeSnapshot([makeAgent("agent-C", 0.95, 100)]), 2);
    assert.equal(
      decisions.filter((d) => d.type === "rerouteSchema").length, 0,
      "baseline should still reflect the original ~0.95 healthy rate, not be dragged down by thin windows",
    );
  });

  test("thin windows do not count toward warmup", () => {
    const brain = new RuleBrain();
    // All thin (eventCount=1): should never leave warmup, so AR/RC never fire
    // regardless of passRate.
    const decisions = feedN(brain, makeSnapshot([makeAgent("agent-C", 0.10, 1)]), 30);
    assert.equal(
      decisions.filter((d) => d.type === "rerouteSchema").length, 0,
      "thin-window ticks must not advance warmup or seed a baseline",
    );
  });
});

// ── $Q[schema] baseline_delta write surface (ROADMAP L2-1) ───────────────────

describe("RuleBrain — $Q[schema] baseline_delta (Brain write surface)", () => {
  test("reads baseline_delta from the registry, overriding the built-in default", () => {
    const registry = new QRegistry();
    registry.set("schema:test_result:v1", { baseline_delta: 0.30 }); // wide band
    const brain = new RuleBrain(registry);
    warmup(brain, [makeAgent("agent-C", 0.95)]); // threshold ≈ 0.95 - 0.30 = 0.65
    // 0.70 is below the default-delta threshold (~0.85) but above this wider one.
    const decisions = feedN(brain, makeSnapshot([makeAgent("agent-C", 0.70)]), 5);
    assert.equal(
      decisions.filter((d) => d.type === "rerouteSchema").length, 0,
      "a wider $Q[schema] baseline_delta should widen the healthy band and suppress AR firing",
    );
  });

  test("a live write to $Q[schema] reconfigures RuleBrain's threshold without restart", () => {
    const registry = new QRegistry();
    const brain = new RuleBrain(registry);
    warmup(brain, [makeAgent("agent-C", 0.95)]); // default delta 0.10 → threshold ≈ 0.85
    const firstDrop = feedN(brain, makeSnapshot([makeAgent("agent-C", 0.70)]), 2);
    assert.ok(firstDrop.some((d) => d.type === "rerouteSchema"), "0.70 regresses under the default delta");

    // Recover, then widen the delta via a $Q write (the same write the dashboard's
    // /control/baseline-delta endpoint performs) — no RuleBrain restart involved.
    feedN(brain, makeSnapshot([makeAgent("agent-C", 0.95)]), 3);
    registry.set("schema:test_result:v1", { baseline_delta: 0.30 });
    const afterWrite = feedN(brain, makeSnapshot([makeAgent("agent-C", 0.70)]), 5);
    assert.equal(
      afterWrite.filter((d) => d.type === "rerouteSchema").length, 0,
      "after widening baseline_delta via $Q write, 0.70 should fall inside the new healthy band",
    );
  });
});

// ── Interval-specified replay (ROADMAP L2-2) ──────────────────────────────────

describe("RuleBrain — replay interval bounds (ROADMAP L2-2)", () => {
  test("replayRequest qProposal.params carries fromTs/toTs bounding the observed dip, padded", () => {
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)]);

    const T0 = 100_000;
    const dipTicks = [T0, T0 + 1000, T0 + 2000];
    for (const ts of dipTicks) {
      brain.observe({ ts, agents: [makeAgent("agent-C", 0.65)], domains: [], touchedBitsThisTick: [] });
    }
    const recoveryTs = T0 + 3000;
    brain.observe({ ts: recoveryTs, agents: [makeAgent("agent-C", 0.92)], domains: [], touchedBitsThisTick: [] });

    const d = brain.decide().find((d) => d.type === "replayRequest");
    assert.ok(d, "replayRequest should fire on recovery");
    const params = d!.qProposal!.params as { fromTs: number; toTs: number };
    assert.equal(params.fromTs, dipTicks[0] - 5000, "fromTs = first dip-tick ts − REPLAY_PADDING_MS");
    assert.equal(params.toTs, recoveryTs + 5000, "toTs = recovery-tick ts + REPLAY_PADDING_MS");
    assert.ok(params.fromTs < dipTicks[0] && params.toTs > recoveryTs,
      "the replay interval must fully contain the observed dip window");
  });
});

// ── CG rule ──────────────────────────────────────────────────────────────────

describe("RuleBrain — CG rule", () => {
  // Coverage is only a reading when events are flowing: these snapshots carry
  // one live agent. `agents: []` is the shape of a STOPPED stream, which
  // RuleBrain deliberately does not judge (see "a stopped stream is blindness").
  const live = [makeAgent("agent-A", 0.95)];

  test("schemaUpdate fires after GAP_TICKS above gap threshold", () => {
    const brain = new RuleBrain();
    const snap = makeSnapshot(live, [makeDomain("auth", 8)]);  // gap=8 > GAP_THRESHOLD=4
    const decisions = feedN(brain, snap, 5);
    assert.ok(decisions.some((d) => d.type === "schemaUpdate"), "schemaUpdate should fire");
  });

  test("schemaUpdate does not fire for small gap", () => {
    const brain = new RuleBrain();
    const snap = makeSnapshot(live, [makeDomain("auth", 2)]);  // gap=2 <= GAP_THRESHOLD=4
    const decisions = feedN(brain, snap, 10);
    assert.equal(decisions.filter((d) => d.type === "schemaUpdate").length, 0);
  });

  test("schemaUpdate fires for correct domain", () => {
    const brain = new RuleBrain();
    const snap = makeSnapshot(live, [makeDomain("auth", 8), makeDomain("payment", 1)]);
    const decisions = feedN(brain, snap, 5);
    const d = decisions.find((d) => d.type === "schemaUpdate");
    assert.ok(d, "schemaUpdate should fire");
    assert.equal((d!.meta as { domain: string }).domain, "auth");
  });
});

// ── RC rule ──────────────────────────────────────────────────────────────────

describe("RuleBrain — RC rule (brief dip + recovery)", () => {
  test("replayRequest does NOT fire at healthy baseline", () => {
    const brain = new RuleBrain();
    const snap = makeSnapshot([
      makeAgent("agent-A", 0.95),
      makeAgent("agent-B", 0.88),
      makeAgent("agent-C", 0.95),
      makeAgent("agent-D", 0.90),
    ]);
    const decisions = feedN(brain, snap, 30);
    assert.equal(decisions.filter((d) => d.type === "replayRequest").length, 0,
      "each agent sits at its own baseline — no dip below its threshold, no RC");
  });

  test("replayRequest fires after agent dips below its threshold then recovers", () => {
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)]); // threshold ~0.85
    const dip  = makeSnapshot([makeAgent("agent-C", 0.65)]); // in [0.40, 0.85)
    const high = makeSnapshot([makeAgent("agent-C", 0.92)]);

    // 3 ticks in dip zone
    feedN(brain, dip, 3);
    // recovery
    brain.observe(high);
    const decisions = brain.decide();
    const d = decisions.find((d) => d.type === "replayRequest");
    assert.ok(d, "replayRequest should fire on recovery from brief dip");
    assert.equal((d!.meta as { agentId: string }).agentId, "agent-C");
  });

  test("replayRequest does NOT fire for passRate below BRIEF_DIP_FLOOR (0.40) — too severe, AR handles", () => {
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)]);
    const severe = makeSnapshot([makeAgent("agent-C", 0.20)]);
    const high   = makeSnapshot([makeAgent("agent-C", 0.92)]);

    feedN(brain, severe, 3);
    brain.observe(high);
    const decisions = brain.decide();
    assert.equal(decisions.filter((d) => d.type === "replayRequest").length, 0,
      "passRate 0.20 < BRIEF_DIP_FLOOR (0.40) — should not trigger RC replayRequest");
  });

  test("replayRequest fires only once per session", () => {
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)]);
    const dip  = makeSnapshot([makeAgent("agent-C", 0.65)]);
    const high = makeSnapshot([makeAgent("agent-C", 0.92)]);

    // First dip + recovery
    feedN(brain, dip, 2);
    feedN(brain, high, 1);
    // Second dip + recovery (without reset)
    feedN(brain, dip, 2);
    feedN(brain, high, 1);

    const all: ReturnType<typeof brain.decide> = [];
    brain.observe(high);
    all.push(...brain.decide());

    // Already emitted — should not fire a second time without reset
    assert.equal(all.filter((d) => d.type === "replayRequest").length, 0,
      "already emitted — should not fire a second time without reset");
  });

  test("replayRequest re-arms after reset()", () => {
    const brain = new RuleBrain();
    const dip  = makeSnapshot([makeAgent("agent-C", 0.65)]);
    const high = makeSnapshot([makeAgent("agent-C", 0.92)]);

    warmup(brain, [makeAgent("agent-C", 0.95)]);
    feedN(brain, dip, 2);
    feedN(brain, high, 1);
    // First emission consumed; now reset (clears baseline too)
    brain.reset();
    // Re-establish baseline, then second dip + recovery should fire again
    warmup(brain, [makeAgent("agent-C", 0.95)]);
    feedN(brain, dip, 2);
    brain.observe(high);
    const decisions = brain.decide();
    assert.ok(decisions.some((d) => d.type === "replayRequest"),
      "replayRequest should re-arm after reset()");
  });

  test("replayRequest qProposal has window_ms", () => {
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)]);
    const dip  = makeSnapshot([makeAgent("agent-C", 0.65)]);
    const high = makeSnapshot([makeAgent("agent-C", 0.92)]);

    feedN(brain, dip, 2);
    brain.observe(high);
    const decisions = brain.decide();
    const d = decisions.find((d) => d.type === "replayRequest");
    assert.ok(d?.qProposal, "replayRequest should carry qProposal");
    assert.ok(
      typeof (d!.qProposal!.params as { window_ms?: number }).window_ms === "number",
      "qProposal.params should have window_ms",
    );
  });

  test("replayRequest proposes group_by as well as window_ms (ROADMAP L4)", () => {
    // The RC proposal operates two stages of the lens chain, not one. A
    // narrower window undoes time-averaging; only group_by undoes agent-
    // averaging, and on the pilot's four-agent stream the latter is what left
    // the dip sitting on the detection threshold.
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)]);
    feedN(brain, makeSnapshot([makeAgent("agent-C", 0.65)]), 2);
    brain.observe(makeSnapshot([makeAgent("agent-C", 0.92)]));

    const d = brain.decide().find((x) => x.type === "replayRequest");
    const params = d!.qProposal!.params as { group_by?: string[] };
    assert.deepEqual(params.group_by, ["agentId"]);
  });
});

// ── RC calibration (異議 3 fixes) ─────────────────────────────────────────────
//
// DIP_REQUIRE_TICKS=2: single-tick statistical noise must not trigger RC.
// DIP_MAX_TICKS=4:     a dip that outlasts 4 ticks is AR territory — RC must not
//                      fire alongside rerouteSchema on recovery.

describe("RuleBrain — RC calibration (noise guard + AR overlap fix)", () => {
  test("single-tick dip does NOT trigger replayRequest (DIP_REQUIRE_TICKS guard)", () => {
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)]);
    // 1 tick at 0.65 — below threshold but not enough to confirm brief dip
    brain.observe(makeSnapshot([makeAgent("agent-C", 0.65)]));
    brain.observe(makeSnapshot([makeAgent("agent-C", 0.92)]));
    const decisions = brain.decide();
    assert.equal(
      decisions.filter((d) => d.type === "replayRequest").length, 0,
      "single-tick dip should not trigger RC (requires DIP_REQUIRE_TICKS consecutive ticks)",
    );
  });

  test("two-tick dip DOES trigger replayRequest (minimum confirmed dip)", () => {
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)]);
    feedN(brain, makeSnapshot([makeAgent("agent-C", 0.65)]), 2);
    brain.observe(makeSnapshot([makeAgent("agent-C", 0.92)]));
    const decisions = brain.decide();
    assert.ok(
      decisions.some((d) => d.type === "replayRequest"),
      "two-tick dip (== DIP_REQUIRE_TICKS) should trigger RC on recovery",
    );
  });

  test("prolonged dip (> DIP_MAX_TICKS) does NOT trigger replayRequest (AR territory)", () => {
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)]);
    // 9 ticks exceeds DIP_MAX_TICKS=7 → RC tracking cancelled
    feedN(brain, makeSnapshot([makeAgent("agent-C", 0.65)]), 9);
    brain.observe(makeSnapshot([makeAgent("agent-C", 0.92)]));
    const decisions = brain.decide();
    assert.equal(
      decisions.filter((d) => d.type === "replayRequest").length, 0,
      "dip > DIP_MAX_TICKS should not trigger RC (AR territory, not brief dip)",
    );
  });

  test("AR scenario: rerouteSchema fires but replayRequest does NOT fire on recovery", () => {
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)]); // threshold ~0.85
    // agent-C at 0.70 — below threshold (AR) AND in RC dip zone [0.40, 0.85).
    // 10 ticks → exceeds DIP_MAX_TICKS=7 (AR territory); rerouteSchema fires at the 2nd tick.
    const regression = makeSnapshot([makeAgent("agent-C", 0.70)]);
    const recovery   = makeSnapshot([makeAgent("agent-C", 0.92)]);
    const all = feedN(brain, regression, 10);
    brain.observe(recovery);
    all.push(...brain.decide());

    assert.ok(all.some((d) => d.type === "rerouteSchema"),
      "AR regression should still emit rerouteSchema");
    assert.equal(all.filter((d) => d.type === "replayRequest").length, 0,
      "prolonged AR regression should NOT also trigger replayRequest on recovery");
  });

  test("baseline quiet: production-noise binomial over 500 ticks fires nothing", () => {
    // Per-tick pass rates as binomial samples at PRODUCTION event counts.
    // 50 evt/s ÷ 4 agents × 5s window ≈ 62 events/agent → σ_rate ≈ 0.041 for
    // agent-B (p=0.88). A global 0.80 bar sat only ~1.9σ away (~2.6%/tick) and
    // fired spuriously; the per-agent threshold (baseline−0.10 ≈ 0.78) sits
    // >2σ below the agent's own mean, so quiet baseline stays quiet.
    // (Earlier this test used n=200 — 1.8× too lenient. 异议: test at prod counts.)
    const rng = seededRng(2025);
    const N_EVENTS = 62;
    const profiles = [
      { agentId: "agent-A", passRate: 0.95 },
      { agentId: "agent-B", passRate: 0.88 },
      { agentId: "agent-C", passRate: 0.95 },
      { agentId: "agent-D", passRate: 0.90 },
    ];

    function simRate(trueRate: number): number {
      let passes = 0;
      for (let i = 0; i < N_EVENTS; i++) if (rng() < trueRate) passes++;
      return passes / N_EVENTS;
    }

    const brain = new RuleBrain();
    const allDecisions: ReturnType<typeof brain.decide> = [];
    for (let tick = 0; tick < 500; tick++) {
      const agents = profiles.map((p) => makeAgent(p.agentId, simRate(p.passRate)));
      brain.observe(makeSnapshot(agents));
      allDecisions.push(...brain.decide());
    }
    // The actual 异议 finding was a spurious rerouteSchema on agent-B; assert BOTH.
    assert.equal(
      allDecisions.filter((d) => d.type === "rerouteSchema").length, 0,
      "production-noise baseline should not trigger rerouteSchema (agent-B 静穏 regression test)",
    );
    assert.equal(
      allDecisions.filter((d) => d.type === "replayRequest").length, 0,
      "production-noise baseline should not trigger replayRequest",
    );
  });
});

// ── Blind ticks and re-arm hysteresis (2026-09-27 review, findings 3c / 5) ───

describe("RuleBrain — a stopped stream is blindness, not a reading", () => {
  const allGapped = ["auth", "payment", "ui", "utils"].map((d) => makeDomain(d, 32));

  test("no events at all: no schemaUpdate even with every domain at 0 bits (agents: [])", () => {
    const brain = new RuleBrain();
    const decisions = feedN(brain, makeSnapshot([], allGapped), 20);
    assert.deepEqual(decisions, [], "a dead stream must not be read as four coverage gaps");
  });

  test("no events at all: same when agents are listed with eventCount 0", () => {
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)]);
    const dead = makeSnapshot([makeAgent("agent-C", 0, 0)], allGapped);
    assert.deepEqual(feedN(brain, dead, 20), []);
  });

  test("blind ticks FREEZE a building gap count rather than reset it", () => {
    const brain = new RuleBrain();
    const live = makeSnapshot([makeAgent("agent-A", 0.95)], [makeDomain("auth", 8)]);
    const dead = makeSnapshot([], [makeDomain("auth", 32)]);
    assert.deepEqual(feedN(brain, live, 3), []);
    assert.deepEqual(feedN(brain, dead, 10), []);
    assert.deepEqual(feedN(brain, live, 1), [], "4th live gap tick: not yet (GAP_TICKS=5)");
    const fifth = feedN(brain, live, 1);
    assert.equal(fifth.length, 1, "5th live gap tick fires: the outage neither counted nor erased");
    assert.equal(fifth[0].type, "schemaUpdate");
  });

  test("thin ticks (eventCount < MIN_OBS_COUNT) do not advance a regression", () => {
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)]);
    const thinLow = makeSnapshot([makeAgent("agent-C", 0.0, 2)]); // 0/2 is not a reading
    assert.equal(feedN(brain, thinLow, 10).filter((d) => d.type === "rerouteSchema").length, 0);
  });
});

describe("RuleBrain — reroute re-arms only after REARM_TICKS healthy ticks", () => {
  const low = makeSnapshot([makeAgent("agent-C", 0.70)]);
  const high = makeSnapshot([makeAgent("agent-C", 0.95)]);
  const reroutes = (ds: ReturnType<RuleBrain["decide"]>) => ds.filter((d) => d.type === "rerouteSchema").length;

  test("one noisy healthy tick inside a regression does not re-arm it", () => {
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)]);
    assert.equal(reroutes(feedN(brain, low, 3)), 1);
    feedN(brain, high, 1); // a single tick above threshold mid-regression
    assert.equal(reroutes(feedN(brain, low, 5)), 0, "same regression, same reroute — not a second one");
  });

  test("a real recovery (REARM_TICKS healthy ticks) re-arms it", () => {
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)]);
    feedN(brain, low, 3);
    feedN(brain, high, 3);
    assert.equal(reroutes(feedN(brain, low, 3)), 1);
  });
});

// ── C58: exact binomial tail line and the learning band ─────────────────────

/** P(X ≤ k | n, p), summed directly (n small enough here not to underflow). */
function binLower(k: number, n: number, p: number): number {
  let pmf = Math.pow(1 - p, n);
  let s = pmf;
  for (let i = 1; i <= k; i++) {
    pmf *= ((n - i + 1) / i) * (p / (1 - p));
    s += pmf;
  }
  return s;
}

describe("RuleBrain — exact binomial tail line (C58)", () => {
  test("the line is the first pass count that is not rare", () => {
    for (const [n, p] of [[62, 0.95], [62, 0.88], [37, 0.9], [200, 0.95]] as const) {
      const k = Math.round(binomialTailLine(n, p, TAIL_ALPHA) * n); // passes below k fire
      assert.ok(k >= 1, `n=${n} p=${p}: some count is rare`);
      assert.ok(binLower(k - 1, n, p) < TAIL_ALPHA, `n=${n} p=${p}: k−1=${k - 1} is in the tail`);
      assert.ok(binLower(k, n, p) >= TAIL_ALPHA, `n=${n} p=${p}: k=${k} is not`);
    }
  });

  test("the 3.5σ normal line it replaced sat far outside the tail it named", () => {
    // agent-A/C at n=62: the old line 0.85 (delta governed) fired on 52/62 passes or fewer.
    assert.ok(binLower(52, 62, 0.95) > 4 * 2.33e-4, "binomial skew: the old line was ≫ Φ(−3.5)");
    assert.ok(binomialTailLine(62, 0.95, TAIL_ALPHA) < 0.8);
  });

  test("edges: no events, a perfect baseline, and a large window", () => {
    assert.equal(binomialTailLine(0, 0.95, TAIL_ALPHA), 0);
    assert.equal(binomialTailLine(4, 0.95, TAIL_ALPHA), 0, "4 events: even 0 passes is not that rare (0.05^4 = 6e-6)");
    assert.equal(binomialTailLine(5, 0.95, TAIL_ALPHA), 0.2, "5 events: only 0 passes is in the tail");
    assert.equal(binomialTailLine(62, 1, TAIL_ALPHA), 1, "any failure is impossible under a perfect baseline");
    const big = binomialTailLine(5_000, 0.95, TAIL_ALPHA); // (0.05)^5000 underflows outside log space
    assert.ok(big > 0.93 && big < 0.95, `n=5000 line ${big}`);
  });
});

describe("RuleBrain — baseline learns only inside the effect-size band (C58)", () => {
  test("a drop between the band and the firing line neither fires nor drags the baseline", () => {
    const brain = new RuleBrain();
    warmup(brain, [makeAgent("agent-C", 0.95)], 40);
    // 0.83 at n=100: under baseline − delta (0.85), above the exact-tail line.
    assert.ok(binomialTailLine(100, 0.95, TAIL_ALPHA) < 0.83);
    const mid = feedN(brain, makeSnapshot([makeAgent("agent-C", 0.83)]), 40);
    assert.equal(mid.filter((d) => d.type === "rerouteSchema").length, 0, "0.83 is above the line");

    const fired = feedN(brain, makeSnapshot([makeAgent("agent-C", 0.70)]), 2)
      .find((d) => d.type === "rerouteSchema");
    assert.ok(fired, "0.70 fires");
    const baseline = (fired.meta as { baseline: number }).baseline;
    assert.ok(baseline > 0.949, `baseline held at ${baseline} (learning down to the line would drag it toward 0.83)`);
  });
});
