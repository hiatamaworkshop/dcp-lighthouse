/**
 * MockStreamGenerator determinism tests.
 *
 * Verifies that injecting seededRng produces identical event sequences across
 * runs, and that sleepFn injection lets scenario phases execute without real
 * wall-clock delays.
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { MockStreamGenerator, seededRng, type ScenarioLogEntry } from "./mock-stream-generator.js";
import type { TestEvent } from "./mock-stream-generator.js";
import { mulberry32 } from "./calibration.js";

// ── seededRng ─────────────────────────────────────────────────────────────────

describe("seededRng", () => {
  test("same seed produces same sequence", () => {
    const a = seededRng(42);
    const b = seededRng(42);
    for (let i = 0; i < 50; i++) {
      assert.equal(a(), b(), `diverged at index ${i}`);
    }
  });

  test("different seeds produce different sequences", () => {
    const a = seededRng(1);
    const b = seededRng(2);
    const seqA = Array.from({ length: 20 }, () => a());
    const seqB = Array.from({ length: 20 }, () => b());
    assert.ok(seqA.some((v, i) => v !== seqB[i]), "sequences should differ");
  });

  // C56: the earlier variant ran every seed into one cycle of 37,956 draws, so after a short tail seed 2
  // was seed 1 shifted (they shared a run from seed 2's draw 9,031). Element-wise inequality cannot see a
  // shift, and single values collide by chance in 2^32; a shared run of three consecutive draws does not.
  test("two seeds share no run of three draws within the first 100,000 (C56)", () => {
    const N = 100_000;
    const draw = (seed: number): number[] => { const r = seededRng(seed); return Array.from({ length: N }, () => r()); };
    const seqA = draw(1);
    const seqB = draw(2);
    const run = (s: number[], i: number): string => `${s[i]},${s[i + 1]},${s[i + 2]}`;
    const runsA = new Set<string>();
    for (let i = 0; i + 2 < N; i++) runsA.add(run(seqA, i));
    let shared = -1;
    for (let j = 0; j + 2 < N; j++) if (runsA.has(run(seqB, j))) { shared = j; break; }
    assert.equal(shared, -1, `seed 2's draws from index ${shared} repeat a run of seed 1`);
    assert.deepEqual(draw(1), seqA, "the same seed gives the same 100,000 draws");
  });

  test("seededRng is calibration's mulberry32 (one copy of the PRNG, C56)", () => {
    const a = seededRng(42);
    const b = mulberry32(42);
    for (let i = 0; i < 1000; i++) assert.equal(a(), b(), `diverged at index ${i}`);
  });

  test("values are in [0, 1)", () => {
    const rng = seededRng(99);
    for (let i = 0; i < 200; i++) {
      const v = rng();
      assert.ok(v >= 0 && v < 1, `value ${v} out of range at index ${i}`);
    }
  });
});

// ── Deterministic event generation ───────────────────────────────────────────

describe("MockStreamGenerator — determinism with seededRng", () => {
  function collectTicks(seed: number, n: number): TestEvent[] {
    const events: TestEvent[] = [];
    const gen = new MockStreamGenerator({ rng: seededRng(seed) });
    gen.onEvent((e) => events.push(e));
    for (let i = 0; i < n; i++) gen.singleTick();
    return events;
  }

  test("same seed → identical event sequence (agentId, result, duration)", () => {
    const a = collectTicks(1234, 30);
    const b = collectTicks(1234, 30);
    assert.equal(a.length, 30);
    assert.equal(b.length, 30);
    for (let i = 0; i < a.length; i++) {
      assert.equal(a[i].agentId,  b[i].agentId,  `agentId mismatch at index ${i}`);
      assert.equal(a[i].result,   b[i].result,   `result mismatch at index ${i}`);
      assert.equal(a[i].duration, b[i].duration, `duration mismatch at index ${i}`);
      assert.deepEqual(a[i].areas, b[i].areas,   `areas mismatch at index ${i}`);
    }
  });

  test("different seeds → different sequences", () => {
    const a = collectTicks(1, 20);
    const b = collectTicks(2, 20);
    const sameAgent = a.every((e, i) => e.agentId === b[i].agentId);
    assert.ok(!sameAgent, "different seeds should produce different agent selections");
  });

  test("singleTick emits exactly one event per call", () => {
    const events: TestEvent[] = [];
    const gen = new MockStreamGenerator({ rng: seededRng(7) });
    gen.onEvent((e) => events.push(e));
    gen.singleTick();
    assert.equal(events.length, 1);
    gen.singleTick();
    assert.equal(events.length, 2);
  });

  test("all emitted agentIds are valid", () => {
    const valid = new Set(["agent-A", "agent-B", "agent-C", "agent-D"]);
    const events = collectTicks(5, 40);
    for (const e of events) {
      assert.ok(valid.has(e.agentId), `unknown agentId: ${e.agentId}`);
    }
  });
});

// ── sleepFn injection (scenario phases run without real timers) ───────────────

describe("MockStreamGenerator — sleepFn injection for scenarios", () => {
  const instant: (ms: number) => Promise<void> = () => Promise.resolve();

  test("RC scenario records all four log phases with instant sleepFn", async () => {
    const gen = new MockStreamGenerator({
      rng: seededRng(42),
      sleepFn: instant,
    });
    // Start a background event pump so the generator isn't idle
    gen.start({ rate: 1000, timingScale: 0 });
    await gen.runScenario("RC");
    gen.stop();

    const log = gen.getScenarioLog();
    const phases = log.map((e) => e.phase);
    assert.ok(phases.includes("baseline"),     "should log baseline phase");
    assert.ok(phases.includes("burst_start"),  "should log burst_start phase");
    assert.ok(phases.includes("burst_end"),    "should log burst_end phase");
    assert.ok(phases.includes("scenario_end"), "should log scenario_end phase");
  });

  test("RC scenario log records correct passRate at burst_start (0.20)", async () => {
    const gen = new MockStreamGenerator({ sleepFn: instant });
    await gen.runScenario("RC");
    const entry = gen.getScenarioLog().find((e) => e.phase === "burst_start");
    assert.ok(entry, "burst_start entry should exist");
    assert.equal(entry!.passRate, 0.20);
  });

  test("AR scenario completes without hanging (instant sleepFn)", async () => {
    const gen = new MockStreamGenerator({ sleepFn: instant });
    const before = Date.now();
    await gen.runScenario("AR");
    const elapsed = Date.now() - before;
    assert.ok(elapsed < 500, `AR scenario should complete in <500ms with instant sleepFn (took ${elapsed}ms)`);
  });

  test("CG scenario completes without hanging (instant sleepFn)", async () => {
    const gen = new MockStreamGenerator({ sleepFn: instant });
    const before = Date.now();
    await gen.runScenario("CG");
    const elapsed = Date.now() - before;
    assert.ok(elapsed < 500, `CG scenario should complete in <500ms with instant sleepFn (took ${elapsed}ms)`);
  });
});

// ── Agent profile under scenario override ────────────────────────────────────

describe("MockStreamGenerator — profile overrides during scenarios", () => {
  test("agent-C events during AR burst skew toward fail", async () => {
    const instant: (ms: number) => Promise<void> = () => Promise.resolve();
    const gen = new MockStreamGenerator({ rng: seededRng(100), sleepFn: instant });

    const eventsBeforeBurst: TestEvent[] = [];
    const eventsDuringBurst: TestEvent[] = [];

    // Phase 1: collect baseline ticks before scenario modifies profile
    gen.onEvent((e) => { if (e.agentId === "agent-C") eventsBeforeBurst.push(e); });
    for (let i = 0; i < 200; i++) gen.singleTick();

    // Phase 2: manually override profile to simulate burst (AR scenario does this internally)
    gen.setAgentProfile("agent-C", { passRate: 0.20, flakyRate: 0.01, areasPerTest: { min: 2, max: 6 } });
    gen.onEvent((e) => { if (e.agentId === "agent-C") eventsDuringBurst.push(e); });
    // reset baseline listener
    const allEvents: TestEvent[] = [];
    gen.onEvent((e) => allEvents.push(e));
    for (let i = 0; i < 200; i++) gen.singleTick();

    const cDuring = eventsDuringBurst.filter((e) => e.agentId === "agent-C");
    if (cDuring.length >= 5) {
      const passRateDuring = cDuring.filter((e) => e.result === "pass").length / cDuring.length;
      // With passRate=0.20 and seeded rng, pass rate should be well below baseline ~0.95
      assert.ok(passRateDuring < 0.60,
        `burst passRate should be low (got ${passRateDuring.toFixed(2)})`);
    }
  });
});

// ── stop() and reported state (2026-09-27 review, findings 3a/3b) ─────────────

describe("MockStreamGenerator — stop() ends the scenario, getCurrentLoad tells the truth", () => {
  // A phase that never ends on its own: only stop() can finish the scenario.
  const never: (ms: number) => Promise<void> = () => new Promise<void>(() => {});

  test("stop() cancels a running scenario instead of leaving its timeline asleep", async () => {
    const gen = new MockStreamGenerator({ sleepFn: never });
    gen.start({ rate: 1000 });
    const run = gen.runScenario("RC");
    assert.equal(gen.getCurrentLoad().activeScenario, "RC");

    gen.stop();
    await run; // would hang forever before the fix

    assert.equal(gen.getCurrentLoad().activeScenario, null);
    const phases = gen.getScenarioLog().map((e: ScenarioLogEntry) => e.phase);
    assert.deepEqual(phases, ["baseline", "cancelled"],
      "the truth log must say the scenario was cut short, not pretend it completed");
  });

  test("a scenario can start again right after a stop", async () => {
    const gen = new MockStreamGenerator({ sleepFn: never });
    const first = gen.runScenario("AR");
    gen.stop();
    await first;
    const second = gen.runScenario("CG");
    assert.equal(gen.getCurrentLoad().activeScenario, "CG");
    gen.stop();
    await second;
  });

  test("reports 0 events/sec and running:false once stopped, not the configured rate", () => {
    const gen = new MockStreamGenerator();
    assert.deepEqual(gen.getCurrentLoad(), { eventsPerSec: 0, running: false, activeScenario: null });
    gen.start({ rate: 50 });
    assert.deepEqual(gen.getCurrentLoad(), { eventsPerSec: 50, running: true, activeScenario: null });
    gen.stop();
    assert.deepEqual(gen.getCurrentLoad(), { eventsPerSec: 0, running: false, activeScenario: null });
  });

  test("stop() with no scenario running is harmless", () => {
    const gen = new MockStreamGenerator();
    gen.stop();
    gen.stop();
    assert.equal(gen.getCurrentLoad().running, false);
  });
});

// ── Emission rate follows the clock, not the timer (2026-09-27 review, finding 1) ──

describe("MockStreamGenerator — rate is exact regardless of timer granularity", () => {
  const realWait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  test("one second of clock time yields exactly `rate` events", async () => {
    let now = 0;
    const gen = new MockStreamGenerator({ rng: seededRng(1), clockFn: () => now });
    let count = 0;
    gen.onEvent(() => count++);
    gen.start({ rate: 50 });
    now = 1000;           // however many times the timer fires, 1s of clock is due
    await realWait(80);   // let it fire (repeatedly) on real time
    gen.stop();
    assert.equal(count, 50, "a 20ms timer that really fires every ~31ms used to give ~32");
  });

  test("catch-up after a stall is bounded to one second of events", async () => {
    let now = 0;
    const gen = new MockStreamGenerator({ rng: seededRng(1), clockFn: () => now });
    let count = 0;
    gen.onEvent(() => count++);
    gen.start({ rate: 50 });
    now = 5000;           // a 5s stall: 250 events due
    await realWait(80);
    gen.stop();
    assert.equal(count, 50, "the backlog beyond one second is dropped, not burst out");
  });
});
