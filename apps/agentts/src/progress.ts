// progress — streaming trap output (backlog slice 15).
//
// A trap that opts in with `stream: true` (exec / job) emits its
// output WHILE it runs, as `trap-progress` events appended to the
// run's journal (the source of truth) — not after it settles.
// `agentts subscribe <runId>` tails those events live, replays
// them after the fact, and resumes from a seq cursor
// (`--after N`) across processes: the journal file is the stream,
// so a subscriber that dies, or a driver that is killed
// mid-stream, loses nothing already emitted and duplicates
// nothing on resume. The terminal trap result is byte-identical
// to the non-streaming path — progress is a side channel, never
// part of the result.
//
// Why a runner process: the host drive loop is synchronous
// (adapter.answer blocks in spawnSync), so the driver cannot read
// a child's pipe while it waits. The adapter instead spawnSyncs
// src/stream-runner.ts, which spawns the real command, pipes its
// stdout/stderr line by line into the journal as the lines
// arrive, and writes the exact terminal capture to a result file
// for the adapter. The driver stays blocked; the runner does the
// streaming concurrently. The command itself never sees the
// journal path — it cannot forge progress or lifecycle events.
//
// Caps (hostile output must not bloat the journal unboundedly):
// at most MAX_PROGRESS_EVENTS_PER_TRAP progress events per trap,
// each line truncated to MAX_PROGRESS_LINE_CHARS (named
// `truncated: true` + `lineChars`). Lines past the cap are
// counted and named once in a `trap-progress-dropped` event at
// trap end. The terminal stdout/stderr are NOT capped by these —
// they keep the adapter's existing capture bound, exact.

import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const MAX_PROGRESS_EVENTS_PER_TRAP = 512;
export const MAX_PROGRESS_LINE_CHARS = 4096;
/** Worker stderr protocol prefix for job progress (direct
 * adapter): a worker line `agentts-progress: <text-or-JSON>` is
 * consumed as a progress event (stream "progress", `data` when
 * the payload parses as JSON, else `line`) and is NOT part of
 * the worker's terminal stderr. Any other stderr line streams
 * as stream "stderr" and stays in the terminal stderr exact. */
export const PROGRESS_LINE_PREFIX = "agentts-progress:";

export type ProgressStream = "stdout" | "stderr" | "progress";

export interface TrapProgressEvent {
  event: "trap-progress";
  runId: string;
  trapId: string;
  ordinal: number;
  type: string;
  /** 1-based sequence within the run's progress stream
   * (trap-progress + trap-progress-dropped share the sequence);
   * the subscribe resume cursor. */
  seq: number;
  stream: ProgressStream;
  line?: string;
  data?: unknown;
  truncated?: true;
  lineChars?: number;
  wallTs: string;
}

export interface TrapProgressDroppedEvent {
  event: "trap-progress-dropped";
  runId: string;
  trapId: string;
  ordinal: number;
  type: string;
  seq: number;
  dropped: number;
  cap: number;
  wallTs: string;
}

export type ProgressEvent = TrapProgressEvent | TrapProgressDroppedEvent;

/** Shape check for one journal line claiming to be a progress
 * event for `runId`. Anything else — forged, corrupt, or from
 * another run — is not a progress event and the subscriber
 * names it corrupt instead of emitting it. */
export function isProgressEvent(v: unknown, runId: string): v is ProgressEvent {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const e = v as Record<string, unknown>;
  if (e.runId !== runId) return false;
  if (typeof e.trapId !== "string" || !e.trapId) return false;
  if (typeof e.ordinal !== "number" || !Number.isInteger(e.ordinal) || e.ordinal < 0) return false;
  if (typeof e.type !== "string" || !e.type) return false;
  if (typeof e.seq !== "number" || !Number.isInteger(e.seq) || e.seq < 1) return false;
  if (typeof e.wallTs !== "string" || !e.wallTs) return false;
  if (e.event === "trap-progress-dropped") {
    return (
      typeof e.dropped === "number" && Number.isInteger(e.dropped) && e.dropped > 0 &&
      typeof e.cap === "number" && Number.isInteger(e.cap) && e.cap > 0
    );
  }
  if (e.event !== "trap-progress") return false;
  if (e.stream !== "stdout" && e.stream !== "stderr" && e.stream !== "progress") return false;
  if (e.line !== undefined && typeof e.line !== "string") return false;
  if (e.line === undefined && e.data === undefined) return false;
  if (typeof e.line === "string" && e.line.length > MAX_PROGRESS_LINE_CHARS) return false;
  return true;
}

/** Count the progress events already in a journal file — the
 * next seq is count + 1. Tolerant: corrupt lines are skipped
 * (they are quarantined by the journal reader, never counted
 * as progress), a missing file counts zero. */
export function countProgressEvents(journalPath: string, runId: string): number {
  let raw: string;
  try {
    raw = fs.readFileSync(journalPath, "utf8");
  } catch {
    return 0;
  }
  let n = 0;
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      if (isProgressEvent(JSON.parse(line), runId)) n++;
    } catch {
      /* corrupt line: not progress */
    }
  }
  return n;
}

export interface ProgressRead {
  /** Valid progress events with seq > after, in journal order. */
  events: ProgressEvent[];
  /** Named problems, in journal order: corrupt lines and
   * seq mismatches. A problem never stops the stream. */
  problems: { event: "subscribe-corrupt"; runId: string; detail: string }[];
  /** Highest valid seq seen (0 when none) — the resume cursor. */
  lastSeq: number;
  /** Total valid progress events in the journal. */
  total: number;
  /** A trailing partial line (writer mid-append, or a killed
   * writer's torn tail). Not consumed as an event. */
  partial: boolean;
}

/** Read a run's progress stream from its journal file. Pure
 * file read — safe from any process, any time (live tail,
 * replay after terminal, cross-shift after a kill). Seq is
 * validated against journal order: a progress-shaped line whose
 * seq is not the expected next seq is named corrupt and skipped
 * (the next legit event still matches), so a forged or torn
 * line cannot inject or renumber the stream. */
export function readProgress(journalPath: string, runId: string, after = 0): ProgressRead {
  const out: ProgressRead = { events: [], problems: [], lastSeq: 0, total: 0, partial: false };
  let raw: string;
  try {
    raw = fs.readFileSync(journalPath, "utf8");
  } catch {
    return out;
  }
  const lines = raw.split("\n");
  // A file not ending in \n has a partial tail line.
  if (raw.length > 0 && !raw.endsWith("\n")) out.partial = true;
  let expected = 1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (out.partial && i === lines.length - 1) continue; // torn tail, not an event
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // Only progress-claiming corruption is the subscriber's
      // business; other corrupt journal lines are quarantined
      // by the journal reader (BRA-77) and named there.
      if (line.includes("trap-progress")) {
        out.problems.push({
          event: "subscribe-corrupt",
          runId,
          detail: `journal line ${i + 1} claims trap-progress but does not parse — skipped, stream continues`,
        });
      }
      continue;
    }
    const ev = parsed as Record<string, unknown>;
    if (ev?.event !== "trap-progress" && ev?.event !== "trap-progress-dropped") continue;
    if (!isProgressEvent(parsed, runId)) {
      out.problems.push({
        event: "subscribe-corrupt",
        runId,
        detail: `journal line ${i + 1} is a malformed ${String(ev.event)} event (wrong run or bad shape) — skipped, stream continues`,
      });
      continue;
    }
    if (parsed.seq !== expected) {
      out.problems.push({
        event: "subscribe-corrupt",
        runId,
        detail: `journal line ${i + 1} progress seq ${parsed.seq} != expected ${expected} — skipped, stream continues`,
      });
      continue;
    }
    expected++;
    out.total++;
    out.lastSeq = parsed.seq;
    if (parsed.seq > after) out.events.push(parsed);
  }
  return out;
}

// ------------------------------------------------------------ runner client

export interface StreamRunSpec {
  cmd: string;
  args: string[];
  cwd: string;
  /** "exec": stream stdout + stderr lines, terminal capture
   * exact. "job": stream stderr (protocol lines as progress),
   * stdout is the result channel and is not streamed. */
  mode: "exec" | "job";
  journalPath: string;
  runId: string;
  trapId: string;
  ordinal: number;
  type: string;
  timeoutMs?: number;
  /** Heartbeat bound (trap-timeouts slice): kill the child
   * when no progress line has arrived for this long (from
   * spawn, then from each emitted line). The result names
   * heartbeatMissed + the observed gap; the host parks the
   * run held instead of delivering the partial capture. */
  heartbeatMs?: number;
  /** Slice 18: exact child env (host-computed: declared
   * secret host vars stripped, injected secrets present).
   * The runner spawns the command with it; absent = inherit
   * (contexts built outside the host). */
  env?: Record<string, string>;
  /** Terminal capture bound per stream (bytes). */
  maxBufferBytes: number;
}

export interface StreamRunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** Spawn failure / timeout / capture overflow, named. */
  error?: string;
  timedOut?: boolean;
  /** Heartbeat bound lapsed with no progress line: the
   * child was killed for silence, not for running long.
   * gapMs is the observed silence; lastSignalAt the last
   * progress line's instant, or null when none arrived. */
  heartbeatMissed?: { gapMs: number; lastSignalAt: string | null };
  progressCount: number;
  dropped: number;
}

function runnerPath(): string {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const candidates = [
    path.join(here, "stream-runner.ts"),
    // Scratch-copy layouts (run.sh copies src/): the runner sits
    // next to this file there too; the repo fallback covers a
    // plugin-only copy.
    path.resolve(here, "..", "..", "agentts-repo", "apps", "agentts", "src", "stream-runner.ts"),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error(`stream runner not found (tried ${candidates.join(", ")}) — streaming trap cannot start`);
}

/** Run a command through the stream runner, synchronously (the
 * adapter contract), while the runner streams progress events
 * into the journal live. The exact terminal capture comes back
 * through a result file (stdout can be megabytes; argv/stdout
 * of the runner itself stay tiny). */
export function runStreaming(spec: StreamRunSpec): StreamRunResult {
  const resultFile = path.join(
    os.tmpdir(),
    `.agentts-stream-result-${crypto.randomUUID()}.json`,
  );
  try {
    const r = spawnSync("/opt/hatch-image/bin/bun", [runnerPath()], {
      ...(spec.env ? { env: spec.env } : {}),
      encoding: "utf8",
      input: JSON.stringify({ ...spec, resultFile }),
      maxBuffer: 4 * 1024 * 1024,
    });
    if (r.error) {
      throw new Error(`stream runner failed to spawn for trap ${spec.trapId}: ${String(r.error)}`);
    }
    let raw: string;
    try {
      raw = fs.readFileSync(resultFile, "utf8");
    } catch {
      throw new Error(
        `stream runner for trap ${spec.trapId} exited ${r.status ?? "?"} without a result ` +
          `(stderr: ${(r.stderr ?? "").trim().slice(0, 300) || "none"}) — the trap did not settle`,
      );
    }
    return JSON.parse(raw) as StreamRunResult;
  } finally {
    try {
      fs.unlinkSync(resultFile);
    } catch {
      /* runner never wrote it, or already cleaned */
    }
  }
}
