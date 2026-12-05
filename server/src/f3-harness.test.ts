import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { addScenarioResult, emptyScenarioResult, runScenarioCheck, scenarioVerdict, type ScenarioCheckResult } from "./f3-harness.js";
import { synthesizeStream } from "./real-data-harness.js";

const HOUR = 3_600_000;
const T0 = Date.UTC(2030, 0, 1);

// 30 hours of 60 s windows of ~300 events: 27 hours feed γ̂, L and the curator's history before one 3-hour slot.
const iid = synthesizeStream({ durationMs: 30 * HOUR, rate: 5, p: 0.5, seed: 11, startTs: T0 });
const slot = { obsFromTs: T0 + 27 * HOUR, obsToTs: T0 + 30 * HOUR };

describe("F3's harness (ROADMAP C47)", () => {
  it("on a steady stream the level is far below the interval: no announcement, so none is false", () => {
    const r = runScenarioCheck(iid, { ...slot, curator: false });
    assert.ok(r.origins > 150, `${r.origins}`);
    assert.equal(r.announced, 0);
    assert.equal(r.falseAnnounced, 0);
    assert.equal(r.plants.slots, 1);
    assert.equal(r.plants.evaluated.length, 1);
  });

  it("a planted ramp is announced late on an iid stream, and the curator's dip comes first", () => {
    // Kriging on uncorrelated windows is the mean of the last 60: it does not extrapolate the ramp,
    // so the pessimistic end reaches L only once enough planted windows weigh in.
    const r = runScenarioCheck(iid, slot);
    const [p] = r.plants.evaluated;
    assert.ok(p.f3First !== undefined && p.f3First > 15, `f3 ${p.f3First}`);
    assert.ok(p.curatorFirst !== undefined && p.curatorFirst < p.f3First, `curator ${p.curatorFirst} vs f3 ${p.f3First}`);
  });

  it("an announcement the unplanted copy also makes is not credited to the plant", () => {
    // delta 0: L is the median itself, so the pessimistic end lies below it at every origin.
    const r = runScenarioCheck(iid, { ...slot, delta: 0, curator: false });
    assert.equal(r.announced, r.origins);
    assert.equal(r.plants.evaluated[0].f3First, undefined);
  });

  it("a collection gap blinds the origins and the plant it touches; a rate under the ramp's depth is not planted", () => {
    const gapped = { ...iid, gaps: [{ fromTs: T0 + 27 * HOUR + 30 * 60_000, toTs: T0 + 27 * HOUR + 31 * 60_000 }] };
    const r = runScenarioCheck(gapped, { ...slot, curator: false, plants: false });
    assert.ok(r.blind >= 60, `${r.blind}`);
    const low = synthesizeStream({ durationMs: 30 * HOUR, rate: 5, p: 0.1, seed: 12, startTs: T0 });
    const l = runScenarioCheck(low, { ...slot, curator: false });
    assert.equal(l.plants.lowRate, 1);
    assert.equal(l.plants.evaluated.length, 0);
  });

  it("the verdict reads K1–K3 off pooled results", () => {
    const a: ScenarioCheckResult = emptyScenarioResult();
    const b: ScenarioCheckResult = {
      ...emptyScenarioResult(), origins: 100, falseAnnounced: 5, announced: 9,
      plants: {
        slots: 5, lowRate: 0, blind: 0,
        evaluated: [
          { start: 0, f3First: 3, curatorFirst: 6 },
          { start: 1, f3First: 10, curatorFirst: 9 },
          { start: 2, f3First: 20, curatorFirst: 24 },
          { start: 3, f3First: 31 },
          { start: 4, curatorFirst: 2 },
        ],
      },
    };
    addScenarioResult(a, b);
    const v = scenarioVerdict(a);
    assert.deepEqual(v.k1, { caught: 3, of: 5, rate: 0.6, holds: false });
    assert.deepEqual(v.k2, { both: 3, medianLead: 3, f3Earlier: 2, holds: true });
    assert.deepEqual(v.k3, { falseAnnounced: 5, of: 100, rate: 0.05, holds: true });
  });
});
