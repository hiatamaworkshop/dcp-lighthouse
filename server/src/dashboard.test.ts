/**
 * Live coarse-view span selection (dashboard.ts `liveSpans`).
 *
 * These tests exist because the two bugs they pin were both found by staring
 * at a 40-second SSE capture, and the first attempted fix for one of them was
 * itself wrong and shipped before a second capture caught it. Neither bug
 * needs an HTTP server, a browser, or a running generator to reproduce — they
 * are properties of which interval gets handed to the lens, which is why
 * `liveSpans` is a separate exported function rather than four lines inlined
 * in broadcast().
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  LIVE_REFERENCE_WINDOW_COUNT,
  effectiveWindowMs,
  liveLookbackMs,
  liveSpans,
  maxCoarseWindowMs,
  isReroutedAgentBacked,
} from "./dashboard.js";
import { RetentionBuffer } from "./retention-buffer.js";
import { SnapshotCurator } from "./snapshot-curator.js";
import { Comparator } from "./comparison.js";
import { applyLens, type LensEvent } from "./lens.js";
import { WindowHistory } from "./window-history.js";
import { Forecaster } from "./forecast.js";

const WINDOW_MS = 10_000;
const RATE = 50; // events/sec — index.ts's generator rate

// ── span geometry ───────────────────────────────────────────────────────────

test("liveSpans: reference is the equal-length span immediately before, no overlap", () => {
  const { observation, reference } = liveSpans(1_234_567, WINDOW_MS);
  const obsLen = observation.toTs - observation.fromTs;
  const refLen = reference.toTs - reference.fromTs;

  assert.equal(obsLen, refLen, "observation and reference must be equal length");
  assert.equal(
    reference.toTs + 1,
    observation.fromTs,
    "reference must end exactly where observation begins (adjacent, disjoint)",
  );
});

test("liveSpans: both spans fit inside the shipped retention budget", () => {
  // index.ts bootstraps $Q[pipeline].retention_window_ms = 120_000. If the
  // total lookback exceeds it the reference falls outside what is retained and
  // referenceUsable silently goes false — the failure mode the first fix
  // attempt shipped with (count=10 → 200s of lookback against a 120s buffer).
  const RETENTION_MS = 120_000;
  const { observation, reference } = liveSpans(1_234_567, WINDOW_MS);
  const lookback = observation.toTs - reference.fromTs;
  assert.ok(
    lookback < RETENTION_MS,
    `total lookback ${lookback}ms must fit in retention ${RETENTION_MS}ms`,
  );
});

test("liveLookbackMs agrees with what liveSpans actually reaches back for", () => {
  // The budget check warns from liveLookbackMs while the reads come from
  // liveSpans. If the two formulas drift the warning becomes a lie — silent in
  // exactly the case it exists for. Pin them to each other, not to a literal.
  for (const windowMs of [1_000, 10_000, 7_000]) {
    const { observation, reference } = liveSpans(1_234_567, windowMs);
    const actual = observation.toTs - reference.fromTs + 1; // toTs is inclusive
    assert.equal(liveLookbackMs(windowMs), actual, `window_ms=${windowMs}`);
  }
});

test("maxCoarseWindowMs is the largest window whose lookback still fits", () => {
  const RETENTION_MS = 120_000;
  const w = maxCoarseWindowMs(RETENTION_MS);
  assert.ok(liveLookbackMs(w) <= RETENTION_MS, `${w}ms must fit`);
  assert.ok(liveLookbackMs(w + 1) > RETENTION_MS, `${w + 1}ms must not fit`);
  // The shipped coarse window is well inside it — the check should be quiet in
  // the default configuration, or it is noise nobody will read.
  assert.ok(WINDOW_MS < w, `shipped coarse window ${WINDOW_MS}ms must clear the budget`);
});

// ── downsample_factor wiring (ROADMAP L4 residual, 2026-08-17) ─────────────

test("effectiveWindowMs folds downsample_factor into the live span size", () => {
  // Undeclared factor (or no factor at all) must be a no-op: the pre-wiring
  // behavior for every lens that doesn't touch this stage.
  assert.equal(effectiveWindowMs({ window_ms: 10_000 }, 10_000), 10_000);
  assert.equal(effectiveWindowMs({ window_ms: 10_000, downsample_factor: 1 }, 10_000), 10_000);

  // The bug this pins: sizing liveSpans off the raw window_ms while the lens
  // itself merges `factor` slots into one would ask for
  // LIVE_REFERENCE_WINDOW_COUNT windows of the wrong (narrower) width.
  assert.equal(effectiveWindowMs({ window_ms: 10_000, downsample_factor: 3 }, 10_000), 30_000);

  // No window_ms declared at all: the fallback is a LensResult.window_ms that
  // applyLens has already scaled, so it must be returned as-is.
  assert.equal(effectiveWindowMs({}, 10_000), 10_000);
});

test("effectiveWindowMs does not double-apply the factor to an already-scaled fallback", () => {
  // A lens may legally declare downsample_factor without window_ms — a $Q row
  // a Brain can write, and what the registry's `observe:*` fallback can carry.
  // applyLens then uses its own default width and returns width*factor, so the
  // fallback ALREADY includes the factor; multiplying it again sized the live
  // spans 3x too wide (found in review 2026-08-17, pre-fix behavior).
  const lens = { downsample_factor: 3 };
  const derived = applyLens([{ ts: 0, value: 1 }, { ts: 1_000, value: 1 }], lens);
  assert.equal(
    effectiveWindowMs(lens, derived.window_ms),
    derived.window_ms,
    "span sizing must agree with the width applyLens actually produced",
  );
});

test("liveSpans sized via effectiveWindowMs still yields exactly LIVE_REFERENCE_WINDOW_COUNT windows once downsample_factor is set", () => {
  const buf = new RetentionBuffer<LensEvent>((raw) => raw, { retentionWindowMs: 120_000 });
  const T0 = 1_000_000;
  for (let i = 0; i < 140 * RATE; i++) {
    buf.observe({ ts: T0 + Math.floor((i / RATE) * 1000), value: 1 }, "test_result:v1");
  }

  const baseWindowMs = 2_000;
  const factor = 3; // effective window becomes 6_000ms
  const lens = { window_ms: baseWindowMs, downsample_factor: factor, align: "epoch" as const };
  const windowMs = effectiveWindowMs(lens, baseWindowMs);
  assert.equal(windowMs, baseWindowMs * factor);

  const { observation, reference } = liveSpans(T0 + 130_000, windowMs);
  assert.equal(
    buf.replay(lens, observation.fromTs, observation.toTs).windows.length,
    LIVE_REFERENCE_WINDOW_COUNT,
    "observation must still resolve to the expected window count under the downsampled lens",
  );
  assert.equal(
    buf.replay(lens, reference.fromTs, reference.toTs).windows.length,
    LIVE_REFERENCE_WINDOW_COUNT,
  );
});

test("liveSpans: spans are pinned to an absolute grid, not to the tick clock", () => {
  // The bug this pins: asking for [now-span, now] on every tick re-anchors the
  // window grid one tick further along each time (applyLens anchors to the
  // first event of the segment it is given), so a fixed past burst slides
  // across window boundaries and its tile flickers.
  const base = 1_000_000;
  const withinOneWindow = [0, 1_000, 2_000, 5_000, 9_999].map((d) =>
    liveSpans(base + d, WINDOW_MS),
  );
  for (const s of withinOneWindow) {
    assert.deepEqual(s, withinOneWindow[0], "spans must not move within a window");
  }

  // Crossing a boundary advances by exactly one whole window, never a partial.
  const next = liveSpans(base + WINDOW_MS, WINDOW_MS);
  assert.equal(next.observation.fromTs - withinOneWindow[0].observation.fromTs, WINDOW_MS);
});

test("liveSpans: requested spans sit on the same grid the lens builds windows on", () => {
  // The two readers of the grid are liveSpans (choosing what to request) and
  // applyLens (placing events into windows). Before L4 those were independent
  // floor expressions agreeing by inspection; now both go through the lens's
  // declared origin. Pin that they agree, including at a non-zero phase.
  for (const origin of [0, 250, 7_000]) {
    const lens = { window_ms: WINDOW_MS, align: "epoch" as const, origin };
    const { observation } = liveSpans(1_234_567, WINDOW_MS, LIVE_REFERENCE_WINDOW_COUNT, origin);
    // One event placed at the requested start must open a window exactly there.
    const placed = applyLens([{ ts: observation.fromTs, value: 1 }], lens);
    assert.equal(
      placed.windows[0].windowStart,
      observation.fromTs,
      `origin=${origin}: the requested span must begin on a window boundary`,
    );
  }
});

test("liveSpans: a non-zero origin shifts the grid by exactly that phase", () => {
  const zero = liveSpans(1_234_567, WINDOW_MS, LIVE_REFERENCE_WINDOW_COUNT, 0);
  const shifted = liveSpans(1_234_567, WINDOW_MS, LIVE_REFERENCE_WINDOW_COUNT, 250);
  assert.equal(shifted.observation.fromTs - zero.observation.fromTs, 250);
  assert.equal(shifted.reference.fromTs - zero.reference.fromTs, 250);
});

// ── window count determinism ────────────────────────────────────────────────

test("liveSpans: observation yields exactly LIVE_REFERENCE_WINDOW_COUNT windows", () => {
  // RetentionBuffer.segment() filters `ts <= toTs` (closed) while lens windows
  // are half-open. Passing the raw grid boundary as toTs admits one event from
  // the next window and produces a degenerate count=1 trailing window, which
  // is unscorable but still inflates the Šidák family size — so the effective
  // threshold jitters with clock luck. Events are placed on an exact grid here
  // precisely to hit that boundary.
  const buf = new RetentionBuffer<LensEvent>((raw) => raw, { retentionWindowMs: 120_000 });
  const T0 = 1_000_000;
  for (let i = 0; i < 140 * RATE; i++) {
    buf.observe({ ts: T0 + Math.floor((i / RATE) * 1000), value: 1 }, "test_result:v1");
  }

  const { observation, reference } = liveSpans(T0 + 130_000, WINDOW_MS);
  assert.equal(
    buf.replay({ window_ms: WINDOW_MS }, observation.fromTs, observation.toTs).windows.length,
    LIVE_REFERENCE_WINDOW_COUNT,
  );
  assert.equal(
    buf.replay({ window_ms: WINDOW_MS }, reference.fromTs, reference.toTs).windows.length,
    LIVE_REFERENCE_WINDOW_COUNT,
  );
});

// ── the regression proper: a fixed past burst must not flicker ──────────────

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The RC shape at the scale index.ts actually runs: 50 evt/s over 4 agents,
 * pass rate 0.95, one agent dropping to `burstPassRate` for 2 seconds.
 */
function buildBurstBuffer(burstPassRate: number, seed = 42): { buf: RetentionBuffer<LensEvent>; T0: number; burstStart: number } {
  const T0 = 1_000_000;
  const burstStart = T0 + 90_000;
  const burstEnd = burstStart + 2_000;
  const rng = mulberry32(seed);
  const buf = new RetentionBuffer<LensEvent>((raw) => raw, { retentionWindowMs: 120_000 });
  for (let i = 0; i < 140 * RATE; i++) {
    const ts = T0 + Math.floor((i / RATE) * 1000);
    const isTargetAgent = i % 4 === 2;
    const inBurst = ts >= burstStart && ts < burstEnd;
    const p = isTargetAgent && inBurst ? burstPassRate : 0.95;
    buf.observe({ ts, value: rng() < p ? 1 : 0 }, "test_result:v1");
  }
  return { buf, T0, burstStart };
}

/**
 * Every tick (1/s, index.ts's TICK_MS) at which the burst's window is fully
 * inside the observation span — i.e. every tick that *should* report it.
 *
 * Ticks before the burst window has fully closed are excluded on purpose:
 * liveSpans deliberately observes only whole windows below the grid line, so
 * an in-progress burst is not yet visible to the coarse view. That is a
 * detection-latency trade (up to one window_ms) taken in exchange for the
 * boundary stability these tests pin, and it is not what "flicker" means.
 */
function* sweepTicks(
  buf: RetentionBuffer<LensEvent>,
  curator: SnapshotCurator,
  burstStart: number,
): Generator<{ nowTs: number; pkg: ReturnType<SnapshotCurator["curate"]> }> {
  const burstWindowStart = Math.floor(burstStart / WINDOW_MS) * WINDOW_MS;
  const burstWindowEnd = burstWindowStart + WINDOW_MS - 1;
  for (let nowTs = burstStart; nowTs <= burstStart + 60_000; nowTs += 1_000) {
    const { observation, reference } = liveSpans(nowTs, WINDOW_MS);
    if (observation.fromTs > burstWindowStart) break; // aged out of the span
    if (observation.toTs < burstWindowEnd) continue; // not yet a closed window
    yield {
      nowTs,
      pkg: curator.curate(
        buf.replay({ window_ms: WINDOW_MS }, observation.fromTs, observation.toTs),
        buf.replay({ window_ms: WINDOW_MS }, reference.fromTs, reference.toTs),
      ),
    };
  }
}

test("live coarse view: an unchanging past burst does not flicker across ticks", () => {
  // Reproduces the 2026-07-29 finding. Before grid quantization this exact
  // fixture produced, for a burst that had already finished and could not
  // change: dip tiles toggling no/no/no/no/no/YES×6/no×3/YES×5/no×6/YES with
  // magnitudes swinging 2.5σ–3.6σ. Nothing in the data moved; only the window
  // boundaries did.
  const { buf, burstStart } = buildBurstBuffer(0.55);
  const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: true });

  const fired: boolean[] = [];
  const regionStarts = new Set<number>();
  for (const { pkg } of sweepTicks(buf, curator, burstStart)) {
    const dip = pkg.tiles.find((t) => t.shapeTag === "dip");
    fired.push(dip !== undefined);
    if (dip) regionStarts.add(dip.regionStart);
  }

  assert.ok(fired.length >= 10, `expected a meaningful sweep, got ${fired.length} ticks`);
  assert.ok(
    fired.every((f) => f === fired[0]),
    `dip tile toggled across ticks for an unchanging burst: ${fired.map((f) => (f ? "Y" : "n")).join("")}`,
  );
  assert.equal(
    regionStarts.size <= 1,
    true,
    `the same burst was reported at ${regionStarts.size} different regionStarts: ${[...regionStarts]}`,
  );
});

test("live coarse view: a strong burst is reported at a stable magnitude", () => {
  // Same fixture, unambiguous effect size. Pre-fix this fired on every tick
  // but reported 2.60σ–5.28σ for the identical historical burst, because the
  // burst was alternately whole-in-one-window and split across two.
  const { buf, burstStart } = buildBurstBuffer(0.20);
  const curator = new SnapshotCurator({ spikeZThreshold: 2.0, includeBaseline: true });

  const magnitudes: number[] = [];
  for (const { pkg } of sweepTicks(buf, curator, burstStart)) {
    const dip = pkg.tiles.find((t) => t.shapeTag === "dip");
    assert.ok(dip, "a 0.20 burst must be visible in the coarse view");
    magnitudes.push(dip.magnitude ?? 0);
  }

  const min = Math.min(...magnitudes);
  const max = Math.max(...magnitudes);
  // Residual spread is the reference span sliding to a different quiet stretch
  // (real sampling noise in the yardstick), not the burst moving under the
  // grid. That is bounded; the anchor-slide artefact was not.
  assert.ok(
    max - min < 1.0,
    `magnitude for an unchanging burst spanned ${min.toFixed(2)}σ–${max.toFixed(2)}σ across ticks`,
  );
});

// ── request-path fault isolation ────────────────────────────────────────────

import { DashboardServer } from "./dashboard.js";
import { QRegistry } from "./q-registry.js";
import { ObservationOverlay } from "./lens-view.js";

/**
 * Start a DashboardServer on an OS-assigned port with the collaborators these
 * tests need. Everything not exercised is a null stub: the point is the
 * request path, not the pipeline behind it.
 */
async function startTestServer(
  generator: unknown,
  brainDiagnostics?: () => unknown,
  brain: unknown = { reset: () => {} },
): Promise<{ base: string; close: () => Promise<void> }> {
  const registry = new QRegistry();
  const server = new DashboardServer(
    generator as never,
    null as never,
    brain as never,
    registry,
    null as never,
    new ObservationOverlay(registry),
    { replay: () => ({ window_ms: 1000, windows: [] }), getRetentionWindowMs: () => 120_000 },
    brainDiagnostics,
  ).start({ port: 0 });

  await new Promise<void>((resolve) => server.once("listening", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("a throwing handler answers the request instead of killing the process", async () => {
  // Node routes a synchronous throw inside a request handler to
  // uncaughtException, which with no listener terminates the server — so
  // before the catch in handle(), one bad request took the observation layer
  // down. /status is the shortest route to a throwing collaborator.
  const boom = { getCurrentLoad: () => { throw new Error("collaborator exploded"); } };
  const { base, close } = await startTestServer(boom);
  try {
    const res = await fetch(`${base}/status`);
    assert.equal(res.status, 500, "an internal defect is a 500, not a silent death");
    assert.match((await res.json()).error, /collaborator exploded/);

    // The point of the whole exercise: still serving afterwards.
    const after = await fetch(`${base}/demo/stop`).catch(() => null);
    assert.ok(after, "server must still accept requests after a handler threw");
  } finally {
    await close();
  }
});

test("/brain serves the shadow's evidence, and says so when there is none", async () => {
  // The reason this endpoint exists: getSummary()/getStats() had no caller
  // outside the tests, so a whole shadow run's counters were unreadable while
  // it was running — which is how a refusal spent an entire run being
  // reported as an unparseable answer.
  const quiet = await startTestServer({ getCurrentLoad: () => ({}) });
  try {
    assert.deepEqual(await (await fetch(`${quiet.base}/brain`)).json(), { mode: "rule" },
      "no LLM Brain is an answer, not a broken route");
  } finally {
    await quiet.close();
  }

  const loud = await startTestServer(
    { getCurrentLoad: () => ({}) },
    () => ({ mode: "claude", llm: { refusals: 3, unparseable: 3 }, tally: { recorded: 7 } }),
  );
  try {
    const body = await (await fetch(`${loud.base}/brain`)).json();
    assert.equal(body.mode, "claude");
    assert.equal(body.llm.refusals, 3, "the counter that distinguishes refusal from malformed output");
    assert.equal(body.tally.recorded, 7);
  } finally {
    await loud.close();
  }
});

test("a rejected lens is a 400 carrying the rulebook's own message", async () => {
  // The endpoint no longer restates the positive-integer rule; it hands the
  // value to registry.set, whose validateObserveParams throws RangeError, and
  // handle() maps that to 400. So this also pins that the caller sees the
  // rulebook's wording rather than a duplicate maintained next to it.
  const { base, close } = await startTestServer({ getCurrentLoad: () => ({}) });
  try {
    for (const bad of ["0", "-2", "1.5"]) {
      const res = await fetch(`${base}/control/coarse-downsample?factor=${bad}`);
      assert.equal(res.status, 400, `factor=${bad} must be refused`);
      assert.match((await res.json()).error, /downsample_factor/, `factor=${bad}`);
    }
    // Not a number at all is a transport error, refused before the rulebook.
    const nan = await fetch(`${base}/control/coarse-downsample?factor=abc`);
    assert.equal(nan.status, 400);
    assert.match((await nan.json()).error, /must be a number/);

    // And a valid one still lands.
    const ok = await fetch(`${base}/control/coarse-downsample?factor=3`);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).downsample_factor, 3);
  } finally {
    await close();
  }
});

// ── /control/replay: the reference zone's first real reader (ROADMAP L5, 2026-08-22) ──

/** Start a real DashboardServer (not startTestServer's null curator/buffer stubs). */
async function startReplayServer(
  buf: RetentionBuffer<{ ts: number; value: number }>,
): Promise<{ base: string; close: () => Promise<void> }> {
  const registry = new QRegistry();
  const comparator = new Comparator({ spikeZThreshold: 2.0, includeBaseline: true });
  const server = new DashboardServer(
    { getCurrentLoad: () => ({}) } as never,
    null as never,
    { reset: () => {} } as never,
    registry,
    comparator,
    new ObservationOverlay(registry),
    buf,
  ).start({ port: 0 });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// 400 events at ts=0,10,...,3990. With retentionWindowMs=1000 and the newest
// event at ts=3990, the freshness cutoff sits at ts=2990 — an observation span
// starting at 3000 makes its "equal-length span immediately before it"
// (2010..3000, ROADMAP_BRIEF.md 2026-07-25 "参照レンズ設計") reach back to
// 2010, mostly below the cutoff: exactly the span the reference zone alone can
// answer for.
//
// Values cycle with period 3, not 2: 1-in-2 thinning keeps every other event,
// so a period-2 stream thins to a single value and a zero-variance (blind)
// reference. That fixture passed only because the reference used to end AT
// fromTs and so also counted the observation's first event (2026-10-14 (8)).
const seedOldStream = (buf: RetentionBuffer<{ ts: number; value: number }>): void => {
  for (let i = 0; i < 400; i++) buf.observe({ ts: i * 10, value: i % 3 === 0 ? 0 : 1 }, "s");
};
const OLD_SPAN_QUERY = "fromTs=3000&toTs=3990&window_ms=1000000";

test("/control/replay: without a reference zone, a span older than the freshness window is blind", async () => {
  const buf = new RetentionBuffer<{ ts: number; value: number }>((raw) => raw, {
    retentionWindowMs: 1_000,
  });
  seedOldStream(buf);
  const { base, close } = await startReplayServer(buf);
  try {
    const res = await fetch(`${base}/control/replay?${OLD_SPAN_QUERY}`);
    assert.equal(res.status, 200);
    const pkg = await res.json();
    assert.equal(pkg.referenceUsable, false, "the reference span aged out with nowhere to survive");
  } finally {
    await close();
  }
});

test("/control/replay: WITH a reference zone, the same old span is answered from thinned data", async () => {
  // The point of this whole increment: prove a real request path — not a unit
  // test against a bespoke buffer — actually reads the reference zone. Same
  // event stream and same span as the blind case above; only the buffer's
  // configuration differs.
  const buf = new RetentionBuffer<{ ts: number; value: number }>((raw) => raw, {
    retentionWindowMs: 1_000, referenceWindowMs: 1_000_000, thinningRatio: 2,
  });
  seedOldStream(buf);
  const { base, close } = await startReplayServer(buf);
  try {
    const res = await fetch(`${base}/control/replay?${OLD_SPAN_QUERY}`);
    assert.equal(res.status, 200);
    const pkg = await res.json();
    assert.equal(pkg.referenceUsable, true, "the reference zone must answer where the freshness zone alone could not");
    assert.ok(pkg.tiles.length > 0, "a scored comparison must produce at least a baseline tile");
  } finally {
    await close();
  }
});

test("/control/replay rejects a malformed span before touching the buffer", async () => {
  const buf = new RetentionBuffer<{ ts: number; value: number }>((raw) => raw, { retentionWindowMs: 1_000 });
  const { base, close } = await startReplayServer(buf);
  try {
    for (const q of ["fromTs=abc&toTs=100", "fromTs=100&toTs=100", "fromTs=200&toTs=100"]) {
      const res = await fetch(`${base}/control/replay?${q}`);
      assert.equal(res.status, 400, q);
    }
  } finally {
    await close();
  }
});

test("/demo/start revives the generator's tick timer after a prior /demo/stop", async () => {
  // Found 2026-08-22 by hand while verifying RC dashboard output: MockStreamGenerator's
  // tick timer is created once, at process boot (index.ts), and stop() clears it with
  // nothing that ever restarts it. Calling /demo/stop then /demo/start left every
  // downstream collector permanently starved of events (agents:[] forever, not just
  // during the stopped scenario) — contradicting CLAUDE.md's "baseline keeps flowing
  // between scenarios" invariant. The fix is /demo/start calling generator.start()
  // (a no-op if the timer is already running); this pins that call happens.
  const calls: string[] = [];
  const generator = {
    getCurrentLoad: () => ({}),
    start: () => calls.push("start"),
    runScenario: async () => calls.push("runScenario"),
  };
  const { base, close } = await startTestServer(generator);
  try {
    await fetch(`${base}/demo/start?scenario=RC`);
    assert.deepEqual(calls, ["start", "runScenario"], "start() must run before runScenario()");
  } finally {
    await close();
  }
});

test("/demo/start refuses (409) while a scenario is running, and touches nothing", async () => {
  // 2026-09-27 review, finding 2: starting AR during RC answered {"started":"AR"}
  // while RC kept running, because runScenario() returns early on a busy
  // generator — AFTER the handler had already reset the Brain mid-scenario.
  const calls: string[] = [];
  const generator = {
    getCurrentLoad: () => ({ eventsPerSec: 50, activeScenario: "RC" }),
    start: () => calls.push("start"),
    runScenario: async () => calls.push("runScenario"),
  };
  const { base, close } = await startTestServer(generator);
  try {
    const res = await fetch(`${base}/demo/start?scenario=AR`);
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: "scenario RC is still running", activeScenario: "RC" });
    assert.deepEqual(calls, [], "neither start() nor runScenario() may run");
  } finally {
    await close();
  }
});

// ── isReroutedAgentBacked: the §A division-of-labor gate (ROADMAP_BRIEF.md 2026-08-18 (5) §A, 2026-08-23) ──

type AgentEvent = { ts: number; value: number; agentId: string };
const agentExtractor = (raw: AgentEvent) => ({ ts: raw.ts, value: raw.value, keys: { agentId: raw.agentId } });
const COARSE_LENS = { window_ms: 10_000, align: "epoch" as const };
const GATE_NOW = 100_000; // multiple of window_ms, so it sits on the grid liveSpans snaps to

/**
 * 100000 events/sec worth of density isn't needed — the curator only needs
 * enough count per window to be scorable. One event every 50ms (20/s) over
 * two agents across [0, 100000) gives ~10 events/window per agent, well past
 * MIN_VALID_COUNT.
 *
 * agent-C dips to all-fail for the last 10s of the observation span
 * ([90000, 100000)); agent-D stays flat-pass throughout, so it should never
 * back a claim naming it. agent-C's PRE-dip pass rate carries a small amount
 * of natural failure (~1 in 20) rather than a flat 100% — a reference group
 * with zero variance is (correctly) unscorable, so a flat fixture would leave
 * agent-C's own group silently unscored instead of testing what this gate
 * actually needs: a real, scorable dip.
 */
function seedGateFixture(buf: RetentionBuffer<AgentEvent>): void {
  let i = 0;
  for (let ts = 0; ts < GATE_NOW; ts += 50, i++) {
    const cDips = ts >= 90_000;
    const cValue = cDips ? 0 : i % 20 === 0 ? 0 : 1;
    buf.observe({ ts, value: cValue, agentId: "agent-C" }, "s");
    buf.observe({ ts, value: 1, agentId: "agent-D" }, "s");
  }
}

test("isReroutedAgentBacked: backed when the named agent has a curator-flagged tile at snapshotTs", () => {
  const buf = new RetentionBuffer<AgentEvent>(agentExtractor, { retentionWindowMs: 120_000 });
  seedGateFixture(buf);
  const comparator = new Comparator({ spikeZThreshold: 2.0, includeBaseline: true });
  assert.equal(isReroutedAgentBacked(buf, comparator, COARSE_LENS, {}, "agent-C", GATE_NOW), true);
});

test("isReroutedAgentBacked: NOT backed when the named agent has no flagged tile (wrong target)", () => {
  const buf = new RetentionBuffer<AgentEvent>(agentExtractor, { retentionWindowMs: 120_000 });
  seedGateFixture(buf);
  const comparator = new Comparator({ spikeZThreshold: 2.0, includeBaseline: true });
  // agent-D never dips in this fixture — a claim naming it must be rejected
  // even though agent-C's real dip did produce a package with real tiles.
  assert.equal(isReroutedAgentBacked(buf, comparator, COARSE_LENS, {}, "agent-D", GATE_NOW), false);
});

test("isReroutedAgentBacked: blind (no comparison possible) never reads as backed", () => {
  // retentionWindowMs too small to hold the reference span liveSpans asks for
  // (needs 60s of history at window_ms=10_000, count=3; this buffer keeps 1s).
  const buf = new RetentionBuffer<AgentEvent>(agentExtractor, { retentionWindowMs: 1_000 });
  seedGateFixture(buf);
  const comparator = new Comparator({ spikeZThreshold: 2.0, includeBaseline: true });
  assert.equal(isReroutedAgentBacked(buf, comparator, COARSE_LENS, {}, "agent-C", GATE_NOW), false);
});

test("isReroutedAgentBacked: an unscorable statistic never reads as backed (2026-08-25 review)", () => {
  // A coarse lens carrying agg_func:"median" makes the curator refuse to score
  // the package at all (aggFuncUnscored). That must deny the claim like
  // blindness does — and for a reason the caller can tell apart, since a run
  // configured this way would mark EVERY assertion unbacked regardless of what
  // the model said. This fixture is unweighted, so the median lens itself is
  // legal here; what it produces is a package with no judgment in it.
  const buf = new RetentionBuffer<AgentEvent>(agentExtractor, { retentionWindowMs: 120_000 });
  seedGateFixture(buf);
  const comparator = new Comparator({ spikeZThreshold: 2.0, includeBaseline: true });
  const medianLens = { ...COARSE_LENS, agg_func: "median" as const };
  assert.equal(isReroutedAgentBacked(buf, comparator, medianLens, {}, "agent-C", GATE_NOW), false);
  // Same fixture, same agent, mean lens: backed. The difference is the lens,
  // not the data — which is exactly what makes the false above a misattribution
  // if it were reported as "the model's aim was off".
  assert.equal(isReroutedAgentBacked(buf, comparator, COARSE_LENS, {}, "agent-C", GATE_NOW), true);
});

test("isReroutedAgentBacked: a real flag survives a crowded package (2026-10-14 (9) review)", () => {
  // agent-C dips shallowly in the last observation window while 12 other
  // agents fail outright for all three: 36+ larger tiles. A curator capped at
  // the default 12 tiles drops agent-C's dip and the claim reads unbacked;
  // the gate's comparator keeps every tile (index.ts's gateComparator).
  const buf = new RetentionBuffer<AgentEvent>(agentExtractor, { retentionWindowMs: 120_000 });
  const others = Array.from({ length: 12 }, (_, k) => `agent-X${k}`);
  let i = 0;
  for (let ts = 0; ts < GATE_NOW; ts += 50, i++) {
    const natural = i % 20 === 0 ? 0 : 1;
    buf.observe({ ts, value: ts >= 90_000 ? i % 2 : natural, agentId: "agent-C" }, "s");
    for (const a of others) buf.observe({ ts, value: ts >= 70_000 ? 0 : natural, agentId: a }, "s");
  }
  const capped = new Comparator({ spikeZThreshold: 2.0, includeBaseline: true });
  assert.equal(isReroutedAgentBacked(buf, capped, COARSE_LENS, {}, "agent-C", GATE_NOW), false, "the cap cuts agent-C's dip");
  const uncapped = new Comparator({ spikeZThreshold: 2.0, includeBaseline: true, maxTiles: Infinity });
  assert.equal(isReroutedAgentBacked(buf, uncapped, COARSE_LENS, {}, "agent-C", GATE_NOW), true);
});

// ── /forecast and /control/forecast: the `$F` rows (2026-10-22 (8)) ──────────

test("/forecast serves the view's virtual `$F` rows from window summaries; /control/forecast writes the declaration", async () => {
  const { WindowHistory } = await import("./window-history.js");
  const { Forecaster } = await import("./forecast.js");
  const buf = new RetentionBuffer<{ ts: number; value: number }>((raw) => raw, { retentionWindowMs: 600_000 });
  // 9 minutes at 20 events/s, value 1 three times in four.
  for (let i = 0; i < 9 * 60 * 20; i++) buf.observe({ ts: i * 50, value: i % 4 === 0 ? 0 : 1 }, "s");
  const registry = new QRegistry();
  registry.set("observe:test_result:v1#coarse", { window_ms: 10_000, align: "epoch" });
  registry.set("forecast:test_result:v1#coarse", { recent_windows: 6, horizons: [1, 3], history_ms: 300_000 });
  const history = new WindowHistory(buf, { maxHistoryMs: 3_600_000 });
  const server = new DashboardServer(
    { getCurrentLoad: () => ({}) } as never,
    null as never,
    { reset: () => {} } as never,
    registry,
    new Comparator({ spikeZThreshold: 2.0, includeBaseline: true }, history),
    new ObservationOverlay(registry),
    buf,
    undefined,
    new Forecaster(history),
  ).start({ port: 0 });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr !== null ? addr.port : 0}`;
  try {
    const res = await fetch(`${base}/forecast?view=coarse&at=535000`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.scope, "forecast:test_result:v1#coarse");
    assert.equal(body.rows.length, 2);
    for (const row of body.rows) {
      assert.equal(row.virtual, true);
      assert.equal(row.origin, 530_000);
      assert.ok(Math.abs(row.mean - 0.75) < 0.05, `mean ${row.mean}`);
    }
    assert.deepEqual(body.rows.map((r: { targetStart: number }) => r.targetStart), [530_000, 550_000]);
    // Only the 530–540 s target was ever observed; the 550 s one has no events, so it has no score.
    assert.equal(body.scores.length, 1);
    assert.equal(body.scores[0].against, "forecast");
    assert.equal(body.scores[0].virtual, true);
    assert.equal(body.scores[0].forecast.targetStart, 530_000);
    assert.ok(Math.abs(body.scores[0].realized.mean - 0.75) < 0.05, `realized ${body.scores[0].realized.mean}`);

    assert.equal((await fetch(`${base}/forecast?view=nope`)).status, 400);
    const write = await fetch(`${base}/control/forecast?view=coarse&horizons=1,2,4&recent_windows=5`);
    assert.equal(write.status, 200);
    assert.deepEqual(registry.getForecast("test_result:v1", "coarse")?.horizons, [1, 2, 4]);
    const bad = await fetch(`${base}/control/forecast?view=coarse&method=arima`);
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /unknown method/);
    assert.equal((await (await fetch(`${base}/forecast?view=coarse&at=535000`)).json()).rows.length, 3);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// ── The last replay reaches a page opened after it (C48, 2026-12-03) ────────
//
// The resident ingest receiver made a #regroup replay of the 12-03 11:00 window, and a page opened after it said
// "No replay yet." — the message went only to the subscribers of that moment. Now the last replay
// is sent again on connect; before any replay, nothing is sent.

/** The first SSE message on /events/decisions, or null if none arrives within `ms`. */
async function firstDecisionMessage(base: string, ms = 200): Promise<Record<string, unknown> | null> {
  const ac = new AbortController();
  const res = await fetch(`${base}/events/decisions`, { signal: ac.signal });
  const reader = res.body!.getReader();
  const timeout = new Promise<null>((r) => setTimeout(() => r(null), ms));
  const read = reader.read().then((c) => (c.value ? new TextDecoder().decode(c.value) : null));
  const text = await Promise.race([read, timeout]);
  ac.abort();
  if (text === null) return null;
  return JSON.parse(text.split("\n\n")[0]!.replace(/^data: /, "")) as Record<string, unknown>;
}

test("/events/decisions: a subscriber that connects after a replay gets the last one; before any, nothing", async () => {
  const registry = new QRegistry();
  const dashboard = new DashboardServer(
    { getCurrentLoad: () => ({}) } as never,
    null as never,
    { reset: () => {} } as never,
    registry,
    new Comparator({ spikeZThreshold: 2.0, includeBaseline: true }),
    new ObservationOverlay(registry),
    new RetentionBuffer<{ ts: number; value: number }>((raw) => raw, { retentionWindowMs: 1_000 }),
  );
  const server = dashboard.start({ port: 0 });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr !== null ? addr.port : 0}`;
  try {
    assert.equal(await firstDecisionMessage(base), null, "no replay yet: nothing is sent on connect");

    const first = { generatedAt: 1, tiles: [], spanMs: { start: 0, end: 10 } };
    const second = { generatedAt: 2, tiles: [], spanMs: { start: 10, end: 20 } };
    dashboard.broadcastReplay(first as never);
    dashboard.broadcastReplay(second as never);

    const msg = await firstDecisionMessage(base);
    assert.ok(msg, "a late subscriber is told about the replay that was made");
    assert.equal(msg.type, "replay_snapshot");
    assert.equal(msg.ts, 2, "the last replay, not the first");
    assert.deepEqual((msg.replayPackage as { spanMs: unknown }).spanMs, { start: 10, end: 20 });
    assert.equal("allPassNull" in msg, false, "unset C41: the message is as before");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// ── Cross-layer $Q writes and the manual replay's grid (ROADMAP C52) ─────────

/** A server as index.ts wires it for this: the cross-layer gate, window summaries, a forecaster. */
async function startGatedServer(): Promise<{
  base: string;
  close: () => Promise<void>;
  registry: QRegistry;
  buf: RetentionBuffer<{ ts: number; value: number }>;
  comparator: Comparator;
}> {
  const buf = new RetentionBuffer<{ ts: number; value: number }>((raw) => raw, { retentionWindowMs: 600_000 });
  // One minute at 20 events/s, value 0 one time in seven.
  for (let i = 0; i < 1_200; i++) buf.observe({ ts: i * 50, value: i % 7 === 0 ? 0 : 1 }, "s");
  const registry = new QRegistry();
  registry.addCrossLayerGate();
  const history = new WindowHistory(buf, { maxHistoryMs: 3_600_000 });
  const comparator = new Comparator({ spikeZThreshold: 2.0, includeBaseline: true }, history);
  const server = new DashboardServer(
    { getCurrentLoad: () => ({}) } as never,
    null as never,
    { reset: () => {} } as never,
    registry,
    comparator,
    new ObservationOverlay(registry),
    buf,
    undefined,
    new Forecaster(history),
  ).start({ port: 0 });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const addr = server.address();
  return {
    base: `http://127.0.0.1:${typeof addr === "object" && addr !== null ? addr.port : 0}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    registry,
    buf,
    comparator,
  };
}

/** GET `path`, expect a 400 whose message matches, and no row stored. */
async function expectRefused(base: string, registry: QRegistry, path: string, message: RegExp): Promise<void> {
  const before = registry.rows();
  const res = await fetch(`${base}${path}`);
  assert.equal(res.status, 400, path);
  assert.match((await res.json()).error, message, path);
  assert.deepEqual(registry.rows(), before, `${path} must leave no row`);
}

test("/control/compare: a fallback row that a view inheriting it cannot run is a 400", async () => {
  const { base, close, registry } = await startGatedServer();
  try {
    registry.set("observe:test_result:v1#coarse", { window_ms: 10_000, align: "epoch" });
    registry.set("observe:test_result:v1#fine", { window_ms: 1_000 });
    await expectRefused(base, registry, "/control/compare?null_model=variogram&history_ms=30000", /view "test_result:v1#fine".*align:"epoch"/);
    registry.set("observe:test_result:v1#fine", { window_ms: 1_000, align: "epoch" });
    assert.equal((await fetch(`${base}/control/compare?null_model=variogram&history_ms=30000`)).status, 200);
  } finally {
    await close();
  }
});

test("/control/forecast: a view with no observe row, or one no summary can be kept for, is a 400", async () => {
  const { base, close, registry } = await startGatedServer();
  try {
    const row = "recent_windows=6&horizons=1&history_ms=30000";
    await expectRefused(base, registry, `/control/forecast?view=coarse&${row}`, /no \$Q\[observe\] row/);
    registry.set("observe:test_result:v1#coarse", { window_ms: 1_000, align: "epoch", decay: "step(cutoff=now-60s)" });
    await expectRefused(base, registry, `/control/forecast?view=coarse&${row}`, /decayed/);
    registry.set("observe:test_result:v1#coarse", { window_ms: 1_000, align: "epoch" });
    assert.equal((await fetch(`${base}/control/forecast?view=coarse&${row}`)).status, 200);
  } finally {
    await close();
  }
});

test("/control/coarse-downsample: a row that would put the view off the variogram grid is a 400", async () => {
  const { base, close, registry } = await startGatedServer();
  try {
    // No observe row yet, so the variogram compare alone is accepted; the write below
    // would create #coarse's lens with no grid declared.
    registry.set("compare:test_result:v1", { null_model: "variogram", history_ms: 30_000 });
    await expectRefused(base, registry, "/control/coarse-downsample?factor=3", /view "test_result:v1#coarse".*align:"epoch"/);
  } finally {
    await close();
  }
});

test("/control/replay: align and origin put the manual replay on the grid the variogram null needs", async () => {
  const { base, close, registry } = await startGatedServer();
  try {
    registry.set("compare:test_result:v1", { null_model: "variogram", history_ms: 30_000 });
    const span = "fromTs=40000&toTs=49999&window_ms=1000";
    const bare = await fetch(`${base}/control/replay?${span}`);
    assert.equal(bare.status, 400, "no align = first_event, which this null refuses");
    assert.match((await bare.json()).error, /align:"epoch"/);

    for (const grid of ["align=epoch", "origin=0", "align=epoch&origin=500"]) {
      const res = await fetch(`${base}/control/replay?${span}&${grid}`);
      assert.equal(res.status, 200, grid);
      const pkg = await res.json();
      assert.equal(pkg.comparison.nullModel, "variogram", grid);
      assert.equal(pkg.referenceUsable, true, grid);
      assert.ok(pkg.comparison.history.windowCount > 0, grid);
      assert.ok(pkg.tiles.length > 0, `${grid}: scored`);
    }

    for (const bad of ["align=sideways", "align=epoch&origin=abc", "origin=", "align=epoch&origin=%20", "align="]) {
      assert.equal((await fetch(`${base}/control/replay?${span}&${bad}`)).status, 400, bad);
    }
  } finally {
    await close();
  }
});

test("/control/replay without align or origin answers what a { window_ms } lens answers", async () => {
  const { base, close, registry, buf, comparator } = await startGatedServer();
  try {
    registry.set("compare:test_result:v1", { reference: "preceding", null_model: "independent" });
    // fromTs off the whole second: the default grid (first_event) and the epoch grid differ.
    const res = await fetch(`${base}/control/replay?fromTs=40250&toTs=49999&window_ms=1000`);
    assert.equal(res.status, 200);
    const expected = comparator.compare(buf, { window_ms: 1_000 }, registry.getCompare("test_result:v1") ?? {}, { fromTs: 40_250, toTs: 49_999 });
    const body = await res.text();
    const { generatedAt } = JSON.parse(body);
    assert.equal(body, JSON.stringify({ ...expected, generatedAt }));
  } finally {
    await close();
  }
});
