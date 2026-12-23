#!/usr/bin/env bun
// stream-runner — the streaming trap's child process (slice 15).
//
// Spawned synchronously by an adapter (runStreaming in
// progress.ts) because the host drive loop cannot read pipes
// while it blocks. This process spawns the real command, pipes
// its output line by line into the run journal as
// `trap-progress` events AS THE LINES ARRIVE (live — a
// subscriber tailing the journal sees them mid-trap), and
// writes the exact terminal capture to the result file.
//
// Spec arrives as JSON on stdin (see StreamRunSpec). The
// command never sees the journal path or the spec — argv and
// cwd are exactly what the non-streaming spawnSync path passes,
// so it cannot forge progress/lifecycle events and its terminal
// stdout/stderr/exitCode are unchanged.
//
// Modes:
//  - exec: stdout lines stream as stream "stdout", stderr
//    lines as "stderr"; both captures exact, partial final
//    line included in capture and emitted as a last event.
//  - job: stdout is the result channel (not streamed); stderr
//    lines starting with PROGRESS_LINE_PREFIX are consumed as
//    progress events (stream "progress") and removed from the
//    terminal stderr; other stderr lines stream as "stderr"
//    and stay in the capture exact.

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import {
  MAX_PROGRESS_EVENTS_PER_TRAP,
  MAX_PROGRESS_LINE_CHARS,
  PROGRESS_LINE_PREFIX,
  countProgressEvents,
  type StreamRunSpec,
} from "./progress";

interface Spec extends StreamRunSpec {
  resultFile: string;
}

const spec = JSON.parse(fs.readFileSync(0, "utf8")) as Spec;

let seq = countProgressEvents(spec.journalPath, spec.runId);
let emitted = 0;
let dropped = 0;

function appendEvent(ev: Record<string, unknown>): void {
  seq++;
  const line = JSON.stringify({ ...ev, seq, wallTs: new Date().toISOString() }) + "\n";
  fs.appendFileSync(spec.journalPath, line);
}

function emitProgress(stream: "stdout" | "stderr" | "progress", text: string, data?: unknown): void {
  noteSignal();
  if (emitted >= MAX_PROGRESS_EVENTS_PER_TRAP) {
    dropped++;
    return;
  }
  emitted++;
  const base = {
    event: "trap-progress",
    runId: spec.runId,
    trapId: spec.trapId,
    ordinal: spec.ordinal,
    type: spec.type,
    stream,
  };
  if (data !== undefined) {
    // Structured progress payload: bounded by the same line cap
    // on its serialized form; an over-cap payload degrades to a
    // truncated line, named — never an unbounded journal event.
    const serialized = JSON.stringify(data) ?? "null";
    if (serialized.length <= MAX_PROGRESS_LINE_CHARS) {
      appendEvent({ ...base, data });
      return;
    }
    appendEvent({
      ...base,
      line: serialized.slice(0, MAX_PROGRESS_LINE_CHARS),
      truncated: true,
      lineChars: serialized.length,
    });
    return;
  }
  if (text.length > MAX_PROGRESS_LINE_CHARS) {
    appendEvent({
      ...base,
      line: text.slice(0, MAX_PROGRESS_LINE_CHARS),
      truncated: true,
      lineChars: text.length,
    });
  } else {
    appendEvent({ ...base, line: text });
  }
}

/** Incremental line splitter over a byte stream. Lines are
 * emitted without the trailing \n (a trailing \r is stripped
 * for display; the capture keeps every byte exact). */
class LineFeed {
  private buf = "";
  constructor(private onLine: (line: string) => void) {}
  push(chunk: string): void {
    this.buf += chunk;
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, "");
      this.buf = this.buf.slice(i + 1);
      this.onLine(line);
    }
  }
  /** Flush a partial final line (no trailing newline). */
  end(): void {
    if (this.buf.length > 0) {
      this.onLine(this.buf.replace(/\r$/, ""));
      this.buf = "";
    }
  }
}

const stdoutChunks: Buffer[] = [];
const stderrChunks: Buffer[] = [];
let stdoutBytes = 0;
let stderrBytes = 0;
let overflow: string | null = null;
let spawnError: string | null = null;
let timedOut = false;

// Job mode: terminal stderr is rebuilt without protocol lines.
// Every stderr line (with its newline when present) is kept
// verbatim unless it is a protocol line. The partial tail is
// handled at end: kept verbatim unless protocol.
let jobStderrKept = "";

const child = spawn(spec.cmd, spec.args, {
  ...(spec.env ? { env: spec.env } : {}),
  cwd: spec.cwd,
  shell: false,
  // Own process group: a bound kill must take the whole tree
  // (sh's sleep grandchild otherwise orphans, holds the pipes,
  // and delays close until it exits — past the bound).
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});

let killTimer: ReturnType<typeof setTimeout> | null = null;
function killChild(): void {
  const group = (sig: NodeJS.Signals): void => {
    try {
      if (child.pid) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch {
      try { child.kill(sig); } catch { /* already gone */ }
    }
  };
  group("SIGTERM");
  setTimeout(() => group("SIGKILL"), 1000).unref();
}
if (spec.timeoutMs && spec.timeoutMs > 0) {
  killTimer = setTimeout(() => {
    timedOut = true;
    killChild();
  }, spec.timeoutMs);
}

// Heartbeat bound (trap-timeouts slice): silence is the
// signal that never came. The clock starts at spawn and
// resets on every emitted progress line; a lapse kills the
// child and names heartbeatMissed in the result — the host
// parks the run held, it does not deliver a partial capture
// as if the trap had settled. Dropped (over-cap) lines still
// count as signals: the trap is talking, the journal cap is
// a separate bound.
let heartbeatMissed: { gapMs: number; lastSignalAt: string | null } | null = null;
let lastSignalMs = Date.now();
let lastSignalAt: string | null = null;
let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
function armHeartbeat(): void {
  if (!spec.heartbeatMs || spec.heartbeatMs <= 0 || heartbeatMissed) return;
  if (heartbeatTimer) clearTimeout(heartbeatTimer);
  heartbeatTimer = setTimeout(() => {
    heartbeatMissed = { gapMs: Date.now() - lastSignalMs, lastSignalAt };
    killChild();
  }, spec.heartbeatMs);
}
function noteSignal(): void {
  lastSignalMs = Date.now();
  lastSignalAt = new Date(lastSignalMs).toISOString();
  armHeartbeat();
}
armHeartbeat();

const stdoutDecoder = new StringDecoder("utf8");
const stderrDecoder = new StringDecoder("utf8");
const stdoutFeed = new LineFeed((line) => {
  if (spec.mode === "exec") emitProgress("stdout", line);
});
const stderrFeed = new LineFeed((line) => {
  if (spec.mode === "job" && line.startsWith(PROGRESS_LINE_PREFIX)) {
    const payload = line.slice(PROGRESS_LINE_PREFIX.length).trim();
    let data: unknown;
    try {
      data = JSON.parse(payload);
    } catch {
      data = undefined;
    }
    emitProgress("progress", payload, data);
    return;
  }
  emitProgress("stderr", line);
});

child.stdout.on("data", (chunk: Buffer) => {
  stdoutBytes += chunk.length;
  if (stdoutBytes > spec.maxBufferBytes && !overflow) {
    overflow = `stdout exceeded ${spec.maxBufferBytes} bytes (capture bound)`;
    killChild();
    return;
  }
  stdoutChunks.push(chunk);
  stdoutFeed.push(stdoutDecoder.write(chunk));
});
child.stderr.on("data", (chunk: Buffer) => {
  stderrBytes += chunk.length;
  if (stderrBytes > spec.maxBufferBytes && !overflow) {
    overflow = `stderr exceeded ${spec.maxBufferBytes} bytes (capture bound)`;
    killChild();
    return;
  }
  if (spec.mode === "exec") {
    stderrChunks.push(chunk);
    stderrFeed.push(stderrDecoder.write(chunk));
  } else {
    // Job mode needs line-level keep/strip; feed the splitter
    // and rebuild kept stderr from raw text minus protocol
    // lines. Track raw text and strip at the end instead —
    // simpler and exact for the partial tail.
    stderrChunks.push(chunk);
    stderrFeed.push(stderrDecoder.write(chunk));
  }
});
child.on("error", (e) => {
  spawnError = String(e);
});
child.on("close", (status) => {
  if (killTimer) clearTimeout(killTimer);
  if (heartbeatTimer) clearTimeout(heartbeatTimer);
  stdoutFeed.push(stdoutDecoder.end());
  stderrFeed.push(stderrDecoder.end());
  stdoutFeed.end();
  stderrFeed.end();
  if (dropped > 0) {
    appendEvent({
      event: "trap-progress-dropped",
      runId: spec.runId,
      trapId: spec.trapId,
      ordinal: spec.ordinal,
      type: spec.type,
      dropped,
      cap: MAX_PROGRESS_EVENTS_PER_TRAP,
    });
  }
  let stderr = Buffer.concat(stderrChunks).toString("utf8");
  if (spec.mode === "job") {
    // Remove protocol lines exact: split keeping terminators.
    jobStderrKept = stderr
      .split(/(?<=\n)/)
      .filter((part) => !part.replace(/\r?\n$/, "").startsWith(PROGRESS_LINE_PREFIX))
      .join("");
    stderr = jobStderrKept;
  }
  const result = {
    stdout: Buffer.concat(stdoutChunks).toString("utf8"),
    stderr,
    exitCode: status ?? 1,
    ...(spawnError ? { error: spawnError } : {}),
    ...(overflow ? { error: overflow } : {}),
    ...(timedOut ? { timedOut: true, error: `timed out after ${spec.timeoutMs}ms` } : {}),
    ...(heartbeatMissed ? { heartbeatMissed } : {}),
    progressCount: emitted,
    dropped,
  };
  fs.writeFileSync(spec.resultFile, JSON.stringify(result));
});
