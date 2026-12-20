import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mulberry32 } from "./calibration.js";
import { MockStreamGenerator, type TestEvent } from "./mock-stream-generator.js";
import { C55_T0, EVENTS_PER_SECOND, PLANT_KINDS, PLANT_SHAPES, WARMUP_MS, inCell, plantedStream } from "./c55-plants.js";
import { MOCK_PROFILE } from "./stream-profile.js";

/** The generator on its own, as plantedStream drives it. */
function bare(seed: number, endMs: number): TestEvent[] {
  let now = C55_T0;
  const events: TestEvent[] = [];
  const g = new MockStreamGenerator({ rng: mulberry32(seed), clockFn: () => now });
  g.onEvent((e) => events.push(e));
  for (now = C55_T0; now < endMs; now += 1000 / EVENTS_PER_SECOND) g.singleTick();
  return events;
}

describe("c55-plants (ROADMAP C55)", () => {
  it("the same seed and kind give the same events and truth; another seed does not", () => {
    for (const kind of PLANT_KINDS) {
      assert.deepEqual(plantedStream(7, kind), plantedStream(7, kind), kind);
    }
    assert.notDeepEqual(plantedStream(7, "agent").events.slice(0, 100), plantedStream(8, "agent").events.slice(0, 100));
    assert.throws(() => plantedStream(0, "agent"), RangeError);
  });

  it("the stream does not repeat itself, so seeds are separate samples", () => {
    const sig = plantedStream(1, "control").events.map((e) => `${e.agentId}:${e.result}:${e.areas.join(",")}`).join("|");
    for (const other of [1, 2, 3]) {
      const probe = plantedStream(other, "control").events.slice(-20).map((e) => `${e.agentId}:${e.result}:${e.areas.join(",")}`).join("|");
      assert.equal(sig.indexOf(probe), other === 1 ? sig.length - probe.length : -1, `seed ${other}`);
    }
  });

  it("the control is the generator's own stream", () => {
    const control = plantedStream(3, "control");
    assert.equal(control.truth, undefined);
    assert.deepEqual(control.events, bare(3, control.endMs));
  });

  it("a plant only turns passes into failures, inside its cell and span, and leaves the rest of the stream alone", () => {
    for (const kind of PLANT_KINDS) {
      if (kind === "control") continue;
      const shape = PLANT_SHAPES[kind];
      const planted = plantedStream(5, kind);
      const truth = planted.truth!;
      const base = bare(5, planted.endMs);
      assert.equal(planted.events.length, base.length, kind);
      assert.deepEqual(truth.cell, shape.cell);
      assert.equal(truth.toMs - truth.fromMs, shape.durationMs);
      assert.ok(truth.fromMs >= C55_T0 + WARMUP_MS && truth.fromMs < C55_T0 + WARMUP_MS + 10_000, `${kind} onset`);

      let changed = 0;
      let passesInCell = 0;
      for (let i = 0; i < base.length; i++) {
        const [a, b] = [base[i], planted.events[i]];
        const inside = inCell(a, truth);
        if (inside && a.result === "pass") passesInCell++;
        if (a.result === b.result) {
          assert.deepEqual(b, a);
          continue;
        }
        changed++;
        assert.ok(inside, `${kind}: changed outside the cell`);
        assert.deepEqual(b, { ...a, result: "fail" });
        assert.equal(a.result, "pass");
      }
      assert.ok(changed > 0, `${kind} planted nothing`);
      const spread = 4 * Math.sqrt((shape.flip * (1 - shape.flip)) / passesInCell); // 4σ of the binomial draw
      assert.ok(Math.abs(changed / passesInCell - shape.flip) <= spread, `${kind}: ${changed}/${passesInCell} against ${shape.flip}`);
    }
  });

  it("the burst is shorter than the coarse window, and the other plants are not", () => {
    const coarse = MOCK_PROFILE.coarse.window_ms!;
    assert.ok(PLANT_SHAPES.burst.durationMs < coarse);
    for (const kind of ["agent", "domain", "cell"] as const) assert.ok(PLANT_SHAPES[kind].durationMs >= coarse, kind);
  });
});
