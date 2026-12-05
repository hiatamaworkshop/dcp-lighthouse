/**
 * C47 (F3) on the recorded Wikimedia stream: does "the pessimistic scenario
 * falls below L" announce a planted ramp before the curator's first dip, and
 * how often does it announce a crossing that never comes? Rules and the three
 * criteria were fixed before any of this was read (docs/roadmap.md C47,
 * ROADMAP_BRIEF.md 2026-12-05 (5)); f3-harness.ts holds them.
 *
 *   cd server && npm run build && node dist/run-f3-report.js --from 2026-10-22 --to 2026-11-16
 *
 * Each chunk of up to three observation days is loaded with the two days
 * before it (γ̂'s 25 hours, L's 24 hours, the curator's 26 hours). The
 * shuffled control permutes the values of each loaded chunk (every temporal
 * dependence gone) and counts announcements only. Exploration: every holdout
 * is spent (an unspent one would be refused).
 */
import { join } from "node:path";
import { mulberry32 } from "./calibration.js";
import { addScenarioResult, emptyScenarioResult, runScenarioCheck, scenarioVerdict, type ScenarioCheckResult } from "./f3-harness.js";
import { loadWikiDir, shuffleValues, spentHoldoutNote, stage1RangeRefusal } from "./real-data-harness.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const DAY = 86_400_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const fromDay = arg("from");
const toDay = arg("to");
if (fromDay === undefined || toDay === undefined) {
  console.error("usage: run-f3-report --from YYYY-MM-DD --to YYYY-MM-DD");
  process.exit(2);
}
if (process.argv.includes("--holdout")) {
  console.error("refusing: every holdout is spent (exploration only); this report has no single look");
  process.exit(2);
}
const loadFirst = dayOf(Date.parse(`${fromDay}T00:00:00Z`) - 2 * DAY);
const refusal = stage1RangeRefusal(loadFirst, toDay, false);
if (refusal !== undefined) {
  console.error(refusal);
  process.exit(2);
}
const dir = process.env.WIKI_DATA_DIR ?? join(process.cwd(), "..", "data", "wikimedia");

console.log(`C47 (F3): scenarios from the 60 s kriging forecast (last 60 windows, horizons 1/5/15, 95% interval), ` +
  `L = 24 h median − 0.10, announce when a pessimistic end < L; observation days ${fromDay}…${toDay} (loaded from ${loadFirst})`);
console.log("plants: down 0.15 over 15 windows, held 15, one per 3-hour slot, each on its own copy; curator = V-a (60 s, 60-min reference, variogram null, 24 h history)");
const spentNote = spentHoldoutNote(loadFirst, toDay);
if (spentNote !== undefined) console.log(spentNote);

const real = emptyScenarioResult();
const shuffled = emptyScenarioResult();
const end = Date.parse(`${toDay}T00:00:00Z`) + DAY;
for (let c = Date.parse(`${fromDay}T00:00:00Z`); c < end; c += 3 * DAY) {
  const chunkEnd = Math.min(c + 3 * DAY, end);
  const stream = await loadWikiDir(dir, { fromDay: dayOf(c - 2 * DAY), toDay: dayOf(chunkEnd - DAY) });
  const started = Date.now();
  const r = runScenarioCheck(stream, { obsFromTs: c, obsToTs: chunkEnd, seed: c / DAY });
  addScenarioResult(real, r);
  const s = runScenarioCheck({ events: shuffleValues(stream.events, mulberry32(c / DAY)), gaps: stream.gaps }, { obsFromTs: c, obsToTs: chunkEnd, plants: false });
  addScenarioResult(shuffled, s);
  console.error(`[f3-report] ${dayOf(c)}…${dayOf(chunkEnd - DAY)}: ${stream.events.length} events, ${r.origins} origins, ` +
    `${r.plants.evaluated.length} plants, ${((Date.now() - started) / 1000).toFixed(0)} s`);
}

const pct = (x: number, of: number) => (of > 0 ? `${((100 * x) / of).toFixed(2)}%` : "—");
function unplantedLines(label: string, r: ScenarioCheckResult): void {
  const judged = r.announced - r.unjudged;
  console.log(`${label.padEnd(10)} origins ${r.origins} (blind ${r.blind}, no level ${r.noLevel}) · announced ${r.announced} (${pct(r.announced, r.origins)}) · ` +
    `false ${r.falseAnnounced} (${pct(r.falseAnnounced, r.origins)} of origins) · unjudged ${r.unjudged} · ` +
    `a realized window below L within 15: ${r.crossed} (${pct(r.crossed, r.origins)}) · announcements followed by one: ${pct(judged - r.falseAnnounced, judged)} · ` +
    `by horizon ${Object.entries(r.byHorizon).map(([h, c]) => `${h}: ${c}`).join(", ") || "—"}`);
}
console.log("\nunplanted stream (K3)");
unplantedLines("recorded", real);
unplantedLines("shuffled", shuffled);

const ev = real.plants.evaluated;
const within = (k: "f3First" | "curatorFirst", lo: number, hi: number) => ev.filter((x) => x[k] !== undefined && x[k]! >= lo && x[k]! <= hi).length;
const never = (k: "f3First" | "curatorFirst") => ev.filter((x) => x[k] === undefined).length;
const quart = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (f: number) => s[Math.min(s.length - 1, Math.floor(f * (s.length - 1)))];
  return s.length === 0 ? "—" : `${q(0)} / ${q(0.25)} / ${q(0.5)} / ${q(0.75)} / ${q(1)}`;
};
console.log(`\nplants (K1, K2): slots ${real.plants.slots}, not planted for a rate under 0.15 ${real.plants.lowRate}, blind ${real.plants.blind}, evaluated ${ev.length}`);
console.log(`  F3 announced (attributed):  within 30 windows ${within("f3First", 1, 30)} · 31–45 ${within("f3First", 31, 45)} · never ${never("f3First")} · ` +
  `windows after the start min/q1/median/q3/max ${quart(ev.flatMap((x) => (x.f3First !== undefined ? [x.f3First] : [])))}`);
console.log(`  curator dip (attributed):   within 30 windows ${within("curatorFirst", 1, 30)} · 31–45 ${within("curatorFirst", 31, 45)} · never ${never("curatorFirst")} · ` +
  `windows after the start ${quart(ev.flatMap((x) => (x.curatorFirst !== undefined ? [x.curatorFirst] : [])))}`);
const leads = ev.flatMap((x) => (x.f3First !== undefined && x.curatorFirst !== undefined ? [x.curatorFirst - x.f3First] : []));
console.log(`  lead = curator − F3 where both fired (${leads.length}): ${quart(leads)}; F3 first ${leads.filter((x) => x > 0).length}, same window ${leads.filter((x) => x === 0).length}, curator first ${leads.filter((x) => x < 0).length}`);

const v = scenarioVerdict(real);
const yes = (b: boolean) => (b ? "HOLDS" : "FAILS");
console.log("\npre-registered criteria (docs/roadmap.md C47)");
console.log(`  K1 ${yes(v.k1.holds)}: announced within the plant (≤ 30 windows) for ${v.k1.caught} of ${v.k1.of} = ${pct(v.k1.caught, v.k1.of)} (needs ≥ 80%)`);
console.log(`  K2 ${yes(v.k2.holds)}: median lead ${v.k2.medianLead ?? "—"} window(s) over ${v.k2.both} plants where both fired (needs ≥ 1)`);
console.log(`  K3 ${yes(v.k3.holds)}: false announcements ${v.k3.falseAnnounced} of ${v.k3.of} origins = ${pct(v.k3.falseAnnounced, v.k3.of)} (needs ≤ 5%); shuffled ${pct(shuffled.falseAnnounced, shuffled.origins)}`);
console.log(`  ${v.k1.holds && v.k2.holds && v.k3.holds ? "ALL HOLD: file the production item" : "NOT ALL HOLD: no production item"} — exploration data; the plants are clean, so K1 and K2 are upper bounds`);
