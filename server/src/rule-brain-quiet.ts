/**
 * C58: RuleBrain on pure baseline at the production config — the stream §10 says must stay quiet.
 *
 * One seed = generator (seededRng) → TestorAdapter (5 s window) → RuleBrain ticked every 1 s for
 * 600 virtual seconds at 50 evt/s, the first observation once the window has filled. Shared by the
 * baseline-quiet test in e2e-verify.test.ts (seeds 1–20) and run-rule-brain-quiet-report.ts (1–200).
 */

import { MockStreamGenerator, seededRng } from "./mock-stream-generator.js";
import { TestorAdapter } from "./testor-adapter.js";
import { RuleBrain } from "./rule-brain.js";

export interface QuietDecision {
  /** Virtual ms since the stream started. */
  t: number;
  type: string;
  agent?: unknown;
}

export const QUIET_EVENTS = 30_000; // 600 virtual seconds at 50 evt/s

/** Every decision RuleBrain makes on one seed's pure baseline. Empty is quiet. */
export function runBaselineQuiet(seed: number, totalEvents = QUIET_EVENTS): QuietDecision[] {
  let vt = 0;
  const clock = () => vt;
  const gen = new MockStreamGenerator({ rng: seededRng(seed), clockFn: clock });
  const adap = new TestorAdapter({ windowMs: 5_000, clockFn: clock });
  const brain = new RuleBrain();
  gen.onEvent((e) => adap.push(e));

  const decisions: QuietDecision[] = [];
  let nextTick = 5_000; // let the window fill before the first observe
  for (let i = 0; i < totalEvents; i++) {
    vt = i * 20;
    gen.singleTick();
    if (vt >= nextTick) {
      brain.observe(adap.snapshot());
      for (const d of brain.decide()) {
        decisions.push({ t: vt, type: d.type, agent: (d.meta as { agentId?: unknown })?.agentId });
      }
      nextTick += 1_000;
    }
  }
  return decisions;
}
