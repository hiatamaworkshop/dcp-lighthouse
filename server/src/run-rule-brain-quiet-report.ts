/**
 * ROADMAP C58: RuleBrain's false alarms on pure baseline at the production config, over many seeds.
 *
 *   npm run build && node dist/run-rule-brain-quiet-report.js [--seeds 200]
 *
 * Each seed is 600 virtual seconds (rule-brain-quiet.ts). The line is zero decisions per seed; a seed
 * with any decision broke it. The 20-seed test (e2e-verify.test.ts) holds the same line on seeds
 * 1–20. Before C58 seeds 1–200 broke it 68 times (34%); TAIL_ALPHA is budgeted at 0.1% per seed.
 * The exit code is 0 either way: this counts, it does not judge.
 */

import { runBaselineQuiet } from "./rule-brain-quiet.js";

const arg = process.argv.indexOf("--seeds");
const SEEDS = arg >= 0 ? Number(process.argv[arg + 1]) : 200;
if (!Number.isInteger(SEEDS) || SEEDS < 1) throw new Error(`--seeds must be a positive integer, got ${process.argv[arg + 1]}`);

const broke: number[] = [];
const byType: Record<string, number> = {};
const byAgent: Record<string, number> = {};
let decisions = 0;
for (let s = 1; s <= SEEDS; s++) {
  const ds = runBaselineQuiet(s);
  if (ds.length > 0) broke.push(s);
  decisions += ds.length;
  for (const d of ds) {
    byType[d.type] = (byType[d.type] ?? 0) + 1;
    const a = String(d.agent ?? "-");
    byAgent[a] = (byAgent[a] ?? 0) + 1;
  }
}

const fmt = (o: Record<string, number>) => Object.entries(o).map(([k, v]) => `${k} ${v}`).join(", ") || "none";
console.log(`C58: RuleBrain on pure baseline, production config (5 s window, 1 s tick, 600 s), seeds 1..${SEEDS}`);
console.log(`  seeds that broke the line (≥1 decision): ${broke.length}/${SEEDS} (${((100 * broke.length) / SEEDS).toFixed(1)}%)`);
console.log(`  decisions: ${decisions} — by type: ${fmt(byType)}; by agent: ${fmt(byAgent)}`);
if (broke.length > 0) console.log(`  seeds: ${broke.join(", ")}`);
