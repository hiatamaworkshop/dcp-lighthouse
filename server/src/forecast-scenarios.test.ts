import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { F3_RAMP, announceBelow, rampShift, scenariosOf, targetLevel, type ScenarioRow } from "./forecast-scenarios.js";
import type { ForecastRow } from "./forecast.js";
import type { WindowStat } from "./lens.js";

const row = (horizon: number, mean: number, lo: number, hi: number): ForecastRow => ({
  virtual: true, method: "kriging", origin: 600, targetStart: 600 + (horizon - 1) * 60, targetEnd: 600 + horizon * 60, horizon,
  mean, latentVar: 0, eventVar: 0, typicalCount: 100, interval: { level: 0.95, lo, hi },
  basis: { windows: 10, historyWindows: 10, variogram: { family: "power", nugget: 0, scale: 0, shape: 1 } },
});

const win = (i: number, mean: number, count = 100): WindowStat => ({
  windowStart: i * 60, windowEnd: (i + 1) * 60, count, mean, sumSq: mean * count, valid: true,
});

describe("F3 scenarios (ROADMAP C47)", () => {
  it("reads optimistic / base / pessimistic off the row's interval and mean, virtual on its own axis", () => {
    const s = scenariosOf(row(5, 0.5, 0.42, 0.58));
    assert.deepEqual(s, {
      virtual: true, origin: 600, targetStart: 840, targetEnd: 900, horizon: 5, level: 0.95, optimistic: 0.58, base: 0.5, pessimistic: 0.42,
    });
  });

  it("the target level is the median of the scorable window means minus delta, and blind on too few windows", () => {
    const ws = Array.from({ length: 31 }, (_, i) => win(i, i / 100));
    assert.ok(Math.abs(targetLevel(ws, 0.1)! - (0.15 - 0.1)) < 1e-12);
    const even = Array.from({ length: 30 }, (_, i) => win(i, i / 100));
    assert.ok(Math.abs(targetLevel(even, 0)! - 0.145) < 1e-12, "an even count averages the middle two");
    assert.equal(targetLevel(ws.slice(0, 29), 0.1), undefined);
    const thin = [...ws.slice(0, 29), win(40, 0.9, 1), win(41, 0.9, 1)];
    assert.equal(targetLevel(thin, 0.1), undefined, "unscorable windows do not count toward the level");
  });

  it("announces when any horizon's pessimistic end lies below the level, naming those horizons", () => {
    const rows: ScenarioRow[] = [row(15, 0.5, 0.38, 0.62), row(1, 0.5, 0.45, 0.55), row(5, 0.5, 0.39, 0.61)].map(scenariosOf);
    assert.deepEqual(announceBelow(rows, 0.4), { virtual: true, origin: 600, level: 0.4, horizons: [5, 15] });
    assert.equal(announceBelow(rows, 0.38), undefined, "a pessimistic end AT the level is not below it");
  });

  it("the ramp falls to its depth over rampWindows, holds, then returns", () => {
    assert.equal(rampShift(-1), 0);
    assert.ok(Math.abs(rampShift(0) + 0.01) < 1e-12);
    assert.ok(Math.abs(rampShift(14) + 0.15) < 1e-12);
    assert.equal(rampShift(15), -F3_RAMP.depth);
    assert.equal(rampShift(29), -F3_RAMP.depth);
    assert.equal(rampShift(30), 0);
  });
});
