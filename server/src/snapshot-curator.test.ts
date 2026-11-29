/**
 * SnapshotCurator tests (Phase 0 Step 3b).
 *
 * Tests verify the $U "present" step: mechanical detection of spikes, gaps,
 * step changes, divergence, and baseline selection. No LLM is involved;
 * $U works on LensResult data produced by applyLens.
 *
 * Ground-truth check: the same injected-truth harness pattern used in
 * retention-buffer.test.ts is reused here so the curator's spike detection
 * is validated against a known anomaly, not just statistical noise.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyLens, MIN_VALID_COUNT, type LensEvent, type LensResult } from "./lens.js";
import { SnapshotCurator, normalQuantile, studentUpperTail, type SnapshotPackage } from "./snapshot-curator.js";

const ev = (ts: number, value: number): LensEvent => ({ ts, value });

// ── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Build a flat LensResult directly from windows (avoids needing applyLens).
 * sumSq is synthesized as count*mean^2 — i.e. every event in the window is
 * assumed to equal the window's mean exactly (zero within-window spread).
 * This is the honest choice for a fixture that only specifies a mean: it
 * means the pooled reference variance (see poolStats in snapshot-curator.ts)
 * reduces to a count-weighted spread of window means, since there is no real
 * per-event distribution to draw from.
 */
function buildResult(
  windows: { windowStart: number; mean: number; count?: number; range?: { min: number; max: number } }[],
  window_ms = 1000,
): LensResult {
  return {
    window_ms,
    windows: windows.map((w) => {
      const count = w.count ?? 10;
      return {
        windowStart: w.windowStart,
        windowEnd: w.windowStart + window_ms,
        mean: w.mean,
        count,
        sumSq: count * w.mean * w.mean,
        valid: count >= MIN_VALID_COUNT,
        ...(w.range ? { range: w.range } : {}),
      };
    }),
  };
}

// ── unreachable tails (blindness applied to a direction) ────────────────────

/** Seeded PRNG so these fixtures are reproducible. */
function rng32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A real Bernoulli stream through the real lens, rather than a hand-built
 * LensResult. buildResult synthesizes sumSq as count*mean², i.e. zero
 * within-window spread, which makes the pooled σ an order of magnitude smaller
 * than a genuine pass/fail stream's and puts every tail comfortably in reach —
 * so the property under test here can only be exercised on real aggregation.
 */
function bernoulliResult(seed: number, passRate: number, fromTs: number, spanMs: number, eventCount = 1000) {
  const rand = rng32(seed);
  const events: LensEvent[] = [];
  for (let i = 0; i < eventCount; i++) {
    events.push({ ts: fromTs + Math.floor(rand() * spanMs), value: rand() < passRate ? 1 : 0 });
  }
  return applyLens(events, { window_ms: 1000, align: "epoch" });
}

describe("SnapshotCurator — a tail that cannot fire is blindness, not quiet", () => {
  it("declares the spike tail unreachable when the data's ceiling sits under the gate", () => {
    // A window mean cannot exceed the largest value the stream produces. At a
    // 0.95 pass rate with ~20 events per window, even an all-pass window turns
    // up about a third of the time, so the Šidák-corrected gate sits above
    // anything the data could ever produce. "No spikes" then reports a question
    // that was never askable.
    //
    // ~20 events, not the ~100 this used before 2026-09-27: under the exact
    // gate an all-pass window of ~100 at p≈0.95 (probability ≈0.1%) DOES clear
    // the gate — "unreachable" at that shape was an artefact of the normal
    // approximation understating how rare the ceiling is.
    const observation = bernoulliResult(1, 0.95, 0, 10_000, 200);
    const reference = bernoulliResult(2, 0.95, -10_000, 10_000, 200);
    const pkg = new SnapshotCurator({ spikeZThreshold: 2.0 }).curate(observation, reference);

    const spike = pkg.unreachableTails.find((t) => t.direction === "spike");
    assert.ok(
      spike,
      `expected the spike tail to be declared unreachable, got ${JSON.stringify(pkg.unreachableTails)}`,
    );
    assert.ok(
      spike.attainableZ < spike.requiredZ,
      `attainable ${spike.attainableZ} must fall short of the gate ${spike.requiredZ}`,
    );
    // The dip side is reachable at this shape, so only one direction is named.
    assert.equal(pkg.unreachableTails.filter((t) => t.direction === "dip").length, 0);
  });

  it("says nothing when the distribution puts both tails in reach", () => {
    // Same machinery at a 0.5 pass rate: the mean sits far from either bound,
    // so both directions can clear the gate and reporting one would be noise.
    // This is also the shape whose measured false-alarm rate matches design.
    const observation = bernoulliResult(1, 0.5, 0, 10_000);
    const reference = bernoulliResult(2, 0.5, -10_000, 10_000);
    const pkg = new SnapshotCurator({ spikeZThreshold: 2.0 }).curate(observation, reference);
    assert.deepEqual(pkg.unreachableTails, []);
  });

  it("stays silent when windows carry no observed range to reason from", () => {
    // Hand-built fixtures and any caller predating `range`: absence of evidence
    // about reachability must not be reported as evidence of unreachability.
    const reference = buildResult([
      { windowStart: -2000, mean: 0.90, count: 100 },
      { windowStart: -1000, mean: 0.99, count: 100 },
    ]);
    const observation = buildResult([{ windowStart: 0, mean: 0.95, count: 100 }]);
    const pkg = new SnapshotCurator({ spikeZThreshold: 2.0 }).curate(observation, reference);
    assert.deepEqual(pkg.unreachableTails, []);
  });
});

// ── reference usability (blindness vs quiet) ────────────────────────────────

describe("SnapshotCurator — a degenerate reference is blindness, not quiet", () => {
  it("declares referenceUsable=false when every reference event is identical", () => {
    // The bug this pins (2026-08-17): Number.isFinite(0) is true, so a
    // zero-variance reference passed the usability check while comparisonSE
    // returned 0 for every window and the scoring loop skipped them all. The
    // package then said "usable yardstick, no anomalies" — the exact
    // silence-read-as-quiet failure the flag exists to prevent.
    const reference = buildResult([
      { windowStart: -2000, mean: 1.0, count: 50 },
      { windowStart: -1000, mean: 1.0, count: 50 },
    ]);
    const observation = buildResult([{ windowStart: 0, mean: 0.4, count: 50 }]);
    const pkg = new SnapshotCurator({ includeBaseline: false }).curate(observation, reference);

    assert.equal(pkg.globalStats.eventCount, 100, "the reference did have events");
    assert.equal(pkg.referenceUsable, false, "but no variance, so nothing could be scored");
    assert.equal(
      pkg.tiles.filter((t) => t.shapeTag === "dip" || t.shapeTag === "spike").length,
      0,
      "and the flag must agree with the scoring loop, which already emitted nothing",
    );
  });

  it("still reports a usable reference when there is real variance", () => {
    const reference = buildResult([
      { windowStart: -2000, mean: 0.90, count: 50 },
      { windowStart: -1000, mean: 0.98, count: 50 },
    ]);
    const observation = buildResult([{ windowStart: 0, mean: 0.94, count: 50 }]);
    const pkg = new SnapshotCurator({ includeBaseline: false }).curate(observation, reference);
    assert.equal(pkg.referenceUsable, true);
    assert.ok(pkg.globalStats.stdDev > 0);
  });

  it("no longer calls effectiveN==2 usable — the floor is MIN_VALID_COUNT, not the Bessel minimum", () => {
    // Two reference events with real spread (mean 1.0 and 0.0): enough for
    // Bessel's correction to produce a variance (0.5, not NaN or 0), but
    // n_eff=2 carries essentially no degrees of freedom, so that variance
    // does not mean anything yet. Before the floor was raised from
    // effectiveN>=2 to effectiveN>=MIN_VALID_COUNT, this reference reported
    // referenceUsable=true (ROADMAP_BRIEF.md 2026-08-18 (5) §B: "a bare
    // floor of 2, not a practical one" — the precondition L5 needed tightened
    // before thinning could reuse it).
    const reference = buildResult([
      { windowStart: -2000, mean: 1.0, count: 1 },
      { windowStart: -1000, mean: 0.0, count: 1 },
    ]);
    const observation = buildResult([{ windowStart: 0, mean: 0.5, count: 50 }]);
    const pkg = new SnapshotCurator({ includeBaseline: false }).curate(observation, reference);
    assert.equal(pkg.referenceUsable, false);
  });

  it("reports the reference's event weight, which windowCount cannot convey", () => {
    // Three windows can hold three events or three thousand, and the
    // comparator divides by the event total, not the window total.
    const thin = buildResult([
      { windowStart: -2000, mean: 0.9, count: 3 },
      { windowStart: -1000, mean: 1.0, count: 3 },
    ]);
    const fat = buildResult([
      { windowStart: -2000, mean: 0.9, count: 500 },
      { windowStart: -1000, mean: 1.0, count: 500 },
    ]);
    const observation = buildResult([{ windowStart: 0, mean: 0.94, count: 50 }]);
    const curator = new SnapshotCurator({ includeBaseline: false });

    const thinPkg = curator.curate(observation, thin);
    const fatPkg = curator.curate(observation, fat);
    assert.equal(thinPkg.globalStats.eventCount, 6);
    assert.equal(fatPkg.globalStats.eventCount, 1000);
    // Same window count, three orders of magnitude apart in weight.
    assert.equal(thinPkg.globalStats.windowCount, fatPkg.globalStats.windowCount);
  });
});

// ── selection context ───────────────────────────────────────────────────────

describe("SnapshotCurator — selection context (multiple-comparisons metadata)", () => {
  it("reports the family size it actually corrected over, not the reference window count", () => {
    // The two counts differ and conflating them would misstate the family:
    // globalStats.windowCount counts REFERENCE windows, scoredWindowCount
    // counts the OBSERVATION windows eligible for scoring.
    const observation = buildResult([
      { windowStart: 0, mean: 0.95 },
      { windowStart: 1000, mean: 0.95 },
      { windowStart: 2000, mean: 0.95 },
    ]);
    const reference = buildResult([
      { windowStart: -2000, mean: 0.95 },
      { windowStart: -1000, mean: 0.95 },
    ]);
    const pkg = new SnapshotCurator().curate(observation, reference);
    assert.equal(pkg.selection.scoredWindowCount, 3);
    assert.equal(pkg.globalStats.windowCount, 2);
  });

  it("excludes windows below MIN_VALID_COUNT from the family", () => {
    // An unscorable window is not a comparison, so counting it would inflate
    // the correction and silently desensitize the whole package.
    const observation = buildResult([
      { windowStart: 0, mean: 0.95, count: 10 },
      { windowStart: 1000, mean: 0.95, count: MIN_VALID_COUNT - 1 },
    ]);
    const reference = buildResult([{ windowStart: -1000, mean: 0.95, count: 10 }]);
    const pkg = new SnapshotCurator().curate(observation, reference);
    assert.equal(pkg.selection.scoredWindowCount, 1);
  });

  it("carries the declared base threshold and a Šidák-corrected effective one", () => {
    const observation = buildResult(
      Array.from({ length: 10 }, (_, i) => ({ windowStart: i * 1000, mean: 0.95 })),
    );
    const reference = buildResult([
      { windowStart: -2000, mean: 0.95 },
      { windowStart: -1000, mean: 0.96 },
    ]);
    const pkg = new SnapshotCurator({ spikeZThreshold: 2.0 }).curate(observation, reference);

    assert.equal(pkg.selection.baseZThreshold, 2.0);
    assert.equal(pkg.selection.scoredWindowCount, 10);
    // Correcting for a family of 10 must raise the bar, never lower it.
    assert.ok(
      pkg.selection.effectiveZThreshold > pkg.selection.baseZThreshold,
      `effective ${pkg.selection.effectiveZThreshold} must exceed base ${pkg.selection.baseZThreshold}`,
    );
    // 対策A's documented figure for N=10 at a 2.0σ family budget is ~2.8σ.
    assert.ok(
      Math.abs(pkg.selection.effectiveZThreshold - 2.8) < 0.1,
      `expected ~2.8σ for N=10, got ${pkg.selection.effectiveZThreshold}`,
    );
  });

  it("is present even on an empty package, so a reader never has to guess", () => {
    const pkg = new SnapshotCurator().curate({ window_ms: 1000, windows: [] });
    assert.equal(pkg.selection.scoredWindowCount, 0);
    assert.equal(pkg.selection.baseZThreshold, 2.0);
  });
});

// ── globalStats ─────────────────────────────────────────────────────────────

describe("SnapshotCurator — globalStats", () => {
  it("returns zeros for an empty result", () => {
    const curator = new SnapshotCurator();
    const pkg = curator.curate({ window_ms: 1000, windows: [] });
    assert.deepEqual(pkg.globalStats, { mean: 0, stdDev: 0, windowCount: 0, eventCount: 0 });
    assert.equal(pkg.tiles.length, 0);
    assert.equal(pkg.spanMs, undefined);
  });

  it("computes mean and stdDev pooled by event count, not spread of window means (2026-07-25 reference-lens design)", () => {
    const result = buildResult([
      { windowStart: 0, mean: 1 },
      { windowStart: 1000, mean: 3 },
    ]);
    const curator = new SnapshotCurator({ includeBaseline: false });
    const pkg = curator.curate(result);
    assert.equal(pkg.globalStats.mean, 2);
    // Bessel-corrected pooled variance over 20 events (10 at value 1, 10 at
    // value 3): (10*1^2 + 10*3^2 - 20*2^2) / (20-1) = 20/19.
    const expectedStdDev = Math.sqrt(20 / 19);
    assert.ok(Math.abs(pkg.globalStats.stdDev - expectedStdDev) < 1e-9);
    assert.equal(pkg.globalStats.windowCount, 2);
  });
});

// ── Window validity gating (ROADMAP L1-2) ──────────────────────────────────

describe("SnapshotCurator — low-count window validity", () => {
  it("pools a low-count outlier window into stats but its own SE is unresolvable so it never fires (2026-07-25 reference-lens design)", () => {
    // 10 flat windows plus one count=1 window whose mean is wildly off. The
    // old design excluded it via a valid/MIN_VALID_COUNT gate. The new design
    // has no such gate: the window IS pooled (event-count-weighted) into the
    // reference stats, but its own sample variance needs >=2 events to exist
    // at all — at count=1 it's NaN, so its standard error is NaN and it can
    // never cross a z threshold. The exception dissolves into the arithmetic
    // instead of being a separate branch.
    const result = buildResult([
      ...Array.from({ length: 10 }, (_, i) => ({ windowStart: i * 1000, mean: 1.0 })),
      { windowStart: 10_000, mean: 50.0, count: 1 },
    ]);
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: false });
    const pkg = curator.curate(result);

    // Pooled over 101 events (100 at value 1.0, 1 at value 50.0).
    assert.ok(Math.abs(pkg.globalStats.mean - 150 / 101) < 1e-9,
      "the count=1 window should be pooled into the mean, not excluded");
    assert.ok(pkg.globalStats.stdDev > 0,
      "pooled stdDev should reflect the outlier's contribution");

    const anomalyTiles = pkg.tiles.filter((t) => t.shapeTag === "spike" || t.shapeTag === "dip");
    assert.equal(anomalyTiles.length, 0,
      "no window should fire: the outlier's own SE is unresolvable (count=1), and the flat " +
      "windows sit only 1σ from the (outlier-shifted) mean — below the 2.0 threshold");
  });
});

// ── Spike detection ─────────────────────────────────────────────────────────

describe("SnapshotCurator — spike detection", () => {
  it("detects a spike via z-score against known injected truth", () => {
    // Injected truth: baseline 0.5, burst 3.5 for one 1s window at t=10000
    const truth = {
      baselineValue: 0.5,
      burstValue: 3.5,
      burstStart: 10_000,
      burstDurMs: 1000,
      stepMs: 100,
      durationMs: 30_000,
    };
    const events: LensEvent[] = [];
    for (let ts = 0; ts < truth.durationMs; ts += truth.stepMs) {
      const inBurst = ts >= truth.burstStart && ts < truth.burstStart + truth.burstDurMs;
      events.push(ev(ts, inBurst ? truth.burstValue : truth.baselineValue));
    }
    const result = applyLens(events, { window_ms: 1000 });
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0 });
    const pkg = curator.curate(result);

    const spikeTiles = pkg.tiles.filter((t) => t.shapeTag === "spike");
    assert.ok(spikeTiles.length >= 1, "should find at least one spike tile");

    const burstTile = spikeTiles.find((t) => t.regionStart === truth.burstStart);
    assert.ok(burstTile, `spike tile at t=${truth.burstStart} should be present`);
    assert.ok(Math.abs(burstTile!.windows[0].mean - truth.burstValue) < 1e-9,
      `spike tile mean should equal injected burstValue ${truth.burstValue}`);
    assert.ok(burstTile!.magnitude !== undefined && burstTile!.magnitude > 2,
      `z-score should be > 2 (got ${burstTile!.magnitude})`);
  });

  it("emits no spike tiles when stream is flat", () => {
    const result = buildResult(
      Array.from({ length: 10 }, (_, i) => ({ windowStart: i * 1000, mean: 1.0 })),
    );
    const curator = new SnapshotCurator({ includeBaseline: false });
    const pkg = curator.curate(result);
    assert.equal(pkg.tiles.filter((t) => t.shapeTag === "spike").length, 0);
  });
});

// ── Gap detection ───────────────────────────────────────────────────────────

describe("SnapshotCurator — gap detection (CG signal)", () => {
  it("detects a gap between consecutive windows", () => {
    const result = buildResult([
      { windowStart: 0, mean: 1 },
      { windowStart: 10_000, mean: 1 }, // 9s gap with window_ms=1000 → > 2×window_ms
    ]);
    const curator = new SnapshotCurator({ includeBaseline: false });
    const pkg = curator.curate(result);
    const gapTiles = pkg.tiles.filter((t) => t.shapeTag === "gap");
    assert.equal(gapTiles.length, 1);
    assert.equal(gapTiles[0].regionStart, 1000); // end of first window
    assert.equal(gapTiles[0].regionEnd, 10_000); // start of second window
  });

  it("does not emit a gap smaller than minGapMs", () => {
    const result = buildResult([
      { windowStart: 0, mean: 1 },
      { windowStart: 1000, mean: 1 }, // contiguous — no gap
    ]);
    const curator = new SnapshotCurator({ includeBaseline: false, minGapMs: 500 });
    const pkg = curator.curate(result);
    assert.equal(pkg.tiles.filter((t) => t.shapeTag === "gap").length, 0);
  });
});

// ── Step detection ──────────────────────────────────────────────────────────

describe("SnapshotCurator — step change detection (AR signal)", () => {
  it("detects a sustained step_down as an agent regression signal", () => {
    // Baseline: 10 windows at mean 1.0, then 5 windows at mean 0.6 (40% drop)
    const ws = [
      ...Array.from({ length: 10 }, (_, i) => ({ windowStart: i * 1000, mean: 1.0 })),
      ...Array.from({ length: 5 }, (_, i) => ({ windowStart: (i + 10) * 1000, mean: 0.6 })),
    ];
    const result = buildResult(ws);
    const curator = new SnapshotCurator({
      stepThreshold: 0.25,
      stepWindowCount: 3,
      includeBaseline: false,
    });
    const pkg = curator.curate(result);
    const stepTiles = pkg.tiles.filter((t) => t.shapeTag === "step_down");
    assert.ok(stepTiles.length >= 1, "should detect a step_down");
    // The step region should be in the regression range
    const regTile = stepTiles[0];
    assert.ok(regTile.regionStart >= 10_000, `step should start at or after t=10000 (got ${regTile.regionStart})`);
  });

  it("detects a step_up when mean elevates sustainedly", () => {
    const ws = [
      ...Array.from({ length: 10 }, (_, i) => ({ windowStart: i * 1000, mean: 1.0 })),
      ...Array.from({ length: 4 }, (_, i) => ({ windowStart: (i + 10) * 1000, mean: 1.5 })),
    ];
    const result = buildResult(ws);
    const curator = new SnapshotCurator({ stepThreshold: 0.2, stepWindowCount: 3, includeBaseline: false });
    const pkg = curator.curate(result);
    assert.ok(pkg.tiles.some((t) => t.shapeTag === "step_up"), "should detect step_up");
  });
});

describe("SnapshotCurator — a step is a statistical claim, not a ratio (ROADMAP_BRIEF.md 2026-10-14 (3))", () => {
  // 60 one-second windows each side, iid Bernoulli: every step tile is a false alarm.
  const stepRate = (passRate: number, perWindow: number, seeds = 200) => {
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: false });
    let n = 0;
    for (let s = 1; s <= seeds; s++) {
      const pkg = curator.curate(
        bernoulliResult(s * 104729, passRate, 60_000, 60_000, 60 * perWindow),
        bernoulliResult(s * 7919, passRate, 0, 60_000, 60 * perWindow),
      );
      if (pkg.tiles.some((t) => t.shapeTag === "step_up" || t.shapeTag === "step_down")) n++;
    }
    return n / seeds;
  };

  it("does not raise steps on a low-rate iid stream where 30% is under one window-SD", () => {
    // 0.4 with 10 events per window: SD of a window mean ≈ 39% of the rate.
    // The ungated ratio rule fired in 70% of these packages (400 seeds).
    const r = stepRate(0.4, 10);
    assert.ok(r <= 0.08, `step false-alarm rate ${r}`);
  });

  it("cannot build a run out of windows too thin to score", () => {
    // 2 events per window: means jump between 0, 0.5 and 1. Measured 98% before.
    const r = stepRate(0.4, 2);
    assert.ok(r <= 0.03, `step false-alarm rate ${r}`);
  });

  it("still reports a sustained regression past the ratio on real pass/fail aggregation", () => {
    // Deep enough that the ratio rule itself never breaks the run (a 0.60 window
    // crosses 0.665 about one time in six), so a miss here could only be the gate.
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: false });
    let hit = 0;
    for (let s = 1; s <= 50; s++) {
      const rand = rng32(s);
      const events: LensEvent[] = [];
      for (let k = 0; k < 10; k++) {
        for (let i = 0; i < 50; i++) {
          events.push({ ts: 10_000 + k * 1000 + Math.floor(rand() * 1000), value: rand() < (k >= 5 ? 0.5 : 0.95) ? 1 : 0 });
        }
      }
      const pkg = curator.curate(applyLens(events, { window_ms: 1000, align: "epoch" }), bernoulliResult(s * 7919, 0.95, 0, 10_000, 500));
      if (pkg.tiles.some((t) => t.shapeTag === "step_down" && t.regionStart >= 15_000)) hit++;
    }
    assert.ok(hit >= 48, `0.95 → 0.50 over five 50-event windows — ${hit}/50`);
  });
});

// ── Divergence detection (parallel overlays) ────────────────────────────────

describe("SnapshotCurator — divergence across parallel lenses", () => {
  it("detects a window where fine and coarse lenses disagree", () => {
    // Lens A has a spike at t=2000; lens B averages it away
    const lensA = buildResult([
      { windowStart: 0, mean: 0.5 },
      { windowStart: 1000, mean: 0.5 },
      { windowStart: 2000, mean: 5.0 }, // spike
      { windowStart: 3000, mean: 0.5 },
    ]);
    const lensB = buildResult([
      { windowStart: 0, mean: 0.5 },
      { windowStart: 1000, mean: 0.5 },
      { windowStart: 2000, mean: 0.55 }, // averaged away
      { windowStart: 3000, mean: 0.5 },
    ]);
    const curator = new SnapshotCurator({
      spikeZThreshold: 100, // suppress spike tiles so only divergence fires
      includeBaseline: false,
    });
    const pkg = curator.curate(lensA, lensB);
    const divTiles = pkg.tiles.filter((t) => t.shapeTag === "divergence");
    assert.ok(divTiles.length >= 1, "should detect divergence at the spike window");
    assert.ok(divTiles.some((t) => t.regionStart === 2000), "divergence should be at t=2000");
  });
});

// ── Baseline tile ────────────────────────────────────────────────────────────

describe("SnapshotCurator — baseline tile", () => {
  it("includes a baseline tile for the most-normal window", () => {
    const result = buildResult([
      { windowStart: 0, mean: 1.0 },
      { windowStart: 1000, mean: 1.05 }, // closest to mean
      { windowStart: 2000, mean: 5.0 },  // spike (excluded from baseline pick)
    ]);
    const curator = new SnapshotCurator({ includeBaseline: true, spikeZThreshold: 100 });
    const pkg = curator.curate(result);
    const baseTile = pkg.tiles.find((t) => t.shapeTag === "baseline");
    assert.ok(baseTile, "baseline tile should be present");
  });

  it("always includes baseline when no anomalies found", () => {
    const result = buildResult(
      Array.from({ length: 5 }, (_, i) => ({ windowStart: i * 1000, mean: 1.0 })),
    );
    const curator = new SnapshotCurator({ includeBaseline: true });
    const pkg = curator.curate(result);
    assert.ok(pkg.tiles.some((t) => t.shapeTag === "baseline"));
  });
});

// ── Dip detection (RC signal) ────────────────────────────────────────────────

describe("SnapshotCurator — dip detection (RC fine-window signal)", () => {
  it("detects a dip via negative z-score against known injected truth", () => {
    // Mirrors the RC E2E injection: 8 baseline windows at 0.95, 2 burst windows at 0.10
    const ws = [
      ...Array.from({ length: 8 }, (_, i) => ({ windowStart: i * 1000, mean: 0.95 })),
      { windowStart: 8000, mean: 0.10 },
      { windowStart: 9000, mean: 0.10 },
    ];
    const result = buildResult(ws);
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: false });
    const pkg = curator.curate(result);
    const dipTiles = pkg.tiles.filter((t) => t.shapeTag === "dip");
    assert.ok(dipTiles.length >= 1, "should find at least one dip tile");
    assert.ok(dipTiles.some((t) => t.regionStart >= 8000), "dip should be in the burst region");
  });

  it("dip tile carries a positive magnitude (absolute z-score)", () => {
    const ws = [
      ...Array.from({ length: 8 }, (_, i) => ({ windowStart: i * 1000, mean: 0.95 })),
      { windowStart: 8000, mean: 0.10 },
    ];
    const result = buildResult(ws);
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: false });
    const pkg = curator.curate(result);
    const dipTile = pkg.tiles.find((t) => t.shapeTag === "dip");
    assert.ok(dipTile?.magnitude !== undefined && dipTile.magnitude > 0,
      "dip magnitude should be a positive number (|z|)");
  });

  it("emits no dip tiles when stream is flat", () => {
    const result = buildResult(
      Array.from({ length: 10 }, (_, i) => ({ windowStart: i * 1000, mean: 0.95 })),
    );
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: false });
    const pkg = curator.curate(result);
    assert.equal(pkg.tiles.filter((t) => t.shapeTag === "dip").length, 0);
  });
});

// ── maxTiles cap ────────────────────────────────────────────────────────────

describe("SnapshotCurator — maxTiles cap", () => {
  it("caps the tile count at maxTiles", () => {
    // Many spikes
    const ws = Array.from({ length: 20 }, (_, i) => ({
      windowStart: i * 1000,
      mean: i % 2 === 0 ? 1.0 : 10.0,
    }));
    const result = buildResult(ws);
    const curator = new SnapshotCurator({ maxTiles: 5, spikeZThreshold: 1.0 });
    const pkg = curator.curate(result);
    assert.ok(pkg.tiles.length <= 5, `expected ≤5 tiles, got ${pkg.tiles.length}`);
  });
});

// ── spanMs + metadata ───────────────────────────────────────────────────────

describe("SnapshotCurator — package metadata", () => {
  it("records spanMs and window_ms correctly", () => {
    const result = buildResult([
      { windowStart: 5000, mean: 1 },
      { windowStart: 10_000, mean: 1 },
    ]);
    const curator = new SnapshotCurator({ includeBaseline: false });
    const pkg = curator.curate(result);
    assert.ok(pkg.spanMs);
    assert.equal(pkg.spanMs!.start, 5000);
    assert.equal(pkg.spanMs!.end, 11_000); // last windowEnd
    assert.equal(pkg.window_ms, 1000);
    assert.ok(typeof pkg.generatedAt === "number" && pkg.generatedAt > 0);
  });

  it("tiles are sorted chronologically in the final package", () => {
    const result = buildResult([
      { windowStart: 0, mean: 0.5 },
      { windowStart: 1000, mean: 0.5 },
      { windowStart: 2000, mean: 5.0 },
      { windowStart: 3000, mean: 0.5 },
      { windowStart: 10_000, mean: 0.5 }, // creates a gap at t=4000–10000
    ]);
    const curator = new SnapshotCurator({ spikeZThreshold: 1.5, includeBaseline: false });
    const pkg = curator.curate(result);
    for (let i = 1; i < pkg.tiles.length; i++) {
      assert.ok(
        pkg.tiles[i].regionStart >= pkg.tiles[i - 1].regionStart,
        `tiles should be chronological: tile ${i - 1} at ${pkg.tiles[i - 1].regionStart}, tile ${i} at ${pkg.tiles[i].regionStart}`,
      );
    }
  });
});

// ── Explicit reference lens (ROADMAP_BRIEF.md 2026-07-25 — 参照レンズ設計) ──

describe("SnapshotCurator — explicit reference lens", () => {
  it("scores against a fixed external reference so magnitude does not drift as later windows accumulate", () => {
    // Reference has a little real spread (window means alternate slightly)
    // so the standard error is non-zero and z-scores are finite.
    const reference = buildResult(
      Array.from({ length: 20 }, (_, i) => ({ windowStart: i * 1000, mean: i % 2 === 0 ? 0.94 : 0.96 })),
    );
    const burstWindow = { windowStart: 20_000, mean: 0.60, count: 10 };

    const curator = new SnapshotCurator({ includeBaseline: false });

    const shortPkg = curator.curate(buildResult([burstWindow]), reference);
    const shortDip = shortPkg.tiles.find((t) => t.shapeTag === "dip");
    assert.ok(shortDip, "burst window should be flagged as a dip against the fixed reference");

    // Append 30 quiet windows AFTER the burst and re-score against the SAME
    // reference object. Under the old self-referential design (computeGlobalStats
    // over the observation's own accumulating windows), growing the observation
    // set would shrink the population stdDev over time and change the burst
    // window's z-score even though nothing about the burst itself changed —
    // this is the "late-firing coarse dip" finding. With an explicit external
    // reference, the burst window's z-score is bit-for-bit identical.
    const longPkg = curator.curate(
      buildResult([
        burstWindow,
        ...Array.from({ length: 30 }, (_, i) => ({ windowStart: 21_000 + i * 1000, mean: 0.95 })),
      ]),
      reference,
    );
    const longDip = longPkg.tiles.find((t) => t.regionStart === burstWindow.windowStart);

    assert.ok(longDip, "burst window should still be flagged after more windows accumulate");
    assert.equal(
      longDip!.magnitude,
      shortDip!.magnitude,
      "z-score must not drift when the reference is fixed externally",
    );
  });

  it("self-reference (the default) is equivalent to passing the same LensResult explicitly", () => {
    const result = buildResult([
      { windowStart: 0, mean: 1.0 },
      { windowStart: 1000, mean: 5.0 },
    ]);
    const curator = new SnapshotCurator({ includeBaseline: false });
    const implicit = curator.curate(result);
    const explicit = curator.curate(result, result);
    assert.deepEqual({ ...implicit, generatedAt: 0 }, { ...explicit, generatedAt: 0 });
  });
});

// ── Comparator soundness (2026-07-25 self-review regressions) ───────────────

// ── Continuity correction (2026-08-17) ──────────────────────────────────────

describe("SnapshotCurator — the gate corrects for lattice-valued data, and only then", () => {
  // Background in ROADMAP_BRIEF.md 2026-08-17: on pass/fail data a window of n
  // events can only produce n+1 distinct means, and treating that staircase as
  // continuous put the package false-alarm rate at 6.85% against a 4.55%
  // design. Half a lattice step comes off the deviation before the gate sees it.
  //
  // The property that makes this honest rather than a fudge factor is that the
  // lattice is DETECTED from sufficient statistics, so the correction switches
  // itself off on data it does not apply to. Both cases below are the same
  // stream to three decimal places; the only thing that differs is whether the
  // values are two-valued.
  const REF = applyLens(
    Array.from({ length: 300 }, (_, i) => ev(i * 10, i % 25 === 0 ? 0 : 1)), // 0.96
    { window_ms: 1000 },
  );
  // 91/100 against a 0.96 baseline: 2.21σ raw, 1.99σ once the staircase is
  // accounted for — deliberately between the two, which is the only place the
  // correction is observable at all.
  const window = (perturbFirstZeroTo: number | null): LensEvent[] => {
    const out: LensEvent[] = [];
    for (let i = 0; i < 100; i++) {
      const pass = i < 91 ? 1 : 0;
      out.push(ev(100_000 + i, pass === 0 && i === 91 && perturbFirstZeroTo !== null ? perturbFirstZeroTo : pass));
    }
    return out;
  };
  const curator = new SnapshotCurator({ includeBaseline: false });
  const dips = (evts: LensEvent[]): number =>
    curator.curate(applyLens(evts, { window_ms: 1000 }), REF).tiles.filter((t) => t.shapeTag === "dip").length;

  it("does not fire on a two-valued window whose raw z clears the bar only by the lattice's own coarseness", () => {
    assert.equal(dips(window(null)), 0);
  });

  it("fires on the same window once one event lands off the lattice — even though that makes the dip shallower", () => {
    // Moving a single 0 up to 0.001 raises the window mean, so this observation
    // is strictly LESS anomalous than the one above. It fires because sumSq no
    // longer matches what two-valued data forces it to be, so the correction
    // correctly declines to apply. Nothing but the lattice test differs.
    assert.equal(dips(window(0.001)), 1);
  });

  it("reports the uncorrected z as magnitude, so the effect size Brain reads is untouched", () => {
    const tile = curator
      .curate(applyLens(window(0.001), { window_ms: 1000 }), REF)
      .tiles.find((t) => t.shapeTag === "dip");
    assert.ok(tile!.magnitude! > 2.15, `magnitude ${tile!.magnitude} should be the raw z, above the gate it passed`);
  });

  it("does not let a window with no effective evidence inflate the Šidák family", () => {
    // Found reviewing the exp(τ) commit. Past ~414τ of age every weight
    // underflows its own square, so ΣW² is exactly 0 while ΣW is not, and the
    // window's effective n collapses to 0 — an infinite standard error, so it
    // can never fire. It still passed the count-based scorability test, so it
    // counted toward the family and raised the bar for the window that COULD
    // fire: measured at 2.27σ instead of 2.00σ for a family of one.
    //
    // τ=1s and a segment seven minutes deep is enough to reach this, and
    // replaying historical spans is what the model is for.
    const stale: LensEvent[] = [];
    for (let i = 0; i < 100; i++) stale.push(ev(i, i % 20 === 0 ? 0 : 1));
    for (let i = 0; i < 3; i++) stale.push(ev(415_000 + i, 1));
    const obs = applyLens(stale, { window_ms: 1000, decay: "exp(tau=1s)", align: "epoch" });

    const dead = obs.windows.find((w) => w.windowStart === 0)!;
    assert.equal(dead.count, 100, "the window is not empty — it passes every count-based test");
    assert.equal(dead.weights!.sumW2, 0, "but its second weight moment has underflowed");
    assert.ok(dead.weights!.sumW > 0, "while its total weight has not");

    const pkg = new SnapshotCurator({ includeBaseline: false }).curate(obs, REF);
    assert.equal(pkg.selection.scoredWindowCount, 1, "only the live window is testable");
    // Family of one ⇒ the base threshold, uncorrected.
    assert.equal(pkg.selection.effectiveZThreshold, pkg.selection.baseZThreshold);
  });

  it("survives a WEIGHTING lens — the correction is about the values, not about the counts", () => {
    // Regression for the first attempt at `decay: exp(τ)`, which had
    // detectLattice refuse to answer whenever a window carried weights. That
    // reads plausibly (a weighted sum is not confined to a lattice) and is
    // measurably wrong: it put the false-alarm rate under the weighted lens
    // back at 7.1%, i.e. exactly the pre-correction figure. The two-valuedness
    // identity holds for any weights with total weight in place of count.
    //
    // τ is far longer than the segment so the arithmetic is untouched to six
    // decimals and only the SHAPE of the statistics differs — which is the one
    // thing under test.
    const lens = { window_ms: 1000, decay: "exp(tau=1000000s)" };
    const weightedRef = applyLens(
      Array.from({ length: 300 }, (_, i) => ev(i * 10, i % 25 === 0 ? 0 : 1)),
      lens,
    );
    const weightedDips = (evts: LensEvent[]): number =>
      curator.curate(applyLens(evts, lens), weightedRef).tiles.filter((t) => t.shapeTag === "dip").length;

    assert.ok(
      weightedRef.windows.every((w) => w.weights !== undefined),
      "the lens must actually be producing weighted windows, or this test proves nothing",
    );
    assert.equal(weightedDips(window(null)), 0, "the lattice correction must still apply");
    assert.equal(weightedDips(window(0.001)), 1, "and must still switch off when the lattice is broken");
  });
});

describe("SnapshotCurator — comparator scores against the reference's spread, not the window's own", () => {
  // Regression for a bug found by self-review: scoring with a Welch-style SE
  // that used each window's OWN variance made a perfectly uniform window look
  // maximally anomalous, because for bounded data an extreme mean forces a
  // near-zero within-window variance — collapsing the denominator exactly when
  // the numerator is largest. Measured on a healthy 0.95-pass stream, an
  // all-pass window scored a constant 6.57σ "spike" at every window size.
  const events = (n: number, value: number, t0: number): LensEvent[] =>
    Array.from({ length: n }, (_, i) => ev(t0 + i, value));

  /** Reference: 0.95-pass-like stream — mostly 1.0 with a scattering of 0.0. */
  const reference = applyLens(
    Array.from({ length: 600 }, (_, i) => ev(i * 10, i % 20 === 0 ? 0 : 1)),
    { window_ms: 1000 },
  );

  it("does not flag a perfectly uniform all-pass window as a spike", () => {
    // Every event equals the best possible value. Its own variance is exactly
    // zero. This must read as unremarkable, not as the strongest signal present.
    const observation = applyLens(events(50, 1.0, 100_000), { window_ms: 1000 });
    const curator = new SnapshotCurator({ includeBaseline: false });
    const pkg = curator.curate(observation, reference);
    assert.deepEqual(
      pkg.tiles.filter((t) => t.shapeTag === "spike"),
      [],
      "a uniformly healthy window must not be flagged as an anomaly",
    );
  });

  it("magnitude grows with window size for the same effect (a zero-variance window must not score a size-independent constant)", () => {
    // The bug's signature was that z did not depend on n at all. With the
    // reference supplying the yardstick, more events = more evidence = higher z.
    const curator = new SnapshotCurator({ includeBaseline: false, spikeZThreshold: 0.5 });
    const zAt = (n: number): number => {
      const pkg = curator.curate(applyLens(events(n, 0.0, 100_000), { window_ms: 1000 }), reference);
      return pkg.tiles.find((t) => t.shapeTag === "dip")!.magnitude!;
    };
    const [z10, z40] = [zAt(10), zAt(40)];
    assert.ok(z40 > z10 * 1.5,
      `z should scale with evidence: n=10 gave ${z10.toFixed(2)}, n=40 gave ${z40.toFixed(2)}`);
  });

  it("still detects a genuine drop", () => {
    const observation = applyLens(events(50, 0.2, 100_000), { window_ms: 1000 });
    const curator = new SnapshotCurator({ includeBaseline: false });
    const pkg = curator.curate(observation, reference);
    assert.ok(pkg.tiles.some((t) => t.shapeTag === "dip"), "a real drop must still fire");
  });
});

describe("SnapshotCurator — unusable reference is blindness, not quiet", () => {
  // Regression for a bug found by self-review: when the reference segment fell
  // outside retention the pooled variance was NaN, every comparison silently
  // evaluated false, and curate() returned an empty tile list indistinguishable
  // from a healthy stream. That is the silence-vs-blindness confusion this
  // project explicitly tracks, so the state is now reported.
  const observation = buildResult([
    { windowStart: 0, mean: 1.0 },
    { windowStart: 1000, mean: 0.1 },
  ]);

  it("reports referenceUsable=false for an empty reference", () => {
    const pkg = new SnapshotCurator().curate(observation, { window_ms: 1000, windows: [] });
    assert.equal(pkg.referenceUsable, false);
    assert.deepEqual(pkg.tiles.filter((t) => t.shapeTag === "dip"), [],
      "no comparison is possible, so no reference-derived tiles");
  });

  it("reports referenceUsable=false when the reference holds too few events for a variance", () => {
    const pkg = new SnapshotCurator().curate(observation, buildResult([{ windowStart: 0, mean: 1.0, count: 1 }]));
    assert.equal(pkg.referenceUsable, false);
  });

  it("reports referenceUsable=true for a normal reference", () => {
    const pkg = new SnapshotCurator().curate(observation);
    assert.equal(pkg.referenceUsable, true);
  });

  it("does not fabricate a step tile with magnitude:0 when the reference can't ground one", () => {
    // 3 sustained windows well past stepThreshold (default 0.3) — enough to
    // trigger detectSteps' run-length gate (default minRun=3) purely from the
    // mean-shift check, which only needs ref.mean and does not itself require
    // variance. Before the fix this fabricated a step_up/step_down tile with
    // magnitude:0, misreporting "measured, no shift" instead of "no yardstick".
    const sustained = buildResult([
      { windowStart: 0, mean: 1.0 },
      { windowStart: 1000, mean: 1.0 },
      { windowStart: 2000, mean: 1.0 },
    ]);
    const pkg = new SnapshotCurator().curate(sustained, buildResult([{ windowStart: 0, mean: 0.5, count: 1 }]));
    assert.equal(pkg.referenceUsable, false);
    assert.deepEqual(
      pkg.tiles.filter((t) => t.shapeTag === "step_up" || t.shapeTag === "step_down"),
      [],
      "no reference means no scored step, not a step with magnitude:0",
    );
  });
});

// ── Šidák correction (2026-07-28 "対策A") ──────────────────────────────────

describe("SnapshotCurator — Šidák-corrected spike/dip threshold scales with window count", () => {
  // Reference: 100 windows alternating mean=0/mean=2 (count=100 each) pools to
  // mean=1.0, variance~=1.0 — a fixed, reusable yardstick so every case below
  // scores the same target window against an identical population.
  const refWindows = Array.from({ length: 100 }, (_, i) => ({
    windowStart: i * 1000,
    mean: i % 2 === 0 ? 0 : 2,
    count: 100,
  }));
  const reference = buildResult(refWindows);

  // A quiet filler window sits exactly at the reference mean (z=0, never
  // fires) but still counts toward N — it is what a real second, third, ...
  // scored window in the same package would look like.
  function withFillers(targetMean: number, fillerCount: number) {
    const windows = [{ windowStart: 500_000, mean: targetMean, count: 100 }];
    for (let i = 0; i < fillerCount; i++) {
      windows.push({ windowStart: 600_000 + i * 1000, mean: 1.0, count: 100 });
    }
    const observation = buildResult(windows);
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: false });
    const pkg = curator.curate(observation, reference);
    return pkg.tiles.find((t) => t.regionStart === 500_000);
  }

  it("a ~2.2σ window fires alone (N=1, threshold is a no-op there)", () => {
    const tile = withFillers(1.221, 0);
    assert.ok(tile, "N=1 must behave exactly like the uncorrected 2.0σ threshold");
    assert.ok(Math.abs(tile!.magnitude! - 2.199) < 0.01);
  });

  it("the SAME ~2.2σ window is suppressed once enough other windows share the package (N=15)", () => {
    const tile = withFillers(1.221, 14);
    assert.equal(tile, undefined,
      "package-wide Šidák correction must raise the effective threshold above 2.2σ at N=15");
  });

  it("suppression already applies at a modest N=5, not just large packages", () => {
    const tile = withFillers(1.221, 4);
    assert.equal(tile, undefined);
  });

  it("a genuine large effect (~10σ) still fires even in a large package (N=30)", () => {
    const tile = withFillers(2.0, 29);
    assert.ok(tile, "correction must not suppress real anomalies, only inflate the noise floor");
    assert.ok(tile!.magnitude! > 9);
  });

  it("threshold correction is exactly a no-op at N=1: 2.05σ fires, 1.95σ does not", () => {
    const se = Math.sqrt(1 * (1 / 100 + 1 / 10_000));
    assert.ok(withFillers(1 + 2.05 * se, 0), "just above 2.0σ must still fire at N=1");
    assert.equal(withFillers(1 + 1.95 * se, 0), undefined, "just below 2.0σ must not fire at N=1");
  });
});

// ── Grouped curation (ROADMAP L4 group_by) ──────────────────────────────────

/**
 * A four-agent stream at a fixed per-agent rate, built from real events so the
 * dilution below is arithmetic rather than a hand-written fixture number.
 *
 * Every (agent, window) cell emits RATE_PER_AGENT events of which `passCount`
 * are 1 and the rest 0 — deterministic, so every z-score in these tests is
 * reproducible rather than seed-dependent.
 */
const RATE_PER_AGENT = 25;
const AGENTS = ["agent-a", "agent-b", "agent-c", "agent-d"];
const HEALTHY_PASSES = 24; // 24/25 = 0.96

function cell(windowStart: number, agentId: string, passCount: number): LensEvent[] {
  return Array.from({ length: RATE_PER_AGENT }, (_, i) => ({
    ts: windowStart + i * (1000 / RATE_PER_AGENT),
    value: i < passCount ? 1 : 0,
    keys: { agentId },
  }));
}

/** `sick` overrides one (window, agent) cell's pass count. */
function span(
  windowStarts: number[],
  sick?: { windowStart: number; agentId: string; passCount: number },
): LensEvent[] {
  const out: LensEvent[] = [];
  for (const ws of windowStarts) {
    for (const agentId of AGENTS) {
      const passes =
        sick && sick.windowStart === ws && sick.agentId === agentId
          ? sick.passCount
          : HEALTHY_PASSES;
      out.push(...cell(ws, agentId, passes));
    }
  }
  return out;
}

const REF_WINDOWS = [0, 1000, 2000];
const OBS_WINDOWS = [3000, 4000, 5000];
const GROUPED = { window_ms: 1000, align: "epoch" as const, group_by: ["agentId"] };
const FLAT = { window_ms: 1000, align: "epoch" as const };

describe("SnapshotCurator — group_by: the mixture hides what the group shows", () => {
  // agent-c spends part of the middle window failing: 18/25 = 0.72 against its
  // own 0.96 baseline. In the four-agent mixture that same window reads
  // (24+24+18+24)/100 = 0.90 — the dip diluted to roughly a quarter of its
  // depth, which is the recorded L4 motivation (ROADMAP_BRIEF.md 2026-07-25).
  //
  // 18, not the 20 this used before 2026-09-27: under the exact gate a 20/25
  // cell is not rare enough to clear a family of 12 (5 fails against ~1
  // expected happens by chance ~8% of the time across 12 comparisons — the
  // normal approximation had called it 3.4σ). At 18/25 the group clears its
  // bar (exact ≈3.16σ vs 2.89σ) and the mixture still does not (≈2.15σ vs 2.42σ).
  const SICK = { windowStart: 4000, agentId: "agent-c", passCount: 18 };
  const obsEvents = span(OBS_WINDOWS, SICK);
  const refEvents = span(REF_WINDOWS);
  const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: true });

  const flatPkg = curator.curate(applyLens(obsEvents, FLAT), applyLens(refEvents, FLAT));
  const groupedPkg = curator.curate(applyLens(obsEvents, GROUPED), applyLens(refEvents, GROUPED));

  it("the mixed lens does not report the dip at all", () => {
    // The mixed window's exact tail is ≈2.15σ-equivalent, under the N=3 gate
    // (2.42σ) — the dilution, not the threshold, is what hides it.
    assert.equal(flatPkg.tiles.filter((t) => t.shapeTag === "dip").length, 0);
  });

  it("the grouped lens reports it, attributed to the responsible agent", () => {
    const dips = groupedPkg.tiles.filter((t) => t.shapeTag === "dip");
    assert.equal(dips.length, 1, `expected exactly one dip, got ${dips.map((d) => d.label)}`);
    assert.equal(dips[0].group, "agent-c");
    assert.equal(dips[0].regionStart, 4000);
    assert.ok(dips[0].label.includes("agent-c"), "the label must name the group");
  });

  it("the same dip is nearly twice the effect size once it is not averaged across agents", () => {
    // The mixed window scores too low to be reported at all, so it is re-read
    // through a deliberately loose threshold purely to obtain its z. magnitude
    // is the uncorrected z in both packages, so the two are comparable.
    //
    // 0.5 and not 1.0: the extraction device has to stay clear of the gate, and
    // at 1.0 the N=3 bar (1.553σ) sat within a hundredth of this window's
    // continuity-corrected 1.55σ. That is the device interfering with the
    // measurement, not a property of grouping.
    const loose = new SnapshotCurator({ spikeZThreshold: 0.5, includeBaseline: false });
    const mixedZ = loose
      .curate(applyLens(obsEvents, FLAT), applyLens(refEvents, FLAT))
      .tiles.find((t) => t.regionStart === 4000 && t.shapeTag === "dip")!.magnitude!;
    const groupedZ = groupedPkg.tiles.find((t) => t.shapeTag === "dip")!.magnitude!;

    assert.ok(groupedZ > 3.4, `grouped z ${groupedZ}`);
    assert.ok(
      groupedZ / mixedZ > 1.9,
      `grouping deepened the effect only ${(groupedZ / mixedZ).toFixed(2)}×`,
    );
  });

  it("scores the groups, not the mixture — no untagged anomaly tiles", () => {
    const anomalies = groupedPkg.tiles.filter((t) => t.shapeTag === "dip" || t.shapeTag === "spike");
    assert.ok(anomalies.every((t) => t.group !== undefined));
  });

  it("leaves the healthy agents silent", () => {
    const flagged = new Set(
      groupedPkg.tiles
        .filter((t) => t.shapeTag === "dip" || t.shapeTag === "spike")
        .map((t) => t.group),
    );
    assert.deepEqual([...flagged], ["agent-c"]);
  });

  it("pairs each group with its own reference, not the pooled one", () => {
    // Make the OTHER agents unhealthy in the reference span, moving the pooled
    // mean a long way while agent-c's own baseline stays put. Scored against
    // the pooled reference, agent-c's magnitude would move; against its own it
    // must not.
    const skewedRef = [
      ...span(REF_WINDOWS).filter((e) => e.keys!.agentId === "agent-c"),
      ...REF_WINDOWS.flatMap((ws) =>
        AGENTS.filter((a) => a !== "agent-c").flatMap((a) => cell(ws, a, 5)),
      ),
    ];
    //
    // maxTiles is lifted for this comparison: the skew makes the other three
    // agents scream (0.96 observed against a 0.20 reference), and at the
    // default cap of 12 those louder tiles evict agent-c's — the maxTiles
    // eviction already recorded as a known sharp edge. The question here is
    // which reference agent-c was scored against, not which tiles survived.
    const uncapped = new SnapshotCurator({
      spikeZThreshold: 2.0,
      includeBaseline: true,
      maxTiles: 100,
    });
    const plain = uncapped.curate(applyLens(obsEvents, GROUPED), applyLens(refEvents, GROUPED));
    const skewed = uncapped.curate(applyLens(obsEvents, GROUPED), applyLens(skewedRef, GROUPED));

    const pick = (p: SnapshotPackage): number =>
      p.tiles.find((t) => t.group === "agent-c" && t.shapeTag === "dip")!.magnitude!;
    assert.ok(
      Math.abs(pick(plain) - pick(skewed)) < 1e-9,
      `agent-c magnitude moved ${pick(plain)} → ${pick(skewed)} when OTHER agents' reference changed`,
    );
  });
});

describe("SnapshotCurator — group_by: blindness is per group", () => {
  const curator = new SnapshotCurator({ spikeZThreshold: 2.0 });

  it("names groups it could not score instead of silently omitting them", () => {
    // agent-d appears only in the observation — a newly-started agent. There is
    // no same-group history to compare it against, and falling back to the
    // pooled reference would compare one agent to the mixture, which is the
    // dilution group_by exists to remove.
    const refEvents = span(REF_WINDOWS).filter((e) => e.keys!.agentId !== "agent-d");
    const obsEvents = span(OBS_WINDOWS, { windowStart: 4000, agentId: "agent-d", passCount: 2 });
    const pkg = curator.curate(applyLens(obsEvents, GROUPED), applyLens(refEvents, GROUPED));

    assert.deepEqual(pkg.unscoredGroups, ["agent-d"]);
    assert.equal(
      pkg.tiles.some((t) => t.group === "agent-d"),
      false,
      "an unscorable group must not produce anomaly tiles",
    );
  });

  it("omits the field entirely when every observed group was scorable", () => {
    const pkg = curator.curate(
      applyLens(span(OBS_WINDOWS), GROUPED),
      applyLens(span(REF_WINDOWS), GROUPED),
    );
    assert.equal(pkg.unscoredGroups, undefined);
  });

  it("also names a group whose OWN reference pool is degenerate, not just an absent one", () => {
    // agent-c's reference is a uniform 100% pass rate across all three
    // windows — real events, effectiveN well above 2, but zero within-agent
    // spread, so its pooled reference variance is exactly 0. Before
    // isReferenceUsable unified the package-level flag with buildScoringUnits
    // (this fix), the group path only checked effectiveN>=2, not variance>0,
    // so this group silently entered scoring: comparisonSE returned 0, so it
    // never fired a tile, but it was reported as SCORED-AND-QUIET rather than
    // UNSCORABLE — indistinguishable from a genuinely healthy, well-grounded
    // group. Mirrors the whole-package bug pinned above ("a degenerate
    // reference is blindness, not quiet"), reached here through group_by.
    const refEvents = [
      ...span(REF_WINDOWS).filter((e) => e.keys!.agentId !== "agent-c"),
      ...REF_WINDOWS.flatMap((ws) => cell(ws, "agent-c", RATE_PER_AGENT)), // 100% pass, zero spread
    ];
    const obsEvents = span(OBS_WINDOWS, { windowStart: 4000, agentId: "agent-c", passCount: 5 });
    const pkg = curator.curate(applyLens(obsEvents, GROUPED), applyLens(refEvents, GROUPED));

    assert.ok(
      pkg.unscoredGroups?.includes("agent-c"),
      `expected agent-c in unscoredGroups, got ${JSON.stringify(pkg.unscoredGroups)}`,
    );
    assert.equal(
      pkg.tiles.some((t) => t.group === "agent-c"),
      false,
      "an unscorable group must not produce tiles, scored-quiet or otherwise",
    );
  });
});

describe("SnapshotCurator — group_by: the Šidák family is the package, not the group", () => {
  // Grouping turns N windows into N×G comparisons. If each group carried its
  // own fresh budget the package-level false-alarm rate would climb with the
  // number of groups — exactly the inflation 対策A removed for window count.
  // The cost is real and is pinned here: the same anomaly at the same depth
  // fires when it is the only group and does not when it is one of four.
  const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: false });

  // This pair needs an effect BETWEEN two bars 0.47σ apart, and the 25-event
  // cells the rest of this file uses cannot express one: on that lattice the
  // neighbouring depths score 2.19σ and 3.07σ (continuity-corrected), which
  // straddle both bars together. That is the discreteness finding of
  // 2026-08-17 showing up as a test-authoring constraint, so the fixture is
  // made finer here rather than the assertion loosened. At 200 events per cell
  // the correction costs 0.16σ instead of 0.44σ and a borderline exists again.
  const DENSE_RATE = 200;
  const DENSE_HEALTHY = 192; // 192/200 = 0.96, the same rate as the shared fixture
  // 182, not 183 (2026-09-27): the exact gate puts 183/200 at ≈2.38σ-equivalent,
  // under BOTH bars; 182/200 is ≈2.60σ — above N=3 (2.42σ), below N=12 (2.89σ).
  // The raw z Brain reads as magnitude is 3.12σ; the gap between the two is the
  // skew of a failure count the normal approximation had been ignoring.
  const BORDERLINE = 182;

  function denseCell(windowStart: number, agentId: string, passCount: number): LensEvent[] {
    return Array.from({ length: DENSE_RATE }, (_, i) => ({
      ts: windowStart + i * (1000 / DENSE_RATE),
      value: i < passCount ? 1 : 0,
      keys: { agentId },
    }));
  }
  function denseSpan(windowStarts: number[], sickWindow?: number): LensEvent[] {
    const out: LensEvent[] = [];
    for (const ws of windowStarts) {
      for (const agentId of AGENTS) {
        const passes =
          ws === sickWindow && agentId === "agent-c" ? BORDERLINE : DENSE_HEALTHY;
        out.push(...denseCell(ws, agentId, passes));
      }
    }
    return out;
  }
  const onlyC = (evts: LensEvent[]): LensEvent[] =>
    evts.filter((e) => e.keys!.agentId === "agent-c");

  it("fires at family size 3 (one group × three windows)", () => {
    const pkg = curator.curate(
      applyLens(onlyC(denseSpan(OBS_WINDOWS, 4000)), GROUPED),
      applyLens(onlyC(denseSpan(REF_WINDOWS)), GROUPED),
    );
    const dip = pkg.tiles.find((t) => t.shapeTag === "dip");
    assert.ok(dip, "a ≈2.60σ-equivalent dip must clear the N=3 bar (2.42σ)");
    assert.ok(dip!.magnitude! > 3.0 && dip!.magnitude! < 3.25, `magnitude ${dip!.magnitude}`);
  });

  it("does not fire at family size 12 (four groups × three windows)", () => {
    const pkg = curator.curate(
      applyLens(denseSpan(OBS_WINDOWS, 4000), GROUPED),
      applyLens(denseSpan(REF_WINDOWS), GROUPED),
    );
    assert.equal(
      pkg.tiles.filter((t) => t.shapeTag === "dip").length,
      0,
      "the same depth must not clear the N=12 bar (2.89σ) — grouping costs sensitivity",
    );
  });
});

describe("SnapshotCurator — group_by: a single group falling silent is a gap", () => {
  it("detects a gap inside one group that the mixed stream never shows", () => {
    // agent-d stops reporting for three windows while the others carry on, so
    // the mixture has no hole at all — the CG case that motivates per-group
    // gap detection.
    const windows = [3000, 4000, 5000, 6000, 7000];
    const events = windows.flatMap((ws) =>
      AGENTS.filter((a) => a !== "agent-d" || ws === 3000 || ws === 7000).flatMap((a) =>
        cell(ws, a, HEALTHY_PASSES),
      ),
    );
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: false });
    const pkg = curator.curate(applyLens(events, GROUPED), applyLens(span(REF_WINDOWS), GROUPED));

    const gaps = pkg.tiles.filter((t) => t.shapeTag === "gap");
    assert.equal(gaps.length, 1, `expected one gap, got ${gaps.map((g) => g.label)}`);
    assert.equal(gaps[0].group, "agent-d");
    assert.equal(gaps[0].regionStart, 4000);
    assert.equal(gaps[0].regionEnd, 7000);

    // The mixed lens over the same events reports nothing missing.
    const flatPkg = curator.curate(applyLens(events, FLAT), applyLens(span(REF_WINDOWS), FLAT));
    assert.equal(flatPkg.tiles.filter((t) => t.shapeTag === "gap").length, 0);
  });
});

// ── agg_func: median — curator refuses to score it (ROADMAP_BRIEF.md 2026-08-18 (5) §C / 2026-08-23) ──

describe("SnapshotCurator — agg_func: median is unscorable, not silently scored", () => {
  const medEvents = (n: number, fromTs: number): LensEvent[] =>
    Array.from({ length: n }, (_, i) => ({ ts: fromTs + i * 10, value: i % 5 }));

  it("sets aggFuncUnscored and never produces a tile, even for an obviously anomalous median observation", () => {
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: true });
    const observation = applyLens(medEvents(50, 0), { window_ms: 1000, agg_func: "median" });
    const reference = applyLens(medEvents(50, 0), { window_ms: 1000, agg_func: "median" });
    const pkg = curator.curate(observation, reference);

    assert.equal(pkg.aggFuncUnscored, true);
    assert.deepEqual(pkg.tiles, []);
    assert.equal(pkg.referenceUsable, false, "median means no z-test model, not merely no yardstick");
  });

  it("also refuses when only the REFERENCE lens is median (a mean observation scored against it would be meaningless)", () => {
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: true });
    const observation = applyLens(medEvents(50, 0), { window_ms: 1000 }); // plain mean
    const reference = applyLens(medEvents(50, 0), { window_ms: 1000, agg_func: "median" });
    const pkg = curator.curate(observation, reference);

    assert.equal(pkg.aggFuncUnscored, true);
    assert.deepEqual(pkg.tiles, []);
  });

  it("agg_func: percentile is refused the same way as median", () => {
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: true });
    const pctLens = { window_ms: 1000, agg_func: "percentile", agg_percentile: 95 };
    const pkg = curator.curate(
      applyLens(medEvents(50, 0), pctLens),
      applyLens(medEvents(50, 0), pctLens),
    );
    assert.equal(pkg.aggFuncUnscored, true);
    assert.deepEqual(pkg.tiles, []);
  });

  it("a plain mean lens is entirely unaffected: no aggFuncUnscored field at all", () => {
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: true });
    const observation = applyLens(medEvents(50, 0), { window_ms: 1000 });
    const pkg = curator.curate(observation);
    assert.equal(pkg.aggFuncUnscored, undefined);
  });

  it("group_by: a median lens is refused even though groups carry their own real medians in `mean`", () => {
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: true });
    const events: LensEvent[] = [
      { ts: 0, value: 1, keys: { agentId: "A" } },
      { ts: 10, value: 5, keys: { agentId: "A" } },
      { ts: 20, value: 9, keys: { agentId: "A" } },
    ];
    const observation = applyLens(events, { window_ms: 1000, group_by: ["agentId"], agg_func: "median" });
    // The raw LensResult still carries the real median — the curator declines to JUDGE it, not to compute it.
    assert.equal(observation.groups![0].windows[0].mean, 5);

    const pkg = curator.curate(observation);
    assert.equal(pkg.aggFuncUnscored, true);
    assert.deepEqual(pkg.tiles, []);
    assert.equal(pkg.unscoredGroups, undefined, "the whole-package flag replaces the group-level one here, not alongside it");
  });
});

// ── overdispersed null (2026-10-07) ─────────────────────────────────────────

/**
 * A random-effects stream: each 1s window draws its own latent pass rate
 * around `center` with sd `latentSd`, then `perWindow` Bernoulli events at it.
 * latentSd 0 is the iid stream every earlier calibration used; > 0 is the
 * shape H1 found on real data (events inside a window share more than the
 * reference rate). `dropAt` forces one window's latent rate to `dropTo`.
 */
function clusteredResult(
  seed: number,
  fromTs: number,
  windows: number,
  perWindow: number,
  latentSd: number,
  drop?: { at: number; to: number },
): LensResult {
  const rand = rng32(seed);
  const events: LensEvent[] = [];
  for (let k = 0; k < windows; k++) {
    const u1 = rand() || 1e-12;
    const u2 = rand();
    let p = 0.6 + latentSd * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    if (drop !== undefined && k === drop.at) p = drop.to;
    p = Math.min(0.98, Math.max(0.02, p));
    for (let i = 0; i < perWindow; i++) {
      events.push({ ts: fromTs + k * 1000 + Math.floor(rand() * 1000), value: rand() < p ? 1 : 0 });
    }
  }
  return applyLens(events, { window_ms: 1000, align: "epoch" });
}

describe("SnapshotCurator — overdispersed null (events in a window are not independent)", () => {
  const SEEDS = 300;
  const fires = (pkg: SnapshotPackage) => pkg.tiles.some((t) => t.shapeTag === "spike" || t.shapeTag === "dip");
  const rate = (nullModel: "independent" | "overdispersed", latentSd: number) => {
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: false, nullModel });
    let n = 0;
    for (let s = 1; s <= SEEDS; s++) {
      if (fires(curator.curate(clusteredResult(s * 104729, 10_000, 10, 35, latentSd), clusteredResult(s * 7919, 0, 10, 35, latentSd)))) n++;
    }
    return n / SEEDS;
  };

  it("holds the design rate on a clustered null that the independent model floods", () => {
    // Measured (1000 seeds): independent 48.9%, overdispersed 5.0% against a 4.55% design.
    const independent = rate("independent", 0.1);
    const overdispersed = rate("overdispersed", 0.1);
    assert.ok(independent > 0.35, `independent model must be visibly broken here — got ${independent}`);
    assert.ok(overdispersed < 0.08, `overdispersed must sit near design — got ${overdispersed}`);
  });

  it("is conservative, not liberal, on the iid stream it no longer assumes", () => {
    // τ̂² clears its clamp by chance on about half of iid references; the price is
    // a lower rate (and power), never a higher one. Measured: 4.1% → 2.4%.
    assert.ok(rate("overdispersed", 0) <= rate("independent", 0));
  });

  it("still catches a window whose latent rate collapses", () => {
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: false, nullModel: "overdispersed" });
    let hit = 0;
    for (let s = 1; s <= 100; s++) {
      const pkg = curator.curate(
        clusteredResult(s * 104729, 10_000, 10, 35, 0.1, { at: 4, to: 0.05 }),
        clusteredResult(s * 7919, 0, 10, 35, 0.1),
      );
      if (pkg.tiles.some((t) => t.shapeTag === "dip" && t.regionStart === 14_000)) hit++;
    }
    // Measured 82% at 1000 seeds (independent: 100%, at the cost of the flood above).
    assert.ok(hit >= 65, `a 0.6 → 0.05 collapse must still fire most of the time — ${hit}/100`);
  });

  it("estimates τ² from the reference alone — the observation cannot widen its own yardstick", () => {
    const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: false, nullModel: "overdispersed" });
    const reference = clusteredResult(11, 0, 10, 35, 0.1);
    const calm = curator.curate(clusteredResult(12, 10_000, 10, 35, 0), reference);
    const wild = curator.curate(clusteredResult(12, 10_000, 10, 35, 0.3), reference);
    assert.ok(calm.overdispersion![0].tau2 > 0);
    assert.equal(wild.overdispersion![0].tau2, calm.overdispersion![0].tau2);
  });

  it("is bit-identical to the independent model where the reference shows no excess spread", () => {
    // Every reference window at exactly the same mix → MSB ≤ MSW → τ̂² clamps to 0.
    const even: LensEvent[] = [];
    for (let k = 0; k < 10; k++) for (let i = 0; i < 20; i++) even.push({ ts: k * 1000 + i * 40, value: i % 4 === 0 ? 0 : 1 });
    const reference = applyLens(even, { window_ms: 1000, align: "epoch" });
    const observation = clusteredResult(5, 10_000, 10, 20, 0.2);
    const a = new SnapshotCurator({ spikeZThreshold: 2.0 }).curate(observation, reference);
    const b = new SnapshotCurator({ spikeZThreshold: 2.0, nullModel: "overdispersed" }).curate(observation, reference);
    assert.deepEqual(b.overdispersion, [{ tau2: 0 }]);
    const { overdispersion: _, generatedAt: _b, ...restB } = b;
    const { generatedAt: _a, ...restA } = a;
    assert.deepEqual(restB, restA);
  });

  it("gates step tiles with τ²: the independent gate fires on a clustered null, the overdispersed one does not", () => {
    // Measured (300 seeds, latent sd 0.15): independent 25 step packages, overdispersed 0.
    // The count under "independent" is the same with or without its own gate
    // (2026-10-14 (3)): at 35 events per window the clustered runs clear an
    // SE that leaves τ² out by a wide margin.
    const steps = (nullModel: "independent" | "overdispersed") => {
      const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: false, nullModel });
      let n = 0;
      for (let s = 1; s <= SEEDS; s++) {
        const pkg = curator.curate(clusteredResult(s * 104729, 10_000, 10, 35, 0.15), clusteredResult(s * 7919, 0, 10, 35, 0.15));
        if (pkg.tiles.some((t) => t.shapeTag === "step_up" || t.shapeTag === "step_down")) n++;
      }
      return n;
    };
    assert.ok(steps("independent") >= 15, "the independent gate must be visibly firing here");
    assert.ok(steps("overdispersed") <= 3);
  });

  it("still reports a sustained step when the reference shows no excess spread", () => {
    // τ̂² = 0 → the step gate is the independent-sampling one, which a 0.75 → 0.2
    // drop over five 20-event windows clears by a wide margin.
    const even: LensEvent[] = [];
    for (let k = 0; k < 10; k++) for (let i = 0; i < 20; i++) even.push({ ts: k * 1000 + i * 40, value: i % 4 === 0 ? 0 : 1 });
    const reference = applyLens(even, { window_ms: 1000, align: "epoch" });
    const drop: LensEvent[] = [];
    for (let k = 0; k < 10; k++) for (let i = 0; i < 20; i++) drop.push({ ts: 10_000 + k * 1000 + i * 40, value: k >= 5 ? (i % 5 === 0 ? 1 : 0) : (i % 4 === 0 ? 0 : 1) });
    const pkg = new SnapshotCurator({ spikeZThreshold: 2.0, nullModel: "overdispersed" }).curate(
      applyLens(drop, { window_ms: 1000, align: "epoch" }),
      reference,
    );
    assert.deepEqual(pkg.overdispersion, [{ tau2: 0 }]);
    assert.ok(pkg.tiles.some((t) => t.shapeTag === "step_down" && t.regionStart === 15_000));
  });

  it("the default carries no overdispersion field at all", () => {
    const pkg = new SnapshotCurator().curate(clusteredResult(3, 10_000, 10, 35, 0.1), clusteredResult(4, 0, 10, 35, 0.1));
    assert.equal(pkg.overdispersion, undefined);
  });
});

// ── variogram null (2026-10-14 (5)) ─────────────────────────────────────────

/**
 * H history windows, then K reference windows, then K observation windows, on
 * one latent path: x is an AR(1) with lag-1 correlation `rho` and stationary
 * sd `sd` per 1s window, the window's rate 0.6 + x. rho 0 = independent latent
 * rates (the overdispersed null's own assumption), sd 0 = the iid stream.
 * `drop` forces observation window `at` to rate `to`.
 */
function latentTrial(
  seed: number,
  o: { H: number; K: number; per: number; rho: number; sd: number; drop?: { at: number; to: number; len?: number } },
): { observation: LensResult; reference: LensResult; history: LensResult } {
  const rand = rng32(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-12)) * Math.cos(2 * Math.PI * rand());
  const events: LensEvent[] = [];
  let x = o.sd * gauss();
  for (let k = 0; k < o.H + 2 * o.K; k++) {
    if (k > 0) x = o.rho * x + Math.sqrt(1 - o.rho * o.rho) * o.sd * gauss();
    let p = Math.min(0.98, Math.max(0.02, 0.6 + x));
    const d = k - (o.H + o.K + (o.drop?.at ?? 0));
    if (o.drop !== undefined && d >= 0 && d < (o.drop.len ?? 1)) p = o.drop.to;
    for (let i = 0; i < o.per; i++) events.push({ ts: k * 1000 + Math.floor(rand() * 1000), value: rand() < p ? 1 : 0 });
  }
  events.sort((a, b) => a.ts - b.ts);
  const cut = (from: number, to: number) =>
    applyLens(events.filter((e) => e.ts >= from * 1000 && e.ts < to * 1000), { window_ms: 1000, align: "epoch" });
  return {
    observation: cut(o.H + o.K, o.H + 2 * o.K),
    reference: cut(o.H, o.H + o.K),
    history: cut(0, o.H + o.K),
  };
}

describe("SnapshotCurator — variogram null (the latent rate drifts over time)", () => {
  const curatorFor = (nullModel: "independent" | "overdispersed" | "variogram") =>
    new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: false, nullModel });
  const rate = (
    nullModel: "independent" | "overdispersed" | "variogram",
    o: Parameters<typeof latentTrial>[1],
    hit: (pkg: SnapshotPackage) => boolean = (pkg) => pkg.tiles.length > 0,
  ) => {
    const curator = curatorFor(nullModel);
    let n = 0;
    for (let s = 1; s <= 200; s++) {
      const t = latentTrial(s * 104729, o);
      if (hit(curator.curate(t.observation, t.reference, { history: t.history }))) n++;
    }
    return n / 200;
  };

  it("holds the design rate where the latent rate wanders, which the overdispersed null does not", () => {
    // Measured (200 seeds, 30 + 30 windows, 300 history): overdispersed 14.0%, variogram 5.5%
    // (4.0% over 1000 seeds).
    // τ² from inside the reference cannot see lags past the reference; γ from the history can.
    const ar = { H: 300, K: 30, per: 100, rho: 0.97, sd: 0.05 };
    assert.ok(rate("overdispersed", ar) > 0.1, "the overdispersed null must be visibly broken here");
    assert.ok(rate("variogram", ar) < 0.07);
  });

  it("gives back the power the overdispersed null spent on iid data", () => {
    // Measured (200 seeds, one window 0.6 → 0.25): independent 89.0%, overdispersed 63.5%,
    // variogram 88.0%. γ̂ ≈ 0 rests on hundreds of history windows rather than ten.
    const drop = { H: 200, K: 10, per: 35, rho: 0, sd: 0, drop: { at: 4, to: 0.25 } };
    const dip = (pkg: SnapshotPackage) => pkg.tiles.some((t) => t.shapeTag === "dip");
    const variogram = rate("variogram", drop, dip);
    assert.ok(variogram >= 0.78, `variogram power ${variogram}`);
    assert.ok(variogram > rate("overdispersed", drop, dip) + 0.1);
  });

  it("stays at or under the design rate on independent latent rates and on the iid stream", () => {
    // Measured: iid 3.0%, latent sd 0.1 (flat γ) 5.0% (4.7% over 1000 seeds).
    assert.ok(rate("variogram", { H: 200, K: 10, per: 35, rho: 0, sd: 0 }) < 0.06);
    assert.ok(rate("variogram", { H: 200, K: 10, per: 35, rho: 0, sd: 0.1 }) < 0.07);
  });

  it("reads the history only up to the reference's end — the observation cannot widen its own yardstick", () => {
    const t = latentTrial(17, { H: 100, K: 10, per: 35, rho: 0.9, sd: 0.1 });
    const wild = latentTrial(18, { H: 100, K: 10, per: 35, rho: 0, sd: 0.4 }).observation;
    // The same history, but running on into an observation span that swings wildly.
    const longer: LensResult = { ...t.history, windows: [...t.history.windows, ...wild.windows] };
    const curator = curatorFor("variogram");
    const { generatedAt: _a, ...cut } = curator.curate(wild, t.reference, { history: t.history });
    const { generatedAt: _b, ...fed } = curator.curate(wild, t.reference, { history: longer });
    assert.deepEqual(fed, cut);
  });

  it("says what it extrapolated when no history is given", () => {
    const t = latentTrial(5, { H: 0, K: 10, per: 35, rho: 0, sd: 0.1 });
    const pkg = curatorFor("variogram").curate(t.observation, t.reference);
    const v = pkg.variogram![0];
    assert.equal(v.historyWindows, 10, "the reference stands in for the history");
    assert.equal(v.extrapolatedFromLag, 10, "lags past the reference repeat the last estimate");
    assert.equal(v.gamma.length, 20);
    assert.equal(v.gamma[0], 0);
    assert.equal(v.df, 1);
  });

  it("keeps the step out of the Šidák family — the family is the scored windows (2026-10-14 (6))", () => {
    const t = latentTrial(5, { H: 50, K: 10, per: 35, rho: 0, sd: 0 });
    const v = curatorFor("variogram").curate(t.observation, t.reference, { history: t.history });
    const o = curatorFor("overdispersed").curate(t.observation, t.reference, { history: t.history });
    assert.equal(v.selection.scoredWindowCount, 10);
    assert.equal(v.selection.effectiveZThreshold, o.selection.effectiveZThreshold);
  });

  it("never raises a step on its own: every step tile holds a same-direction spike/dip window", () => {
    // Thin windows on a wandering latent rate, where the ratio rule alone marks runs often.
    const curator = curatorFor("variogram");
    let steps = 0;
    for (let s = 1; s <= 200; s++) {
      const t = latentTrial(s * 7919, { H: 100, K: 10, per: 10, rho: 0.9, sd: 0.15 });
      const pkg = curator.curate(t.observation, t.reference, { history: t.history });
      for (const step of pkg.tiles.filter((x) => x.shapeTag === "step_up" || x.shapeTag === "step_down")) {
        steps++;
        const want = step.shapeTag === "step_up" ? "spike" : "dip";
        assert.ok(
          pkg.tiles.some((x) => x.shapeTag === want && x.regionStart >= step.regionStart && x.regionEnd <= step.regionEnd),
          `seed ${s}: ${step.label} stands alone`,
        );
      }
    }
    assert.ok(steps > 0, "the scenario must produce some steps for this to test anything");
  });

  it("still names the shape of a real drop the gate caught", () => {
    const t = latentTrial(11, { H: 200, K: 10, per: 100, rho: 0, sd: 0, drop: { at: 4, to: 0.3, len: 4 } });
    const pkg = curatorFor("variogram").curate(t.observation, t.reference, { history: t.history });
    const step = pkg.tiles.find((x) => x.shapeTag === "step_down");
    assert.ok(step, "a 4-window drop to 0.3 must be described as a step_down");
    assert.ok(pkg.tiles.some((x) => x.shapeTag === "dip" && x.regionStart >= step.regionStart));
  });

  it("labels each spike/dip with its volume against the reference's median window", () => {
    // The drop window carries 3× the events: a rate moving WITH its volume
    // (2026-10-14 (7)). A rate moving at steady volume reads 1×.
    for (const [mult, want] of [[3, 3], [1, 1]] as const) {
      const t = latentTrial(11, { H: 200, K: 10, per: 100, rho: 0, sd: 0, drop: { at: 4, to: 0.2 } });
      const target = t.observation.windows[4];
      const scaled = { ...target, count: target.count * mult, sumSq: target.sumSq * mult };
      const observation = { ...t.observation, windows: t.observation.windows.map((w) => (w === target ? scaled : w)) };
      const pkg = curatorFor("variogram").curate(observation, t.reference, { history: t.history });
      const dip = pkg.tiles.find((x) => x.shapeTag === "dip" && x.regionStart === target.windowStart);
      assert.ok(dip, `×${mult}: the drop must fire`);
      const typical = [...t.reference.windows.map((w) => w.count)].sort((a, b) => a - b)[t.reference.windows.length >> 1];
      assert.equal(dip.volumeRatio, scaled.count / typical);
      assert.ok(Math.abs(dip.volumeRatio! - want) < 0.25, `×${mult}: volumeRatio ${dip.volumeRatio}`);
      assert.match(dip.description, /Volume \d+\.\d\d× the reference's median window\./);
    }
  });

  it("leaves the other nulls' tiles without a volume label", () => {
    const t = latentTrial(11, { H: 200, K: 10, per: 100, rho: 0, sd: 0, drop: { at: 4, to: 0.2 } });
    for (const m of ["independent", "overdispersed"] as const) {
      const pkg = curatorFor(m).curate(t.observation, t.reference, { history: t.history });
      assert.ok(pkg.tiles.some((x) => x.shapeTag === "dip"), `${m}: the drop must fire`);
      for (const x of pkg.tiles) {
        assert.equal(x.volumeRatio, undefined);
        assert.doesNotMatch(x.description, /Volume/);
      }
    }
  });

  it("leaves the other nulls' packages without a variogram field, history or not", () => {
    const t = latentTrial(5, { H: 50, K: 10, per: 35, rho: 0, sd: 0.1 });
    for (const m of ["independent", "overdispersed"] as const) {
      const withHistory = curatorFor(m).curate(t.observation, t.reference, { history: t.history });
      const without = curatorFor(m).curate(t.observation, t.reference);
      assert.equal(withHistory.variogram, undefined);
      const { generatedAt: _a, ...a } = withHistory;
      const { generatedAt: _b, ...b } = without;
      assert.deepEqual(a, b, `${m} must ignore the history entirely`);
    }
  });
});

describe("studentUpperTail", () => {
  it("matches reference Student-t tails", () => {
    for (const [t, df, expected] of [[2, 5, 0.05097], [1, 1, 0.25], [3, 10, 0.006672], [5, 3, 0.007696], [0, 7, 0.5]]) {
      assert.ok(Math.abs(studentUpperTail(t, df) - expected) < 2e-6, `P(T_${df} > ${t})`);
    }
  });
});

// ── sensitivity: what the gate could have seen (2026-11-02 (2)) ───────────────

describe("SnapshotCurator — sensitivity (the smallest shift the gate would catch)", () => {
  const strip = (pkg: SnapshotPackage) => {
    const { generatedAt: _g, sensitivity: _s, windowScores, ...rest } = pkg;
    return { ...rest, windowScores: windowScores?.map(({ mde: _m, ...w }) => w) };
  };
  const nulls = ["independent", "overdispersed", "variogram"] as const;

  it("is off by default, and turning it on changes no score, threshold or tile", () => {
    for (const nullModel of nulls) {
      const t = latentTrial(7, { H: 60, K: 10, per: 100, rho: 0.9, sd: 0.04, drop: { at: 3, to: 0.05 } });
      const plain = new SnapshotCurator({ nullModel, recordWindowScores: true }).curate(t.observation, t.reference, { history: t.history });
      const seen = new SnapshotCurator({ nullModel, recordWindowScores: true, sensitivityPower: 0.8 }).curate(t.observation, t.reference, { history: t.history });
      assert.equal(plain.sensitivity, undefined);
      assert.ok(plain.windowScores!.every((s) => s.mde === undefined));
      assert.ok(seen.sensitivity !== undefined && seen.windowScores!.every((s) => s.mde !== undefined));
      assert.deepEqual(strip(seen), strip(plain), nullModel);
      assert.ok(plain.tiles.some((x) => x.shapeTag === "dip"), `the planted drop is still found (${nullModel})`);
    }
  });

  it("refuses a power that is not a probability", () => {
    for (const p of [0, 1, 1.2, -0.1, Number.NaN]) assert.throws(() => new SnapshotCurator({ sensitivityPower: p }), RangeError);
  });

  it("quotes larger shifts for thinner windows and for a higher power, on the exact tail for two-valued data", () => {
    const thin = bernoulliResult(3, 0.6, 0, 10_000, 300);
    const thick = bernoulliResult(4, 0.6, 0, 10_000, 3000);
    const ref = bernoulliResult(5, 0.6, -10_000, 10_000, 3000);
    const at = (obs: LensResult, power: number) => new SnapshotCurator({ sensitivityPower: power }).curate(obs, ref).sensitivity!.units[0];
    const a = at(thin, 0.8);
    const b = at(thick, 0.8);
    assert.equal(a.exactWindows, a.windows, "binary windows under 2000 events are read on the exact tail");
    assert.ok(a.typicalCount < 50 && b.typicalCount > 250);
    assert.ok(a.dip!.median > 2 * b.dip!.median, `${a.dip!.median} vs ${b.dip!.median}`);
    assert.ok(at(thick, 0.95).dip!.median > b.dip!.median);
    assert.ok(at(thick, 0.5).dip!.median < b.dip!.median);
    assert.ok(b.dip!.min <= b.dip!.median && b.dip!.median <= b.dip!.max);
  });

  it("says when the data's range ends before the shift: a 0.98 rate cannot rise far enough", () => {
    const obs = bernoulliResult(6, 0.98, 0, 10_000, 200);
    const ref = bernoulliResult(7, 0.98, -10_000, 10_000, 2000);
    const u = new SnapshotCurator({ sensitivityPower: 0.8, recordWindowScores: true }).curate(obs, ref);
    const unit = u.sensitivity!.units[0];
    assert.equal(unit.spike, null, "no window can rise enough above 0.98 to clear the gate");
    assert.ok(unit.dip !== null && unit.dip.median > 0.1);
    assert.ok(u.windowScores!.every((s) => s.mde!.spike === null));
  });

  it("uses the normal approximation on continuous data and quotes both directions", () => {
    const rand = rng32(9);
    const events: LensEvent[] = [];
    for (let i = 0; i < 4000; i++) events.push({ ts: -10_000 + Math.floor(rand() * 20_000), value: rand() });
    const all = applyLens(events, { window_ms: 1000, align: "epoch" });
    const ref = { ...all, windows: all.windows.filter((w) => w.windowStart < 0) };
    const obs = { ...all, windows: all.windows.filter((w) => w.windowStart >= 0) };
    const unit = new SnapshotCurator({ sensitivityPower: 0.8 }).curate(obs, ref).sensitivity!.units[0];
    assert.equal(unit.exactWindows, 0);
    // σ of U(0,1) is 0.289; ~200 events per window, 10 windows: (2.81 + 0.84)·0.289·√(1/200 + 1/2000) ≈ 0.078.
    assert.ok(unit.dip!.median > 0.06 && unit.dip!.median < 0.1, `${unit.dip!.median}`);
    assert.ok(Math.abs(unit.spike!.median - unit.dip!.median) < 1e-9, "symmetric where nothing bounds the shift");
  });

  it("names every scored group, and only those", () => {
    const rand = rng32(12);
    const events: LensEvent[] = [];
    for (let i = 0; i < 6000; i++) {
      const agent = ["a", "b", "c"][Math.floor(rand() * 3)];
      events.push({ ts: -10_000 + Math.floor(rand() * 20_000), value: rand() < 0.7 ? 1 : 0, keys: { agentId: agent } });
    }
    const all = applyLens(events, { window_ms: 1000, align: "epoch", group_by: ["agentId"] });
    const part = (keep: (w: { windowStart: number }) => boolean): LensResult => ({
      ...all,
      windows: all.windows.filter(keep),
      groups: all.groups!.map((g) => ({ ...g, windows: g.windows.filter(keep) })),
    });
    const pkg = new SnapshotCurator({ sensitivityPower: 0.8 }).curate(part((w) => w.windowStart >= 0), part((w) => w.windowStart < 0));
    assert.deepEqual(pkg.sensitivity!.units.map((u) => u.group).sort(), all.groups!.map((g) => g.label).sort());
    assert.ok(pkg.sensitivity!.units.every((u) => u.windows === 10 && u.dip !== null));
  });
});

describe("failureCount (ROADMAP C19)", () => {
  const HOUR = 3_600_000;
  /** `n` events in hour `i`, the first `fails` failing, the rest passing. */
  const hour = (i: number, n: number, fails: number): LensEvent[] =>
    Array.from({ length: n }, (_, k) => ev(i * HOUR + k * 1000, k < fails ? 0 : 1));
  const lens = { window_ms: HOUR, align: "epoch" as const };
  // 6 reference hours with 2 failures each, then 3 observed hours with 0, 3 and 12.
  const referenceEvents = Array.from({ length: 6 }, (_, i) => hour(i, 200, 2)).flat();
  const observedEvents = [...hour(6, 200, 0), ...hour(7, 200, 3), ...hour(8, 200, 12)];
  const reference = applyLens(referenceEvents, lens);
  const observation = applyLens(observedEvents, lens);

  it("counts the failed tests of each observed window and names the windows holding at least burstAt", () => {
    const pkg = new SnapshotCurator({ failureCount: 10 }).curate(observation, reference);
    assert.deepEqual(pkg.failures!.windows.map((w) => [w.windowStart / HOUR, w.failed, w.total]), [[7, 3, 200], [8, 12, 200]]);
    assert.deepEqual(pkg.failures!.bursts.map((w) => w.windowStart / HOUR), [8]);
    assert.equal(pkg.failures!.burstAt, 10);
    assert.equal(pkg.failures!.unjudgedWindows, 0);
  });

  it("states a count and no cause: nothing in the package calls a burst a regression", () => {
    const pkg = new SnapshotCurator({ failureCount: 10 }).curate(observation, reference);
    assert.deepEqual(Object.keys(pkg.failures!).sort(), ["burstAt", "bursts", "unjudgedWindows", "windows"]);
  });

  it("changes nothing else: the package is the one built without the option, plus `failures`", () => {
    const off = new SnapshotCurator({}).curate(observation, reference);
    const on = new SnapshotCurator({ failureCount: 10 }).curate(observation, reference);
    // generatedAt is the wall clock of each curate() call: two calls a millisecond apart differ (flaked 2026-11-27).
    const { failures, generatedAt: _on, ...rest } = on;
    const { generatedAt: _off, ...offRest } = off;
    assert.ok(failures !== undefined);
    assert.deepEqual(rest, offRest);
    assert.equal("failures" in off, false, "off = byte-identical to a package built before the option existed");
  });

  it("names a burst even when the reference is unusable (a count of the window itself)", () => {
    const allPass = applyLens(Array.from({ length: 6 }, (_, i) => hour(i, 200, 0)).flat(), lens);
    const pkg = new SnapshotCurator({ failureCount: 10 }).curate(observation, allPass);
    assert.equal(pkg.referenceUsable, false);
    assert.deepEqual(pkg.failures!.bursts.map((w) => w.failed), [12]);
  });

  it("does not count a window it cannot: a partial result (flaky 0.5) is unjudged, not quiet", () => {
    const flaky = applyLens([...hour(6, 200, 0), ev(7 * HOUR, 0.5), ...hour(8, 200, 12)], lens);
    const pkg = new SnapshotCurator({ failureCount: 10 }).curate(flaky, reference);
    assert.equal(pkg.failures!.unjudgedWindows, 1);
    assert.deepEqual(pkg.failures!.bursts.map((w) => w.windowStart / HOUR), [8]);
  });

  it("refuses a threshold that is not a positive integer", () => {
    for (const bad of [0, -1, 2.5, NaN]) assert.throws(() => new SnapshotCurator({ failureCount: bad }), RangeError);
  });
});

describe("relativeFailureBurst (ROADMAP C34)", () => {
  const HOUR = 3_600_000;
  const hour = (i: number, n: number, fails: number): LensEvent[] =>
    Array.from({ length: n }, (_, k) => ev(i * HOUR + k * 1000, k < fails ? 0 : 1));
  const lens = { window_ms: HOUR, align: "epoch" as const };

  it("changes nothing when off: default package omits relativeFailures and is byte-identical", () => {
    const ref = applyLens(Array.from({ length: 12 }, (_, i) => hour(i, 200, 1)).flat(), lens);
    const obs = applyLens([...hour(12, 200, 0), ...hour(13, 200, 12)], lens);
    const off = new SnapshotCurator({}).curate(obs, ref);
    const on = new SnapshotCurator({ relativeFailureBurst: true }).curate(obs, ref);
    assert.equal("relativeFailures" in off, false);
    const { relativeFailures, generatedAt: _on, ...rest } = on;
    const { generatedAt: _off, ...offRest } = off;
    assert.ok(relativeFailures !== undefined);
    assert.deepEqual(rest, offRest);
  });

  it("on a sparse all-pass reference (Prow-like), catches bursts >= 4 and stays quiet on 1–2", () => {
    const ref = applyLens(Array.from({ length: 30 }, (_, i) => hour(i, 200, 0)).flat(), lens);
    const obs = applyLens([...hour(30, 200, 1), ...hour(31, 200, 2), ...hour(32, 200, 4), ...hour(33, 200, 12)], lens);
    const pkg = new SnapshotCurator({ relativeFailureBurst: true }).curate(obs, ref);
    const rf = pkg.relativeFailures!;
    assert.equal(rf.blind, false);
    assert.equal(rf.refWindows, 30);
    assert.equal(rf.refTrimmedWindows, 27);
    assert.equal(rf.refMean, 0);
    assert.equal(rf.refScale, 1);
    assert.equal(rf.threshold, 3);
    assert.deepEqual(rf.bursts.map((b) => [b.windowStart / HOUR, b.failed]), [[32, 4], [33, 12]]);
  });

  it("on a dense reference (Treeherder-like), stays quiet on ordinary 30–50 and catches a large spike", () => {
    // 30 reference hours oscillating between 25 and 40 failures (mean ~32.5, sd ~5.3)
    const refCounts = Array.from({ length: 30 }, (_, i) => 25 + (i % 4) * 5);
    const ref = applyLens(refCounts.flatMap((c, i) => hour(i, 500, c)), lens);
    const obs = applyLens([...hour(30, 500, 35), ...hour(31, 500, 48), ...hour(32, 500, 120)], lens);
    const pkg = new SnapshotCurator({ relativeFailureBurst: true }).curate(obs, ref);
    const rf = pkg.relativeFailures!;
    assert.equal(rf.blind, false);
    assert.deepEqual(rf.bursts.map((b) => [b.windowStart / HOUR, b.failed]), [[32, 120]]);
    assert.ok(rf.bursts[0]!.score > 3);
  });

  it("upper trimming keeps 1–2 prior bursts inside the reference from masking the next burst", () => {
    // 28 quiet hours (0 fails) + 2 huge prior bursts (50 fails each) in a 30-hour reference
    const refCounts = [...Array.from({ length: 28 }, () => 0), 50, 50];
    const ref = applyLens(refCounts.flatMap((c, i) => hour(i, 200, c)), lens);
    const obs = applyLens(hour(30, 200, 12), lens);
    const trimmed = new SnapshotCurator({ relativeFailureBurst: true }).curate(obs, ref).relativeFailures!;
    const untrimmed = new SnapshotCurator({ relativeFailureBurst: { trimTop: 0 } }).curate(obs, ref).relativeFailures!;
    assert.deepEqual(trimmed.bursts.map((b) => b.failed), [12], "top-10% trim drops the two 50-fail windows");
    assert.deepEqual(untrimmed.bursts, [], "without trimming, prior bursts inflate spread and mask 12");
  });

  it("distinguishes blindness from silence when fewer than minRefWindows judged reference windows exist", () => {
    const shortRef = applyLens(Array.from({ length: 5 }, (_, i) => hour(i, 200, 0)).flat(), lens);
    const obs = applyLens(hour(10, 200, 25), lens);
    const pkg = new SnapshotCurator({ relativeFailureBurst: true }).curate(obs, shortRef);
    const rf = pkg.relativeFailures!;
    assert.equal(rf.blind, true);
    assert.equal(rf.refWindows, 5);
    assert.deepEqual(rf.bursts, []);
    assert.deepEqual(rf.windows.map((w) => w.failed), [25]);
  });

  it("counts flaky (0.5) windows as unjudged rather than zero failures", () => {
    const ref = applyLens([
      ...Array.from({ length: 7 }, (_, i) => hour(i, 200, 0)).flat(),
      ev(7 * HOUR, 0.5),
    ], lens);
    const obs = applyLens([ev(10 * HOUR, 0.5), ...hour(11, 200, 12)], lens);
    const rf = new SnapshotCurator({ relativeFailureBurst: true }).curate(obs, ref).relativeFailures!;
    assert.equal(rf.blind, true, "only 7 judged ref windows remain after excluding the flaky window");
    assert.equal(rf.unjudgedRefWindows, 1);
    assert.equal(rf.unjudgedWindows, 1);
  });

  it("rejects out-of-range relativeFailureBurst options", () => {
    for (const bad of [
      { zThreshold: 0 },
      { zThreshold: -1 },
      { zThreshold: NaN },
      { trimTop: -0.1 },
      { trimTop: 0.5 },
      { minFailures: 0 },
      { minFailures: 1.5 },
      { minRefWindows: 1 },
      { minRefWindows: 2.5 },
    ]) {
      assert.throws(() => new SnapshotCurator({ relativeFailureBurst: bad }), RangeError);
    }
  });
});

// ── C40: the exact two-level tail at any window size (exactBinaryTail) ──────

/** A pass/fail window of n results with k failures, summarised as the lens would. */
function binaryWindow(windowStart: number, n: number, k: number) {
  return {
    windowStart,
    windowEnd: windowStart + 1000,
    mean: (n - k) / n,
    count: n,
    sumSq: n - k,
    valid: n >= MIN_VALID_COUNT,
    range: { min: k > 0 ? 0 : 1, max: k < n ? 1 : 0 },
  };
}

/** Observation (from t=0) and reference (30 windows before it) as LensResults. */
function binaryPair(obs: { n: number; k: number }[], ref: { n: number; k: number }[]): { observation: LensResult; reference: LensResult } {
  return {
    observation: { window_ms: 1000, windows: obs.map((w, i) => binaryWindow(i * 1000, w.n, w.k)) },
    reference: { window_ms: 1000, windows: ref.map((w, i) => binaryWindow((i - ref.length) * 1000, w.n, w.k)) },
  };
}

/** k failures among n results at failure rate q. */
function failuresOf(rand: () => number, n: number, q: number): number {
  let k = 0;
  for (let i = 0; i < n; i++) if (rand() < q) k++;
  return k;
}

/**
 * The independent null's exact mid-p z the way the n ≤ 2,000 path computes it
 * (every composition, log tables) — written out again here so the large-n
 * path is checked against something that shares none of its code.
 */
function bruteMidZ(n: number, passes: number, refPass: number, refFail: number): number {
  const a1 = refPass + 0.5;
  const a0 = refFail + 0.5;
  const lf = new Float64Array(n + 1);
  const g0 = new Float64Array(n + 1);
  const g1 = new Float64Array(n + 1);
  for (let j = 1; j <= n; j++) {
    lf[j] = lf[j - 1] + Math.log(j);
    g0[j] = g0[j - 1] + Math.log(a0 + j - 1);
    g1[j] = g1[j - 1] + Math.log(a1 + j - 1);
  }
  let logConst = lf[n];
  for (let j = 0; j < n; j++) logConst -= Math.log(a0 + a1 + j);
  let below = 0;
  let above = 0;
  let at = 0;
  for (let c1 = 0; c1 <= n; c1++) {
    const p = Math.exp(logConst - lf[n - c1] - lf[c1] + g0[n - c1] + g1[c1]);
    if (c1 < passes) below += p;
    else if (c1 > passes) above += p;
    else at += p;
  }
  return passes < (n * a1) / (a0 + a1) ? normalQuantile(below + 0.5 * at) : -normalQuantile(above + 0.5 * at);
}

describe("SnapshotCurator — exact two-level tail at any size (C40)", () => {
  const close = (a: number | null, b: number | null, tol: number) =>
    a === b || (a !== null && b !== null && Math.abs(a - b) <= tol);
  const strip = (pkg: SnapshotPackage) => {
    const { generatedAt: _g, ...rest } = pkg;
    return rest;
  };

  it("agrees with the existing exact tail up to 2,000 events, gate, sensitivity and unreachable tails", () => {
    const tol = 1e-7;
    let compared = 0;
    for (const nullModel of ["independent", "overdispersed"] as const) {
      for (const [seed, q] of [[1, 0.4], [2, 0.05], [3, 0.004]] as const) {
        const rand = rng32(seed);
        // Overdispersed: each reference window's rate wanders around q.
        const ref = Array.from({ length: 30 }, () => {
          const qi = nullModel === "overdispersed" ? Math.min(0.9, q * (0.4 + 1.2 * rand())) : q;
          return { n: 60, k: failuresOf(rand, 60, qi) };
        });
        if (ref.every((w) => w.k === 0)) ref[0].k = 1;
        const obs: { n: number; k: number }[] = [];
        for (const n of [5, 12, 40, 200, 1000, 2000]) {
          obs.push({ n, k: failuresOf(rand, n, q) }, { n, k: 0 }, { n, k: Math.min(n, Math.ceil(3 * q * n) + 2) });
        }
        obs.push({ n: 30, k: 30 });
        const { observation, reference } = binaryPair(obs, ref);
        const opts = { nullModel, recordWindowScores: true, sensitivityPower: 0.8 };
        const old = new SnapshotCurator(opts).curate(observation, reference);
        const neu = new SnapshotCurator({ ...opts, exactBinaryTail: true }).curate(observation, reference);
        assert.equal(old.sensitivity!.units[0].exactWindows, neu.sensitivity!.units[0].exactWindows, "the same windows on the exact path");
        assert.equal(old.windowScores!.length, neu.windowScores!.length);
        old.windowScores!.forEach((s, i) => {
          const t = neu.windowScores![i];
          const where = `${nullModel} q=${q} n=${s.count} i=${i}`;
          assert.ok(close(s.gateZ, t.gateZ, tol), `${where}: gateZ ${s.gateZ} vs ${t.gateZ}`);
          assert.ok(close(s.mde!.dip, t.mde!.dip, 1e-9), `${where}: dip ${s.mde!.dip} vs ${t.mde!.dip}`);
          assert.ok(close(s.mde!.spike, t.mde!.spike, 1e-9), `${where}: spike ${s.mde!.spike} vs ${t.mde!.spike}`);
          compared++;
        });
        assert.deepEqual(old.unreachableTails.map((u) => u.direction), neu.unreachableTails.map((u) => u.direction));
        old.unreachableTails.forEach((u, i) => assert.ok(close(u.attainableZ, neu.unreachableTails[i].attainableZ, tol)));
        assert.deepEqual(old.tiles.map((x) => x.label), neu.tiles.map((x) => x.label));
      }
    }
    assert.ok(compared > 100);
  });

  it("has no seam at 2,000 → 2,001 events against a reference holding one failure", () => {
    const ref = Array.from({ length: 30 }, (_, i) => ({ n: 2000, k: i === 7 ? 1 : 0 }));
    const obs = [0, 1, 2, 3].flatMap((k) => [{ n: 2000, k }, { n: 2001, k }]);
    const { observation, reference } = binaryPair(obs, ref);
    const scores = (exactBinaryTail: boolean) =>
      new SnapshotCurator({ recordWindowScores: true, exactBinaryTail }).curate(observation, reference).windowScores!.map((s) => s.gateZ);
    const on = scores(true);
    const off = scores(false);
    for (let k = 0; k < 4; k++) {
      const [a, b] = [on[2 * k], on[2 * k + 1]];
      assert.ok(Math.abs(a - b) < 0.01, `k=${k}: ${a} at 2,000 vs ${b} at 2,001 under exactBinaryTail`);
      assert.ok(close(off[2 * k], a, 1e-7), `k=${k}: n=2,000 is the existing exact value`);
    }
    // The fallback this removes: the default gate jumps at the seam (one failure:
    // −1.96 exact → −2.51 normal, continuity-corrected; the raw z reads ≈ −5).
    assert.ok(off[3] - off[2] < -0.4, `the default still jumps at the seam (${off[2]} → ${off[3]})`);
  });

  it("matches a brute-force sum over every composition at 100,000 events", () => {
    for (const [seed, q] of [[11, 0.002], [12, 0.3]] as const) {
      const rand = rng32(seed);
      const ref = Array.from({ length: 30 }, () => ({ n: 3000, k: failuresOf(rand, 3000, q) }));
      const refFail = ref.reduce((s, w) => s + w.k, 0);
      const refPass = 30 * 3000 - refFail;
      const n = 100_000;
      const mid = Math.round(n * q);
      const spread = Math.ceil(4 * Math.sqrt(n * q * (1 - q)) * Math.sqrt(1 + n / 90_000));
      const ks = [0, 1, mid - spread, mid - 1, mid, mid + 1, mid + spread, mid + 3 * spread, Math.min(n, 10 * mid)].filter((k) => k >= 0 && k <= n);
      const { observation, reference } = binaryPair(ks.map((k) => ({ n, k })), ref);
      const pkg = new SnapshotCurator({ recordWindowScores: true, exactBinaryTail: true }).curate(observation, reference);
      pkg.windowScores!.forEach((s, i) => {
        const want = bruteMidZ(n, n - ks[i], refPass, refFail);
        assert.ok(close(s.gateZ, want, 1e-6), `q=${q} k=${ks[i]}: ${s.gateZ} vs brute ${want}`);
      });
      assert.equal(pkg.selection.exactBinaryTail, true);
    }
  });

  it("quotes sensitivity on the exact tail past 2,000 events, close to the normal one where that is sound", () => {
    const rand = rng32(21);
    const ref = Array.from({ length: 30 }, () => ({ n: 3000, k: failuresOf(rand, 3000, 0.5) }));
    const obs = Array.from({ length: 5 }, () => ({ n: 50_000, k: failuresOf(rand, 50_000, 0.5) }));
    const { observation, reference } = binaryPair(obs, ref);
    const unit = (exactBinaryTail: boolean) =>
      new SnapshotCurator({ sensitivityPower: 0.8, exactBinaryTail }).curate(observation, reference).sensitivity!.units[0];
    const exact = unit(true);
    const normal = unit(false);
    assert.equal(exact.exactWindows, 5);
    assert.equal(normal.exactWindows, 0);
    for (const dir of ["dip", "spike"] as const) {
      const r = exact[dir]!.median / normal[dir]!.median;
      assert.ok(r > 0.97 && r < 1.03, `${dir}: exact ${exact[dir]!.median} vs normal ${normal[dir]!.median}`);
    }
  });

  it("leaves three-level data and the default package as they were", () => {
    // Three levels (pass / flaky / fail = 1 / 0.5 / 0) at 3,000 events: the normal path either way.
    const tri = (windowStart: number, c0: number, c1: number, c2: number) => {
      const n = c0 + c1 + c2;
      return { windowStart, windowEnd: windowStart + 1000, mean: (0.5 * c1 + c2) / n, count: n, sumSq: 0.25 * c1 + c2, valid: true, range: { min: 0, max: 1 } };
    };
    const observation: LensResult = { window_ms: 1000, windows: [tri(0, 30, 60, 2910), tri(1000, 90, 120, 2790)] };
    const reference: LensResult = { window_ms: 1000, windows: Array.from({ length: 20 }, (_, i) => tri((i - 20) * 1000, 30 + (i % 3), 60, 2910 - (i % 3))) };
    const opts = { recordWindowScores: true, sensitivityPower: 0.8 };
    const triOn = new SnapshotCurator({ ...opts, exactBinaryTail: true }).curate(observation, reference);
    const triOff = new SnapshotCurator(opts).curate(observation, reference);
    const { exactBinaryTail: flag, ...selection } = triOn.selection;
    assert.equal(flag, true);
    assert.deepEqual({ ...strip(triOn), selection }, strip(triOff));

    // Two-valued data: `false` is the default, and the default names nothing.
    const { observation: o2, reference: r2 } = binaryPair([{ n: 3000, k: 9 }, { n: 500, k: 1 }], Array.from({ length: 30 }, () => ({ n: 3000, k: 2 })));
    const absent = new SnapshotCurator(opts).curate(o2, r2);
    const off = new SnapshotCurator({ ...opts, exactBinaryTail: false }).curate(o2, r2);
    assert.deepEqual(strip(off), strip(absent));
    assert.equal("exactBinaryTail" in absent.selection, false);
  });
});

// ── C18: an all-pass reference, scored on the exact two-level null (allPassBinaryNull) ──

describe("SnapshotCurator — all-pass reference on the exact two-level null (C18)", () => {
  const strip = (pkg: SnapshotPackage) => {
    const { generatedAt: _g, ...rest } = pkg;
    return rest;
  };
  const allPassRef = (windows = 30, n = 800) => Array.from({ length: windows }, () => ({ n, k: 0 }));

  it("leaves the default package as it was: absent and false are byte-identical, and an all-pass reference stays blind", () => {
    const opts = { recordWindowScores: true, sensitivityPower: 0.8 };
    const { observation, reference } = binaryPair([{ n: 800, k: 0 }, { n: 800, k: 3 }], allPassRef());
    const absent = new SnapshotCurator(opts).curate(observation, reference);
    const off = new SnapshotCurator({ ...opts, allPassBinaryNull: false }).curate(observation, reference);
    assert.deepEqual(strip(off), strip(absent));
    assert.equal(absent.referenceUsable, false);
    assert.equal(absent.tiles.some((t) => t.shapeTag === "dip"), false);
    assert.equal("allPassNull" in absent, false);

    // Grouped: the all-pass group is still unscored by default.
    const refEvents = [
      ...span(REF_WINDOWS).filter((e) => e.keys!.agentId !== "agent-c"),
      ...REF_WINDOWS.flatMap((ws) => cell(ws, "agent-c", RATE_PER_AGENT)),
    ];
    const obsEvents = span(OBS_WINDOWS, { windowStart: 4000, agentId: "agent-c", passCount: 5 });
    const grouped = new SnapshotCurator({ allPassBinaryNull: false }).curate(applyLens(obsEvents, GROUPED), applyLens(refEvents, GROUPED));
    assert.deepEqual(grouped.unscoredGroups, ["agent-c"]);
  });

  it("changes nothing but the exact tail and its own report where no reference is all-pass", () => {
    const rand = rng32(31);
    const ref = Array.from({ length: 30 }, () => ({ n: 800, k: failuresOf(rand, 800, 0.01) }));
    const obs = [{ n: 800, k: 0 }, { n: 800, k: 8 }, { n: 800, k: 30 }, { n: 3000, k: 40 }];
    const { observation, reference } = binaryPair(obs, ref);
    const opts = { recordWindowScores: true, sensitivityPower: 0.8 };
    const c40 = new SnapshotCurator({ ...opts, exactBinaryTail: true }).curate(observation, reference);
    const c18 = new SnapshotCurator({ ...opts, allPassBinaryNull: true }).curate(observation, reference);
    const { allPassNull, ...rest } = strip(c18);
    assert.deepEqual(allPassNull, { minFailures: 2, units: [] });
    assert.deepEqual(rest, strip(c40));
    assert.equal(c18.selection.exactBinaryTail, true, "C18 turns the exact tail on inside and says so");
  });

  it("scores an all-pass reference: quiet while nothing fails, a dip from minFailures failures, the lone failure named", () => {
    // 30 hours of 800 passes; a thin window (100 results) with one failure clears
    // the gate on the exact tail alone (N_ref/n = 240), which is what minFailures is for.
    const obs = [{ n: 800, k: 0 }, { n: 100, k: 1 }, { n: 800, k: 1 }, { n: 800, k: 2 }, { n: 800, k: 3 }, { n: 800, k: 0 }];
    const { observation, reference } = binaryPair(obs, allPassRef());
    const pkg = new SnapshotCurator({ recordWindowScores: true, allPassBinaryNull: true }).curate(observation, reference);
    assert.equal(pkg.referenceUsable, true);
    assert.equal(pkg.selection.scoredWindowCount, obs.length);
    const thr = pkg.selection.effectiveZThreshold;
    const scores = pkg.windowScores!;
    assert.equal(scores.length, obs.length, "every window is scored, the all-pass ones included");
    const unit = pkg.allPassNull!.units[0];
    assert.deepEqual({ ...unit, suppressed: [] }, { referenceEvents: 24_000, scoredWindows: obs.length, suppressed: [], stepsTested: false });
    const dips = new Set(pkg.tiles.filter((t) => t.shapeTag === "dip").map((t) => t.regionStart));
    const suppressed = new Set(unit.suppressed.map((s) => s.windowStart));
    scores.forEach((s, i) => {
      assert.ok(Number.isFinite(s.z) && Number.isFinite(s.gateZ), `window ${i}: finite scores`);
      assert.equal(s.z, s.gateZ, "the reported z is the exact tail's equivalent normal z");
      const fires = s.gateZ <= -thr;
      assert.equal(dips.has(s.windowStart), fires && obs[i].k >= 2, `window ${i} (k=${obs[i].k}, gateZ ${s.gateZ.toFixed(2)}): dip tile`);
      assert.equal(suppressed.has(s.windowStart), fires && obs[i].k < 2, `window ${i}: suppressed`);
    });
    assert.ok(suppressed.has(1000), "the lone failure in the thin window cleared the gate and was suppressed");
    assert.deepEqual([...dips].sort((a, b) => a - b), [3000, 4000]);
    assert.ok(scores[0].gateZ > -1 && scores[5].gateZ > -1, "all-pass windows read as ordinary");
    const tile = pkg.tiles.find((t) => t.regionStart === 3000)!;
    assert.match(tile.description, /2 of 800 failed against an all-pass reference of 24000/);
    assert.equal(tile.magnitude, Math.abs(scores[3].z));
    assert.equal(pkg.tiles.some((t) => t.shapeTag === "spike" || t.shapeTag === "step_down" || t.shapeTag === "step_up"), false);
  });

  it("puts 0 and 1 reference failures on one monotone yardstick, and matches the brute-force exact tail", () => {
    const n = 800;
    const obs = [1, 2, 3, 5, 8].map((k) => ({ n, k }));
    const zero = binaryPair(obs, allPassRef());
    const oneRef = allPassRef();
    oneRef[11] = { n, k: 1 };
    const one = binaryPair(obs, oneRef);
    const opts = { recordWindowScores: true, allPassBinaryNull: true };
    const z0 = new SnapshotCurator(opts).curate(zero.observation, zero.reference).windowScores!.map((s) => s.gateZ);
    const z1 = new SnapshotCurator(opts).curate(one.observation, one.reference).windowScores!.map((s) => s.gateZ);
    obs.forEach(({ k }, i) => {
      assert.ok(z0[i] < z1[i], `k=${k}: 0 reference failures (${z0[i]}) is more surprising than 1 (${z1[i]})`);
      assert.ok(Math.abs(z0[i] - bruteMidZ(n, n - k, 24_000, 0)) < 1e-6, `k=${k}: ${z0[i]} vs brute`);
    });
    for (let i = 1; i < z0.length; i++) assert.ok(z0[i] < z0[i - 1], "more failures, lower z");
  });

  it("scores the all-pass group of a grouped lens instead of naming it unscored", () => {
    const refEvents = [
      ...span(REF_WINDOWS).filter((e) => e.keys!.agentId !== "agent-c"),
      ...REF_WINDOWS.flatMap((ws) => cell(ws, "agent-c", RATE_PER_AGENT)),
    ].filter((e) => e.keys!.agentId !== "agent-d");
    // agent-c drops 20 of 25 in the middle window; agent-d is new (no reference).
    const obsEvents = span(OBS_WINDOWS, { windowStart: 4000, agentId: "agent-c", passCount: 5 });
    const pkg = new SnapshotCurator({ allPassBinaryNull: true }).curate(applyLens(obsEvents, GROUPED), applyLens(refEvents, GROUPED));
    assert.deepEqual(pkg.unscoredGroups, ["agent-d"], "a group with no reference at all is still blind");
    const units = pkg.allPassNull!.units;
    assert.deepEqual(units.map((u) => u.group), ["agent-c"]);
    assert.equal(units[0].referenceEvents, 75);
    assert.equal(units[0].scoredWindows, 3);
    assert.ok(pkg.tiles.some((t) => t.group === "agent-c" && t.shapeTag === "dip" && t.regionStart === 4000));
    assert.equal(pkg.tiles.some((t) => t.group === "agent-c" && t.regionStart !== 4000 && t.shapeTag !== "baseline"), false);
  });

  it("keeps the package's referenceUsable true when one group's window is not {0,1} but another is scored (C42)", () => {
    // 30 one-second windows of 100 passes per job; then one window where job-e2e fails 6 and job-unit
    // holds one 0.5 (a flaky result). The pooled windows are not pass/fail; the groups are judged one by one.
    const jobs = ["job-e2e", "job-int", "job-unit"];
    const ev = (ws: number, job: string, values: number[]): LensEvent[] =>
      values.map((value, k) => ({ ts: ws + k, value, keys: { agentId: job } }));
    const refEvents = Array.from({ length: 30 }, (_, i) => i * 1000).flatMap((ws) => jobs.flatMap((j) => ev(ws, j, Array(100).fill(1))));
    const obsAt = 30_000;
    const obsFor = (unitValue: number) => [
      ...ev(obsAt, "job-e2e", Array.from({ length: 100 }, (_, k) => (k < 6 ? 0 : 1))),
      ...ev(obsAt, "job-int", Array(100).fill(1)),
      ...ev(obsAt, "job-unit", Array.from({ length: 100 }, (_, k) => (k === 0 ? unitValue : 1))),
    ];
    const ref = applyLens(refEvents, GROUPED);
    const flaky = applyLens(obsFor(0.5), GROUPED);

    const on = new SnapshotCurator({ allPassBinaryNull: true }).curate(flaky, ref);
    assert.equal(on.referenceUsable, true, "a group was scored, so the package is not blind");
    assert.deepEqual(on.unscoredGroups, ["job-unit"], "the non-{0,1} group is named unscored");
    assert.deepEqual(on.allPassNull!.units.map((u) => u.group), ["job-e2e", "job-int"]);
    assert.deepEqual(on.tiles.filter((t) => t.shapeTag === "dip").map((t) => t.group), ["job-e2e"]);
    assert.equal(on.globalStats.stdDev, 0, "the pooled yardstick is still reported as it is");

    // Unchanged elsewhere: the option off (pooled all-pass: blind, every group unscored) ...
    const off = new SnapshotCurator({}).curate(flaky, ref);
    assert.equal(off.referenceUsable, false);
    assert.deepEqual(off.unscoredGroups, jobs);
    // ... every group non-{0,1}: no unit, so blind ...
    const allHalf = applyLens(jobs.flatMap((j) => ev(obsAt, j, Array(100).fill(0.5))), GROUPED);
    const none = new SnapshotCurator({ allPassBinaryNull: true }).curate(allHalf, ref);
    assert.equal(none.referenceUsable, false);
    assert.deepEqual(none.unscoredGroups, jobs);
    // ... and pass/fail data everywhere reads as C18 did.
    const clean = new SnapshotCurator({ allPassBinaryNull: true }).curate(applyLens(obsFor(0), GROUPED), ref);
    assert.equal(clean.referenceUsable, true);
    assert.equal(clean.unscoredGroups, undefined);
  });

  it("stays blind outside pass/fail data: a weighted reference, a non-binary observation, a mean below 1", () => {
    const { observation, reference } = binaryPair([{ n: 800, k: 3 }], allPassRef());
    const curator = new SnapshotCurator({ allPassBinaryNull: true });
    const weighted: LensResult = { ...reference, windows: reference.windows.map((w) => ({ ...w, sumSq: w.count * 0.5, weights: { sumW: w.count * 0.5, sumW2: w.count * 0.25 } })) };
    // A constant reference of 1 beside an observation holding 0.7s: not pass/fail.
    const nonBinary: LensResult = { ...observation, windows: [{ ...observation.windows[0], mean: 0.7, sumSq: 0.49 * 800, range: { min: 0.7, max: 0.7 } }] };
    // A constant reference of 0.5 (zero variance, mean ≠ 1).
    const half: LensResult = { ...reference, windows: reference.windows.map((w) => ({ ...w, mean: 0.5, sumSq: 0.25 * w.count, range: { min: 0.5, max: 0.5 } })) };
    for (const [name, obs, ref] of [["weighted", observation, weighted], ["non-binary", nonBinary, reference], ["mean 0.5", observation, half]] as const) {
      const pkg = curator.curate(obs, ref);
      assert.equal(pkg.referenceUsable, false, `${name}: blind`);
      assert.equal(pkg.tiles.some((t) => t.shapeTag === "dip"), false, `${name}: no dip`);
      assert.deepEqual(pkg.allPassNull, { minFailures: 2, units: [] }, `${name}: no all-pass unit`);
    }
  });

  it("reports the spike as unreachable and judges the dip at every-event-failed, minFailures included", () => {
    const { observation, reference } = binaryPair([{ n: 800, k: 0 }, { n: 800, k: 0 }], allPassRef());
    const pkg = new SnapshotCurator({ allPassBinaryNull: true }).curate(observation, reference);
    assert.deepEqual(pkg.unreachableTails.map((u) => u.direction), ["spike"], "an all-pass observation can still reach a dip");
    // Three-result windows cannot hold five failures.
    const thin = binaryPair([{ n: 3, k: 0 }, { n: 3, k: 3 }], allPassRef());
    const five = new SnapshotCurator({ allPassBinaryNull: { minFailures: 5 } }).curate(thin.observation, thin.reference);
    const dip = five.unreachableTails.find((u) => u.direction === "dip");
    assert.ok(dip !== undefined && dip.attainableZ === 0, JSON.stringify(five.unreachableTails));
    assert.equal(five.tiles.some((t) => t.shapeTag === "dip"), false);
    assert.equal(five.allPassNull!.units[0].suppressed.length, 1, "the all-failed 3-result window fired and was held back");
  });

  it("quotes a dip sensitivity that respects minFailures, and none for a spike", () => {
    const { observation, reference } = binaryPair([{ n: 100, k: 0 }, { n: 800, k: 0 }], allPassRef());
    const unit = (minFailures: number) =>
      new SnapshotCurator({ sensitivityPower: 0.8, recordWindowScores: true, allPassBinaryNull: { minFailures } })
        .curate(observation, reference).windowScores!.map((s) => s.mde!);
    const one = unit(1);
    const three = unit(3);
    for (let i = 0; i < 2; i++) {
      assert.ok(one[i].dip !== null && one[i].dip! > 0, `window ${i}: a dip is detectable`);
      assert.ok(three[i].dip! >= one[i].dip!, `window ${i}: minFailures 3 (${three[i].dip}) needs at least the shift of 1 (${one[i].dip})`);
      assert.equal(one[i].spike, null);
    }
    assert.ok(three[0].dip! > one[0].dip!, "on the thin window the minFailures cap binds");
  });

  it("does not test steps against an all-pass reference, and says so", () => {
    const { observation, reference } = binaryPair([{ n: 800, k: 0 }, { n: 800, k: 6 }, { n: 800, k: 7 }, { n: 800, k: 6 }], allPassRef());
    const pkg = new SnapshotCurator({ allPassBinaryNull: true, stepThreshold: 0.001 }).curate(observation, reference);
    assert.equal(pkg.tiles.filter((t) => t.shapeTag === "dip").length, 3);
    assert.equal(pkg.tiles.some((t) => t.shapeTag === "step_down"), false);
    assert.equal(pkg.allPassNull!.units[0].stepsTested, false);
  });

  it("reads the same under the overdispersed and variogram nulls (no between-window spread to add)", () => {
    const { observation, reference } = binaryPair([{ n: 800, k: 0 }, { n: 800, k: 2 }, { n: 100, k: 1 }], allPassRef());
    const at = (nullModel: "independent" | "overdispersed" | "variogram") =>
      new SnapshotCurator({ nullModel, recordWindowScores: true, allPassBinaryNull: true }).curate(observation, reference);
    const base = at("independent");
    for (const nm of ["overdispersed", "variogram"] as const) {
      const pkg = at(nm);
      pkg.windowScores!.forEach((s, i) => assert.ok(Math.abs(s.gateZ - base.windowScores![i].gateZ) < 1e-9, `${nm} window ${i}: ${s.gateZ} vs ${base.windowScores![i].gateZ}`));
      assert.deepEqual(pkg.tiles.map((t) => t.label), base.tiles.map((t) => t.label));
    }
  });

  it("refuses a minFailures that is not a positive integer", () => {
    for (const minFailures of [0, -1, 1.5, Number.NaN]) {
      assert.throws(() => new SnapshotCurator({ allPassBinaryNull: { minFailures } }), RangeError);
    }
    assert.equal(new SnapshotCurator({ allPassBinaryNull: {} }).curate(binaryPair([], allPassRef()).observation, binaryPair([], allPassRef()).reference).allPassNull!.minFailures, 2);
  });
});
