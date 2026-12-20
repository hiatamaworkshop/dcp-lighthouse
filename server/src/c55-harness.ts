/**
 * ROADMAP C55: what `CuratedPlanner`'s lens choice adds over a fixed replay, on planted mock streams.
 *
 * One run = one seed and one plant (c55-plants.ts). The stream is fed to a retention buffer on a virtual
 * clock, and each second every curated policy's `ClaudeBrain` — the production planner, parser and lens
 * gate, with a stub or a model behind `AskFn` — looks at the live package as index.ts would. When the
 * planner asks (a firing), each policy gets ONE replay of the same retention over the same flagged span:
 * the fixed rule's lens (the live view's, grouped by agentId, as C24's `#regroup`), or the first
 * replayRequest of the policy's answer.
 *
 * Identified = a replay whose lens groups by exactly the planted cell's keys raises a non-baseline tile on
 * the planted group, with a window that overlaps the planted span, scored by the production comparator.
 * A pooled tile, or a finer or coarser group, does not count. A seed with no firing identifies nothing,
 * for every policy.
 */

import type { AskFn } from "./ab-harness.js";
import { ClaudeBrain, type BrainPlanner, type DeliberationPlan } from "./claude-brain.js";
import { Comparator } from "./comparison.js";
import { CuratedPlanner, curatorFlagged, lensConstraintsOf } from "./curated-brain.js";
import { effectiveWindowMs, liveSpans } from "./dashboard.js";
import { floorToWindow } from "./lens.js";
import type { TestEvent } from "./mock-stream-generator.js";
import { QRegistry, type QObserveParams } from "./q-registry.js";
import { RetentionBuffer } from "./retention-buffer.js";
import type { SnapshotPackage } from "./snapshot-curator.js";
import { MOCK_PROFILE } from "./stream-profile.js";
import { testEventExtractor } from "./testor-adapter.js";
import { C55_T0, PLANT_KINDS, WARMUP_MS, plantedStream, type PlantKind, type PlantTruth } from "./c55-plants.js";

export const FIXED_POLICY = "fixed";
export const C55_SEEDS = 50;

const TARGET = "test_result:v1";
/** Where index.ts's ClaudeBrain writes a replayRequest, so also the rows a proposal is judged against. */
const REPLAY_VIEW = "fine";
/** index.ts's live comparator options. */
const LIVE_OPTIONS = { spikeZThreshold: 2.0, includeBaseline: true, sensitivityPower: 0.8, volumeChannel: true };

/**
 * The `$Q` rows of index.ts under the mock profile that a lens is judged and compared by. index.ts is not
 * importable (it starts the server), so the rows are declared again here; the checks are the registry's own.
 * Its `refuseUnrunnableLens` adds one refusal (median/percentile over a thinned buffer) that the
 * `forecast#fine` row already makes through `summarizable`, so `registry.check` refuses the same lenses.
 */
export function mockRegistry(): QRegistry {
  const registry = new QRegistry();
  registry.addCrossLayerGate();
  registry.set(`observe:${TARGET}#coarse`, { ...MOCK_PROFILE.coarse });
  registry.set(`observe:${TARGET}#fine`, { ...MOCK_PROFILE.fine });
  registry.set(`compare:${TARGET}`, { ...MOCK_PROFILE.coarseCompare });
  registry.set(`forecast:${TARGET}#coarse`, { recent_windows: 30, horizons: [1, 6, 30], history_ms: MOCK_PROFILE.historyMs, level: 0.95, method: "kriging" });
  registry.set(`forecast:${TARGET}#fine`, { recent_windows: 10, horizons: [1, 5, 10], history_ms: 600_000, level: 0.95, method: "kriging" });
  return registry;
}

export function replayGate(registry: QRegistry): (lens: QObserveParams) => void {
  return (lens) => void registry.check(`observe:${TARGET}#${REPLAY_VIEW}`, lens);
}

/** Does this replay name the planted cell? See the file header for the rule. */
export function identifies(pkg: SnapshotPackage, lens: QObserveParams, truth: PlantTruth): boolean {
  const groupBy = lens.group_by ?? [];
  const planted = Object.keys(truth.cell);
  if (groupBy.length !== planted.length || !planted.every((k) => groupBy.includes(k))) return false;
  const label = groupBy.map((k) => truth.cell[k]).join("|");
  return pkg.tiles.some(
    (t) => t.shapeTag !== "baseline" && t.group === label && t.windows.some((w) => w.windowStart < truth.toMs && w.windowEnd > truth.fromMs),
  );
}

export interface PolicyTally {
  replays: number;
  /** Replays with any non-baseline tile: in the control, the false alarms. */
  flagged: number;
  identified: boolean;
  /** Proposals the lens gate refused. */
  gateRejected: number;
  /** replayRequests after the first of an answer, not run. */
  discarded: number;
  /** Replays that passed the gate and threw when run. */
  failed: number;
}

export interface RunResult {
  firings: number;
  /** FIXED_POLICY and one entry per curated policy. */
  policies: Record<string, PolicyTally>;
}

const emptyTally = (): PolicyTally => ({ replays: 0, flagged: 0, identified: false, gateRejected: 0, discarded: 0, failed: 0 });

/** One seed with one plant. `asks` are the curated policies, by name. */
export async function runSeed(seed: number, kind: PlantKind, asks: Readonly<Record<string, AskFn>>): Promise<RunResult> {
  const names = Object.keys(asks);
  if (names.length === 0 || names.includes(FIXED_POLICY)) throw new RangeError(`asks needs curated policies, none named "${FIXED_POLICY}"`);
  const { events, truth, endMs } = plantedStream(seed, kind);
  const registry = mockRegistry();
  const gate = replayGate(registry);
  let now = C55_T0;
  const buffer = new RetentionBuffer<TestEvent>(testEventExtractor, {
    retentionWindowMs: MOCK_PROFILE.retentionMs,
    referenceWindowMs: MOCK_PROFILE.referenceZoneMs!,
    thinningRatio: MOCK_PROFILE.thinningRatio!,
    now: () => now,
  });
  const live = new Comparator(LIVE_OPTIONS);
  // Uncapped: whether the planted group was flagged must not depend on how many tiles a reader is shown.
  const scoring = new Comparator({ ...LIVE_OPTIONS, maxTiles: Infinity });

  const coarse = (): QObserveParams => registry.getObserve(TARGET, "coarse")!;
  let cached: { grid: number; pkg: SnapshotPackage } | undefined;
  /** dashboard.livePackage without the server: the same spans and comparison. One package per grid step. */
  const packageAt = (ts: number): SnapshotPackage => {
    const lens = coarse();
    const windowMs = effectiveWindowMs(lens, lens.window_ms!);
    const grid = floorToWindow(ts, windowMs, lens.origin ?? 0);
    if (cached?.grid !== grid) {
      const { observation } = liveSpans(ts, windowMs, MOCK_PROFILE.liveWindows, lens.origin ?? 0);
      cached = { grid, pkg: live.compare(buffer, lens, registry.getCompare(TARGET, "coarse")!, observation) };
    }
    return cached.pkg;
  };

  const tallies: Record<string, PolicyTally> = { [FIXED_POLICY]: emptyTally() };
  /** A deliberation that threw (a model or network error): the run is not a measurement, so it is thrown on. */
  let askError: Error | undefined;
  const brains = names.map((name) => {
    const tally = (tallies[name] = emptyTally());
    const curated = new CuratedPlanner({
      packageAt,
      lens: coarse,
      retention: () => ({ freshMs: buffer.getRetentionWindowMs(), referenceMs: buffer.getReferenceWindowMs()! }),
      groupKeys: ["agentId", "domain"],
      lensConstraints: () => lensConstraintsOf(gate),
    });
    const slot: { plan: DeliberationPlan | null } = { plan: null };
    const planner: BrainPlanner = {
      plan: (history, snapshot) => (slot.plan = curated.plan(history, snapshot)),
      describe: () => curated.describe(),
    };
    const brain = new ClaudeBrain({
      askFn: asks[name],
      planner,
      // Counted here and not inside the gate, which lensConstraintsOf also calls to probe it.
      lensGate: (lens) => {
        try {
          gate(lens);
        } catch (err) {
          tally.gateRejected++;
          throw err;
        }
      },
      clockFn: () => now,
      onError: (err) => (askError = err),
    });
    return { name, brain, slot, tally };
  });

  const replay = (tally: PolicyTally, lens: QObserveParams, span: { fromTs: number; toTs: number }): void => {
    let pkg: SnapshotPackage;
    try {
      pkg = scoring.compare(buffer, lens, registry.getCompare(TARGET, REPLAY_VIEW)!, span);
    } catch {
      tally.failed++;
      return;
    }
    tally.replays++;
    if (curatorFlagged(pkg)) tally.flagged++;
    if (truth !== undefined && identifies(pkg, lens, truth)) tally.identified = true;
  };

  let firings = 0;
  let next = 0;
  for (now = C55_T0 + 1_000; now <= endMs; now += 1_000) {
    while (next < events.length && events[next].ts < now) buffer.observe(events[next++], TARGET);
    if (now < C55_T0 + WARMUP_MS) continue;
    for (const b of brains) {
      b.slot.plan = null;
      b.brain.observe({ ts: now, agents: [], domains: [], touchedBitsThisTick: [] });
    }
    // Lets every answer that resolves at once arrive; a real model's is awaited below.
    for (const b of brains) while (b.brain.getStats().inFlight) await new Promise<void>((r) => setImmediate(r));
    if (askError !== undefined) throw askError;

    // Every planner reads the same packages at the same ticks, so they ask together.
    const span = brains[0].slot.plan?.span;
    if (brains.some((b) => b.slot.plan?.span?.fromTs !== span?.fromTs || b.slot.plan?.span?.toTs !== span?.toTs)) {
      throw new Error(`c55: the policies' planners disagree at ts=${now}`);
    }
    if (span === undefined) continue;
    firings++;
    replay(tallies[FIXED_POLICY], { ...coarse(), group_by: ["agentId"] }, span);
    for (const b of brains) {
      const requests = b.brain.decide().filter((d) => d.type === "replayRequest" && d.qProposal !== undefined);
      if (requests.length === 0) continue;
      b.tally.discarded += requests.length - 1;
      const { fromTs, toTs, ...lens } = requests[0].qProposal!.params as unknown as QObserveParams & { fromTs: number; toTs: number };
      replay(b.tally, lens, { fromTs, toTs });
    }
  }
  return { firings, policies: tallies };
}

export interface PolicyRow {
  policy: string;
  /** Seeds whose plant some replay identified. */
  identified: Record<Exclude<PlantKind, "control">, number>;
  control: { replays: number; flagged: number };
  /** Over every run, control included. */
  gateRejected: number;
  discarded: number;
  failed: number;
}

export interface C55Report {
  seeds: number;
  /** Firings and seeds that fired at all, by plant kind: the same for every policy. */
  firings: Record<PlantKind, { firings: number; seedsFired: number }>;
  rows: PolicyRow[];
}

/** Seeds 1..`seeds` for each plant kind and the control. */
export async function runC55(asks: Readonly<Record<string, AskFn>>, seeds: number = C55_SEEDS): Promise<C55Report> {
  const rows = new Map<string, PolicyRow>(
    [FIXED_POLICY, ...Object.keys(asks)].map((policy) => [
      policy,
      { policy, identified: { agent: 0, domain: 0, burst: 0, cell: 0 }, control: { replays: 0, flagged: 0 }, gateRejected: 0, discarded: 0, failed: 0 },
    ]),
  );
  const firings = Object.fromEntries(PLANT_KINDS.map((k) => [k, { firings: 0, seedsFired: 0 }])) as C55Report["firings"];
  for (const kind of PLANT_KINDS) {
    for (let seed = 1; seed <= seeds; seed++) {
      const run = await runSeed(seed, kind, asks);
      firings[kind].firings += run.firings;
      if (run.firings > 0) firings[kind].seedsFired++;
      for (const [policy, t] of Object.entries(run.policies)) {
        const row = rows.get(policy)!;
        if (kind === "control") {
          row.control.replays += t.replays;
          row.control.flagged += t.flagged;
        } else if (t.identified) {
          row.identified[kind]++;
        }
        row.gateRejected += t.gateRejected;
        row.discarded += t.discarded;
        row.failed += t.failed;
      }
    }
  }
  return { seeds, firings, rows: [...rows.values()] };
}

/** The lines the roadmap fixed before any run (C55): the margins are not to be moved. */
export const C55_LINES = { gain: 0.20, agentLoss: 0.05, falseAlarmRise: 0.02 };

export interface Verdict {
  policy: string;
  domain: boolean;
  burst: boolean;
  cell: boolean;
  agent: boolean;
  /** Null when the control gave one of the two no replay to read a rate from. */
  falseAlarm: boolean | null;
  pass: boolean;
}

const EPS = 1e-9;

export function judge(fixed: PolicyRow, row: PolicyRow, seeds: number): Verdict {
  const gain = (k: "agent" | "domain" | "burst" | "cell"): number => (row.identified[k] - fixed.identified[k]) / seeds;
  const rate = (r: PolicyRow): number | null => (r.control.replays === 0 ? null : r.control.flagged / r.control.replays);
  const [mine, base] = [rate(row), rate(fixed)];
  const v = {
    domain: gain("domain") >= C55_LINES.gain - EPS,
    burst: gain("burst") >= C55_LINES.gain - EPS,
    cell: gain("cell") >= C55_LINES.gain - EPS,
    agent: gain("agent") >= -C55_LINES.agentLoss - EPS,
    falseAlarm: mine === null || base === null ? null : mine <= base + C55_LINES.falseAlarmRise + EPS,
  };
  return { policy: row.policy, ...v, pass: v.domain && v.burst && v.cell && v.agent && v.falseAlarm === true };
}

/** The one table, as Markdown. */
export function formatTable(report: C55Report): string {
  const n = report.seeds;
  const id = (k: number): string => `${(k / n).toFixed(2)} (${k}/${n})`;
  const head =
    "| policy | ① agent | ② domain | ③ burst | ④ agent×domain | control false alarm | gateRejected | discarded | failed |\n" +
    "|---|---|---|---|---|---|---|---|---|";
  const body = report.rows.map((r) => {
    const fa = r.control.replays === 0 ? "n/a (0 replays)" : `${(r.control.flagged / r.control.replays).toFixed(2)} (${r.control.flagged}/${r.control.replays})`;
    return `| ${r.policy} | ${id(r.identified.agent)} | ${id(r.identified.domain)} | ${id(r.identified.burst)} | ${id(r.identified.cell)} | ${fa} | ${r.gateRejected} | ${r.discarded} | ${r.failed} |`;
  });
  return [head, ...body].join("\n");
}
