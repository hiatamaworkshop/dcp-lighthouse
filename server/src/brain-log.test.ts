/**
 * Decision reversibility and the brain log (ROADMAP C45).
 *
 * Every ClaudeBrain here runs on a stub askFn: no network call, no bill.
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DECISION_REVERSIBILITY, reversibilityOf } from "./brain-adapter.js";
import type { BrainAdapter, BrainDecision, BrainDecisionType } from "./brain-adapter.js";
import { BrainLog, parseBrainLogPath, replayBrainLog } from "./brain-log.js";
import type { BrainLogRecord } from "./brain-log.js";
import { ClaudeBrain } from "./claude-brain.js";
import type { DeliberationTrace } from "./claude-brain.js";
import { validateObserveParams } from "./lens.js";
import type { QObserveParams } from "./q-registry.js";
import { ShadowBrain } from "./shadow-brain.js";
import type { STSnapshot } from "./testor-adapter.js";

function snap(ts: number): STSnapshot {
  return {
    ts,
    agents: [{ agentId: "agent-C", passRate: 0.7, flakyRate: 0.01, eventCount: 20 }],
    domains: [{ domain: "auth", coveredBits: 24, requiredBits: 32, gap: 8 }],
    touchedBitsThisTick: [],
  };
}

const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

function tmpLog(): { dir: string; path: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "lh-brain-log-"));
  return { dir, path: join(dir, "sub", "brain.jsonl"), done: () => rmSync(dir, { recursive: true, force: true }) };
}

/** An answer with one reroute, one replay whose lens uses median, one replay with a plain lens. */
const MIXED = JSON.stringify({
  decisions: [
    { type: "rerouteSchema", reason: "agent-C at 0.70", agentId: "agent-C" },
    { type: "replayRequest", reason: "median", lens: { window_ms: 1000, agg_func: "median" } },
    { type: "replayRequest", reason: "narrow", lens: { window_ms: 1000, group_by: ["agentId"] } },
  ],
});

const refuseMedian = (lens: QObserveParams): void => {
  validateObserveParams(lens);
  if (lens.agg_func === "median") throw new RangeError("median refused");
};

describe("decision reversibility (C45)", () => {
  test("is declared for every decision type, once", () => {
    const types: BrainDecisionType[] = ["rerouteSchema", "schemaUpdate", "replayRequest", "quarantine", "noAction"];
    assert.deepEqual(Object.keys(DECISION_REVERSIBILITY).sort(), [...types].sort());
    assert.equal(reversibilityOf("replayRequest"), "reversible");
    for (const t of ["rerouteSchema", "quarantine", "schemaUpdate"] as const) assert.equal(reversibilityOf(t), "assertive");
    assert.equal(reversibilityOf({ type: "noAction", reason: "quiet" }), "noop");
  });

  test("ShadowBrain tallies both sides by reversibility", () => {
    const fixed = (ds: BrainDecision[]): BrainAdapter => ({ observe() {}, decide: () => ds, describe: () => "fixed" });
    const sb = new ShadowBrain(
      fixed([{ type: "rerouteSchema", reason: "r", meta: { agentId: "agent-C" } }]),
      fixed([
        { type: "replayRequest", reason: "a" },
        { type: "replayRequest", reason: "b" },
        { type: "quarantine", reason: "q", meta: { agentId: "agent-D" } },
      ]),
    );
    sb.observe(snap(1000));
    sb.decide();
    assert.deepEqual(sb.getSummary().byReversibility, {
      primary: { reversible: 0, assertive: 1, noop: 0 },
      shadow: { reversible: 2, assertive: 1, noop: 0 },
    });
    sb.reset();
    assert.deepEqual(sb.getSummary().byReversibility.shadow, { reversible: 0, assertive: 0, noop: 0 });
  });
});

describe("parseBrainLogPath", () => {
  test("unset or empty is no log, in any mode", () => {
    assert.equal(parseBrainLogPath(undefined, "rule", "prow"), undefined);
    assert.equal(parseBrainLogPath("  ", "rule", "mock"), undefined);
  });
  test("is accepted only with BRAIN_MODE=claude on the mock source", () => {
    assert.equal(parseBrainLogPath(" data/brain.jsonl ", "claude", "mock"), "data/brain.jsonl");
    assert.throws(() => parseBrainLogPath("x.jsonl", "rule", "mock"), /BRAIN_MODE=claude/);
    assert.throws(() => parseBrainLogPath("x.jsonl", "claude", "ingest"), /LIGHTHOUSE_SOURCE=mock/);
  });
});

describe("ClaudeBrain → BrainLog", () => {
  test("every deliberation, answered or failed, lands on disk with its prompt and raw answer", async () => {
    const t = tmpLog();
    try {
      const log = new BrainLog(t.path, { clockFn: () => 42 });
      const answers: Array<() => Promise<string>> = [
        async () => MIXED,
        async () => { throw new Error("overloaded"); },
      ];
      const brain = new ClaudeBrain({
        askFn: () => answers.shift()!(),
        minIntervalMs: 0,
        lensGate: refuseMedian,
        onDeliberation: (tr) => void log.record(tr),
      });
      const meta = { stopReason: "end_turn", inputTokens: 10, outputTokens: 5 };
      brain.observe(snap(1000));
      brain.noteAnswerMeta(meta as never);
      await settle();
      brain.observe(snap(2000));
      await settle();

      const { records, droppedTailBytes } = log.load();
      assert.equal(droppedTailBytes, 0);
      assert.equal(records.length, 2);
      const [ok, failed] = records as [BrainLogRecord, BrainLogRecord];
      assert.equal(ok.version, 1);
      assert.equal(ok.recordedAt, 42);
      assert.equal(ok.snapshotTs, 1000);
      assert.match(ok.prompt, /OBSERVATION/);
      assert.equal(ok.rawAnswer, MIXED);
      assert.equal(ok.rejected, 1, "the median lens was refused at the time");
      assert.deepEqual(ok.decisions.map((d) => d.type), ["rerouteSchema", "replayRequest"]);
      assert.equal(ok.discarded, false);
      assert.equal(failed.error, "overloaded");
      assert.equal(failed.rawAnswer, "");
      assert.deepEqual(log.status(), { path: t.path, written: 2, writeFailures: 0 });
    } finally {
      t.done();
    }
  });

  test("an answer a reset() superseded is still written, marked discarded", async () => {
    const t = tmpLog();
    try {
      const log = new BrainLog(t.path);
      let resolveAsk!: (s: string) => void;
      const brain = new ClaudeBrain({
        askFn: () => new Promise<string>((r) => { resolveAsk = r; }),
        minIntervalMs: 0,
        onDeliberation: (tr) => void log.record(tr),
      });
      brain.observe(snap(1000));
      brain.reset();
      resolveAsk(MIXED);
      await settle();
      assert.deepEqual(brain.decide(), [], "the discarded answer does not reach the action channel");
      const [r] = log.load().records;
      assert.equal(r?.discarded, true);
      assert.equal(r?.rawAnswer, MIXED);
    } finally {
      t.done();
    }
  });

  test("a failed write is counted and reported, and the Brain goes on deciding", async () => {
    const t = tmpLog();
    try {
      // A directory where the file should be: every open() fails.
      const errors: string[] = [];
      const log = new BrainLog(t.dir, { onError: (e) => errors.push(e.message) });
      const brain = new ClaudeBrain({
        askFn: async () => MIXED,
        minIntervalMs: 0,
        onDeliberation: (tr) => void log.record(tr),
      });
      brain.observe(snap(1000));
      await settle();
      assert.equal(brain.decide().length, 3, "the decisions still arrive");
      assert.equal(log.status().writeFailures, 1);
      assert.equal(errors.length, 1);
    } finally {
      t.done();
    }
  });

  test("a throwing onDeliberation goes to onError, not into the deliberation", async () => {
    const errors: string[] = [];
    const brain = new ClaudeBrain({
      askFn: async () => MIXED,
      minIntervalMs: 0,
      onError: (e) => errors.push(e.message),
      onDeliberation: () => { throw new Error("disk gone"); },
    });
    brain.observe(snap(1000));
    await settle();
    assert.deepEqual(errors, ["disk gone"]);
    assert.equal(brain.getStats().failures, 0, "a record failure is not a deliberation failure");
    assert.equal(brain.decide().length, 3);
  });
});

describe("BrainLog.load", () => {
  const trace: DeliberationTrace = {
    snapshotTs: 1, latencyMs: 2, replayScope: "observe:test_result:v1#fine", prompt: "p",
    rawAnswer: "{}", decisions: [], rejected: 0, unparseable: true, discarded: false,
  };

  test("a missing file is an empty log", () => {
    const t = tmpLog();
    try {
      assert.deepEqual(new BrainLog(t.path).load(), { records: [], droppedTailBytes: 0 });
    } finally {
      t.done();
    }
  });

  test("cuts an unterminated last line off the file and reports its size", () => {
    const t = tmpLog();
    try {
      const log = new BrainLog(t.path);
      log.append(trace);
      appendFileSync(t.path, '{"version":1,"recor');
      const loaded = log.load();
      assert.equal(loaded.records.length, 1);
      assert.equal(loaded.droppedTailBytes, 19);
      assert.ok(readFileSync(t.path, "utf-8").endsWith("\n"), "the next append starts on a clean line");
      log.append(trace);
      assert.equal(log.load().records.length, 2);
    } finally {
      t.done();
    }
  });

  test("refuses a damaged line in the middle rather than skipping it", () => {
    const t = tmpLog();
    try {
      const log = new BrainLog(t.path);
      log.append(trace);
      appendFileSync(t.path, "not json\n");
      log.append(trace);
      assert.throws(() => log.load(), /:2: unreadable line/);
      writeFileSync(t.path, JSON.stringify({ version: 1, recordedAt: 1 }) + "\n");
      assert.throws(() => log.load(), /:1: not a brain log record/);
    } finally {
      t.done();
    }
  });
});

describe("replayBrainLog", () => {
  test("re-reads recorded answers under another lens gate with no API call", async () => {
    const t = tmpLog();
    try {
      const log = new BrainLog(t.path);
      let calls = 0;
      const brain = new ClaudeBrain({
        askFn: async () => { calls++; return MIXED; },
        minIntervalMs: 0,
        lensGate: validateObserveParams, // median is a legal declaration: accepted at the time
        onDeliberation: (tr) => void log.record(tr),
      });
      brain.observe(snap(1000));
      await settle();
      assert.equal(calls, 1);

      const { records } = log.load();
      const same = replayBrainLog(records);
      assert.deepEqual(same.replay, same.recorded, "the same gate reproduces the record");
      assert.deepEqual(same.recorded.byReversibility, { reversible: 2, assertive: 1, noop: 0 });

      const stricter = replayBrainLog(records, { lensGate: refuseMedian });
      assert.equal(calls, 1, "replay made no call");
      assert.equal(stricter.replayed, 1);
      assert.equal(stricter.recorded.rejected, 0);
      assert.equal(stricter.replay.rejected, 1);
      assert.deepEqual(stricter.replay.byReversibility, { reversible: 1, assertive: 1, noop: 0 });
      assert.deepEqual(stricter.replay.byType, { rerouteSchema: 1, replayRequest: 1 });
      assert.equal(stricter.entries[0]?.rejectedDelta, 1);

      const rescoped = replayBrainLog(records, { replayScope: "observe:test_result:v1#other" });
      const replay = rescoped.entries[0]!.decisions.find((d) => d.type === "replayRequest");
      assert.equal(replay?.qProposal?.scope, "observe:test_result:v1#other");
    } finally {
      t.done();
    }
  });

  test("skips failed calls, and discarded answers unless asked", () => {
    const base = {
      version: 1 as const, recordedAt: 0, snapshotTs: 0, latencyMs: 0, replayScope: "s", prompt: "p",
      decisions: [], rejected: 0, unparseable: false,
    };
    const records: BrainLogRecord[] = [
      { ...base, rawAnswer: "", error: "boom", discarded: false },
      { ...base, rawAnswer: '{"decisions":[{"type":"noAction","reason":"quiet"}]}', discarded: true },
    ];
    const r = replayBrainLog(records);
    assert.equal(r.replayed, 0);
    assert.equal(r.skippedErrors, 1);
    assert.equal(r.skippedDiscarded, 1);
    const withDiscarded = replayBrainLog(records, { includeDiscarded: true });
    assert.equal(withDiscarded.replayed, 1);
    assert.deepEqual(withDiscarded.replay.byReversibility, { reversible: 0, assertive: 0, noop: 1 });
  });
});
