/**
 * $Q registry tests. Mirrors the dcp-core convention: node:test, no extra deps,
 * run via `tsc && node --test dist/*.test.js`.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  QRegistry,
  parseScope,
  formatScope,
  type QObserveParams,
} from "./q-registry.js";

describe("parseScope", () => {
  it("splits layer off the first colon, keeping colons in the schema-id target", () => {
    const s = parseScope("observe:test_result:v1");
    assert.equal(s.layer, "observe");
    assert.equal(s.target, "test_result:v1");
    assert.equal(s.view, undefined);
  });

  it("extracts a #view suffix", () => {
    const s = parseScope("observe:test_result:v1#agents");
    assert.equal(s.layer, "observe");
    assert.equal(s.target, "test_result:v1");
    assert.equal(s.view, "agents");
  });

  it("round-trips through formatScope", () => {
    for (const raw of ["pipeline:*", "observe:player_move:v1", "observe:a:b#fine", "schema:test_result:v1"]) {
      assert.equal(formatScope(parseScope(raw)), raw);
    }
  });

  it("rejects malformed scopes", () => {
    assert.throws(() => parseScope("noColon"), /missing layer/);
    assert.throws(() => parseScope("bogus:x"), /invalid \$Q layer/);
    assert.throws(() => parseScope("observe:"), /empty target/);
    assert.throws(() => parseScope("observe:#view"), /empty target/);
  });
});

describe("QRegistry.getObserve — most-specific-first resolution", () => {
  const make = () => {
    const q = new QRegistry();
    q.set("observe:*", { window_ms: 60000 });
    q.set("observe:player_move:v1", { window_ms: 1000, group_by: ["sourceId"] });
    q.set("observe:player_move:v1#fine", { window_ms: 250 });
    return q;
  };

  it("prefers schema#view over schema over *", () => {
    const q = make();
    assert.equal(q.getObserve("player_move:v1", "fine")?.window_ms, 250);
  });

  it("falls back to schema when no view is given", () => {
    const q = make();
    const v = q.getObserve("player_move:v1") as QObserveParams;
    assert.equal(v.window_ms, 1000);
    assert.deepEqual(v.group_by, ["sourceId"]);
  });

  it("falls back to schema when the view does not exist", () => {
    const q = make();
    assert.equal(q.getObserve("player_move:v1", "nope")?.window_ms, 1000);
  });

  it("falls back to observe:* for an unknown schema", () => {
    const q = make();
    assert.equal(q.getObserve("combat:v1")?.window_ms, 60000);
  });

  it("returns undefined when nothing matches", () => {
    const q = new QRegistry();
    assert.equal(q.getObserve("anything:v1"), undefined);
  });
});

describe("QRegistry — pipeline and schema layers", () => {
  it("reads pipeline params (defaulting target to *)", () => {
    const q = new QRegistry();
    q.set("pipeline:*", { retention_window_ms: 3_600_000 });
    assert.equal(q.getPipeline()?.retention_window_ms, 3_600_000);
  });

  it("reads schema params with a * fallback", () => {
    const q = new QRegistry();
    q.set("schema:*", { pass_rate_floor: 0.8 });
    q.set("schema:test_result:v1", { pass_rate_floor: 0.95 });
    assert.equal(q.getSchema("test_result:v1")?.pass_rate_floor, 0.95);
    assert.equal(q.getSchema("other:v1")?.pass_rate_floor, 0.8);
  });
});

describe("QRegistry — swap history", () => {
  it("records every set in order, including replacements", () => {
    const q = new QRegistry();
    q.set("observe:*", { window_ms: 60000 });
    q.set("observe:*", { window_ms: 5000 });
    const rows = q.rows();
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], ["$Q", "observe:*", { window_ms: 60000 }]);
    assert.deepEqual(rows[1], ["$Q", "observe:*", { window_ms: 5000 }]);
    // latest write wins for reads
    assert.equal(q.getObserve("x:v1")?.window_ms, 5000);
  });

  it("returns a copy — mutating the result does not affect the registry", () => {
    const q = new QRegistry();
    q.set("observe:*", { window_ms: 1000 });
    q.rows().push(["$Q", "observe:hacked", {}]);
    assert.equal(q.rows().length, 1);
  });

  it("accepts a pre-parsed QScope as well as a string", () => {
    const q = new QRegistry();
    q.set({ layer: "observe", target: "test_result:v1", view: "fine" }, { window_ms: 100 });
    assert.equal(q.getObserve("test_result:v1", "fine")?.window_ms, 100);
  });
});

describe("QRegistry.set — observe-layer validation (write-time rejection)", () => {
  /**
   * Every lens the rulebook must refuse. Reused below to pin that the registry
   * and applyLens refuse exactly the same set — see the drift test.
   */
  const INVALID: Array<[string, QObserveParams]> = [
    ["zero window", { window_ms: 0 }],
    ["negative window", { window_ms: -1 }],
    ["NaN window", { window_ms: NaN }],
    ["infinite window", { window_ms: Infinity }],
    ["NaN origin", { origin: NaN }],
    ["unknown align", { align: "middle" as never }],
    ["zero downsample", { downsample_factor: 0 }],
    ["fractional downsample", { downsample_factor: 1.5 }],
    ["group_by not an array", { group_by: "agentId" as never }],
    ["group_by of non-strings", { group_by: [1 as never] }],
    ["unknown decay anchor", { decay_anchor: "yesterday" as never }],
    ["malformed decay", { decay: "nonsense" }],
    ["unitless decay duration", { decay: "step(cutoff=300)" }],
    // Every event but the anchor's would weigh exp(-∞) = 0, so the segment
    // would report the mean of one event — or, once that underflows a window
    // away, nothing at all.
    ["zero time constant", { decay: "exp(tau=0s)" }],
  ];

  for (const [name, params] of INVALID) {
    it(`rejects ${name}`, () => {
      const r = new QRegistry();
      assert.throws(() => r.set("observe:test_result:v1", params));
    });
  }

  it("leaves no trace of a rejected write — no store entry, no history, no listener call", () => {
    // A swap history listing rows the registry refused would misdescribe what
    // the observation layer was actually configured with.
    const r = new QRegistry();
    r.set("observe:test_result:v1", { window_ms: 1000 });
    let notifications = 0;
    r.onChange(() => notifications++);

    assert.throws(() => r.set("observe:test_result:v1", { decay: "exp(tau=nope)" }));

    assert.deepEqual(r.getObserve("test_result:v1"), { window_ms: 1000 }, "prior value must survive");
    assert.equal(r.rows().length, 1, "rejected write must not appear in swap history");
    assert.equal(notifications, 0, "rejected write must not notify listeners");
  });

  it("still accepts every valid lens shape", () => {
    const r = new QRegistry();
    const valid: QObserveParams[] = [
      {},
      { window_ms: 1000 },
      { window_ms: 1000, align: "epoch", origin: 250 },
      { window_ms: 1000, downsample_factor: 3 },
      { window_ms: 1000, group_by: ["agentId", "domain"] },
      { window_ms: 1000, decay: "step(cutoff=now-60s)", decay_anchor: "now" },
      // MODEL.md §183's own example row. It used to be rejected here, which
      // meant a $Q row copied straight out of the design doc was unusable.
      { window_ms: 1000, decay: "exp(τ=300s)" },
    ];
    for (const v of valid) r.set("observe:test_result:v1", v);
    assert.equal(r.rows().length, valid.length);
  });

  it("tolerates the extra fields RuleBrain writes alongside the lens", () => {
    // index.ts stores fromTs/toTs in the same row as the lens; applyLens
    // ignores unknown fields, so rejecting them here would break a shipped flow.
    const r = new QRegistry();
    r.set("observe:test_result:v1#fine", {
      window_ms: 1000,
      group_by: ["agentId"],
      fromTs: 1_000,
      toTs: 2_000,
    } as QObserveParams);
    assert.equal(r.rows().length, 1);
  });

  it("does not apply lens rules to the other layers", () => {
    // pipeline/schema rows have their own shapes; window_ms means nothing there.
    const r = new QRegistry();
    r.set("pipeline:*", { retention_window_ms: 120_000 });
    r.set("schema:test_result:v1", { baseline_delta: 0.1 });
    assert.equal(r.rows().length, 2);
  });
});

describe("QRegistry / applyLens — one rulebook, no drift", () => {
  it("the registry rejects exactly what applyLens rejects", async () => {
    // The property that makes write-time validation sound: if the registry
    // accepted a lens applyLens later refused, the crash path would be open
    // again; if it refused one applyLens accepts, a usable lens would be
    // unwritable. Two hand-maintained rule lists is how that gap appears, so
    // pin the equivalence rather than the lists.
    const { applyLens } = await import("./lens.js");
    const events = [{ ts: 0, value: 1 }, { ts: 5, value: 3 }];

    const candidates: QObserveParams[] = [
      {},
      { window_ms: 1000 },
      { window_ms: 0 },
      { window_ms: -1 },
      { window_ms: NaN },
      { window_ms: Infinity },
      { origin: NaN },
      { align: "middle" as never },
      { downsample_factor: 0 },
      { downsample_factor: 1.5 },
      { downsample_factor: 2 },
      { group_by: "agentId" as never },
      { group_by: ["agentId"] },
      { decay_anchor: "yesterday" as never },
      { decay: "nonsense" },
      { decay: "step(cutoff=300)" },
      { decay: "step(cutoff=now-60s)" },
      { decay: "exp(τ=300s)" },
    ];

    for (const lens of candidates) {
      const label = JSON.stringify(lens);
      const registryRejected = (() => {
        try { new QRegistry().set("observe:t:v1", lens); return false; } catch { return true; }
      })();
      const applyRejected = (() => {
        try { applyLens(events, lens); return false; } catch { return true; }
      })();
      assert.equal(
        registryRejected,
        applyRejected,
        `disagreement on ${label}: registry rejected=${registryRejected}, applyLens rejected=${applyRejected}`,
      );
    }
  });
});

describe("QRegistry — compare layer (2026-10-14 (8))", () => {
  it("parses compare scopes and resolves them most-specific first", () => {
    assert.deepEqual(parseScope("compare:test_result:v1#coarse"), { layer: "compare", target: "test_result:v1", view: "coarse" });
    const reg = new QRegistry();
    reg.set("compare:*", { null_model: "overdispersed" });
    assert.deepEqual(reg.getCompare("test_result:v1", "coarse"), { null_model: "overdispersed" });
    reg.set("compare:test_result:v1", { reference_windows: 5 });
    assert.deepEqual(reg.getCompare("test_result:v1", "coarse"), { reference_windows: 5 });
    reg.set("compare:test_result:v1#coarse", { reference: "preceding" });
    assert.deepEqual(reg.getCompare("test_result:v1", "coarse"), { reference: "preceding" });
    assert.deepEqual(reg.getCompare("test_result:v1", "fine"), { reference_windows: 5 });
  });

  it("refuses rows the rulebook does not know, leaving no trace", () => {
    const reg = new QRegistry();
    const bad: unknown[] = [
      { reference: "same_time_yesterday" },
      { reference_windows: 0 },
      { reference_windows: 2.5 },
      { null_model: "variogramm" },
      { history_ms: 3_600_000 }, // read only by the variogram null
      { null_model: "overdispersed", history_ms: 3_600_000 },
      { null_model: "variogram", history_ms: 0 },
      { history_clean: "median" }, // cleans the history, so it needs one
      { null_model: "variogram", history_ms: 3_600_000, history_clean: "mean" },
    ];
    for (const p of bad) assert.throws(() => reg.set("compare:t:v1", p as never), RangeError, JSON.stringify(p));
    assert.deepEqual(reg.rows(), []);
    reg.set("compare:t:v1", { null_model: "variogram", history_ms: 86_400_000, reference_windows: 3 });
    assert.equal(reg.rows().length, 1);
    reg.set("compare:t:v2", { null_model: "variogram", history_ms: 3_600_000, history_clean: "median" });
    assert.equal(reg.getCompare("t:v2")?.history_clean, "median");
  });

  it("runs write gates before the store, and only on their own layer", () => {
    const reg = new QRegistry();
    const remove = reg.addWriteGate("compare", (p) => {
      if ((p as { null_model?: string }).null_model === "variogram") throw new RangeError("no history here");
    });
    assert.throws(() => reg.set("compare:t:v1", { null_model: "variogram" }), /no history here/);
    assert.equal(reg.getCompare("t:v1"), undefined);
    assert.deepEqual(reg.rows(), []);
    reg.set("observe:t:v1", { window_ms: 1_000 }); // other layers are not gated
    remove();
    reg.set("compare:t:v1", { null_model: "variogram" });
    assert.deepEqual(reg.getCompare("t:v1"), { null_model: "variogram" });
  });
});

describe("QRegistry — forecast layer (2026-10-22 (8))", () => {
  const ok = { recent_windows: 30, horizons: [1, 6, 30], history_ms: 3_600_000 };
  it("parses forecast scopes and resolves them most-specific first", () => {
    assert.deepEqual(parseScope("forecast:test_result:v1#coarse"), { layer: "forecast", target: "test_result:v1", view: "coarse" });
    const reg = new QRegistry();
    reg.set("forecast:test_result:v1", ok);
    assert.deepEqual(reg.getForecast("test_result:v1", "fine"), ok);
    reg.set("forecast:test_result:v1#fine", { ...ok, recent_windows: 10 });
    assert.equal(reg.getForecast("test_result:v1", "fine")?.recent_windows, 10);
    assert.equal(reg.getForecast("other:v1"), undefined);
  });

  it("refuses rows the rulebook does not know, leaving no trace", () => {
    const reg = new QRegistry();
    const bad: unknown[] = [
      { ...ok, recent_windows: 1 },
      { ...ok, recent_windows: 2.5 },
      { ...ok, horizons: [] },
      { ...ok, horizons: [0, 1] },
      { ...ok, horizons: "1,6" },
      { ...ok, history_ms: 0 },
      { recent_windows: 30, horizons: [1] },
      { ...ok, level: 1 },
      { ...ok, method: "arima" },
    ];
    for (const p of bad) assert.throws(() => reg.set("forecast:t:v1", p as never), RangeError, JSON.stringify(p));
    assert.deepEqual(reg.rows(), []);
    reg.set("forecast:t:v1", { ...ok, level: 0.8, method: "persistence" });
    assert.equal(reg.rows().length, 1);
  });
});

describe("QRegistry — cross-layer write contract (ROADMAP C52)", () => {
  const S = "test_result:v1";
  const epoch = { window_ms: 1_000, align: "epoch" as const };
  const offGrid = { window_ms: 1_000 };
  const decayed = { window_ms: 1_000, align: "epoch" as const, decay: "step(cutoff=now-60s)" };
  const vario = { null_model: "variogram" as const, history_ms: 600_000 };
  const forecast = { recent_windows: 6, horizons: [1], history_ms: 300_000 };
  const gated = (): QRegistry => {
    const reg = new QRegistry();
    reg.addCrossLayerGate();
    return reg;
  };
  /** The write is refused and leaves neither a row nor a history entry. */
  const refused = (reg: QRegistry, scope: string, params: object, message: RegExp): void => {
    const before = reg.rows();
    assert.throws(() => reg.set(scope, params), (err: unknown) => err instanceof RangeError && message.test(err.message), scope);
    assert.deepEqual(reg.rows(), before, `${scope} must leave no trace`);
  };

  it("refuses a variogram compare and an off-grid observe in either order", () => {
    const a = gated();
    a.set(`observe:${S}#coarse`, offGrid);
    refused(a, `compare:${S}#coarse`, vario, /view "test_result:v1#coarse".*align:"epoch"/);
    assert.equal(a.getCompare(S, "coarse"), undefined);

    const b = gated();
    b.set(`compare:${S}#coarse`, vario);
    refused(b, `observe:${S}#coarse`, offGrid, /align:"epoch"/);
    assert.equal(b.getObserve(S, "coarse"), undefined);
    b.set(`observe:${S}#coarse`, epoch);
  });

  it("asks for a summarizable lens where history is read, and only there", () => {
    const reg = gated();
    reg.set(`observe:${S}#fine`, decayed);
    refused(reg, `compare:${S}#fine`, vario, /decayed/);
    reg.set(`compare:${S}#fine`, { null_model: "variogram" }); // no history_ms: the grid is all it needs
    reg.set(`compare:${S}#fine`, { null_model: "independent" });
    refused(reg, `forecast:${S}#fine`, forecast, /decayed/);
  });

  it("check() refuses what set() refuses and writes nothing either way", () => {
    const reg = gated();
    reg.set(`observe:${S}#fine`, epoch);
    reg.set(`compare:${S}#fine`, { null_model: "independent" });
    reg.set(`forecast:${S}#fine`, forecast);
    const seen: string[] = [];
    reg.onChange((s) => seen.push(s.layer));
    const before = reg.rows();
    // The independent null alone would pass these; the #fine forecast does not.
    assert.throws(() => reg.check(`observe:${S}#fine`, offGrid), /align:"epoch"/);
    assert.throws(() => reg.check(`observe:${S}#fine`, decayed), /decayed/);
    assert.throws(() => reg.check(`observe:${S}#fine`, { window_ms: -1 }), RangeError); // the rulebook too
    assert.deepEqual(reg.check(`observe:${S}#fine`, { ...epoch, window_ms: 500 }), { layer: "observe", target: S, view: "fine" });
    assert.deepEqual(reg.rows(), before);
    assert.deepEqual(seen, []);
    assert.deepEqual(reg.getObserve(S, "fine"), epoch);
  });

  it("refuses a forecast for a view with no observe row, and an observe that would strand one", () => {
    const reg = gated();
    refused(reg, `forecast:${S}#coarse`, forecast, /no \$Q\[observe\] row/);
    refused(reg, `forecast:${S}`, forecast, /no \$Q\[observe\] row/);
    refused(reg, "forecast:*", forecast, /no \$Q\[observe\] row/);
    reg.set(`observe:${S}#coarse`, epoch);
    reg.set(`forecast:${S}#coarse`, forecast);
    refused(reg, `observe:${S}#coarse`, offGrid, /absolute grid/);
    refused(reg, `observe:${S}#coarse`, { ...epoch, agg_func: "median" }, /mean summaries/);
    assert.deepEqual(reg.getObserve(S, "coarse"), epoch);
  });

  it("judges a view-less row against every view that inherits it", () => {
    const reg = gated();
    reg.set(`observe:${S}#coarse`, epoch);
    reg.set(`observe:${S}#fine`, offGrid);
    refused(reg, `compare:${S}`, vario, /view "test_result:v1#fine"/);
    refused(reg, "compare:*", vario, /view "test_result:v1#fine"/);
    // With its own compare row, #fine no longer reads the fallback.
    reg.set(`compare:${S}#fine`, { null_model: "independent" });
    reg.set(`compare:${S}`, vario);
    // …and the other way round: the fallback observe row is what a view without one reads.
    refused(reg, `observe:${S}`, offGrid, /view "test_result:v1"/);
    reg.set(`compare:${S}#regroup`, vario);
    refused(reg, "observe:*", offGrid, /view "test_result:v1(#regroup)?"/);
  });

  it("accepts a fallback forecast when the views inheriting it can all keep it", () => {
    const reg = gated();
    reg.set(`observe:${S}#coarse`, epoch);
    reg.set(`observe:${S}#fine`, epoch);
    reg.set(`forecast:${S}`, forecast);
    refused(reg, `observe:${S}#fine`, decayed, /view "test_result:v1#fine".*decayed/);
    // A view named by a compare row alone inherits the forecast and has no observe row.
    refused(reg, `compare:${S}#regroup`, { null_model: "independent" }, /view "test_result:v1#regroup".*no \$Q\[observe\]/);
  });

  it("is a gate: absent unless added, removable, and told where the row is going", () => {
    const bare = new QRegistry();
    bare.set(`observe:${S}#coarse`, offGrid);
    bare.set(`compare:${S}#coarse`, vario);
    bare.set(`forecast:${S}#coarse`, forecast);
    assert.equal(bare.rows().length, 3);

    const reg = new QRegistry();
    const seen: string[] = [];
    reg.addWriteGate("observe", (_p, scope) => { seen.push(formatScope(scope)); });
    const remove = reg.addCrossLayerGate();
    reg.set(`observe:${S}#coarse`, offGrid);
    assert.deepEqual(seen, [`observe:${S}#coarse`]);
    remove();
    reg.set(`compare:${S}#coarse`, vario);
  });
});
