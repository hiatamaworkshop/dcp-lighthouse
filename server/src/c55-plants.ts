/**
 * ROADMAP C55: the four synthetic plants and the no-plant control, laid over the mock stream.
 *
 * The base stream is MockStreamGenerator's own (injected rng, virtual clock, unchanged); a plant only turns
 * some "pass" results inside one cell (agent and/or domain) and one time span into "fail", drawing from a
 * second rng. So the control of a seed is byte for byte the generator's stream, and a plant of the same
 * seed differs from it in nothing but those results.
 *
 * The rng is calibration.ts's mulberry32, not the generator module's `seededRng`: that one has no additive
 * step and runs every seed into one cycle of 37,956 draws (measured 2026-12-20), about a minute of stream,
 * so 50 seeds of it are not 50 samples.
 *
 * The strengths were set before any detection was run: ① is scenario AR's drop (agent pass 0.95 → 0.70),
 * ② and ④ lower the pooled pass rate by as much as ① does (so the live view has the same reason to fire
 * and only the place of the failures differs), ③ is scenario RC's burst (2 s, agent pass 0.20).
 */

import { mulberry32 } from "./calibration.js";
import { MockStreamGenerator, type TestEvent } from "./mock-stream-generator.js";
import { testEventExtractor } from "./testor-adapter.js";

export type PlantKind = "agent" | "domain" | "burst" | "cell" | "control";

export const PLANT_KINDS: readonly PlantKind[] = ["agent", "domain", "burst", "cell", "control"];

export interface PlantShape {
  /** The planted cell: the group_by keys that name it, and their values. */
  cell: Readonly<Record<string, string>>;
  durationMs: number;
  /** Share of the cell's passing results turned into failures. */
  flip: number;
}

/** AR's regression as a flip share: agent-C's pass rate 0.95 → 0.70. */
const AR_FLIP = 1 - 0.70 / 0.95;
/** What ① takes off the pooled pass rate: one agent of four, 0.95 pass. */
const POOLED_DROP = 0.25 * 0.95 * AR_FLIP;
/** Counted on 200,000 generated events (mulberry32 seed 12345): share of the stream, and mean value, of a cell. */
const AUTH = { share: 0.397, mean: 0.949 };
const AGENT_C_AUTH = { share: 0.127, mean: 0.956 };

export const PLANT_SHAPES: Readonly<Record<Exclude<PlantKind, "control">, PlantShape>> = {
  agent: { cell: { agentId: "agent-C" }, durationMs: 20_000, flip: AR_FLIP },
  domain: { cell: { domain: "auth" }, durationMs: 20_000, flip: POOLED_DROP / (AUTH.share * AUTH.mean) },
  burst: { cell: { agentId: "agent-C" }, durationMs: 2_000, flip: 1 - 0.20 / 0.95 },
  cell: { cell: { agentId: "agent-C", domain: "auth" }, durationMs: 20_000, flip: POOLED_DROP / (AGENT_C_AUTH.share * AGENT_C_AUTH.mean) },
};

/** The truth of one planted run: the cell and the half-open time span [fromMs, toMs). */
export interface PlantTruth {
  cell: Readonly<Record<string, string>>;
  fromMs: number;
  toMs: number;
}

/** Virtual start of every run, on the 10 s grid. */
export const C55_T0 = 1_800_000_000_000;
export const EVENTS_PER_SECOND = 50;
/** Before this the live view has no full reference (3 windows of 10 s each side); nothing is asked. */
export const WARMUP_MS = 60_000;
/** A plant starts at WARMUP_MS plus a seeded offset within one coarse window, so it does not sit on the grid. */
const ONSET_SPREAD_MS = 10_000;
/** How long a planted run goes on after its plant ends: longer than the live view's 30 s span. */
const TAIL_MS = 40_000;
/** The control runs longer, so enough replays happen by chance to read a false-alarm rate from. */
export const CONTROL_OBSERVE_MS = 600_000;

export interface PlantedStream {
  events: TestEvent[];
  /** Absent for the control. */
  truth?: PlantTruth;
  /** Virtual end of the run. */
  endMs: number;
}

/** The events of one seed with one plant (or none), in ts order. Same arguments, same events. */
export function plantedStream(seed: number, kind: PlantKind): PlantedStream {
  if (!Number.isInteger(seed) || seed < 1) throw new RangeError(`seed must be a positive integer, got ${seed}`);
  // Its own rng: drawing from the generator's would move the base stream.
  const plantRng = mulberry32(seed + 1_000_003);
  const onset = C55_T0 + WARMUP_MS + Math.floor(plantRng() * ONSET_SPREAD_MS);
  const shape = kind === "control" ? undefined : PLANT_SHAPES[kind];
  const truth = shape === undefined ? undefined : { cell: shape.cell, fromMs: onset, toMs: onset + shape.durationMs };
  const endMs = truth === undefined ? C55_T0 + WARMUP_MS + CONTROL_OBSERVE_MS : truth.toMs + TAIL_MS;

  let now = C55_T0;
  const events: TestEvent[] = [];
  const generator = new MockStreamGenerator({ rng: mulberry32(seed), clockFn: () => now });
  generator.onEvent((event) => {
    if (truth !== undefined && event.result === "pass" && inCell(event, truth) && plantRng() < shape!.flip) {
      events.push({ ...event, result: "fail" });
    } else {
      events.push(event);
    }
  });
  const step = 1000 / EVENTS_PER_SECOND;
  for (now = C55_T0; now < endMs; now += step) generator.singleTick();
  return { events, ...(truth !== undefined ? { truth } : {}), endMs };
}

/** In the span and in the cell, read through the keys the pipeline itself groups by. */
export function inCell(event: TestEvent, truth: PlantTruth): boolean {
  if (event.ts < truth.fromMs || event.ts >= truth.toMs) return false;
  const keys = testEventExtractor(event, event.$schema)!.keys!;
  return Object.entries(truth.cell).every(([k, v]) => keys[k] === v);
}
