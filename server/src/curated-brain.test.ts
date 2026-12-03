/**
 * Curated Brain (ROADMAP C46). Every model here is a stub askFn: no network, no bill.
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrainLog, replayBrainLog } from "./brain-log.js";
import { ClaudeBrain } from "./claude-brain.js";
import {
  CURATED_ALLOWED_TYPES,
  CURATED_ANSWER_SCHEMA,
  CuratedPlanner,
  curatedContext,
  curatorFlagged,
  renderCuratedPrompt,
} from "./curated-brain.js";
import type { CuratedEnvironment } from "./curated-brain.js";
import { validateObserveParams } from "./lens.js";
import type { SnapshotPackage } from "./snapshot-curator.js";
import type { STSnapshot } from "./testor-adapter.js";

const SPAN = { start: 100_000, end: 160_000 };

/** A package with only the fields the planner reads, plus verdict fields that must not leak. */
function pkg(opts: { flagged?: boolean; at?: number; span?: { start: number; end: number }; burst?: "blind" | "fired" } = {}): SnapshotPackage {
  const at = opts.at ?? 140_000;
  const tile = (shapeTag: string, description: string) => ({
    label: `${shapeTag}-tile`, shapeTag, regionStart: shapeTag === "baseline" ? 100_000 : at, regionEnd: at + 10_000,
    windows: [{ gateZ: -7.77 }], description, magnitude: 0.4242,
  });
  const tiles = [tile("baseline", "reference window")];
  if (opts.flagged === true) tiles.push(tile("dip", "SECRET-VERDICT agent-C fell 4.2 sigma"));
  const rel = opts.burst === undefined ? {} : {
    relativeFailures: { blind: opts.burst === "blind", bursts: opts.burst === "fired" ? [{ windowStart: 150_000, failed: 9, score: 6 }] : [] },
  };
  return {
    generatedAt: 0,
    window_ms: 10_000,
    spanMs: opts.span ?? SPAN,
    globalStats: { mean: 0.93, stdDev: 0.031, windowCount: 6, eventCount: 3000 },
    referenceUsable: true,
    referenceCoverage: 0.9,
    unscoredGroups: ["agent-E"],
    tiles,
    sensitivity: {
      power: 0.8,
      units: [{ windows: 6, typicalCount: 500, exactWindows: 0, dip: { median: 0.0512, min: 0.05, max: 0.06 }, spike: null }],
    },
    ...rel,
  } as unknown as SnapshotPackage;
}

const ENV: CuratedEnvironment = {
  lens: () => ({ window_ms: 10_000 }),
  retention: () => ({ freshMs: 300_000, referenceMs: 3_600_000 }),
  groupKeys: ["agentId", "domain"],
};

function snap(ts: number): STSnapshot {
  return { ts, agents: [{ agentId: "agent-C", passRate: 0.7, flakyRate: 0, eventCount: 20 }], domains: [], touchedBitsThisTick: [] };
}

const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

describe("the curated channel", () => {
  test("allows exactly the types the declaration does not call assertive", () => {
    assert.deepEqual([...CURATED_ALLOWED_TYPES].sort(), ["noAction", "replayRequest"]);
    const items = (CURATED_ANSWER_SCHEMA.properties as any).decisions.items;
    assert.deepEqual(items.properties.type.enum, [...CURATED_ALLOWED_TYPES]);
    assert.ok(!("agentId" in items.properties) && !("fromTs" in items.properties), "no subject, no span to fill in");
  });
});

describe("curatorFlagged", () => {
  test("the baseline tile alone is quiet; any other tile is a flag", () => {
    assert.equal(curatorFlagged(pkg()), false);
    assert.equal(curatorFlagged(pkg({ flagged: true })), true);
  });
  test("a relative burst flags, a blind relative channel does not", () => {
    assert.equal(curatorFlagged(pkg({ burst: "blind" })), false);
    assert.equal(curatorFlagged(pkg({ burst: "fired" })), true);
  });
});

describe("renderCuratedPrompt", () => {
  const prompt = renderCuratedPrompt(curatedContext(pkg({ flagged: true }), ENV)!);

  test("carries the lens, span, retention, axes, MDE and reference health", () => {
    assert.match(prompt, /Current lens: \{"window_ms":10000\} \(effective window 10 s\)/);
    assert.match(prompt, /ts 100000 to 160000 \(1 min\)/);
    assert.match(prompt, /last 5 min at full resolution, then a thinned zone to 1 h/);
    assert.match(prompt, /group_by: agentId, domain/);
    assert.match(prompt, /\(pooled\): down 0\.051, up unreachable \(typical 500 events/);
    assert.match(prompt, /Reference: usable, 90% of its windows held events/);
    assert.match(prompt, /could not score: agent-E/);
  });

  test("carries no verdict: no tile, z, sigma, shape or magnitude (the §12 transcription trap)", () => {
    for (const leak of ["SECRET-VERDICT", "7.77", "0.4242", "0.031", "4.2"]) {
      assert.ok(!prompt.includes(leak), `prompt leaks ${leak}`);
    }
    assert.doesNotMatch(prompt, /tile|σ|sigma|\bz\b|stdDev|\bdip\b|spike|step_|baseline|anomal|regress/i);
  });
});

describe("CuratedPlanner on ClaudeBrain", () => {
  function setup(packages: () => SnapshotPackage | null, answer = '{"decisions":[{"type":"noAction","reason":"fine"}]}') {
    const prompts: string[] = [];
    const planner = new CuratedPlanner({ ...ENV, packageAt: () => packages() });
    const brain = new ClaudeBrain({
      askFn: async (p) => { prompts.push(p); return answer; },
      minIntervalMs: 0,
      planner,
    });
    return { brain, planner, prompts };
  }

  test("never asks while the curator flags nothing", async () => {
    const { brain, planner, prompts } = setup(() => pkg());
    for (let t = 1; t <= 50; t++) { brain.observe(snap(t * 1000)); await settle(); }
    assert.equal(prompts.length, 0);
    assert.equal(brain.getStats().deliberations, 0);
    assert.deepEqual(planner.status(), { quiet: 50, repeated: 0, planned: 0 });
  });

  test("asks once per flagged region, even as the span slides over it; again on a new region and after reset", async () => {
    let current = pkg({ flagged: true });
    const { brain, planner, prompts } = setup(() => current);
    brain.observe(snap(1000)); await settle();
    brain.observe(snap(2000)); await settle();
    // The live span moves one window on; the same finding is still in view.
    current = pkg({ flagged: true, span: { start: 110_000, end: 170_000 } });
    brain.observe(snap(3000)); await settle();
    assert.equal(prompts.length, 1, "the same region is not asked about twice");
    current = pkg({ flagged: true, at: 160_000, span: { start: 120_000, end: 180_000 } });
    brain.observe(snap(4000)); await settle();
    assert.equal(prompts.length, 2, "a new region is asked about");
    assert.match(prompts[1]!, /ts 120000 to 180000/);
    current = pkg({ flagged: true, at: 160_000, span: { start: 120_000, end: 180_000 }, burst: "fired" });
    brain.observe(snap(5000)); await settle();
    assert.equal(prompts.length, 3, "a burst in a new window is a new region");
    brain.reset();
    brain.observe(snap(6000)); await settle();
    assert.equal(prompts.length, 4);
    assert.deepEqual(planner.status(), { quiet: 0, repeated: 2, planned: 4 });
  });

  test("refuses assertive types, and the replay covers the curator's span whatever the model said", async () => {
    const answer = JSON.stringify({ decisions: [
      { type: "rerouteSchema", reason: "agent-C is bad", agentId: "agent-C" },
      { type: "replayRequest", reason: "split by agent", lens: { window_ms: 1000, group_by: ["agentId"] }, fromTs: 1, toTs: 2 },
      { type: "replayRequest", reason: "bad lens", lens: { window_ms: 0 } },
    ] });
    const { brain } = setup(() => pkg({ flagged: true }), answer);
    brain.observe(snap(1000)); await settle();
    const out = brain.decide();
    assert.deepEqual(out.map((d) => d.type), ["replayRequest"]);
    assert.deepEqual(out[0]!.qProposal!.params, { window_ms: 1000, group_by: ["agentId"], fromTs: 100_000, toTs: 160_000 });
    const stats = brain.getStats();
    assert.equal(stats.outOfChannel, 1);
    assert.equal(stats.rejectedProposals, 2, "one out of channel, one refused by the lens gate");
  });

  test("the C45 log replays the curated reading: same channel, same span", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-curated-"));
    try {
      const log = new BrainLog(join(dir, "brain.jsonl"));
      const answer = JSON.stringify({ decisions: [
        { type: "quarantine", reason: "flaky", agentId: "agent-D" },
        { type: "replayRequest", reason: "narrow", lens: { window_ms: 1000, agg_func: "median" } },
      ] });
      const planner = new CuratedPlanner({ ...ENV, packageAt: () => pkg({ flagged: true }) });
      const brain = new ClaudeBrain({
        askFn: async () => answer, minIntervalMs: 0, planner, lensGate: validateObserveParams,
        onDeliberation: (t) => void log.record(t),
      });
      brain.observe(snap(1000)); await settle();
      const { records } = log.load();
      assert.deepEqual(records[0]!.allowedTypes, [...CURATED_ALLOWED_TYPES]);
      assert.deepEqual(records[0]!.span, { fromTs: 100_000, toTs: 160_000 });
      assert.equal(records[0]!.outOfChannel, 1);

      const same = replayBrainLog(records);
      assert.deepEqual(same.replay, same.recorded);
      assert.equal(same.replay.outOfChannel, 1, "the quarantine stays out of channel on replay");
      const replayed = same.entries[0]!.decisions[0]!;
      assert.deepEqual(replayed.qProposal!.params, { window_ms: 1000, agg_func: "median", fromTs: 100_000, toTs: 160_000 });

      const noMedian = replayBrainLog(records, {
        lensGate: (l) => { validateObserveParams(l); if (l.agg_func === "median") throw new RangeError("no"); },
      });
      assert.equal(noMedian.replay.rejected, 2);
      assert.equal(noMedian.replay.byReversibility.reversible, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
