/**
 * Append-only log of ClaudeBrain's deliberations (ROADMAP C45).
 *
 * `ClaudeBrain` keeps its deliberations in memory (`DeliberationRecord`), per scenario, without the
 * prompt — so once the process ends nothing it said can be read again, and a question like "with this
 * lens gate, how many of those proposals would have been refused?" costs a new run and a new bill.
 * With `LIGHTHOUSE_BRAIN_LOG=<path>` every deliberation that came back (`onDeliberation`) is written
 * here as one JSON line: the prompt, the raw answer, the stop reason, the decisions as parsed then,
 * the error, and whether a reset discarded it. `replayBrainLog` puts the recorded answers through any
 * `replayScope` / `lensGate` again with no API call.
 *
 * Same discipline as `ingest-log.ts`: each line is fsynced (this machine ends abnormally), an
 * unterminated last line is cut off and reported, and a damaged line anywhere else refuses the load.
 * A failed write is reported through `onError` and counted, never dropped in silence.
 */

import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, truncateSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { BrainDecision, BrainDecisionType, DecisionReversibility } from "./brain-adapter.js";
import { emptyReversibilityTally, reversibilityOf } from "./brain-adapter.js";
import type { DeliberationTrace } from "./claude-brain.js";
import { parseBrainAnswer } from "./claude-brain.js";
import type { QObserveParams } from "./q-registry.js";
import { validateObserveParams } from "./lens.js";

export const BRAIN_LOG_VERSION = 1;

/** One line of the log. */
export interface BrainLogRecord extends DeliberationTrace {
  version: typeof BRAIN_LOG_VERSION;
  /** Wall-clock ms when the line was written. */
  recordedAt: number;
}

export interface BrainLogLoad {
  records: BrainLogRecord[];
  /** Bytes of an unterminated last line that were cut off the file (0 when none). */
  droppedTailBytes: number;
}

/**
 * Reads `LIGHTHOUSE_BRAIN_LOG`. Unset or empty = no log. Only `BRAIN_MODE=claude` / `curated` deliberates, and it
 * runs only on the mock source; with anything else the log would be read by nothing, so the boot
 * refuses it rather than leave an empty file that looks like a quiet model.
 */
export function parseBrainLogPath(raw: string | undefined, brainMode: string, source: string): string | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  if (brainMode !== "claude" && brainMode !== "curated") {
    throw new Error(`LIGHTHOUSE_BRAIN_LOG records ClaudeBrain's deliberations and is read only with BRAIN_MODE=claude or curated, got BRAIN_MODE=${brainMode}`);
  }
  if (source !== "mock") {
    throw new Error(`LIGHTHOUSE_BRAIN_LOG needs BRAIN_MODE=${brainMode}, which runs only with LIGHTHOUSE_SOURCE=mock, got LIGHTHOUSE_SOURCE=${source}`);
  }
  return raw.trim();
}

function checkRecord(raw: unknown, lineNo: number, path: string): BrainLogRecord {
  const fail = (why: string): never => {
    throw new Error(`${path}:${lineNo}: not a brain log record (${why})`);
  };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) fail("not an object");
  const r = raw as Record<string, unknown>;
  if (r.version !== BRAIN_LOG_VERSION) fail(`version ${String(r.version)}`);
  for (const k of ["recordedAt", "snapshotTs", "latencyMs", "rejected"] as const) {
    if (typeof r[k] !== "number" || !Number.isFinite(r[k])) fail(k);
  }
  for (const k of ["replayScope", "prompt", "rawAnswer"] as const) {
    if (typeof r[k] !== "string") fail(k);
  }
  if (typeof r.unparseable !== "boolean") fail("unparseable");
  if (typeof r.discarded !== "boolean") fail("discarded");
  if (!Array.isArray(r.decisions)) fail("decisions");
  if (r.error !== undefined && typeof r.error !== "string") fail("error");
  if (r.outOfChannel !== undefined && (typeof r.outOfChannel !== "number" || !Number.isFinite(r.outOfChannel))) fail("outOfChannel");
  if (r.allowedTypes !== undefined && (!Array.isArray(r.allowedTypes) || r.allowedTypes.some((t) => typeof t !== "string"))) fail("allowedTypes");
  if (r.span !== undefined) {
    const sp = r.span as Record<string, unknown> | null;
    if (typeof sp !== "object" || sp === null || typeof sp.fromTs !== "number" || typeof sp.toTs !== "number") fail("span");
  }
  return raw as BrainLogRecord;
}

export interface BrainLogOptions {
  /** Called when a write fails. The deliberation goes on; the gap is reported and counted. */
  onError?: (err: Error) => void;
  clockFn?: () => number;
}

export interface BrainLogStatus {
  path: string;
  /** Lines written by this process. */
  written: number;
  /** Writes that failed in this process (each reported through onError). */
  writeFailures: number;
}

export class BrainLog {
  private written = 0;
  private writeFailures = 0;
  private readonly onError?: (err: Error) => void;
  private readonly clockFn: () => number;

  constructor(readonly path: string, opts: BrainLogOptions = {}) {
    this.onError = opts.onError;
    this.clockFn = opts.clockFn ?? Date.now;
  }

  /**
   * Reads every record in file order. A missing file is an empty log. An unterminated last line is
   * cut off the file, so the next append starts on a clean line.
   */
  load(): BrainLogLoad {
    if (!existsSync(this.path)) return { records: [], droppedTailBytes: 0 };
    const buf = readFileSync(this.path);
    const keep = buf.lastIndexOf(0x0a) + 1;
    const droppedTailBytes = buf.length - keep;
    if (droppedTailBytes > 0) truncateSync(this.path, keep);
    const lines = buf.subarray(0, keep).toString("utf-8").split("\n");
    const records: BrainLogRecord[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.trim() === "") continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (err) {
        throw new Error(`${this.path}:${i + 1}: unreadable line (${err instanceof Error ? err.message : String(err)})`);
      }
      records.push(checkRecord(parsed, i + 1, this.path));
    }
    return { records, droppedTailBytes };
  }

  /** Writes one deliberation as a line and forces it to disk before returning. Throws on failure. */
  append(trace: DeliberationTrace): BrainLogRecord {
    const record: BrainLogRecord = { version: BRAIN_LOG_VERSION, recordedAt: this.clockFn(), ...trace };
    mkdirSync(dirname(this.path), { recursive: true });
    const fd = openSync(this.path, "a");
    try {
      writeSync(fd, JSON.stringify(record) + "\n");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    this.written++;
    return record;
  }

  /**
   * `append` for the live path (ClaudeBrain's `onDeliberation`): a failure is counted and reported
   * through `onError` instead of thrown. Returns whether the line was written.
   */
  record(trace: DeliberationTrace): boolean {
    try {
      this.append(trace);
      return true;
    } catch (err) {
      this.writeFailures++;
      this.onError?.(err instanceof Error ? err : new Error(String(err)));
      return false;
    }
  }

  status(): BrainLogStatus {
    return { path: this.path, written: this.written, writeFailures: this.writeFailures };
  }
}

// ── Offline replay ──────────────────────────────────────────────────────────

export interface BrainLogReplayOptions {
  /** Scope a replayRequest is written against. Defaults to each record's own. */
  replayScope?: string;
  /** The rulebook a proposed lens must pass. Defaults to lens.ts's `validateObserveParams`. */
  lensGate?: (lens: QObserveParams) => void;
  /** Also re-parse answers a reset() discarded. Default false: they were about a stream that ended. */
  includeDiscarded?: boolean;
}

/** Counts over one side of the comparison (as recorded, or as re-parsed). */
export interface BrainLogTally {
  decisions: number;
  rejected: number;
  /** Of `rejected`, types the record's plan did not allow (C46). */
  outOfChannel: number;
  unparseable: number;
  byType: Partial<Record<BrainDecisionType, number>>;
  byReversibility: Record<DecisionReversibility, number>;
}

export interface BrainLogReplayEntry {
  /** Index into the records handed in. */
  index: number;
  snapshotTs: number;
  decisions: BrainDecision[];
  rejected: number;
  outOfChannel: number;
  unparseable: boolean;
  /** Re-parsed minus recorded, per entry. */
  rejectedDelta: number;
}

export interface BrainLogReplay {
  /** Records re-parsed. */
  replayed: number;
  /** Records with no answer to parse (the call failed). */
  skippedErrors: number;
  /** Records a reset discarded and `includeDiscarded` left out. */
  skippedDiscarded: number;
  /** The same records' counts as written at the time. */
  recorded: BrainLogTally;
  /** And as this replay parsed them. */
  replay: BrainLogTally;
  entries: BrainLogReplayEntry[];
}

function emptyTally(): BrainLogTally {
  return { decisions: 0, rejected: 0, outOfChannel: 0, unparseable: 0, byType: {}, byReversibility: emptyReversibilityTally() };
}

function addTo(t: BrainLogTally, decisions: readonly BrainDecision[], rejected: number, outOfChannel: number, unparseable: boolean): void {
  t.decisions += decisions.length;
  t.rejected += rejected;
  t.outOfChannel += outOfChannel;
  if (unparseable) t.unparseable++;
  for (const d of decisions) {
    t.byType[d.type] = (t.byType[d.type] ?? 0) + 1;
    t.byReversibility[reversibilityOf(d)]++;
  }
}

/**
 * Puts recorded answers through `parseBrainAnswer` again under another scope or lens gate, with no
 * API call: the answer text is the record, only the reading of it changes. Returns the recorded and
 * re-parsed counts side by side so a gate change shows up as a difference, not as a new run.
 */
export function replayBrainLog(records: readonly BrainLogRecord[], opts: BrainLogReplayOptions = {}): BrainLogReplay {
  const lensGate = opts.lensGate ?? validateObserveParams;
  const out: BrainLogReplay = {
    replayed: 0,
    skippedErrors: 0,
    skippedDiscarded: 0,
    recorded: emptyTally(),
    replay: emptyTally(),
    entries: [],
  };
  records.forEach((r, index) => {
    if (r.error !== undefined) { out.skippedErrors++; return; }
    if (r.discarded && opts.includeDiscarded !== true) { out.skippedDiscarded++; return; }
    // Read the answer as the deliberation did (C46): the same allowed types, the same span.
    const parsed = parseBrainAnswer(r.rawAnswer, opts.replayScope ?? r.replayScope, lensGate, {
      ...(r.allowedTypes !== undefined ? { allowedTypes: r.allowedTypes } : {}),
      ...(r.span !== undefined ? { span: r.span } : {}),
    });
    out.replayed++;
    addTo(out.recorded, r.decisions, r.rejected, r.outOfChannel ?? 0, r.unparseable);
    addTo(out.replay, parsed.decisions, parsed.rejected, parsed.outOfChannel, parsed.unparseable);
    out.entries.push({
      index,
      snapshotTs: r.snapshotTs,
      decisions: parsed.decisions,
      rejected: parsed.rejected,
      outOfChannel: parsed.outOfChannel,
      unparseable: parsed.unparseable,
      rejectedDelta: parsed.rejected - r.rejected,
    });
  });
  return out;
}
