/**
 * ROADMAP C55: the two stub policies the harness runs without a model. Neither factory takes anything:
 * all a stub can see is the string it is called with.
 */

import type { AskFn } from "./ab-harness.js";

const answer = (decision: Record<string, unknown>): string => JSON.stringify({ decisions: [decision] });

/**
 * Always the same lens: the mock profile's coarse view regrouped by agentId — what C24's `#regroup` asks.
 * Its numbers must therefore equal the fixed rule's, which is what the test holds the harness to.
 */
export function constantAsk(): AskFn {
  return async () =>
    answer({ type: "replayRequest", reason: "constant policy", lens: { window_ms: 10_000, align: "epoch", group_by: ["agentId"] } });
}

/**
 * Reads the rendered prompt and nothing else: keeps the current window, and groups by every key the prompt
 * offers (the finest cells it can name). noAction when the prompt does not carry both lines.
 */
export function promptReadingAsk(): AskFn {
  return async (prompt) => {
    const lens = /^Current lens: (\{.*\}) \(effective window /m.exec(prompt)?.[1];
    const keys = /^Keys available to group_by: (.+)$/m.exec(prompt)?.[1];
    if (lens === undefined || keys === undefined) {
      return answer({ type: "noAction", reason: "the prompt names no current lens or no keys", lens: null });
    }
    const { window_ms } = JSON.parse(lens) as { window_ms?: number };
    return answer({
      type: "replayRequest",
      reason: "group by every key offered",
      lens: { ...(window_ms !== undefined ? { window_ms } : {}), align: "epoch", group_by: keys.split(", ") },
    });
  };
}
