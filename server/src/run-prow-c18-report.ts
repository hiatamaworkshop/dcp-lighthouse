/**
 * C18's exploratory measurement: the all-pass null (CurationOptions.allPassBinaryNull) on spent Prow data,
 * through the shipped wiring, beside the same wiring without it (ROADMAP C18).
 *
 *   node --max-old-space-size=8192 dist/run-prow-c18-report.js [--from 2026-08-19] [--to 2026-11-15]
 *        [--plant-from 2026-10-26] [--plant-to 2026-11-15] [--per-job 20] [--seed 20261117] [--dir ../data/prow]
 *        [--skip a,b,c]   (parts: windows, plants, regroup)
 *   node --max-old-space-size=8192 dist/run-prow-c18-report.js --confirm
 *        the confirmation range (2026-11-16…11-27, 2 spent days fed before it) and the verdict on the
 *        lines fixed below (LINES); read once.
 *
 * Three readings, each in three modes: "off" (as shipped), "c40" (exactBinaryTail alone — what C18 turns
 * on inside, so its share of any change can be told from C18's own) and "on" (allPassBinaryNull: true,
 * minFailures 2):
 *
 *   windows   every 1-hour boundary through the "1h-fresh-by-job" arm (3 live windows, 30 reference
 *             windows, group_by agentId — every hour replayed grouped, as if each were a `#regroup`).
 *             Per job: how often the job's own reference left it unscored (blind), and per window by the
 *             job's own failure count (0 / 1 / 2 / 3–9 / ≥10) how often a downward tile of that job covered
 *             it, split by what the reference was when the window first appeared (blind / all-pass /
 *             variance). Boundaries in the first 48 hours are fed but not counted (warm-up).
 *   plants    C20's planted regressions (prow-plant.ts, rules fixed 2026-11-17) through the same arm, off
 *             and on: detected / plants per job, size and length.
 *   regroup   the real two-stage path: the combined coarse view as shipped (TEST_STREAM_WIRING) fires
 *             CoarseReplayTrigger, and the flagged window is replayed grouped — off with the coarse
 *             Comparator (index.ts as it runs), on with allPassBinaryNull for the replay only. Per fire:
 *             whether a job that failed in the window was left unscored, and C28's attribution of the
 *             named jobs against the jobs that failed in it.
 *
 * Counts only, on spent exploratory data (C12/C13/C20/C28 read these days). Nothing here is a verdict:
 * the lines for the confirmation range are chosen from this output and committed before that range is read.
 */

import { resolve } from "node:path";
import { Comparator } from "./comparison.js";
import { liveSpans } from "./dashboard.js";
import type { LensEvent } from "./lens.js";
import { buildsToEvents, prowLensEvent, type ProwEvent } from "./prow-events.js";
import { DEFAULT_PROW_JOBS, loadProwRange, type ProwBuild } from "./prow-import.js";
import { ATTRIBUTIONS, classifyAttribution, replayCoarseThenRegroup, type Attribution } from "./prow-attribution.js";
import { PLANT_LEAD_MS, PLANT_SIZES, PLANT_TAIL_MS, applyPlant, choosePlant, hashString, pickPlantStarts, plantExtent, plantedFailures, scorePlant, seededRandom } from "./prow-plant.js";
import { REPLAY_ARMS, TEST_STREAM_WIRING, comparatorOptions, replayThroughShippedWiring, type ReplayEvaluation, type ReplayWiring } from "./prow-replay.js";
import type { QObserveParams } from "./q-registry.js";
import type { SnapshotPackage } from "./snapshot-curator.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const HOUR = 3_600_000;
const DAY = 86_400_000;
const WARM_MS = 2 * DAY;
const DURATIONS = [3, 12];
/** off = as shipped; c40 = exactBinaryTail alone (what C18 turns on inside); on = allPassBinaryNull. */
const MODES = ["off", "c40", "on"] as const;
type Mode = (typeof MODES)[number];
const MODE_OPTIONS: Record<Mode, { allPassBinaryNull?: true; exactBinaryTail?: true }> = {
  off: {},
  c40: { exactBinaryTail: true },
  on: { allPassBinaryNull: true },
};
type Kind = "blind" | "all-pass" | "variance";
const KINDS: readonly Kind[] = ["blind", "all-pass", "variance"];
const BUCKETS = ["0", "1", "2", "3-9", ">=10"] as const;
type Bucket = (typeof BUCKETS)[number];
const bucketOf = (k: number): Bucket => (k === 0 ? "0" : k === 1 ? "1" : k === 2 ? "2" : k < 10 ? "3-9" : ">=10");
const DOWN = new Set(["dip", "step_down"]);

const BY_JOB: ReplayWiring = REPLAY_ARMS.find((a) => a.name === "1h-fresh-by-job")!;
const armOf = (m: Mode): ReplayWiring => (m === "off" ? BY_JOB : { ...BY_JOB, name: `${BY_JOB.name}+${m}`, ...MODE_OPTIONS[m] });

const pct = (a: number, b: number): string => (b === 0 ? "—" : `${((100 * a) / b).toFixed(1)}%`);
const lensEvent = (e: ProwEvent): LensEvent => ({ ts: e.ts, value: e.result === "fail" ? 0 : 1, keys: { agentId: e.agentId } });

/** Job → window start → {events, failures}. */
function countByJob(events: readonly LensEvent[], W: number): Map<string, Map<number, { n: number; k: number }>> {
  const out = new Map<string, Map<number, { n: number; k: number }>>();
  for (const e of events) {
    const job = e.keys!.agentId as string;
    let m = out.get(job);
    if (m === undefined) out.set(job, (m = new Map()));
    const w = Math.floor(e.ts / W) * W;
    let c = m.get(w);
    if (c === undefined) m.set(w, (c = { n: 0, k: 0 }));
    c.n++;
    if (e.value === 0) c.k++;
  }
  return out;
}

function kindOf(pkg: SnapshotPackage, job: string): Kind {
  if (pkg.unscoredGroups?.includes(job)) return "blind";
  if (pkg.allPassNull?.units.some((u) => u.group === job)) return "all-pass";
  return "variance";
}

// ── windows ──────────────────────────────────────────────────────────────────

/** What the verdict reads from the windows part, per job, in the "on" mode. */
interface WindowsOn {
  evals: number;
  blind: number;
  k0: { n: number; fired: number };
  k1: { n: number; fired: number };
}

function partWindows(events: readonly LensEvent[], jobs: readonly string[], fromMs: number, toMs: number): Map<string, WindowsOn> {
  const result = new Map<string, WindowsOn>();
  const W = BY_JOB.windowMs;
  const N = BY_JOB.liveWindows;
  const counts = countByJob(events, W);
  const lens: QObserveParams = { window_ms: W, align: "epoch", group_by: ["agentId"] };
  const others = MODES.filter((m) => m !== "off").map((m) => ({ m, cmp: new Comparator(comparatorOptions(armOf(m))) }));
  const warm = fromMs + WARM_MS;

  const evals = new Map<string, { n: number; blind: number; allPass: number }>();
  const firstKind = new Map<string, Kind>(); // mode|job|w
  const fired = new Set<string>(); // mode|job|w
  const suppressed = new Set<string>(); // job|w
  const eKey = (m: Mode, job: string) => `${m}|${job}`;
  let threw = 0;
  const started = Date.now();

  const read = (m: Mode, pkg: SnapshotPackage, t: number): void => {
    const obsFrom = t - N * W;
    for (const job of jobs) {
      const c = counts.get(job);
      let any = false;
      for (let w = obsFrom; w < t; w += W) if ((c?.get(w)?.n ?? 0) > 0) any = true;
      if (!any) continue;
      const kind = kindOf(pkg, job);
      if (t >= warm) {
        let e = evals.get(eKey(m, job));
        if (e === undefined) evals.set(eKey(m, job), (e = { n: 0, blind: 0, allPass: 0 }));
        e.n++;
        if (kind === "blind") e.blind++;
        if (kind === "all-pass") e.allPass++;
      }
      const newest = t - W;
      if ((c?.get(newest)?.n ?? 0) > 0) firstKind.set(`${m}|${job}|${newest}`, kind);
    }
    if (!pkg.referenceUsable) return;
    for (const tile of pkg.tiles) {
      if (!DOWN.has(tile.shapeTag) || tile.group === undefined) continue;
      for (let w = Math.floor(tile.regionStart / W) * W; w < tile.regionEnd; w += W) fired.add(`${m}|${tile.group}|${w}`);
    }
    for (const u of pkg.allPassNull?.units ?? []) for (const s of u.suppressed) suppressed.add(`${u.group}|${s.windowStart}`);
  };

  replayThroughShippedWiring(events, fromMs, toMs, BY_JOB, undefined, (pkg, at) => {
    read("off", pkg, at.t);
    for (const { m, cmp } of others) {
      let p: SnapshotPackage;
      try {
        p = cmp.compare(at.buffer, lens, at.compare, liveSpans(at.t, W, N).observation);
      } catch {
        threw++;
        continue;
      }
      read(m, p, at.t);
    }
  });

  console.log(`\n=== windows: every 1-hour boundary through ${BY_JOB.name} (live ${N} × ${W / HOUR} h, reference ${BY_JOB.referenceWindows} windows, group_by agentId); first 48 h not counted (${((Date.now() - started) / 1000).toFixed(0)} s, c40/on threw ${threw})`);
  console.log("   job · mode: boundaries with the job observed · its reference blind · all-pass (scored by C18)");
  for (const job of jobs) {
    for (const m of MODES) {
      const e = evals.get(eKey(m, job)) ?? { n: 0, blind: 0, allPass: 0 };
      console.log(`   ${job} · ${m}: ${e.n} · blind ${e.blind} (${pct(e.blind, e.n)}) · all-pass ${e.allPass} (${pct(e.allPass, e.n)})`);
    }
  }
  console.log("\n   job · mode · failures in the job's window: windows · covered by a downward tile of the job — by the reference at first appearance [blind | all-pass | variance] (fired/n)");
  for (const job of jobs) {
    const c = counts.get(job) ?? new Map();
    for (const m of MODES) {
      const cells = new Map<string, { n: number; fired: number }>();
      let sup = 0;
      for (const [w, { n, k }] of c) {
        if (n === 0 || w + W < warm || w + W > toMs) continue;
        const b = bucketOf(k);
        const kind = firstKind.get(`${m}|${job}|${w}`) ?? "blind";
        for (const key of [b, `${b}|${kind}`]) {
          let cell = cells.get(key);
          if (cell === undefined) cells.set(key, (cell = { n: 0, fired: 0 }));
          cell.n++;
          if (fired.has(`${m}|${job}|${w}`)) cell.fired++;
        }
        if (m === "on" && suppressed.has(`${job}|${w}`)) sup++;
      }
      const row = BUCKETS.map((b) => {
        const all = cells.get(b) ?? { n: 0, fired: 0 };
        const split = KINDS.map((kd) => {
          const x = cells.get(`${b}|${kd}`) ?? { n: 0, fired: 0 };
          return `${x.fired}/${x.n}`;
        }).join(" | ");
        return `k ${b}: ${all.fired}/${all.n} [${split}]`;
      });
      console.log(`   ${job} · ${m}: ${row.join(" · ")}${m === "on" ? ` · windows a lone failure was held back in (minFailures): ${sup}` : ""}`);
      if (m === "on") {
        const e = evals.get(eKey(m, job)) ?? { n: 0, blind: 0, allPass: 0 };
        result.set(job, { evals: e.n, blind: e.blind, k0: cells.get("0") ?? { n: 0, fired: 0 }, k1: cells.get("1") ?? { n: 0, fired: 0 } });
      }
    }
  }
  return result;
}

// ── plants ───────────────────────────────────────────────────────────────────

/** Plant cells: `job|size|length|mode` → counts. */
type PlantCells = Map<string, { n: number; detected: number; inTime: number }>;

/**
 * `leadDays` > 0 (the confirmation): builds from `leadDays` before `fromDay` are loaded as the plants'
 * history, and start builds are still drawn only from `fromDay` on (PLANT_LEAD_MS before it is fed).
 */
function partPlants(dir: string, jobs: readonly string[], fromDay: string, toDay: string, perJob: number, seed: number, leadDays = 0): PlantCells {
  const plantFromMs = Date.parse(`${fromDay}T00:00:00Z`);
  const loadFrom = new Date(plantFromMs - leadDays * DAY).toISOString().slice(0, 10);
  const builds: ProwBuild[] = [];
  for (const job of jobs) builds.push(...loadProwRange(dir, job, loadFrom, toDay).builds);
  builds.sort((a, b) => a.scheduledMs - b.scheduledMs);
  const fromMs = leadDays > 0 ? plantFromMs - PLANT_LEAD_MS : plantFromMs;
  const toMs = Date.parse(`${toDay}T00:00:00Z`) + DAY;
  const maxN = Math.max(...DURATIONS);
  const arms = MODES.map(armOf);
  const replayEvals = (events: LensEvent[], from: number, to: number, arm: ReplayWiring): ReplayEvaluation[] => {
    const out: ReplayEvaluation[] = [];
    replayThroughShippedWiring(events, from, to, arm, (ev) => out.push(ev));
    return out;
  };
  const cells = new Map<string, { n: number; detected: number; inTime: number }>();
  const started = Date.now();
  for (const job of jobs) {
    const ofJob = builds.filter((b) => b.job === job);
    const picks = pickPlantStarts(ofJob, job, fromMs, toMs, maxN, perJob, seed);
    for (const start of picks) {
      const at = ofJob.indexOf(start);
      const lo = start.scheduledMs - PLANT_LEAD_MS;
      const hi = plantExtent(ofJob, at, maxN).at(-1)!.scheduledMs + PLANT_TAIL_MS;
      const slice = builds.filter((b) => b.scheduledMs >= lo - 2 * HOUR && b.scheduledMs <= hi);
      const toLens = (bs: ProwBuild[]) => {
        const prow = buildsToEvents(bs).events.filter((e) => e.ts >= lo && e.ts <= hi);
        return { prow, lens: prow.map(prowLensEvent) };
      };
      const evalFrom = start.scheduledMs - 3 * HOUR;
      const base = toLens(slice);
      const baseEvals = arms.map((arm) => replayEvals(base.lens, evalFrom, hi, arm));
      for (const size of PLANT_SIZES) {
        for (const n of DURATIONS) {
          const plant = choosePlant(start, size, n, seededRandom(seed ^ hashString(`${start.id}|${size}`)));
          if (plant === undefined) continue;
          const { builds: plantedSlice, plantedBuildIds } = applyPlant(slice, plant);
          const planted = toLens(plantedSlice);
          const failures = plantedFailures(planted.prow, plant, plantedBuildIds);
          if (failures.length === 0) continue;
          const lastFailure = failures.reduce((m, e) => Math.max(m, e.ts), -Infinity);
          arms.forEach((arm, i) => {
            const s = scorePlant(baseEvals[i]!, replayEvals(planted.lens, evalFrom, hi, arm), failures, arm.windowMs, arm.groupBy);
            const key = `${job}|${size}|${n}|${MODES[i]}`;
            let c = cells.get(key);
            if (c === undefined) cells.set(key, (c = { n: 0, detected: 0, inTime: 0 }));
            c.n++;
            if (s.detected) {
              c.detected++;
              if (s.detectedAt! <= lastFailure + arm.windowMs) c.inTime++;
            }
          });
        }
      }
    }
    console.error(`plants ${job}: ${picks.length} starts (${((Date.now() - started) / 1000).toFixed(0)} s)`);
  }
  console.log(`\n=== plants: C20's rules (prow-plant.ts) through ${BY_JOB.name}, ${fromDay}…${toDay}, ${perJob} start builds per job (seed ${seed}), lengths ${DURATIONS.join("/")} builds`);
  console.log(`   job / size / length: ${MODES.map((m) => `${m} detected/plants (within the plant)`).join(" · ")}`);
  for (const job of jobs) {
    for (const size of PLANT_SIZES) {
      for (const n of DURATIONS) {
        const cs = MODES.map((m) => cells.get(`${job}|${size}|${n}|${m}`));
        if (cs[0] === undefined) continue;
        console.log(`   ${job} / ${size} / ${n}: ${cs.map((c, i) => `${MODES[i]} ${c!.detected}/${c!.n} (${c!.inTime})`).join(" · ")}`);
      }
    }
  }
  return cells;
}

// ── regroup ──────────────────────────────────────────────────────────────────

/** `countFromMs`: fires on windows before it (the lead-in) are left out. */
function partRegroup(events: readonly LensEvent[], jobs: readonly string[], fromMs: number, toMs: number, countFromMs = fromMs): void {
  const W = TEST_STREAM_WIRING.windowMs;
  const counts = countByJob(events, W);
  console.log(`\n=== regroup: the combined coarse view as shipped (${TEST_STREAM_WIRING.name}) → CoarseReplayTrigger → the flagged window grouped by job`);
  console.log("   truth = the jobs with a failure in the flagged window (not a regression: C13 found 1 in 89 days). Attribution as C28: exact / partial / extra / wrong / none");
  for (const m of MODES) {
    const started = Date.now();
    const fires = replayCoarseThenRegroup(events, fromMs, toMs, TEST_STREAM_WIRING, ["agentId"], m === "off" ? undefined : MODE_OPTIONS[m])
      .filter((f) => f.windowStart >= countFromMs);
    const att = new Map<Attribution, number>(ATTRIBUTIONS.map((a) => [a, 0]));
    let failingJobBlind = 0;
    let firesWithBlindFailing = 0;
    let failingJobs = 0;
    for (const f of fires) {
      const truth = new Set(jobs.filter((j) => (counts.get(j)?.get(f.windowStart)?.k ?? 0) > 0));
      failingJobs += truth.size;
      const blindHere = [...truth].filter((j) => f.unscoredGroups.includes(j)).length;
      failingJobBlind += blindHere;
      if (blindHere > 0) firesWithBlindFailing++;
      const a = f.blind ? "none" : classifyAttribution(f.groups, truth);
      att.set(a, att.get(a)! + 1);
    }
    console.log(`   ${m}: fires ${fires.length} · failing jobs in them ${failingJobs}, left unscored ${failingJobBlind} (fires with one: ${firesWithBlindFailing}) · ${ATTRIBUTIONS.map((a) => `${a} ${att.get(a)}`).join(" · ")} (${((Date.now() - started) / 1000).toFixed(0)} s)`);
  }
}

// ── verdict (the confirmation) ───────────────────────────────────────────────

/**
 * THE LINES, fixed on 2026-11-29 from the exploratory run above (Prow 2026-08-19…11-15, plants
 * 2026-10-26…11-15; data/logs/c18-explore-20261129.txt) and committed before the confirmation range
 * (Prow 2026-11-16…11-27, `--confirm`) was imported. Each is read once, in the "on" mode, for each of the
 * three jobs; the result is recorded as it comes out, and the lines do not move if it fails.
 *
 *   1  false fires   windows with exactly 1 failure of the job: covered by a downward tile of the job
 *                    in at most 2% of them; windows with no failure of the job: in none of them.
 *                    (Explored: 0/137, 0/126, 0/166 and 0/5,778.)
 *   2  blindness     boundaries with the job observed whose own reference was blind: at most 1%.
 *                    (Explored: 0.0% in all three; 16.6%, 19.1%, 7.4% off.)
 *   3a plants, few   5-test plants detected in at least 90% of the plants, per job and per length.
 *                    (Explored: 20/20 everywhere.)
 *   3b plants, time  5-test and area plants detected within the plant (≤ 1 window after the last planted
 *                    failure), summed over jobs and lengths: "on" at least "c40" — C18 itself does not
 *                    delay a catch. (Explored: 222 against 211.)
 *   3c plants, one   counted, no line: C40's share and C18's own are printed apart (explored on e2e:
 *                    off 12/20 → c40 7/20 → on 6/20 at 3 builds).
 */
const LINES = { k1MaxShare: 0.02, k0MaxFired: 0, blindMaxShare: 0.01, fewMinShare: 0.9 } as const;

function verdict(jobs: readonly string[], windows: Map<string, WindowsOn> | undefined, plants: PlantCells | undefined): void {
  console.log("\n=== verdict: the lines fixed 2026-11-29 before this range was read (see LINES in run-prow-c18-report.ts)");
  const results: boolean[] = [];
  const say = (name: string, ok: boolean, detail: string): void => {
    results.push(ok);
    console.log(`   ${ok ? "HOLDS " : "FAILS "} ${name}: ${detail}`);
  };
  if (windows !== undefined) {
    for (const job of jobs) {
      const w = windows.get(job) ?? { evals: 0, blind: 0, k0: { n: 0, fired: 0 }, k1: { n: 0, fired: 0 } };
      say(`1 ${job} k=1`, w.k1.n > 0 && w.k1.fired <= LINES.k1MaxShare * w.k1.n, `${w.k1.fired}/${w.k1.n} (${pct(w.k1.fired, w.k1.n)}, line ≤ 2%)`);
      say(`1 ${job} k=0`, w.k0.fired <= LINES.k0MaxFired, `${w.k0.fired}/${w.k0.n} (line 0)`);
      say(`2 ${job} blind`, w.evals > 0 && w.blind <= LINES.blindMaxShare * w.evals, `${w.blind}/${w.evals} (${pct(w.blind, w.evals)}, line ≤ 1%)`);
    }
  }
  if (plants !== undefined) {
    for (const job of jobs) {
      for (const n of DURATIONS) {
        const c = plants.get(`${job}|few|${n}|on`);
        say(`3a ${job} few/${n}`, c !== undefined && c.n > 0 && c.detected >= LINES.fewMinShare * c.n, c === undefined ? "no plants" : `${c.detected}/${c.n} (line ≥ 90%)`);
      }
    }
    const inTime = (m: Mode): number => {
      let s = 0;
      for (const job of jobs) for (const size of ["few", "area"]) for (const n of DURATIONS) s += plants.get(`${job}|${size}|${n}|${m}`)?.inTime ?? 0;
      return s;
    };
    say("3b few+area within the plant", inTime("on") >= inTime("c40"), `on ${inTime("on")} · c40 ${inTime("c40")} (off ${inTime("off")})`);
    for (const job of jobs) {
      for (const n of DURATIONS) {
        const cs = MODES.map((m) => plants.get(`${job}|one|${n}|${m}`));
        console.log(`   (3c, no line) ${job} one/${n}: ${cs.map((c, i) => `${MODES[i]} ${c?.detected ?? 0}/${c?.n ?? 0}`).join(" → ")}`);
      }
    }
  }
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n   ${failed === 0 ? `ALL ${results.length} HOLD` : `${failed} of ${results.length} FAIL`}`);
}

// ── main ─────────────────────────────────────────────────────────────────────

function main(): void {
  // --confirm: the confirmation range and its lead-in (2 spent days fed before it, not counted), with the verdict.
  const confirm = process.argv.includes("--confirm");
  const fromDay = arg("--from") ?? (confirm ? "2026-11-16" : "2026-08-19");
  const toDay = arg("--to") ?? (confirm ? "2026-11-27" : "2026-11-15");
  const plantFrom = arg("--plant-from") ?? (confirm ? fromDay : "2026-10-26");
  const plantTo = arg("--plant-to") ?? (confirm ? toDay : "2026-11-15");
  const leadDays = Number(arg("--lead-days") ?? (confirm ? "2" : "0"));
  const perJob = Number(arg("--per-job") ?? "20");
  const seed = Number(arg("--seed") ?? "20261117");
  const dir = resolve(arg("--dir") ?? "../data/prow");
  const skip = new Set((arg("--skip") ?? "").split(",").filter((s) => s !== ""));
  const jobs = DEFAULT_PROW_JOBS;
  const countFromMs = Date.parse(`${fromDay}T00:00:00Z`);
  // Fed from the lead-in; the windows part's 48-hour warm-up runs over it, so counting starts at fromDay.
  const feedFromMs = countFromMs - leadDays * DAY;
  const feedFromDay = new Date(feedFromMs).toISOString().slice(0, 10);
  const toMs = Date.parse(`${toDay}T00:00:00Z`) + DAY;

  console.log(`C18 — the all-pass null (allPassBinaryNull, minFailures 2), off (as shipped) · c40 (exactBinaryTail alone) · on. ${confirm ? "CONFIRMATION: read once." : "Counts only; no verdict."}`);
  console.log(`windows / regroup: ${fromDay}…${toDay}${leadDays > 0 ? ` (fed from ${feedFromDay}, not counted)` : ""} · plants: ${plantFrom}…${plantTo} · jobs ${jobs.join(", ")}`);

  let windows: Map<string, WindowsOn> | undefined;
  let plants: PlantCells | undefined;
  if (!skip.has("windows") || !skip.has("regroup")) {
    const events: LensEvent[] = [];
    let builds = 0;
    let missing = 0;
    for (const job of jobs) {
      const r = loadProwRange(dir, job, feedFromDay, toDay);
      builds += r.builds.length;
      missing += r.missing.length;
      for (const b of r.builds) for (const e of buildsToEvents([b]).events) events.push(lensEvent(e));
    }
    events.sort((a, b) => a.ts - b.ts);
    console.log(`events ${events.length} from ${builds} builds (${missing} build file(s) could not be read)`);
    if (!skip.has("windows")) windows = partWindows(events, jobs, feedFromMs, toMs);
    if (!skip.has("regroup")) partRegroup(events, jobs, feedFromMs, toMs, countFromMs);
  }
  if (!skip.has("plants")) plants = partPlants(dir, jobs, plantFrom, plantTo, perJob, seed, leadDays);
  if (confirm) verdict(jobs, windows, plants);
}

main();
