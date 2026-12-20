/**
 * ROADMAP C55: the two stub policies against the fixed replay on 50 seeds of each plant and the control.
 *
 *   npm run build && node dist/run-c55-report.js
 *
 * No API call: both policies are stubs (c55-stubs.ts). The judgment lines are the roadmap's (C55_LINES).
 * A stub below a line is a result, not a failure, so the exit code is 0 either way.
 */

import { C55_LINES, C55_SEEDS, FIXED_POLICY, formatTable, judge, runC55 } from "./c55-harness.js";
import { PLANT_KINDS, PLANT_SHAPES } from "./c55-plants.js";
import { constantAsk, promptReadingAsk } from "./c55-stubs.js";

const report = await runC55({ constant: constantAsk(), "prompt-reading": promptReadingAsk() }, C55_SEEDS);

console.log(`C55: seeds 1..${report.seeds}, one replay per firing per policy`);
for (const [kind, s] of Object.entries(PLANT_SHAPES)) {
  console.log(`  plant ${kind}: ${Object.values(s.cell).join(" × ")}, ${s.durationMs / 1000} s, ${(s.flip * 100).toFixed(1)}% of its passes failed`);
}
console.log(
  "  firings (seeds that fired): " +
    PLANT_KINDS.map((k) => `${k} ${report.firings[k].firings} (${report.firings[k].seedsFired}/${report.seeds})`).join(", "),
);
console.log(`\n${formatTable(report)}\n`);

const fixed = report.rows.find((r) => r.policy === FIXED_POLICY)!;
console.log(
  `Lines: ②③④ ≥ fixed + ${C55_LINES.gain.toFixed(2)}; ① ≥ fixed − ${C55_LINES.agentLoss.toFixed(2)}; control false alarm ≤ fixed + ${C55_LINES.falseAlarmRise.toFixed(2)}`,
);
for (const row of report.rows) {
  if (row.policy === FIXED_POLICY) continue;
  const v = judge(fixed, row, report.seeds);
  const mark = (ok: boolean | null): string => (ok === null ? "n/a" : ok ? "met" : "not met");
  console.log(
    `${v.policy}: ${v.pass ? "PASS" : "FAIL"} — ① ${mark(v.agent)}, ② ${mark(v.domain)}, ③ ${mark(v.burst)}, ④ ${mark(v.cell)}, false alarm ${mark(v.falseAlarm)}`,
  );
}
