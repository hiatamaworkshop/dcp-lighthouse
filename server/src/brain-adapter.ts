/**
 * BrainAdapter interface (Phase 1 Step 6).
 *
 * Pilot ships RuleBrain. ClaudeBrain can be plugged in via BRAIN_MODE=claude
 * without touching the rest of the pipeline — same pattern as Minecraft.
 *
 * Brain's only write surface inside DCP is $Q parameter rows. Reroute /
 * quarantine / target-update decisions are proposals to an outer action layer;
 * the pilot logs them but does not execute them (PILOT_DATA.md §11).
 */

import type { STSnapshot } from "./testor-adapter.js";

// ── Decision types ──────────────────────────────────────────────────────────

export type BrainDecisionType =
  | "rerouteSchema"   // agent output to audit pipeline
  | "schemaUpdate"    // raise target-coverage attention
  | "replayRequest"   // retroactive re-observation at finer window
  | "quarantine"      // isolate flaky agent/test
  | "noAction";

/**
 * Whether a decision can be taken back (ROADMAP C45).
 *
 * - `reversible`: re-observes retained raw data through another lens. Nothing
 *   about the stream changes; a wrong one costs a replay and is gone.
 * - `assertive`: says something about the world (an agent is bad, a domain's
 *   target is wrong) that an outer action layer would act on.
 * - `noop`: the absence of an action.
 *
 * Declared here, once, in code rather than in a prompt: on 2026-08-18 most of
 * the LLM's wrong proposals were reversible replayRequests, and prose asking
 * the model to be careful did not become a per-channel bar of evidence. Every
 * reader (ShadowBrain's tally, /brain, the brain log's replay) calls
 * `reversibilityOf` — no copies.
 */
export type DecisionReversibility = "reversible" | "assertive" | "noop";

export const DECISION_REVERSIBILITY: Readonly<Record<BrainDecisionType, DecisionReversibility>> = {
  replayRequest: "reversible",
  rerouteSchema: "assertive",
  quarantine: "assertive",
  schemaUpdate: "assertive",
  noAction: "noop",
};

export function reversibilityOf(d: BrainDecisionType | BrainDecision): DecisionReversibility {
  return DECISION_REVERSIBILITY[typeof d === "string" ? d : d.type];
}

/** A zeroed count per reversibility class. */
export function emptyReversibilityTally(): Record<DecisionReversibility, number> {
  return { reversible: 0, assertive: 0, noop: 0 };
}

export interface BrainDecision {
  type: BrainDecisionType;
  reason: string;
  /** The $Q change Brain is proposing (if applicable). */
  qProposal?: { scope: string; params: Record<string, unknown> };
  /** Metadata for logging / dashboard display. */
  meta?: Record<string, unknown>;
}

// ── BrainAdapter interface ──────────────────────────────────────────────────

export interface BrainAdapter {
  /** Called every tick with the current $ST snapshot. */
  observe(snapshot: STSnapshot): void;
  /** Called after observe() to get decisions for this tick. */
  decide(): BrainDecision[];
  /** Human-readable description (for logging). */
  describe(): string;
}

/**
 * A Brain the server can restart between scenario runs.
 *
 * reset() is deliberately NOT on BrainAdapter: it is the host's requirement
 * (DashboardServer clears state on /demo/start), not part of what makes
 * something a Brain, and a Brain with no per-scenario state has nothing to
 * implement. Kept as a separate constraint so the dashboard can demand it
 * without every adapter having to satisfy it.
 */
export type ResettableBrain = BrainAdapter & { reset(): void };
