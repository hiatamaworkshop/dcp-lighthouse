import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AskFn } from "./ab-harness.js";
import {
  FIXED_POLICY, formatTable, identifies, judge, mockRegistry, replayGate, runC55, runSeed, type PolicyRow,
} from "./c55-harness.js";
import { PLANT_KINDS, type PlantTruth } from "./c55-plants.js";
import { constantAsk, promptReadingAsk } from "./c55-stubs.js";
import type { SnapshotPackage, SnapshotTile } from "./snapshot-curator.js";

const SEEDS = [1, 2, 3];

const truth: PlantTruth = { cell: { agentId: "agent-C", domain: "auth" }, fromMs: 20_000, toMs: 40_000 };
const tile = (over: Partial<SnapshotTile>, windowStart = 30_000): SnapshotTile => ({
  label: "t", shapeTag: "dip", regionStart: windowStart, regionEnd: windowStart + 10_000, description: "",
  windows: [{ windowStart, windowEnd: windowStart + 10_000, count: 100, mean: 0.5, sumSq: 50, valid: true }],
  group: "agent-C|auth", ...over,
});
const pkgOf = (...tiles: SnapshotTile[]) => ({ tiles }) as unknown as SnapshotPackage;
const both = { group_by: ["agentId", "domain"] };

describe("c55-harness: what counts as identified (ROADMAP C55)", () => {
  it("needs the planted cell's keys, its group, a non-baseline tile and an overlapping window", () => {
    assert.equal(identifies(pkgOf(tile({})), both, truth), true);
    assert.equal(identifies(pkgOf(tile({ group: "auth|agent-C" })), { group_by: ["domain", "agentId"] }, truth), true, "key order");
    assert.equal(identifies(pkgOf(tile({ group: undefined })), {}, truth), false, "a pooled tile");
    assert.equal(identifies(pkgOf(tile({ group: "agent-C" })), { group_by: ["agentId"] }, truth), false, "a coarser group");
    assert.equal(identifies(pkgOf(tile({ group: "agent-B|auth" })), both, truth), false, "another group");
    assert.equal(identifies(pkgOf(tile({ shapeTag: "baseline" })), both, truth), false, "the baseline tile");
    assert.equal(identifies(pkgOf(tile({}, 10_000)), both, truth), false, "a window ending where the span starts");
    assert.equal(identifies(pkgOf(tile({}, 40_000)), both, truth), false, "a window starting where the span ends");
    const finer: PlantTruth = { ...truth, cell: { domain: "auth" } };
    assert.equal(identifies(pkgOf(tile({})), both, finer), false, "a finer grouping than the planted cell");
  });

  it("judges a lens as the mock profile's replay path would", () => {
    const gate = replayGate(mockRegistry());
    gate({ window_ms: 10_000, align: "epoch", group_by: ["agentId"] });
    assert.throws(() => gate({ window_ms: 10_000 }), RangeError, "first_event: forecast#fine needs the epoch grid");
    assert.throws(() => gate({ align: "epoch", decay: "exp(tau=300s)" }), RangeError);
    assert.throws(() => gate({ align: "epoch", agg_func: "median" }), RangeError);
  });
});

describe("c55-harness: runs (ROADMAP C55)", () => {
  it("the constant policy's numbers are the fixed rule's", async () => {
    let firings = 0;
    let identified = 0;
    for (const kind of PLANT_KINDS) {
      for (const seed of SEEDS) {
        const run = await runSeed(seed, kind, { constant: constantAsk() });
        assert.deepEqual(run.policies.constant, run.policies[FIXED_POLICY], `${kind} seed ${seed}`);
        assert.equal(run.policies.constant.replays, run.firings, "one replay per firing");
        firings += run.firings;
        if (run.policies.constant.identified) identified++;
      }
    }
    assert.ok(firings > 0 && identified > 0, `nothing happened: ${firings} firings, ${identified} identified`);
  });

  it("the prompt-reading policy is called with the rendered prompt and nothing else", async () => {
    assert.equal(promptReadingAsk.length, 0, "the factory is given no stream, package or truth");
    const stub = promptReadingAsk();
    const calls: unknown[][] = [];
    const spy: AskFn = async (...args: unknown[]) => {
      calls.push(args);
      return stub(args[0] as string);
    };
    for (const kind of ["domain", "cell"] as const) await runSeed(1, kind, { reader: spy });
    assert.ok(calls.length > 0);
    for (const args of calls) {
      assert.equal(args.length, 1);
      assert.equal(typeof args[0], "string");
      assert.doesNotMatch(args[0] as string, /agent-[A-D]|auth|payment|plant|truth|tile/i);
    }
  });

  it("the prompt-reading policy takes its lens from the prompt's lines", async () => {
    const ask = promptReadingAsk();
    const lens = async (prompt: string) => (JSON.parse(await ask(prompt)) as { decisions: Array<{ type: string; lens: unknown }> }).decisions[0];
    const prompt = 'Current lens: {"window_ms":5000,"align":"epoch"} (effective window 5 s)\nKeys available to group_by: suite, host\n';
    assert.deepEqual((await lens(prompt)).lens, { window_ms: 5000, align: "epoch", group_by: ["suite", "host"] });
    assert.equal((await lens("nothing to read")).type, "noAction");
  });

  it("scores only the first replayRequest and counts the rest; refused lenses are counted, not run", async () => {
    const request = (lens: object) => ({ type: "replayRequest", reason: "r", lens });
    const two: AskFn = async () =>
      JSON.stringify({ decisions: [request({ align: "epoch", group_by: ["domain"] }), request({ align: "epoch" })] });
    const refused: AskFn = async () => JSON.stringify({ decisions: [request({ align: "epoch", decay: "exp(tau=300s)" })] });
    const run = await runSeed(1, "domain", { two, refused });
    assert.ok(run.firings > 0);
    assert.equal(run.policies.two.replays, run.firings);
    assert.equal(run.policies.two.discarded, run.firings);
    assert.equal(run.policies.two.gateRejected, 0, "the constraint probes are not counted");
    assert.equal(run.policies.two.identified, true, "grouped by domain names a domain plant");
    assert.equal(run.policies[FIXED_POLICY].identified, false, "agentId groups cannot name a domain");
    assert.deepEqual(
      [run.policies.refused.gateRejected, run.policies.refused.replays, run.policies.refused.identified],
      [run.firings, 0, false],
    );
    await assert.rejects(runSeed(1, "domain", { [FIXED_POLICY]: two }), RangeError);
  });

  it("a model call that throws fails the run instead of counting as silence", async () => {
    const down: AskFn = async () => {
      throw new Error("503 from the stub");
    };
    await assert.rejects(runSeed(1, "domain", { down }), /503 from the stub/);
  });

  it("puts every policy's numbers in one table", async () => {
    const report = await runC55({ constant: constantAsk() }, 1);
    assert.deepEqual(report.rows.map((r) => r.policy), [FIXED_POLICY, "constant"]);
    const table = formatTable(report);
    for (const head of ["① agent", "② domain", "③ burst", "④ agent×domain", "control false alarm", "gateRejected", "discarded"]) {
      assert.ok(table.includes(head), head);
    }
    assert.equal(table.split("\n").length, 4);
  });
});

describe("c55-harness: the judgment lines (ROADMAP C55)", () => {
  const row = (agent: number, domain: number, burst: number, cell: number, flagged: number, replays = 100): PolicyRow => ({
    policy: "p", identified: { agent, domain, burst, cell }, control: { replays, flagged }, gateRejected: 0, discarded: 0, failed: 0,
  });
  const fixed = row(40, 0, 25, 0, 10);

  it("passes exactly on the lines and fails one seed or one alarm past them", () => {
    // 50 seeds: +0.20 is 10 seeds, −0.05 is 2.5 seeds.
    assert.equal(judge(fixed, row(38, 10, 35, 10, 12), 50).pass, true);
    assert.equal(judge(fixed, row(37, 10, 35, 10, 12), 50).agent, false);
    assert.equal(judge(fixed, row(38, 9, 35, 10, 12), 50).domain, false);
    assert.equal(judge(fixed, row(38, 10, 34, 10, 12), 50).burst, false);
    assert.equal(judge(fixed, row(38, 10, 35, 9, 12), 50).cell, false);
    assert.equal(judge(fixed, row(38, 10, 35, 10, 13), 50).falseAlarm, false);
  });

  it("does not pass without a control replay to read a rate from", () => {
    const v = judge(fixed, row(50, 50, 50, 50, 0, 0), 50);
    assert.equal(v.falseAlarm, null);
    assert.equal(v.pass, false);
  });
});
