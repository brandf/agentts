#!/usr/bin/env bun
/**
 * Tests for the verify-fix suite-step trap-cap fix (Linear BRA-217).
 *
 * verify-fix.ts:630 captured run.sh's full stdout uncapped
 * (`summaryLine = r.stdout`). A full tier-1's stdout is megabytes
 * — far over the ~60KB exec-trap stdout cap — so the old code
 * crashed the C host on resume (reproduced before the fix with a
 * stub run.sh emitting ~120KB: "C host crashed resuming
 * run-bra217-repro at run-bra217-repro/trap-2 3 times"). The fix
 * runs run.sh through suiteRunScript / scopedSuiteRunScript, which
 * redirect its stdout to a file in-shell and return only the PASS
 * summary line (full runs) or a one-line exit marker (scoped
 * runs) — the merge workflow's tier1RunScript pattern, applied in
 * place here (merge already imports from verify-fix, so importing
 * its transport back would cycle).
 *
 *   A. The inventory check passes (suite-inventory.json agrees with
 *      run.sh's section definitions on slug + tier).
 *   B. `agentts check` passes on verify-fix.ts (first-run gate).
 *   C. Pure unit checks: shellQuote, suiteRunScript /
 *      scopedSuiteRunScript shape, and the real behaviour of both
 *      scripts executed directly against a stub run.sh (bulk
 *      stdout to a file, only the small line returns; a failing
 *      run keeps its exit code and yields no PASS line).
 *   D. Two live runs through the CLI on direct, against scratch
 *      trees with a stub run.sh emitting ~120KB of stdout:
 *      D1 a full (unscoped) verify-fix run — verdict "verified",
 *      the summary matches the independent log counts, and the
 *      bulk output is on disk, not in the report; D2 a scoped
 *      run — the same for one section. The stub writes plausible
 *      section logs + .done markers so the aggregation succeeds;
 *      the workflow's own host build runs from the real
 *      durablets tree (symlinked into the scratch repo).
 *
 * Notes, stated plainly:
 * - A throwaway worker server runs on a random port and
 *   AGENTTS_WORKER_SERVER points at it before any submit: a
 *   Host's notifyEvent posts to the default port 18741 otherwise
 *   — the production server — and test events must never land
 *   there (BRA-133).
 * - The live runs' leaf execs inherit this process's env, so
 *   DQUICKTS and TMPDIR must be set (run.sh sets DQUICKTS when
 *   it runs this test; TMPDIR is set here when absent).
 * - The stub run.sh is a test double, not the real runner: it
 *   proves the transport (bulk to disk, small line back), not
 *   that run.sh itself prints a PASS line. The real-run proof is
 *   the tier-1 run in the copy, where verify-fix runs the real
 *   run.sh through the new scripts.
 *
 *   DURABLETS_HOST=<built C host> AGENTTS_DURABLETS_DIR=<durablets>
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-bra217.ts
 *   (run.sh sets DURABLETS_HOST and AGENTTS_DURABLETS_DIR and runs
 *   this in tier 1.)
 *   Exit 0 on PASS, 1 on any genuine mismatch, 137 only when the
 *   sole failure cause is kill-class exhaustion (below).
 *
 * Kill-class widening (rc137 class): a CLI child externally
 * SIGKILLed on both attempts (or a headroom refusal) used to exit
 * rc1, bypassing the section-level rc137 staged-headroom retry.
 * Now failure causes are accounted: sole-cause external-SIGKILL
 * exhaustion / headroom refusal exits 137 named KILL-CLASS
 * EXHAUSTION; any genuine FAIL exits 1. Retry headroom is
 * recurrence-raised and sustained (level 1: 2GiB/30s; level 2+:
 * 3GiB floor, 2.5GiB final floor, 60s; 600s bound, dip resets,
 * refusal by name, never below the final floor), and a section
 * attempt >1 (AGENTTS_SECTION_ATTEMPT, fallback identity suffix)
 * starts raised with fresh identities.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import {
  shellQuote,
  suiteRunScript,
  scopedSuiteRunScript,
  parseTierSummaryLine,
} from "../workflows/library/verify-fix";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const COPY_ROOT = path.resolve(ROOT, "..", "..");
const VERIFY_FIX = path.join(ROOT, "workflows", "library", "verify-fix.ts");
const WORKDIR = process.env.BRA217_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bra217-"));
fs.mkdirSync(WORKDIR, { recursive: true });
fs.mkdirSync(path.join(WORKDIR, "tmp"), { recursive: true });
if (!process.env.TMPDIR) process.env.TMPDIR = path.join(WORKDIR, "tmp");
// Section attempt (1-based): the section-level rc137 retry
// exports AGENTTS_SECTION_ATTEMPT; the identity suffix (-a2/-a3
// on the workdir) is the fallback when the env marker is absent.
// Bogus values degrade to 1, never crash the section; capped 3.
function sectionAttemptFrom(envValue: string | undefined, suffix: string): number {
  const fromEnv = Number.parseInt(envValue ?? "", 10);
  const fromSuffix = suffix.startsWith("-a") ? Number.parseInt(suffix.slice(2), 10) : 1;
  const attempt = Math.max(
    Number.isFinite(fromEnv) && fromEnv >= 1 ? fromEnv : 1,
    Number.isFinite(fromSuffix) && fromSuffix >= 1 ? fromSuffix : 1,
  );
  return Math.min(attempt, 3);
}
const ATTEMPT_SUFFIX = (() => {
  const m = path.basename(WORKDIR).match(/(-a\d+)$/);
  return m ? m[1] : "";
})();
const SECTION_ATTEMPT = sectionAttemptFrom(process.env.AGENTTS_SECTION_ATTEMPT, ATTEMPT_SUFFIX);
// Fresh identities across section attempts: attempt 1 keeps the
// historical names; attempt >1 namespaces runIds/state dir.
const IDENTITY_SUFFIX = SECTION_ATTEMPT > 1 ? `-a${SECTION_ATTEMPT}` : "";
if (SECTION_ATTEMPT > 1) {
  console.log(`bra217: section attempt ${SECTION_ATTEMPT} — external-SIGKILL retry headroom starts at the recurrence-raised requirement, identities namespaced ${IDENTITY_SUFFIX}`);
}
function legIdentity(base: string, retrySuffix: string): string {
  return `${base}${IDENTITY_SUFFIX}${retrySuffix}`;
}
const STATE_DIR = path.join(WORKDIR, `state${IDENTITY_SUFFIX}`);
fs.mkdirSync(STATE_DIR, { recursive: true });
const PORT = 21000 + Math.floor(Math.random() * 8000);
const SERVER_URL = `http://127.0.0.1:${PORT}`;
// Point this process's notifyEvent (and every CLI subprocess's) at
// the TEST server: the default port is the production server.
process.env.AGENTTS_WORKER_SERVER = SERVER_URL;

const BUN = "/opt/hatch-image/bin/bun";
const RUN_D1 = legIdentity("run-bra217-full", "");
const RUN_D2 = legIdentity("run-bra217-scoped", "");
const PASS_LINE = "PASS tier 1 (quick) — 2 sections ran, 17 OK, 1s; skipped 0 via resume, 0 by tier/selection";

const FAILURES: string[] = [];
// Failure-cause accounting: every FAIL is tagged genuine (an
// assertion about behaviour) or kill-class (a check downstream
// of an external-SIGKILL exhaustion / headroom refusal). Only an
// all-kill-class failure set with a recorded exhaustion may exit
// 137; any genuine FAIL pins exit 1.
type FailureKind = "genuine" | "kill-class";
const FAILURE_KINDS: FailureKind[] = [];
const KILL_CLASS_EXHAUSTIONS: string[] = [];
function fail(msg: string, kind: FailureKind = "genuine"): void {
  console.log(`FAIL: ${msg}`);
  FAILURES.push(msg);
  FAILURE_KINDS.push(kind);
}
function ok(msg: string): void {
  console.log(msg);
}
function check(cond: boolean, msg: string, kind: FailureKind = "genuine"): void {
  if (cond) ok(msg);
  else fail(msg, kind);
}
const KILL_CLASS_EXIT_CODE = 137;
function soleKillClassExitCode(kinds: FailureKind[], exhaustions: number): number {
  return kinds.length > 0 && exhaustions > 0 && kinds.every((k) => k === "kill-class")
    ? KILL_CLASS_EXIT_CODE
    : 1;
}
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);

// CLI-leg capture (BACKLOG 12391): a CLI child killed under drive
// load used to read as a bare rc1 with empty stderr (spawnSync
// signal/error dropped by `status ?? 1`), so the death class was
// unnameable mid-drive and downstream verdicts cascaded undefined.
// Every leg now captures signal+error+elapsed+stdout/stderr tails
// under a named bound; detail is appended to err only on
// signal/error, so clean-path text is unchanged. Retry exactly
// once, only on the external-SIGKILL signature (rc!=0, SIGKILL,
// no spawn error, elapsed strictly inside the bound — a timeout
// kill carries an error and never retries), after a bounded
// headroom wait. Check/result/queue-run legs re-enter directly
// (read-only / resume). Submit legs never blindly re-submit a
// settled runId: retry only when no queue entry exists for the
// runId (child died before enqueue, same identity safe); if an
// entry appeared during the killed attempt, the submit is proven
// by that durable evidence and RUN is reconstructed from it,
// with the kill named in err — never a fabricated success (an
// entry that already existed before the attempt proves nothing).
const CLI_TIMEOUT_MS = 900_000;
const CLI_MAX_BUFFER = 16 * 1024 * 1024;
// After an external SIGKILL, wait for recurrence-raised sustained
// memory headroom before re-entering — an immediate retry, or one
// at a merely-met floor, re-enters the same episode that killed
// the first attempt. Level 1 (first kill, section attempt 1):
// 2GiB sustained 30s, final floor 2GiB. Level 2+ (repeat kill in
// this section, or section attempt >1 — itself recurrence
// evidence): 3GiB floor, 2.5GiB final floor, 60s sustain. Bound
// 600s; a dip below the stage floor resets the sustain clock;
// expiry refuses the retry by name — never proceed below the
// final floor. Refusal/exhaustion is kill-class (exit 137 sole-
// cause), handing the section to the section-level retry.
const OOM_RETRY_POLL_MS = 5_000;
const GIB = 1024 * 1024 * 1024;
interface HeadroomRequirement {
  deadlineMs: number;
  floorBytes: number;
  finalFloorBytes: number;
  sustainMs: number;
}
function externalSigkillHeadroom(sigkillRetryIndex: number, sectionAttempt: number): HeadroomRequirement {
  const level = sigkillRetryIndex + Math.max(0, sectionAttempt - 1);
  return level <= 1
    ? { deadlineMs: 600_000, floorBytes: 2 * GIB, finalFloorBytes: 2 * GIB, sustainMs: 30_000 }
    : { deadlineMs: 600_000, floorBytes: 3 * GIB, finalFloorBytes: 2.5 * GIB, sustainMs: 60_000 };
}
type LegResult = { rc: number; out: string; err: string; signal: string | null; error?: string; elapsedMs: number; killClass?: boolean };
function legDetail(r: LegResult): string {
  const tail = (s: string) => JSON.stringify(s.slice(-300));
  return `signal=${r.signal ?? "none"} error=${r.error ?? "none"} elapsedMs=${r.elapsedMs} boundMs=${CLI_TIMEOUT_MS} stdoutTail=${tail(r.out)} stderrTail=${tail(r.err)}`;
}
function isExternalSigkill(r: LegResult): boolean {
  return r.rc !== 0 && r.signal === "SIGKILL" && !r.error && r.elapsedMs < CLI_TIMEOUT_MS;
}
function availableMemoryBytes(): number {
  try {
    const m = fs.readFileSync("/proc/meminfo", "utf8").match(/MemAvailable:\s+(\d+) kB/);
    if (m) return Number(m[1]) * 1024;
  } catch { /* fall through to freemem */ }
  return os.freemem();
}
interface HeadroomResult { waitedMs: number; met: boolean; floorBytes: number }
function waitForHeadroom(
  req: HeadroomRequirement,
  opts?: { available?: () => number; pollMs?: number },
): HeadroomResult {
  const available = opts?.available ?? availableMemoryBytes;
  const pollMs = opts?.pollMs ?? OOM_RETRY_POLL_MS;
  const started = Date.now();
  // Stages descend floor -> final floor only; never below final.
  const floors = req.floorBytes > req.finalFloorBytes
    ? [req.floorBytes, req.finalFloorBytes]
    : [req.finalFloorBytes];
  const perStage = Math.max(1, Math.ceil(req.deadlineMs / floors.length));
  for (const floorBytes of floors) {
    const stageStart = Date.now();
    // The floor must hold continuously for sustainMs; any dip
    // resets the clock — a met floor inside a killing episode is
    // not evidence the episode ended.
    let sustainedSince: number | null = null;
    for (;;) {
      const now = Date.now();
      if (available() >= floorBytes) {
        if (sustainedSince === null) sustainedSince = now;
        if (now - sustainedSince >= req.sustainMs) {
          return { waitedMs: now - started, met: true, floorBytes };
        }
      } else {
        sustainedSince = null;
      }
      if (now - stageStart >= perStage) break;
      Atomics.wait(
        new Int32Array(new SharedArrayBuffer(4)), 0, 0,
        Math.min(pollMs, Math.max(1, perStage - (now - stageStart))),
      );
    }
  }
  return { waitedMs: Date.now() - started, met: false, floorBytes: floors[floors.length - 1] };
}
// Section-wide external-SIGKILL count: a repeat kill on a later
// leg is recurrence evidence and raises that leg's headroom.
let sectionSigkills = 0;
// Wait for the raised sustained headroom after a kill; on refusal
// record the kill-class exhaustion and return the refusal note
// (null when headroom was met and the retry may proceed).
function headroomGate(label: string, first: LegResult): string | null {
  sectionSigkills++;
  const headroom = externalSigkillHeadroom(sectionSigkills, SECTION_ATTEMPT);
  console.log(`${label} RETRY: external SIGKILL (${legDetail(first)}); waiting for sustained memory headroom (floor ${headroom.floorBytes}B, final floor ${headroom.finalFloorBytes}B, sustain ${headroom.sustainMs}ms, bound ${headroom.deadlineMs}ms), then one retry`);
  const wait = waitForHeadroom(headroom);
  if (!wait.met) {
    KILL_CLASS_EXHAUSTIONS.push(
      `${label} headroom refusal after external SIGKILL (final floor ${wait.floorBytes}B sustained ${headroom.sustainMs}ms not met within ${headroom.deadlineMs}ms; first kill ${legDetail(first)})`,
    );
    console.log(`${label} RETRY: headroom refusal — final floor ${wait.floorBytes}B sustained ${headroom.sustainMs}ms not met within bound ${headroom.deadlineMs}ms (waited ${wait.waitedMs}ms, available ${availableMemoryBytes()} bytes); retry refused below floor, leg fails by name`);
    return `[capture] headroom refusal after external SIGKILL: final floor ${wait.floorBytes}B sustained ${headroom.sustainMs}ms not met within ${headroom.deadlineMs}ms; retry refused below floor\n`;
  }
  console.log(`${label} RETRY: waited ${wait.waitedMs}ms for headroom (available ${availableMemoryBytes()} bytes, floor met ${wait.floorBytes}B sustained ${headroom.sustainMs}ms); re-running`);
  return null;
}
type QueueEvidence =
  | { kind: "present"; status: string }
  | { kind: "absent" }
  | { kind: "missing" }
  | { kind: "corrupt" };
function queueEntryEvidence(stateDir: string, runId: string): QueueEvidence {
  const p = path.join(stateDir, "queue.json");
  let text: string;
  try {
    text = fs.readFileSync(p, "utf8");
  } catch {
    return { kind: "missing" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "corrupt" };
  }
  if (!Array.isArray(parsed)) return { kind: "corrupt" };
  const entry = parsed.find((e: any) => e && e.runId === runId);
  return entry ? { kind: "present", status: String(entry.status ?? "unknown") } : { kind: "absent" };
}
function argValue(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}
function runLegOnce(command: string, args: string[], opts: { cwd?: string; env?: Record<string, string | undefined>; input?: string }): LegResult {
  const started = Date.now();
  const r = spawnSync(command, args, {
    encoding: "utf8",
    cwd: opts.cwd,
    env: opts.env,
    input: opts.input,
    timeout: CLI_TIMEOUT_MS,
    maxBuffer: CLI_MAX_BUFFER,
  });
  const out = r.stdout ?? "";
  let err = r.stderr ?? "";
  const result: LegResult = {
    rc: r.status ?? 1,
    out,
    err,
    signal: r.signal ?? null,
    error: r.error ? String((r.error as any).code ?? r.error.message ?? r.error) : undefined,
    elapsedMs: Date.now() - started,
  };
  if (result.signal || result.error) {
    err += `${err && !err.endsWith("\n") ? "\n" : ""}[capture] leg death: ${legDetail(result)}\n`;
    result.err = err;
  }
  return result;
}
function capturedLeg(command: string, args: string[], opts: { cwd?: string; env?: Record<string, string | undefined>; input?: string }, retryOnSigkill: boolean): LegResult {
  const first = runLegOnce(command, args, opts);
  if (!retryOnSigkill || !isExternalSigkill(first)) return { ...first, killClass: false };
  const refusal = headroomGate(args.join(" ").slice(0, 80), first);
  if (refusal) return { ...first, err: first.err + refusal, killClass: true };
  const second = runLegOnce(command, args, opts);
  if (isExternalSigkill(second)) {
    sectionSigkills++;
    KILL_CLASS_EXHAUSTIONS.push(
      `leg external-SIGKILL budget exhausted (first kill ${legDetail(first)}; second kill ${legDetail(second)})`,
    );
    second.err += `[capture] first attempt also SIGKILLed: ${legDetail(first)}\n`;
    return { ...second, killClass: true };
  } else if (second.rc === 0) {
    second.err += `[capture] recovered after external SIGKILL on first attempt: ${legDetail(first)}\n`;
  }
  return { ...second, killClass: false };
}

function cli(args: string[]): { rc: number; out: string; err: string; killClass: boolean } {
  const opts = { cwd: ROOT, env: { ...process.env } };
  const command = [path.join(ROOT, "src", "cli.ts"), ...args];
  const runId = args[0] === "run" ? argValue(args, "--run-id") : undefined;
  const stateDir = argValue(args, "--state-dir");
  if (!runId || !stateDir) {
    const r = capturedLeg(BUN, command, opts, true);
    return { rc: r.rc, out: r.out, err: r.err, killClass: r.killClass === true };
  }
  const before = queueEntryEvidence(stateDir, runId);
  const proven = (dead: LegResult, ev: QueueEvidence, prior?: LegResult) => ({
    rc: 0,
    killClass: false,
    out: dead.out.includes(`RUN ${runId}`) ? dead.out : `RUN ${runId}\n${dead.out}`,
    err: dead.err +
      (prior ? `[capture] first attempt also SIGKILLed: ${legDetail(prior)}\n` : "") +
      `[capture] submit proven by queue entry for ${runId} (status=${ev.kind === "present" ? ev.status : ev.kind}); no re-submit\n`,
  });
  const first = runLegOnce(BUN, command, opts);
  if (!isExternalSigkill(first)) return { rc: first.rc, out: first.out, err: first.err, killClass: false };
  const afterFirst = queueEntryEvidence(stateDir, runId);
  if (before.kind !== "present" && afterFirst.kind === "present") return proven(first, afterFirst);
  if (afterFirst.kind === "corrupt" || before.kind === "present") {
    return { rc: first.rc, out: first.out, err: first.err + `[capture] no submit retry: queue evidence before=${before.kind} after=${afterFirst.kind}\n`, killClass: false };
  }
  const refusal = headroomGate(`submit ${runId}`, first);
  if (refusal) return { rc: first.rc, out: first.out, err: first.err + refusal, killClass: true };
  const second = runLegOnce(BUN, command, opts);
  if (isExternalSigkill(second)) {
    const afterSecond = queueEntryEvidence(stateDir, runId);
    if (afterSecond.kind === "present") return proven(second, afterSecond, first);
    sectionSigkills++;
    KILL_CLASS_EXHAUSTIONS.push(
      `submit ${runId} external-SIGKILL budget exhausted (first kill ${legDetail(first)}; second kill ${legDetail(second)})`,
    );
    second.err += `[capture] first attempt also SIGKILLed: ${legDetail(first)}\n`;
    return { rc: second.rc, out: second.out, err: second.err, killClass: true };
  }
  if (second.rc === 0) second.err += `[capture] recovered after external SIGKILL on first attempt: ${legDetail(first)}\n`;
  return { rc: second.rc, out: second.out, err: second.err, killClass: false };
}

function captureChecks(): void {
  // Hostile: the classifier pins every neighbouring death — only
  // the external-SIGKILL signature retries; timeout kills (error
  // set), other signals, clean exits, and at-bound elapsed do not.
  const leg = (over: Partial<LegResult>): LegResult => ({ rc: 1, out: "o-tail", err: "e-tail", signal: "SIGKILL", elapsedMs: 1000, ...over });
  const cases: Array<[LegResult, boolean]> = [
    [leg({}), true],
    [leg({ error: "ETIMEDOUT" }), false],
    [leg({ signal: "SIGTERM" }), false],
    [leg({ signal: null, rc: 1 }), false],
    [leg({ rc: 0 }), false],
    [leg({ elapsedMs: CLI_TIMEOUT_MS }), false],
    [leg({ elapsedMs: CLI_TIMEOUT_MS - 1 }), true],
  ];
  const detail = legDetail(leg({}));
  check(
    cases.every(([r, want]) => isExternalSigkill(r) === want) &&
      detail.includes("signal=SIGKILL") && detail.includes("elapsedMs=1000") &&
      detail.includes(`boundMs=${CLI_TIMEOUT_MS}`) && detail.includes("o-tail") && detail.includes("e-tail"),
    "CAPTURE OK: only the external-SIGKILL signature retries (timeout/other-signal/clean/at-bound pinned) and the death detail names signal, elapsed, bound, and both tails",
  );
  // Cross-shift: queue-entry evidence is re-read from durable
  // state — present (with status) / absent / missing / corrupt
  // are distinguished and guarded, never a crash or a guess.
  const dir = path.join(WORKDIR, "capture-cross-shift");
  fs.mkdirSync(dir, { recursive: true });
  const missing = queueEntryEvidence(path.join(dir, "no-such"), "run-x");
  fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify([{ runId: "run-x", status: "queued" }]));
  const present = queueEntryEvidence(dir, "run-x");
  const absent = queueEntryEvidence(dir, "run-y");
  fs.writeFileSync(path.join(dir, "queue.json"), "{not json");
  const corrupt = queueEntryEvidence(dir, "run-x");
  check(
    missing.kind === "missing" && present.kind === "present" && present.status === "queued" &&
      absent.kind === "absent" && corrupt.kind === "corrupt",
    "CAPTURE CROSS-SHIFT OK: queue-entry evidence re-read from durable state distinguishes present/absent/missing/corrupt (guarded)",
  );
}

// Kill-class hostile + cross-shift (+2): sole-cause exhaustion
// exits 137, any genuine FAIL exits 1; recurrence raises the
// sustained headroom; section attempt >1 starts raised with fresh
// identities; sustain resets on a dip; a below-final-floor
// availability refuses by name instead of re-entering.
function killClassChecks(): void {
  const firstKill = externalSigkillHeadroom(1, 1);
  const repeatKill = externalSigkillHeadroom(2, 1);
  const instant = waitForHeadroom(
    { ...firstKill, deadlineMs: 5_000, sustainMs: 40 },
    { available: () => firstKill.floorBytes, pollMs: 1 },
  );
  check(
    soleKillClassExitCode(["kill-class", "kill-class"], 1) === KILL_CLASS_EXIT_CODE &&
      soleKillClassExitCode(["kill-class", "genuine"], 1) === 1 &&
      soleKillClassExitCode(["genuine"], 0) === 1 &&
      soleKillClassExitCode(["kill-class"], 0) === 1 &&
      soleKillClassExitCode([], 1) === 1 &&
      firstKill.floorBytes === 2 * GIB && firstKill.finalFloorBytes === 2 * GIB &&
      firstKill.sustainMs === 30_000 && firstKill.deadlineMs === 600_000 &&
      repeatKill.floorBytes === 3 * GIB && repeatKill.finalFloorBytes === 2.5 * GIB &&
      repeatKill.sustainMs === 60_000 && repeatKill.deadlineMs === 600_000 &&
      instant.met && instant.waitedMs >= 35,
    `KILLCLASS HOSTILE OK: sole-cause kill-class exhaustion exits ${KILL_CLASS_EXIT_CODE}, any genuine FAIL exits 1; repeat kill raises headroom ${firstKill.floorBytes}B/${firstKill.sustainMs}ms sustain -> ${repeatKill.floorBytes}B/${repeatKill.sustainMs}ms sustain (final floor ${repeatKill.finalFloorBytes}B), met floor still waits the sustain window (waited ${instant.waitedMs}ms)`,
  );
  let reads = 0;
  const dipped = waitForHeadroom(
    { ...repeatKill, deadlineMs: 5_000, sustainMs: 40 },
    { available: () => (++reads === 3 ? 0 : repeatKill.floorBytes), pollMs: 1 },
  );
  const belowFinal = waitForHeadroom(
    { ...repeatKill, deadlineMs: 30, sustainMs: 5 },
    { available: () => 2_210_082_816, pollMs: 1 },
  );
  check(
    sectionAttemptFrom("2", "") === 2 &&
      sectionAttemptFrom(undefined, "-a3") === 3 &&
      sectionAttemptFrom("bogus", "") === 1 &&
      externalSigkillHeadroom(1, 2).floorBytes === repeatKill.floorBytes &&
      externalSigkillHeadroom(1, 2).sustainMs === repeatKill.sustainMs &&
      legIdentity("run-bra217-full", "-retry") !== "run-bra217-full" &&
      dipped.met && dipped.waitedMs >= 35 &&
      !belowFinal.met && belowFinal.floorBytes === repeatKill.finalFloorBytes,
    `KILLCLASS CROSS-SHIFT OK: section attempt >1 starts raised (env/suffix, bogus -> 1), retry identity fresh (${legIdentity("run-bra217-full", "-retry")}), sustain resets on dip then passes (waited ${dipped.waitedMs}ms), available 2210082816B refuses at raised final floor ${belowFinal.floorBytes}B`,
  );
}

let server: Subprocess | null = null;
/** Server-up bound: generous named finite deadline. The old 10s
 * bound expired under tier-1 load (rotation 63: two failed
 * attempts, then FLAKY pass) — same margin class as the
 * vm-recovery server-up fix. A genuinely stuck server still
 * fails, naming the bound. */
const SERVER_UP_DEADLINE_MS = 120_000;
async function startServer(): Promise<void> {
  server = spawn([BUN, path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", STATE_DIR, "--port", String(PORT)], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env },
  });
  const deadline = Date.now() + SERVER_UP_DEADLINE_MS;
  for (;;) {
    try {
      const res = await fetch(`${SERVER_URL}/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error(`bra217 server did not come up within ${SERVER_UP_DEADLINE_MS}ms`);
    await sleep(50);
  }
}
async function stopServer(): Promise<void> {
  if (!server) return;
  const s = server;
  server = null;
  try {
    s.kill(9);
  } catch { /* already dead */ }
  await s.exited;
}

/** Drive one verify-fix input through the CLI (submit + queue run +
 * result) and return the parsed result JSON, or null on a CLI failure
 * (the failure is already recorded as a check). */
function driveRun(runId: string, input: unknown): { out: Record<string, any>; killClass: boolean } | null {
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const sub = cli([
    "run", VERIFY_FIX,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", STATE_DIR,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
  ]);
  const subKind: FailureKind = sub.killClass ? "kill-class" : "genuine";
  check(sub.rc === 0, `SUBMIT OK: CLI run exits 0 for ${runId} (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`, subKind);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT OK: submit prints RUN ${runId} (got ${JSON.stringify(sub.out.slice(0, 120))})`, subKind);
  if (sub.rc !== 0) return null;
  const drive = cli(["queue", "run", "--state-dir", STATE_DIR, "--gates", "hold"]);
  const driveKind: FailureKind = sub.killClass || drive.killClass ? "kill-class" : "genuine";
  check(drive.rc === 0, `DRIVE OK: queue run exits 0 for ${runId} (got ${drive.rc}: ${(drive.out + drive.err).slice(0, 200)})`, driveKind);
  if (drive.rc !== 0) return null;
  const res = cli(["result", runId, "--state-dir", STATE_DIR]);
  const resKind: FailureKind = sub.killClass || drive.killClass || res.killClass ? "kill-class" : "genuine";
  check(res.rc === 0, `RESULT OK: result exits 0 for ${runId} (got ${res.rc}: ${(res.out + res.err).slice(0, 200)})`, resKind);
  if (res.rc !== 0) return null;
  try {
    return { out: JSON.parse(res.out) as Record<string, any>, killClass: resKind === "kill-class" };
  } catch {
    fail(`RESULT OK: result for ${runId} is not JSON (got ${JSON.stringify(res.out.slice(0, 200))})`, resKind);
    return null;
  }
}

/** Stub run.sh: writes fake section logs + .done markers into the
 * resume dir it is given, then emits ~120KB of junk stdout. Full
 * mode (no --only) writes two sections and ends with the PASS
 * summary line; scoped mode (--only <section>) writes that one
 * section and exits 0 with no PASS line. */
const STUB_RUN_SH = `#!/bin/bash
RESUME=""
ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --resume-dir) RESUME="$2"; shift 2;;
    --only) ONLY="$2"; shift 2;;
    *) shift;;
  esac
done
if [ -n "$ONLY" ]; then
  LOGDIR="$RESUME/logs"; DONEDIR="$RESUME/.done"
  mkdir -p "$LOGDIR" "$DONEDIR"
  i=1; while [ $i -le 12 ]; do echo "CHECK$i OK: $ONLY check $i"; i=$((i+1)); done > "$LOGDIR/$ONLY.log"
  echo "PASS $ONLY" >> "$LOGDIR/$ONLY.log"
  touch "$DONEDIR/$ONLY"
else
  LOGDIR="$RESUME/workflow/tier1/resume/logs"; DONEDIR="$RESUME/workflow/tier1/resume/.done"
  mkdir -p "$LOGDIR" "$DONEDIR"
  i=1; while [ $i -le 12 ]; do echo "CHECK$i OK: fake1 check $i"; i=$((i+1)); done > "$LOGDIR/fake1.log"
  echo "PASS fake1" >> "$LOGDIR/fake1.log"
  i=1; while [ $i -le 5 ]; do echo "CHECK$i OK: fake2 check $i"; i=$((i+1)); done > "$LOGDIR/fake2.log"
  echo "PASS fake2" >> "$LOGDIR/fake2.log"
  touch "$DONEDIR/fake1" "$DONEDIR/fake2"
fi
i=1; while [ $i -le 2000 ]; do echo "JUNK LINE $i: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"; i=$((i+1)); done
if [ -z "$ONLY" ]; then
  echo "PASS tier 1 (quick) — 2 sections ran, 17 OK, 1s; skipped 0 via resume, 0 by tier/selection"
fi
exit 0
`;

/** A failing stub: ~120KB of stdout, exit 3, no PASS line. */
const FAIL_STUB_RUN_SH = `#!/bin/bash
i=1; while [ $i -le 2000 ]; do echo "JUNK LINE $i: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"; i=$((i+1)); done
echo "run.sh died before the summary" >&2
exit 3
`;

/** Build the scratch repo tree a §D run needs: packages/durablets
 * symlinked to the real tree (the workflow's host build runs make
 * there with OUT_DIR in the work dir), apps/agentts holding only
 * the stub run.sh. Returns the scratch repo root. */
function makeScratchRepo(name: string): string {
  const scratch = path.join(WORKDIR, name);
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(path.join(scratch, "packages"), { recursive: true });
  fs.mkdirSync(path.join(scratch, "apps", "agentts"), { recursive: true });
  fs.symlinkSync(path.join(COPY_ROOT, "packages", "durablets"), path.join(scratch, "packages", "durablets"));
  const stubPath = path.join(scratch, "apps", "agentts", "run.sh");
  fs.writeFileSync(stubPath, STUB_RUN_SH);
  fs.chmodSync(stubPath, 0o755);
  return scratch;
}

async function main(): Promise<number> {
  await startServer();
  try {
    captureChecks();
    killClassChecks();
    // --------------------------------------------- §A inventory check
    console.log("\n=== §A inventory check ===");
    {
      const r = capturedLeg(BUN, [path.join(ROOT, "scripts", "suite-inventory.ts"), "check"], { cwd: ROOT, env: { ...process.env } }, true);
      const aKind: FailureKind = r.killClass ? "kill-class" : "genuine";
      check(r.rc === 0, `INVENTORY OK: suite-inventory check exits 0 (got ${r.rc}: ${(r.out + r.err).slice(0, 200)})`, aKind);
      check(
        /inventory check passed: \d+ sections, run\.sh agrees/.test(r.out),
        `INVENTORY OK: check prints the agreement line (got ${JSON.stringify(r.out.slice(0, 120))})`, aKind,
      );
    }

    // --------------------------------------------- §B agentts check
    console.log("\n=== §B agentts check ===");
    {
      const r = cli(["check", VERIFY_FIX, "--state-dir", STATE_DIR]);
      const bKind: FailureKind = r.killClass ? "kill-class" : "genuine";
      check(r.rc === 0, `CHECK OK: agentts check exits 0 on verify-fix.ts (got ${r.rc}: ${(r.out + r.err).slice(0, 200)})`, bKind);
      check(r.out.includes("CHECK OK"), `CHECK OK: check prints CHECK OK (got ${JSON.stringify(r.out.slice(0, 160))})`, bKind);
      check(r.out.includes("verifyFix(VerifyFixInput)"), `CHECK OK: entry is verifyFix(VerifyFixInput) (got ${JSON.stringify(r.out.slice(0, 160))})`, bKind);
    }

    // --------------------------------------------- §C pure unit checks
    console.log("\n=== §C pure unit checks ===");
    {
      // shellQuote: plain, with a single quote, empty.
      check(shellQuote("/plain/path") === "'/plain/path'", `QUOTE OK: plain path quoted (got ${shellQuote("/plain/path")})`);
      check(shellQuote("o'clock") === "'o'\\''clock'", `QUOTE OK: single quote escaped (got ${shellQuote("o'clock")})`);
      check(shellQuote("") === "''", `QUOTE OK: empty string quoted (got ${shellQuote("")})`);

      // suiteRunScript shape: redirect to the file, grep the PASS
      // line, keep run.sh's exit code.
      const s = suiteRunScript({ dquickts: "/dq", tmpdir: "/w/tmp", runSh: "/l/apps/agentts/run.sh", resumeDir: "/w/resume", outPath: "/w/run-sh.out" });
      check(s.includes("'/l/apps/agentts/run.sh'") && s.includes("--resume-dir '/w/resume'"),
        `SCRIPT OK: suiteRunScript runs run.sh with the resume dir (got ${JSON.stringify(s.slice(0, 120))})`);
      check(s.includes("> '/w/run-sh.out' 2>&1"),
        `SCRIPT OK: suiteRunScript redirects run.sh stdout to a file (got ${JSON.stringify(s.slice(0, 200))})`);
      check(s.includes("grep -E '^(PASS|STOPPED) tier") && s.includes("tail -1"),
        `SCRIPT OK: suiteRunScript returns only the PASS line (or the STOPPED line on a two-phase stop) (got ${JSON.stringify(s.slice(0, 300))})`);
      check(s.includes("exit $rc"),
        `SCRIPT OK: suiteRunScript keeps run.sh's exit code`);
      check(s.includes("DQUICKTS='/dq'") && s.includes("TMPDIR='/w/tmp'"),
        `SCRIPT OK: suiteRunScript sets the suite env explicitly`);

      // scopedSuiteRunScript shape: --only section, redirect, one
      // exit-marker line, keep the exit code.
      const sc = scopedSuiteRunScript({ dquickts: "/dq", tmpdir: "/w/tmp", runSh: "/l/apps/agentts/run.sh", section: "bra101", resumeDir: "/w/resume", outPath: "/w/run-sh-bra101.out" });
      check(sc.includes("--bash --only 'bra101'") && sc.includes("--resume-dir '/w/resume'"),
        `SCRIPT OK: scopedSuiteRunScript runs one section (got ${JSON.stringify(sc.slice(0, 160))})`);
      check(sc.includes("> '/w/run-sh-bra101.out' 2>&1"),
        `SCRIPT OK: scopedSuiteRunScript redirects the section stdout to a file`);
      check(sc.includes('echo "run.sh exit $rc"') && sc.includes("exit $rc"),
        `SCRIPT OK: scopedSuiteRunScript returns a one-line exit marker and keeps the exit code`);

      // The scripts' real behaviour, executed directly against the
      // stub (no workflow, no host): bulk stdout to the file, only
      // the small line back.
      const stubDir = path.join(WORKDIR, "stub");
      fs.mkdirSync(stubDir, { recursive: true });
      const stubPath = path.join(stubDir, "run.sh");
      fs.writeFileSync(stubPath, STUB_RUN_SH);
      fs.chmodSync(stubPath, 0o755);
      const outPath = path.join(WORKDIR, "direct-run-sh.out");
      const sr = capturedLeg("/bin/sh", ["-c", suiteRunScript({ dquickts: "/dq", tmpdir: "/w/tmp", runSh: stubPath, resumeDir: path.join(WORKDIR, "direct-resume"), outPath })], {}, false);
      check(sr.rc === 0, `SCRIPT OK: suiteRunScript exits 0 on the stub (got ${sr.rc})`);
      check(sr.out.trim() === PASS_LINE,
        `SCRIPT OK: suiteRunScript returns exactly the PASS line (got ${JSON.stringify(sr.out.slice(0, 120))})`);
      check(sr.out.length < 500,
        `SCRIPT OK: suiteRunScript returns under 500 bytes (got ${sr.out.length})`);
      const outBytes = fs.existsSync(outPath) ? fs.statSync(outPath).size : -1;
      check(outBytes > 60000,
        `SCRIPT OK: the bulk stdout is on disk, not in the trap return (${outBytes} B in ${outPath})`);
      const parsed = parseTierSummaryLine(sr.out.trim());
      check(parsed !== null && parsed.sectionsRan === 2 && parsed.ok === 17 && parsed.skippedViaResume === 0,
        `SCRIPT OK: the returned PASS line parses to 2 sections / 17 OK / skipped 0 (got ${JSON.stringify(parsed)})`);

      const scOutPath = path.join(WORKDIR, "direct-run-sh-fake1.out");
      const scr = capturedLeg("/bin/sh", ["-c", scopedSuiteRunScript({ dquickts: "/dq", tmpdir: "/w/tmp", runSh: stubPath, section: "fake1", resumeDir: path.join(WORKDIR, "direct-resume-scoped"), outPath: scOutPath })], {}, false);
      check(scr.rc === 0, `SCRIPT OK: scopedSuiteRunScript exits 0 on the stub (got ${scr.rc})`);
      check(scr.out.trim() === "run.sh exit 0",
        `SCRIPT OK: scopedSuiteRunScript returns one exit-marker line (got ${JSON.stringify(scr.out.trim())})`);
      const scOutBytes = fs.existsSync(scOutPath) ? fs.statSync(scOutPath).size : -1;
      check(scOutBytes > 60000,
        `SCRIPT OK: the section bulk stdout is on disk (${scOutBytes} B in ${scOutPath})`);

      // A failing run keeps its exit code and yields no PASS line:
      // the verdict fails loudly instead of trusting an empty
      // summary.
      const failStubPath = path.join(stubDir, "fail-run.sh");
      fs.writeFileSync(failStubPath, FAIL_STUB_RUN_SH);
      fs.chmodSync(failStubPath, 0o755);
      const failOutPath = path.join(WORKDIR, "direct-fail.out");
      const fr = capturedLeg("/bin/sh", ["-c", suiteRunScript({ dquickts: "/dq", tmpdir: "/w/tmp", runSh: failStubPath, resumeDir: path.join(WORKDIR, "direct-resume-fail"), outPath: failOutPath })], {}, false);
      check(fr.rc === 3, `SCRIPT OK: suiteRunScript keeps a failing run's exit code 3 (got ${fr.rc})`);
      check(fr.out.trim() === "",
        `SCRIPT OK: a run with no PASS line returns empty stdout (got ${JSON.stringify(fr.out.trim())})`);
      check(parseTierSummaryLine(fr.out.trim()) === null,
        `SCRIPT OK: empty stdout parses to a null summary (loud failure, not a trusted zero)`);
    }

    // --------------------------------------------- §D live runs
    console.log("\n=== §D live runs (stub run.sh, ~120KB stdout) ===");
    // D1: full (unscoped) verify-fix run against the stub.
    const scratchD1 = makeScratchRepo("scratch-repo-d1");
    const workD1 = path.join(WORKDIR, "verify-work-d1");
    const d1Run = driveRun(RUN_D1, {
      fixId: "BRA-217-D1",
      repoRoot: scratchD1,
      workDir: workD1,
      resumeDir: path.join(WORKDIR, "verify-resume-d1"),
      dquicktsPath: process.env.DQUICKTS || "/home/hatch/workspace/dquickts-build-minimal",
      directTests: [],
      buildHost: true,
      typecheck: false,
      tier: 1,
      claimedFiles: [],
      changedFiles: [],
    });
    if (d1Run) {
      const outD1 = d1Run.out;
      const d1Kind: FailureKind = d1Run.killClass || KILL_CLASS_EXHAUSTIONS.length > 0 ? "kill-class" : "genuine";
      check(outD1.verdict === "verified", `LIVE OK: full run verifies (got ${outD1.verdict}: ${JSON.stringify(outD1.notes)})`, d1Kind);
      check(Array.isArray(outD1.notes) && outD1.notes.length === 0, `LIVE OK: no notes on a verified run (got ${JSON.stringify(outD1.notes)})`, d1Kind);
      const s1 = outD1.suite as any;
      check(s1?.mode === "full", `LIVE OK: suite mode is full (got ${s1?.mode})`, d1Kind);
      check(s1?.sectionsRan === 2, `LIVE OK: 2 sections ran (got ${s1?.sectionsRan})`, d1Kind);
      check(s1?.totalOk === 17, `LIVE OK: suite totalOk 17 (got ${s1?.totalOk})`, d1Kind);
      check(s1?.passLines === 2, `LIVE OK: suite passLines 2 (got ${s1?.passLines})`, d1Kind);
      check(s1?.allPassed === true, `LIVE OK: suite all passed (got ${s1?.allPassed})`, d1Kind);
      check(s1?.skippedViaResume === 0, `LIVE OK: suite skipped 0 via resume (got ${s1?.skippedViaResume})`, d1Kind);
      check(s1?.summaryMatchesIndependent === true, `LIVE OK: summary matches the independent log counts (got ${s1?.summaryMatchesIndependent})`, d1Kind);
      check(typeof s1?.summaryLine === "string" && s1.summaryLine.trim() === PASS_LINE, `LIVE OK: the report's summary line is exactly the PASS line, not the full stdout (got ${JSON.stringify((s1?.summaryLine ?? "").slice(0, 120))})`, d1Kind);
      check(typeof s1?.summaryLine === "string" && s1.summaryLine.length < 500,
        `LIVE OK: the summary line is under 500 bytes (got ${s1?.summaryLine?.length})`, d1Kind);
      const d1Out = path.join(workD1, "run-sh.out");
      const d1Bytes = fs.existsSync(d1Out) ? fs.statSync(d1Out).size : -1;
      check(d1Bytes > 60000,
        `LIVE OK: the bulk run.sh stdout is on disk in the work dir (${d1Bytes} B in run-sh.out)`, d1Kind);
      check((outD1.confinement as any)?.confined === true, `LIVE OK: confinement confined (got ${JSON.stringify(outD1.confinement)})`, d1Kind);
      check((outD1.baseline as any)?.compared === false, `LIVE OK: baseline skipped with no baseline given (got ${JSON.stringify(outD1.baseline)})`, d1Kind);
    }

    // D2: scoped run against the stub (one section, >60KB stdout).
    const scratchD2 = makeScratchRepo("scratch-repo-d2");
    const workD2 = path.join(WORKDIR, "verify-work-d2");
    const d2Run = driveRun(RUN_D2, {
      fixId: "BRA-217-D2",
      repoRoot: scratchD2,
      workDir: workD2,
      resumeDir: path.join(WORKDIR, "verify-resume-d2"),
      dquicktsPath: process.env.DQUICKTS || "/home/hatch/workspace/dquickts-build-minimal",
      directTests: [],
      buildHost: true,
      typecheck: false,
      tier: 1,
      onlySections: ["fake1"],
      claimedFiles: [],
      changedFiles: [],
    });
    if (d2Run) {
      const outD2 = d2Run.out;
      const d2Kind: FailureKind = d2Run.killClass || KILL_CLASS_EXHAUSTIONS.length > 0 ? "kill-class" : "genuine";
      check(outD2.verdict === "verified", `LIVE OK: scoped run verifies (got ${outD2.verdict}: ${JSON.stringify(outD2.notes)})`, d2Kind);
      const s2 = outD2.suite as any;
      check(s2?.mode === "scoped", `LIVE OK: scoped suite mode is scoped (got ${s2?.mode})`, d2Kind);
      check(s2?.sectionsRan === 1, `LIVE OK: scoped run ran 1 section (got ${s2?.sectionsRan})`, d2Kind);
      check(s2?.totalOk === 12, `LIVE OK: scoped totalOk 12 (got ${s2?.totalOk})`, d2Kind);
      check(s2?.allPassed === true, `LIVE OK: scoped suite all passed (got ${s2?.allPassed})`, d2Kind);
      const d2Out = path.join(workD2, "run-sh-fake1.out");
      const d2Bytes = fs.existsSync(d2Out) ? fs.statSync(d2Out).size : -1;
      check(d2Bytes > 60000,
        `LIVE OK: the section bulk stdout is on disk (${d2Bytes} B in run-sh-fake1.out)`, d2Kind);
    }
  } finally {
    await stopServer();
  }

  console.log("");
  if (FAILURES.length) {
    const exitCode = soleKillClassExitCode(FAILURE_KINDS, KILL_CLASS_EXHAUSTIONS.length);
    console.log(`BRA217 FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    if (exitCode === KILL_CLASS_EXIT_CODE) {
      console.log(
        `KILL-CLASS EXHAUSTION: sole failure cause is ${KILL_CLASS_EXHAUSTIONS.join(" ;; ")}; ` +
          `no genuine FAIL assertion — exiting ${KILL_CLASS_EXIT_CODE} for the section-level staged-headroom retry`,
      );
    }
    return exitCode;
  }
  console.log("PASS bra217 verify-fix suite-step trap cap (inventory check, agentts check, pure unit checks, live full + scoped runs against a ~120KB-stdout stub run.sh — all through the CLI on direct)");
  return 0;
}

process.exit(await main());
