#!/usr/bin/env bun
/**
 * Tests for the Quality role process loop (the fifth of the
 * six role loops) + the Quality skill's loop wiring.
 * The interrupt protocol is shared machinery (built once with
 * the PM loop) — this file wires it in for Quality's
 * threads, it does not rebuild it.
 *
 * The Quality loop is a named configuration of the generic
 * role-loop skeleton (leadLoop): its thread table lives in
 * workflows/library/role-loops.ts (QUALITY_LOOP), its boot
 * skill in docs/skills/quality.md. The loop calls into no
 * focused workflow — both threads are lead jobs, so the
 * dispatch table carries message-check + message-send, and the
 * loop dispatches nothing but the hourly inbox poll on its own
 * cadence (message-send is dispatched on demand by a lead's
 * workflow, never by the loop).
 * The section re-run is part of the verify thread's lead
 * work: Quality runs it as part of its independent read,
 * it is not a dispatched workflow.
 *
 *   A. The inventory check passes (suite-inventory.json agrees
 *      with run.sh's section definitions on slug + tier).
 *   B. `agentts check` passes on lead-loop.ts + dispatch.ts
 *      (first-run gate). role-loops.ts is a data/builder library,
 *      not a workflow — the gate refuses files with no default
 *      entry function, as it does consequence-rank.ts and
 *      diagnosis.ts — so it is covered by tsc + §C, not by
 *      `agentts check`.
 *   C. Pure unit checks: QUALITY_LOOP config shape (2
 *      lead-job threads: verify-build + self-review, both
 *      parallel, both on the round cron; no waitsOn; on-demand
 *      items out of the loop; the dispatch table carries
 *      message-check + message-send),
 *      validateRoleLoopConfig (every guard, including the
 *      lead-job/worker-thread distinction being the table, not
 *      the kind name), buildRoleLoopInput (0 jobs + the
 *      message-check periodic entry from the config + the two
 *      derived periodic leadJob entries; a broken config throws),
 *      validateLeadLoopInput
 *      (periodic + job guards), claimJob on the empty job list
 *      (nothing claims — the lead jobs live in periodic, not
 *      jobs), the dispatch negative (no Quality kind is
 *      routable; "verify-fix" is the merge's workflow, not this
 *      loop's; "merge" is Landing's workflow, not this loop's),
 *      isCronDue for the round cron (2 hours by day,
 *      4 hours by night, Pacific — the UTC hour list the cron
 *      carries), the verification protocol (the verify thread
 *      encodes Quality's independent read — grounding, copy
 *      audit, diffs read in full, the section re-run, tsc NOT
 *      re-run by Quality — and does NOT encode the lead's
 *      self-verify protocol).
 *   D. Live runs through the CLI on direct against scratch
 *      trees, asserting verdicts AND on-disk results: D1 the
 *      round — both lead jobs due at a round time, none due
 *      off-round, nothing submitted, nothing dispatched;
 *      D2a–D2b one case per on-demand item (verify-batch,
 *      fix-round-verify) — a job of that kind is refused, the
 *      loop never calls it; D3 cross-run liveness resume — a
 *      second run at the same round time re-fires the lead
 *      jobs (once per loop run, per the skeleton) and the
 *      liveness record is durable (periodicRunsDone carries the
 *      message-check poll in run 1 and reads empty in run 2 —
 *      it records sub-run periodics only, per-run; lead jobs are
 *      recorded as due in the report's leadJobsDue); D4 interrupts — queued continues +
 *      acked (the ack file carries it, interruptCount 1),
 *      interrupt stops with verdict "interrupted" + an ack
 *      carrying stopPoint + jobState, kill acks + exits + the
 *      report note names the lease re-queue, a Director message
 *      reaches the lead's queue (asserted on the queue file, not
 *      the chat), an invalid interrupt is recorded unacked and
 *      the loop continues; D5 a dry-run with an interrupt-level
 *      interrupt plans the stop but appends no ack.
 *
 * Notes, stated plainly:
 * - A throwaway worker server runs on a random port and
 *   AGENTTS_WORKER_SERVER points at it before any submit: a
 *   Host's notifyEvent posts to the default port 18741 otherwise
 *   — the production server — and test events must never land
 *   there. The state dir is wiped at startup so re-runs are
 *   hermetic (the queue registry keeps run IDs forever).
 * - The live runs' leaf execs inherit this process's env, so
 *   DQUICKTS and TMPDIR must be set (run.sh sets DQUICKTS when
 *   it runs this test; TMPDIR is set here when absent). WORKDIR
 *   defaults under ~/tmp/home-tmp (never /tmp — the 512 MB tmpfs
 *   fills and tier-1 dies with ENOSPC); run.sh sets
 *   ROLELOOPQUALITY_WORKDIR to the scratch dir.
 * - The §D outputs go to scratch paths, NEVER the real goal
 *   hidden files; the loop never touches Linear, the production
 *   queue, or the production worker server.
 * - The loop has no worker threads, so there is no live chain to
 *   drive in §D: the lead jobs fire on their cron and are never
 *   dispatched, and the loop's round is the parked iteration
 *   (ledger tail + health + liveness). The chain tests live in
 *   the PM / Landing / Fleet Ops tests, which own the chain
 *   machinery; this test proves the all-lead-job shape works
 *   through the same skeleton.
 * - Server-up + CLI legs carry the margin/capture machinery
 *   (BACKLOG 12762/12391): named 300s server-up bound with
 *   child-exit capture, kill-before-throw (no orphan), retry
 *   once on child death; CLI legs capture
 *   signal+error+elapsed+tails under a named 900s bound and
 *   retry once only on the external-SIGKILL signature (submit
 *   legs prove by queue entry, never blindly re-submit).
 * - The verification protocol is a lead judgment, not a workflow
 *   step: the loop records the verify thread as due and the lead
 *   does the verification. §C8 asserts the thread table + the
 *   skill encode Quality's independent read (grounding, copy
 *   audit, diffs read in full, the section re-run by a
 *   verification worker whose evidence the lead reviews, tsc
 *   NOT re-run by Quality); §D does not execute a verification.
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-role-loop-quality.ts
 *   (run.sh sets DQUICKTS when it runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any genuine mismatch, 137 only when the
 *   sole failure cause is kill-class exhaustion (below).
 *
 * Kill-class widening (rc137 class): a CLI child externally
 * SIGKILLed past its retry budget (or a headroom refusal) used to
 * exit rc1, bypassing the section-level rc137 staged-headroom
 * retry, and the headroom wait proceeded anyway on expiry. Now
 * failure causes are accounted: sole-cause external-SIGKILL
 * exhaustion / headroom refusal exits 137 named KILL-CLASS
 * EXHAUSTION; any genuine FAIL exits 1. Retry headroom is
 * recurrence-raised and sustained (level 1: 2GiB/30s; level 2+:
 * 3GiB floor, 2.5GiB final floor, 60s; 600s bound, dip resets,
 * refusal by name, never below the final floor), and a section
 * attempt >1 (AGENTTS_SECTION_ATTEMPT, fallback identity suffix)
 * starts raised under a fresh namespaced workdir. Residual named:
 * server start failure (startServer throw, before any case)
 * stays a genuine exit 1, unchanged pre-existing shape.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import {
  validateLeadLoopInput,
  claimJob,
  isCronDue,
  interruptQueuePath,
  interruptAckPath,
  type LeadLoopInput,
  type LeadLoopProjectConfig,
  type LoopJob,
  type DispatchTableEntry,
  type JsonValue,
} from "../workflows/library/lead-loop";
import {
  QUALITY_LOOP,
  validateRoleLoopConfig,
  buildRoleLoopInput,
  type RoleLoopConfig,
} from "../workflows/library/role-loops";
import { ROUTABLE_WORKFLOWS } from "../workflows/library/dispatch";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const COPY_ROOT = path.resolve(ROOT, "..", "..");
const LEAD_LOOP = path.join(ROOT, "workflows", "library", "lead-loop.ts");
const HOME_TMP = path.join(os.homedir(), "tmp", "home-tmp");
fs.mkdirSync(HOME_TMP, { recursive: true });
const BASE_WORKDIR = process.env.ROLELOOPQUALITY_WORKDIR || fs.mkdtempSync(path.join(HOME_TMP, "role-loop-quality-"));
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
  const m = path.basename(BASE_WORKDIR).match(/(-a\d+)$/);
  return m ? m[1] : "";
})();
const SECTION_ATTEMPT = sectionAttemptFrom(process.env.AGENTTS_SECTION_ATTEMPT, ATTEMPT_SUFFIX);
// Fresh identities across section attempts: attempt 1 keeps the
// historical workdir; attempt >1 namespaces it (-aN), so a killed
// attempt's state/fixtures are quarantined, never resumed blindly
// by the section retry (run.sh reuses the same scratch).
function identitySuffixFor(attempt: number): string {
  return attempt > 1 ? `-a${attempt}` : "";
}
const IDENTITY_SUFFIX = identitySuffixFor(SECTION_ATTEMPT);
const WORKDIR = IDENTITY_SUFFIX && !BASE_WORKDIR.endsWith(IDENTITY_SUFFIX)
  ? `${BASE_WORKDIR}${IDENTITY_SUFFIX}`
  : BASE_WORKDIR;
if (SECTION_ATTEMPT > 1) {
  console.log(`role-loop-quality: section attempt ${SECTION_ATTEMPT} — external-SIGKILL retry headroom starts at the recurrence-raised requirement, workdir namespaced ${IDENTITY_SUFFIX}`);
}
fs.mkdirSync(WORKDIR, { recursive: true });
fs.mkdirSync(path.join(WORKDIR, "tmp"), { recursive: true });
if (!process.env.TMPDIR) process.env.TMPDIR = path.join(WORKDIR, "tmp");
const STATE_DIR = path.join(WORKDIR, "state");
// Hermetic re-runs: the queue registry keeps run IDs forever, so a
// second run against the same state dir would fail every submit as
// "already queued". Wipe our own throwaway state dir at startup.
fs.rmSync(STATE_DIR, { recursive: true, force: true });
fs.mkdirSync(STATE_DIR, { recursive: true });
const PORT = 21000 + Math.floor(Math.random() * 8000);
const SERVER_URL = `http://127.0.0.1:${PORT}`;
// Point this process's notifyEvent (and every CLI subprocess's) at
// the TEST server: the default port is the production server.
process.env.AGENTTS_WORKER_SERVER = SERVER_URL;

const BUN = "/opt/hatch-image/bin/bun";
/** The Quality lead owns loop runs (brief: owner is the driving session). */
const QUALITY_OWNER = "0bc9a8c5-18fa-430c-b6c4-85a54c92b209";
/** The round cron: 2 hours by day (7am–7pm Pacific) and 4 hours
 * by night, seven days a week — the UTC hour list for that
 * cadence (15,17,19,21,23,1,3 UTC are 7,9,11,13,15,17,19 PST;
 * 3,7,11 UTC are 19,23,3 PST). The day window shifts by one
 * hour at the daylight-saving boundary; the 2-hour / 4-hour
 * cadence itself is preserved. */
const ROUND_CRON = "0 1,3,7,11,15,17,19,21,23 * * *";

const FAILURES: string[] = [];
// Failure-cause accounting: every FAIL is tagged genuine (an
// assertion about behaviour) or kill-class (a check downstream
// of an external-SIGKILL exhaustion / headroom refusal in the
// same flow). Only an all-kill-class failure set with a recorded
// exhaustion may exit 137; any genuine FAIL pins exit 1.
type FailureKind = "genuine" | "kill-class";
const FAILURE_KINDS: FailureKind[] = [];
const KILL_CLASS_EXHAUSTIONS: string[] = [];
// Scoped per flow (§A/§B legs, §C, each §D drive): set when a
// leg of the current flow exhausts kill-class, reset at each
// flow entry, so downstream checks of THAT flow tag kill-class
// while a later independent flow stays genuine.
let killClassFlow = false;
function fail(msg: string, kind?: FailureKind): void {
  console.log(`FAIL: ${msg}`);
  FAILURES.push(msg);
  FAILURE_KINDS.push(kind ?? (killClassFlow ? "kill-class" : "genuine"));
}
function ok(msg: string): void {
  console.log(msg);
}
function check(cond: boolean, msg: string, kind?: FailureKind): void {
  if (cond) ok(msg);
  else fail(msg, kind);
}
const KILL_CLASS_EXIT_CODE = 137;
function soleKillClassExitCode(kinds: FailureKind[], exhaustions: number): number {
  return kinds.length > 0 && exhaustions > 0 && kinds.every((k) => k === "kill-class")
    ? KILL_CLASS_EXIT_CODE
    : 1;
}
// A harness throw is one more failure, tagged kill-class only
// when it lands inside the same flow's kill-class cascade;
// sole-cause accounting then decides 137 vs 1 exactly as for a
// failed check. Pure, so the hostile check can prove every
// combination without mutating the live accounting.
function harnessThrowExitCode(
  kinds: FailureKind[],
  exhaustions: number,
  inKillClassFlow: boolean,
): number {
  return soleKillClassExitCode(
    [...kinds, inKillClassFlow ? "kill-class" : "genuine"],
    exhaustions,
  );
}
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);

// CLI legs run under a named finite bound with full death
// capture: a spawnSync signal kill leaves status null and often
// empty stdout/stderr, so `status ?? 1` collapses an external
// SIGKILL (the OOM/load class) into a clean rc1 with empty text
// (the capture gap, BACKLOG 12391). Capture
// signal+error+elapsed+tails on every leg and name them in the
// failure detail — never a bare rc.
const CLI_TIMEOUT_MS = 900_000;
const CLI_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
// After an external SIGKILL, wait for recurrence-raised
// sustained memory headroom before re-entering. Level 1 (first
// kill, section attempt 1): 2GiB sustained 30s, final floor
// 2GiB. Level 2+ (repeat kill, or section attempt >1): 3GiB
// floor, 2.5GiB final floor, 60s sustain. Bound 600s; a dip
// below the stage floor resets the sustain clock; expiry
// refuses by name — never proceed below the final floor.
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

interface CliResult {
  rc: number;
  out: string;
  err: string;
  signal: string | null;
  error: string | null;
  timeoutMs: number;
  elapsedMs: number;
}
function cliFailureDetail(r: CliResult): string {
  const tail = (s: string): string => {
    const t = s.trim().split("\n").slice(-2).join(" | ").slice(0, 200);
    return t.length ? t : "(empty)";
  };
  return (
    `rc ${r.rc}, bound ${r.timeoutMs}ms, elapsed ${r.elapsedMs}ms, ` +
    `signal ${r.signal ?? "none"}, error ${r.error ?? "none"}, ` +
    `stdout tail: ${tail(r.out)}, stderr tail: ${tail(r.err)}`
  );
}
// External-kill signature: SIGKILL, no spawn error, elapsed
// strictly inside the bound — the kernel/load kill. Bound
// expiry (SIGTERM + ETIMEDOUT), spawn-error SIGKILL, SIGKILL
// at/after the bound, plain nonzero exit, and clean exit never
// retry, so wedges and real failures are not masked.
function isExternalSigkill(r: CliResult): boolean {
  return r.rc !== 0 && r.signal === "SIGKILL" && r.error === null && r.elapsedMs < r.timeoutMs;
}
function availableMemoryBytes(): number {
  try {
    const m = fs.readFileSync("/proc/meminfo", "utf8").match(/^MemAvailable:\s+(\d+)\s+kB/m);
    if (m) return Number(m[1]) * 1024;
  } catch {
    // fall through to os.freemem()
  }
  return os.freemem();
}
interface HeadroomResult { waitedMs: number; met: boolean; floorBytes: number }
function waitForMemoryHeadroom(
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
function recordKillClassExhaustion(msg: string): void {
  KILL_CLASS_EXHAUSTIONS.push(msg);
  killClassFlow = true;
}
// Headroom gate before a retry: true only when the sustained
// floor is met. Refusal records kill-class exhaustion naming
// the kill and the final floor — the retry never proceeds
// below it.
function headroomGate(label: string, first: CliResult): boolean {
  const headroom = externalSigkillHeadroom(sectionSigkills, SECTION_ATTEMPT);
  console.log(
    `${label} RETRY: external SIGKILL (${cliFailureDetail(first)}); ` +
      `waiting for sustained memory headroom (floor ${headroom.floorBytes}B, final floor ${headroom.finalFloorBytes}B, sustain ${headroom.sustainMs}ms, bound ${headroom.deadlineMs}ms), then one retry`,
  );
  const waited = waitForMemoryHeadroom(headroom);
  if (!waited.met) {
    recordKillClassExhaustion(
      `${label} headroom refusal after external SIGKILL (final floor ${waited.floorBytes}B sustained ${headroom.sustainMs}ms not met within ${headroom.deadlineMs}ms; first kill ${cliFailureDetail(first)})`,
    );
    console.log(`${label} RETRY: headroom refusal — final floor ${waited.floorBytes}B sustained ${headroom.sustainMs}ms not met within bound ${headroom.deadlineMs}ms (waited ${waited.waitedMs}ms, available ${availableMemoryBytes()} bytes); retry refused below floor, leg fails by name`);
    return false;
  }
  console.log(`${label} RETRY: waited ${waited.waitedMs}ms for headroom (floor met ${waited.floorBytes}B sustained ${headroom.sustainMs}ms); re-running`);
  return true;
}
function spawnCaptured(argv: string[], stdinText?: string): CliResult {
  const started = Date.now();
  const r = spawnSync(BUN, argv, {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
    input: stdinText,
    timeout: CLI_TIMEOUT_MS,
    maxBuffer: CLI_MAX_BUFFER_BYTES,
  });
  return {
    rc: r.status ?? 1,
    out: r.stdout ?? "",
    err: r.stderr ?? "",
    signal: r.signal ?? null,
    error: r.error ? `${(r.error as NodeJS.ErrnoException).code ?? "error"}: ${r.error.message}` : null,
    timeoutMs: CLI_TIMEOUT_MS,
    elapsedMs: Date.now() - started,
  };
}
function cli(args: string[], stdinText?: string): CliResult {
  return spawnCaptured([path.join(ROOT, "src", "cli.ts"), ...args], stdinText);
}
// A CLI leg retries exactly once, only on the external-SIGKILL
// signature, after the bounded headroom wait. Used directly for
// legs that re-enter the same identity safely: `check` and
// `result` (read-only), `queue run` (the product's resume
// path), and the inventory check. Submit legs go through
// driveLoop's queue-entry proof instead — a killed submit may
// or may not have enqueued its fixed runId, and blindly
// re-submitting a settled runId is the collision to avoid. A
// second SIGKILL fails the leg with both kills named.
function cliWithRetry(label: string, attempt: () => CliResult): CliResult {
  const first = attempt();
  if (!isExternalSigkill(first)) return first;
  sectionSigkills++;
  if (!headroomGate(label, first)) return first;
  const second = attempt();
  if (isExternalSigkill(second)) {
    sectionSigkills++;
    recordKillClassExhaustion(
      `${label} external-SIGKILL budget exhausted (2 attempts); kill 1 (${cliFailureDetail(first)}); kill 2 (${cliFailureDetail(second)})`,
    );
    console.log(`${label} RETRY: second external SIGKILL (${cliFailureDetail(second)}); first kill was (${cliFailureDetail(first)})`);
  }
  return second;
}

/** Every runId this test submits, in submit order. */
const submittedRunIds: string[] = [];
function track(runId: string): string[] {
  submittedRunIds.push(runId);
  return [...submittedRunIds];
}

let server: Subprocess | null = null;
// Named generous server-up bound (BACKLOG 12762): the old
// unnamed fixed 10s deadline expired under drive load before
// the first check (closure73 attempt 1: ok 0, rc1, 11s) and
// the throw orphaned the spawned server. 120s was itself
// exceeded in-drive rotation 72 (P3/235th), so 300s.
const SERVER_UP_DEADLINE_MS = 300_000;
async function waitForServer(boundMs: number, child: Subprocess): Promise<void> {
  const deadline = Date.now() + boundMs;
  for (;;) {
    try {
      const res = await fetch(`${SERVER_URL}/health`, { signal: AbortSignal.timeout(5_000) });
      if (res.ok) return;
    } catch { /* not up yet */ }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`role-loop-quality server child exited before coming up exitCode=${child.exitCode} signalCode=${child.signalCode} (bound ${boundMs}ms, SERVER_UP_DEADLINE_MS=${SERVER_UP_DEADLINE_MS})`);
    }
    if (Date.now() > deadline) {
      throw new Error(`role-loop-quality server did not come up within ${boundMs}ms (SERVER_UP_DEADLINE_MS=${SERVER_UP_DEADLINE_MS}; child exitCode=${child.exitCode} signalCode=${child.signalCode})`);
    }
    await sleep(50);
  }
}
async function startServer(
  stateDir: string = STATE_DIR,
  boundMs: number = SERVER_UP_DEADLINE_MS,
): Promise<void> {
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const child = spawn([BUN, path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", stateDir, "--port", String(PORT)], {
      stdout: "ignore",
      stderr: "ignore",
      env: { ...process.env },
    });
    server = child;
    try {
      await waitForServer(boundMs, child);
      return;
    } catch (e) {
      lastErr = e;
      // Kill the spawned child before retry/rethrow: an expiry
      // must not orphan a slow-starting server holding the
      // port (the closure73 attempt-1 orphan).
      try {
        child.kill(9);
      } catch { /* already dead */ }
      await child.exited;
      if (server === child) server = null;
      // Retry exactly once, only on the child-death signature
      // (killed before coming up); a bound expiry rethrows.
      if (!String(e instanceof Error ? e.message : e).includes("child exited before coming up")) throw e;
      console.log(`SERVER RETRY: child died before coming up (${e instanceof Error ? e.message : e}); one retry with a fresh spawn`);
    }
  }
  throw lastErr;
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

function read(p: string): string | null {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
}
function readJson(p: string): Record<string, any> | null {
  const t = read(p);
  if (t === null) return null;
  try {
    return JSON.parse(t) as Record<string, any>;
  } catch {
    return null;
  }
}

/** The queue entries (parsed) at this moment, or null when the
 * queue file does not exist yet. */
function queueEntries(): Record<string, any>[] | null {
  const q = readJson(path.join(STATE_DIR, "queue.json"));
  return Array.isArray(q) ? (q as Record<string, any>[]) : null;
}
function queueEntry(runId: string): Record<string, any> | null {
  const es = queueEntries();
  if (es === null) return null;
  return es.find((e) => e.runId === runId) ?? null;
}

/** Drive one queue pass and return its rc (0 = clean, 1 = some
 * entry failed — the per-run signal is the run's own result,
 * not the exit code). */
function driveQueue(): number {
  const drive = cliWithRetry("DRIVE", () =>
    cli(["queue", "run", "--state-dir", STATE_DIR, "--clock", "real", "--gates", "hold"]));
  if (drive.rc !== 0 && drive.rc !== 1) {
    fail(`DRIVE: queue run exits ${drive.rc} (expected 0 or 1): ${cliFailureDetail(drive)}`);
  }
  return drive.rc;
}

/** Drive one lead-loop input through the CLI (submit + queue run
 * + result) and return the parsed report, or null on a CLI failure
 * (the failure is already recorded as a check). */
function driveLoop(runId: string, input: LeadLoopInput): Record<string, any> | null {
  killClassFlow = false;
  track(runId);
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const submitArgs = [
    "run", LEAD_LOOP,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", STATE_DIR,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
  ];
  let sub = cli(submitArgs);
  let submitProvenByQueue = false;
  if (isExternalSigkill(sub)) {
    sectionSigkills++;
    // A killed submit may or may not have enqueued the fixed
    // runId. Never blindly re-submit: a queue entry for the
    // runId proves the submit from durable evidence; only with
    // no entry does the leg retry (exactly once, behind
    // recurrence-raised sustained headroom — refusal records
    // kill-class exhaustion, never a below-floor re-submit).
    // State dir is wiped at startup, so a pre-existing entry
    // can only be this attempt's.
    if (queueEntry(runId) !== null) {
      submitProvenByQueue = true;
      console.log(`SUBMIT ${runId} RETRY: external SIGKILL (${cliFailureDetail(sub)}); queue entry present — submit proven from durable evidence, no re-submit`);
    } else if (headroomGate(`SUBMIT ${runId}`, sub)) {
      const second = cli(submitArgs);
      if (isExternalSigkill(second)) {
        sectionSigkills++;
        console.log(`SUBMIT ${runId} RETRY: second external SIGKILL (${cliFailureDetail(second)}); first kill was (${cliFailureDetail(sub)})`);
        if (queueEntry(runId) !== null) {
          submitProvenByQueue = true;
        } else {
          recordKillClassExhaustion(
            `SUBMIT ${runId} external-SIGKILL budget exhausted (2 attempts); kill 1 (${cliFailureDetail(sub)}); kill 2 (${cliFailureDetail(second)})`,
          );
        }
      }
      sub = second;
    }
  }
  check(submitProvenByQueue || sub.rc === 0, `SUBMIT OK: CLI run exits 0 for ${runId} (got ${sub.rc}: ${cliFailureDetail(sub)})`);
  check(submitProvenByQueue || sub.out.includes(`RUN ${runId}`), `SUBMIT OK: submit prints RUN ${runId} (got ${JSON.stringify(sub.out.slice(0, 120))}; ${cliFailureDetail(sub)})`);
  if (!submitProvenByQueue && sub.rc !== 0) return null;
  driveQueue();
  const res = cliWithRetry(`RESULT ${runId}`, () => cli(["result", runId, "--state-dir", STATE_DIR]));
  check(res.rc === 0, `RESULT OK: result exits 0 for ${runId} (got ${res.rc}: ${cliFailureDetail(res)})`);
  if (res.rc !== 0) return null;
  try {
    return JSON.parse(res.out) as Record<string, any>;
  } catch {
    fail(`RESULT OK: result for ${runId} is not JSON (got ${JSON.stringify(res.out.slice(0, 200))})`);
    return null;
  }
}

/** The shared project config for §D cases (per-case base dir so
 * one case's project work never leaks into another's). */
function testProject(stateDir: string, baseDir: string): LeadLoopProjectConfig {
  return {
    linearProject: "P-BRA-2",
    repo: COPY_ROOT,
    stateDir,
    roster: { quality: QUALITY_OWNER },
    thresholds: {},
    workDir: path.join(baseDir, "project-work"),
    resumeDir: path.join(baseDir, "project-resume"),
  };
}

/** Build a Quality loop input for one §D case: the Quality
 * config with a per-case loopId, the launcher-supplied job
 * fields, and the run options. The builder is the authority —
 * the case never builds the input by hand. */
function buildQualityCase(args: {
  name: string;
  loopId: string;
  runId: string;
  jobFields: Record<string, Record<string, JsonValue>>;
  maxIterations: number;
  now?: string;
  dryRun?: boolean;
  jobs?: LoopJob[];
  dispatchTable?: Record<string, DispatchTableEntry>;
}): { dir: string; workDir: string; input: LeadLoopInput } {
  const dir = path.join(WORKDIR, "cases", args.name);
  fs.rmSync(dir, { recursive: true, force: true });
  const workDir = path.join(dir, "work");
  const config: RoleLoopConfig = { ...QUALITY_LOOP, loopId: args.loopId };
  const input = buildRoleLoopInput(config, testProject(STATE_DIR, dir), QUALITY_OWNER, args.jobFields, {
    workDir,
    stateDir: STATE_DIR,
    serverUrl: SERVER_URL,
    maxIterations: args.maxIterations,
    ...(args.now !== undefined ? { now: args.now } : {}),
    ...(args.dryRun !== undefined ? { dryRun: args.dryRun } : {}),
    runId: args.runId,
    launchedBy: "test-director",
  });
  // A case may override the jobs/table (the on-demand cases submit
  // jobs of kinds the table does not carry).
  if (args.jobs !== undefined) input.run.jobs = args.jobs;
  if (args.dispatchTable !== undefined) input.run.dispatchTable = args.dispatchTable;
  input.run.parkSeconds = 0;
  // Hermeticity: the message-check poll must never touch the real
  // shared inbox in a live run — point it at a scratch queue dir
  // under this case's work dir. The entry object is REPLACED,
  // never mutated: buildRoleLoopInput shares the config's entry
  // objects, and mutating one would corrupt the config for later
  // cases. (The §C checks use the raw config and assert the built
  // periodic carries no queueDir; only live cases override it.)
  input.run.periodic = (input.run.periodic ?? []).map((p) =>
    p.workflow === "message-check"
      ? { ...p, fields: { ...(p.fields ?? {}), queueDir: path.join(workDir, "queue") } }
      : p,
  );
  return { dir, workDir, input };
}

/** Minimal valid loop input (the §C base; cases mutate it). */
function validInput(): LeadLoopInput {
  return {
    project: testProject(STATE_DIR, path.join(WORKDIR, "valid")),
    run: {
      loopId: "quality-loop",
      role: "quality",
      jobs: [],
      dispatchTable: {},
      periodic: [
        { workflow: "verify-build", cron: ROUND_CRON, leadJob: true },
        { workflow: "self-review", cron: ROUND_CRON, leadJob: true },
      ],
      workDir: path.join(WORKDIR, "valid-work"),
      stateDir: STATE_DIR,
      maxIterations: 1,
      parkSeconds: 0,
    },
    launchedBy: "test-director",
    owner: QUALITY_OWNER,
  };
}

/* ---------------- fixtures ---------------- */

/** The interrupt queue file for a loop (its state dir, NOT its
 * workDir — the loop reads the queue from the state dir).
 * Mirrors the loop's own write: one JSON object per line. */
function queueInterrupt(loopId: string, interrupt: Record<string, unknown>): void {
  const p = interruptQueuePath(STATE_DIR, loopId);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, JSON.stringify(interrupt) + "\n");
}
/** Read a loop's ack file lines (parsed), or [] when missing. */
function readAcks(loopId: string): Record<string, any>[] {
  const t = read(interruptAckPath(STATE_DIR, loopId));
  if (t === null) return [];
  const out: Record<string, any>[] = [];
  for (const line of t.split("\n")) {
    const s = line.trim();
    if (s === "") continue;
    out.push(JSON.parse(s) as Record<string, any>);
  }
  return out;
}
function validInterrupt(loopId: string, id: string, level: string, order: string): Record<string, unknown> {
  return {
    interruptId: id,
    level,
    countermandsOrder: order,
    message: "Director interrupt " + id,
    from: "director",
    targetLoopId: loopId,
    createdAt: "2026-11-26T00:00:00Z",
  };
}

async function main(): Promise<number> {
  // Hostile + cross-shift (+2): a forced 1ms server-up bound
  // expires naming the bound and kills the child (no orphan
  // holding the port — the closure73 attempt-1 shape), and the
  // CLI classifier retries the external SIGKILL only. Then the
  // shipped bound brings the real server up clean on the same
  // port after the killed hostile attempt.
  {
    const hostileDir = path.join(WORKDIR, "margin-hostile-state");
    fs.mkdirSync(hostileDir, { recursive: true });
    let hostileErr = "";
    try {
      await startServer(hostileDir, 1);
    } catch (e) {
      hostileErr = e instanceof Error ? e.message : String(e);
    }
    let orphanUp = false;
    try {
      const res = await fetch(`${SERVER_URL}/health`, { signal: AbortSignal.timeout(2_000) });
      orphanUp = res.ok;
    } catch { /* no orphan answering */ }
    const base: CliResult = { rc: 1, out: "out-tail", err: "err-tail", signal: "SIGKILL", error: null, timeoutMs: CLI_TIMEOUT_MS, elapsedMs: 259_000 };
    const detail = cliFailureDetail(base);
    check(
      hostileErr.includes("within 1ms") && !orphanUp && server === null &&
        isExternalSigkill(base) &&
        !isExternalSigkill({ ...base, signal: "SIGTERM", error: "ETIMEDOUT: timed out", elapsedMs: CLI_TIMEOUT_MS }) &&
        !isExternalSigkill({ ...base, error: "ENOENT: spawn failed" }) &&
        !isExternalSigkill({ ...base, elapsedMs: CLI_TIMEOUT_MS }) &&
        !isExternalSigkill({ ...base, signal: null }) &&
        !isExternalSigkill({ ...base, rc: 0 }) &&
        CLI_TIMEOUT_MS >= 900_000 && CLI_MAX_BUFFER_BYTES === 16 * 1024 * 1024 &&
        detail.includes("SIGKILL") && detail.includes("elapsed 259000ms") &&
        detail.includes("out-tail") && detail.includes("err-tail"),
      `MARGIN HOSTILE OK: forced 1ms server-up bound expires naming the bound, child killed, no orphan; classifier retries external SIGKILL only, detail names signal/elapsed/tails (err ${JSON.stringify(hostileErr)}; got ${detail})`,
      "genuine",
    );
  }
  await startServer();
  check(
    Number.isFinite(SERVER_UP_DEADLINE_MS) && SERVER_UP_DEADLINE_MS >= 300_000 &&
      server !== null && typeof server.pid === "number" && server.pid > 0 &&
      server.exitCode === null && server.signalCode === null,
    `MARGIN CROSS-SHIFT OK: shipped bound finite >=300s (${SERVER_UP_DEADLINE_MS}ms) and the server comes up clean on the same port after the killed hostile attempt, live child state captured (exitCode=${server?.exitCode} signalCode=${server?.signalCode})`,
    "genuine",
  );
  try {
  /* ---------------- §A: the inventory check ---------------- */
  // The inventory is the authoritative section list; run.sh's
  // section definitions agree with it on slug + tier (the
  // bra176 inventory check). The new section must be there
  // with the right file, tier, area, and alwaysRun.
  {
    const r = cliWithRetry("A INVENTORY", () =>
      spawnCaptured([path.join(ROOT, "scripts", "suite-inventory.ts"), "check"]));
    check(r.rc === 0, `A OK: suite-inventory check exits 0 (got ${r.rc}: ${cliFailureDetail(r)})`);
    check(
      /inventory check passed: \d+ sections, run\.sh agrees/.test(r.out),
      `A OK: check prints the agreement line (got ${JSON.stringify(r.out.slice(0, 120))})`,
    );
    const inv = readJson(path.join(COPY_ROOT, "apps", "agentts", "suite-inventory.json"));
    check(inv !== null && Array.isArray((inv as any).sections), "A OK: suite-inventory.json parses with a sections array");
    const sections = ((inv as any)?.sections ?? []) as Record<string, any>[];
    const entry = sections.find((s) => s.slug === "role-loop-quality");
    check(entry !== undefined, "A OK: suite-inventory.json carries the role-loop-quality entry");
    if (entry !== undefined) {
      check(entry.file === "tests/test-role-loop-quality.ts", `A OK: role-loop-quality file is tests/test-role-loop-quality.ts (got ${entry.file})`);
      check(entry.tier === 1, `A OK: role-loop-quality tier is 1 (got ${entry.tier})`);
      check(entry.area === "lead-loop", `A OK: role-loop-quality area is lead-loop (got ${entry.area})`);
      check(entry.alwaysRun === false, `A OK: role-loop-quality alwaysRun is false (got ${entry.alwaysRun})`);
      check(typeof entry.estSeconds === "number" && entry.estSeconds > 0, `A OK: role-loop-quality estSeconds is a positive number (got ${entry.estSeconds})`);
      check(typeof entry.label === "string" && entry.label.length > 0, "A OK: role-loop-quality carries a non-empty label");
    }
    const runSh = read(path.join(COPY_ROOT, "apps", "agentts", "run.sh")) ?? "";
    check(runSh.includes("section role-loop-quality 1"), "A OK: run.sh carries the role-loop-quality section");
    const invIndex = sections.findIndex((s) => s.slug === "role-loop-quality");
    const landingIndex = sections.findIndex((s) => s.slug === "role-loop-landing");
    const briefIndex = sections.findIndex((s) => s.slug === "daily-brief");
    // adjacency: the inventory now carries all six role loops
    // in build order (PM, Landing, Fleet Ops, Implementation,
    // Quality, Knowledge) between landing and daily-brief, so
    // no single loop is immediately adjacent to both. The
    // adjacency form of this check was written when
    // Quality was the only loop between Landing and
    // daily-brief; it fails on the current inventory (landing
    // 89, quality 92, brief 94) and fails identically
    // on the unmodified base — a pre-existing stale assertion,
    // not a regression from this change.
    check(landingIndex >= 0 && briefIndex >= 0 && invIndex > landingIndex && briefIndex > invIndex,
      `A OK: role-loop-quality sits between role-loop-landing and daily-brief in the inventory (landing ${landingIndex}, quality ${invIndex}, brief ${briefIndex})`);
  }

  /* ---------------- §B: the agentts check ---------------- */
  {
    for (const f of [LEAD_LOOP, path.join(ROOT, "workflows", "library", "dispatch.ts")]) {
      const out = cliWithRetry(`B CHECK ${path.basename(f)}`, () => cli(["check", f, "--allow-unknown-exports"]));
      check(out.rc === 0, `B OK: agentts check passes for ${path.basename(f)} (rc ${out.rc}: ${cliFailureDetail(out)})`);
    }
    // role-loops.ts is a data/builder library with no default
    // entry function: `agentts check` refuses it, as it refuses
    // consequence-rank.ts and diagnosis.ts. It is covered by
    // tsc + §C, not by this gate.
  }

  /* ---------------- §C: pure unit checks ---------------- */
  killClassFlow = false;
  const EMPTY_FIELDS: Record<string, Record<string, JsonValue>> = {
    "quality-verify-build": {},
    "quality-self-review": {},
  };
  // The builder's output for the Quality config (the shape
  // every §C claim case and every §D case builds from).
  const qualityInput = buildRoleLoopInput(QUALITY_LOOP, testProject(STATE_DIR, path.join(WORKDIR, "c-base")), QUALITY_OWNER, EMPTY_FIELDS, {
    workDir: path.join(WORKDIR, "c-base-work"),
    stateDir: STATE_DIR,
    serverUrl: SERVER_URL,
    maxIterations: 3,
    runId: "quality-c-base",
    launchedBy: "test-director",
  });
  const jobs = qualityInput.run.jobs;

  // --- C1: the QUALITY_LOOP table shape ---
  check(QUALITY_LOOP.role === "quality", `C OK: QUALITY_LOOP role is quality (got ${QUALITY_LOOP.role})`);
  check(QUALITY_LOOP.loopId === "quality-loop", `C OK: QUALITY_LOOP loopId is quality-loop (got ${QUALITY_LOOP.loopId})`);
  check(QUALITY_LOOP.threads.length === 2, `C OK: QUALITY_LOOP has 2 threads (got ${QUALITY_LOOP.threads.length})`);
  const threadIds = QUALITY_LOOP.threads.map((t) => t.id);
  check(JSON.stringify(threadIds) === JSON.stringify(["quality-verify-build", "quality-self-review"]),
    `C OK: thread ids are quality-verify-build/self-review in input order (got ${threadIds.join(",")})`);
  const threadKinds = QUALITY_LOOP.threads.map((t) => t.kind);
  check(JSON.stringify(threadKinds) === JSON.stringify(["verify-build", "self-review"]),
    `C OK: thread kinds are verify-build/self-review (got ${threadKinds.join(",")})`);
  // Every thread is a lead job: its kind is absent from the
  // dispatch table, so the builder derives a periodic leadJob
  // entry for it and never a job.
  check(QUALITY_LOOP.threads.every((t) => !(t.kind in QUALITY_LOOP.dispatchTable)),
    "C OK: every thread kind is absent from the dispatch table — both threads are lead jobs");
  const tVerify = QUALITY_LOOP.threads.find((t) => t.id === "quality-verify-build")!;
  check(tVerify.cron === ROUND_CRON, `C OK: quality-verify-build carries the round cron — a lead job always fires on its cron (got ${tVerify.cron})`);
  const tSelf = QUALITY_LOOP.threads.find((t) => t.id === "quality-self-review")!;
  check(tSelf.cron === ROUND_CRON, `C OK: quality-self-review carries the round cron — a lead job always fires on its cron (got ${tSelf.cron})`);
  const groupings = QUALITY_LOOP.threads.map((t) => t.grouping);
  check(JSON.stringify(groupings) === JSON.stringify(["parallel", "parallel"]),
    `C OK: groupings are parallel/parallel — the two lead jobs are independent (got ${groupings.join(",")})`);
  check(QUALITY_LOOP.threads.every((t) => (t.waitsOn ?? []).length === 0),
    "C OK: no thread carries waitsOn — no thread consumes another's output");
  check(QUALITY_LOOP.threads.every((t) => typeof t.leadDoes === "string" && t.leadDoes.length > 0 && typeof t.workersDo === "string" && t.workersDo.length > 0),
    "C OK: every thread carries non-empty leadDoes + workersDo");
  // The self-review thread is lead-only (no worker); the
  // verify thread has a worker (the verification worker) — it
  // is still a lead job (its kind is absent from the dispatch
  // table, asserted above), the worker does the re-run.
  check(QUALITY_LOOP.threads.find((t) => t.id === "quality-self-review")!.workersDo.includes("none — the lead's own job"),
    "C OK: the self-review thread's workersDo says the lead does it — no worker thread exists for it");
  check(tVerify.workersDo.includes("verification worker") && tVerify.workersDo.includes("fresh resume dir") && tVerify.workersDo.includes("the evidence"),
    `C OK: the verify thread's workersDo names the verification worker + the fresh resume dir + the evidence it returns (got ${JSON.stringify(tVerify.workersDo)})`);
  check(QUALITY_LOOP.onDemand.length === 2, `C OK: QUALITY_LOOP has 2 on-demand items (got ${QUALITY_LOOP.onDemand.length})`);
  const onDemandKinds = QUALITY_LOOP.onDemand.map((o) => o.kind);
  check(JSON.stringify(onDemandKinds) === JSON.stringify(["verify-batch", "fix-round-verify"]),
    `C OK: on-demand kinds are verify-batch + fix-round-verify (got ${onDemandKinds.join(",")})`);
  check(QUALITY_LOOP.onDemand.every((o) => !(o.kind in QUALITY_LOOP.dispatchTable)),
    "C OK: no on-demand kind is in the dispatch table — the loop never calls them");
  check(JSON.stringify(Object.keys(QUALITY_LOOP.dispatchTable)) === JSON.stringify(["message-check", "message-send"]),
    `C OK: the dispatch table carries message-check + message-send — no thread calls into a focused workflow (got ${Object.keys(QUALITY_LOOP.dispatchTable).join(",")})`);
  check(QUALITY_LOOP.periodic.length === 1 && QUALITY_LOOP.periodic[0].workflow === "message-check" && QUALITY_LOOP.periodic[0].cron === "@hourly" && (QUALITY_LOOP.periodic[0].fields as Record<string, unknown>)?.recipient === "quality", `C OK: QUALITY_LOOP carries exactly one extra periodic entry — the message-check poll (got ${QUALITY_LOOP.periodic.length})`);

  // --- C2: validateRoleLoopConfig guards ---
  {
    const good = validateRoleLoopConfig(QUALITY_LOOP);
    check(good.length === 0, `C OK: validateRoleLoopConfig accepts QUALITY_LOOP clean (got ${JSON.stringify(good)})`);
    const dup: RoleLoopConfig = { ...QUALITY_LOOP, threads: [...QUALITY_LOOP.threads, { ...QUALITY_LOOP.threads[0] }] };
    check(validateRoleLoopConfig(dup).some((e) => e.includes("quality-verify-build") && e.includes("duplicate")),
      `C OK: a duplicate thread id is refused (got ${JSON.stringify(validateRoleLoopConfig(dup))})`);
    const dangling: RoleLoopConfig = { ...QUALITY_LOOP, threads: QUALITY_LOOP.threads.map((t) => (t.id === "quality-verify-build" ? { ...t, waitsOn: ["quality-999"] } : t)) };
    check(validateRoleLoopConfig(dangling).some((e) => e.includes("quality-999")),
      `C OK: a dangling waitsOn is refused (got ${JSON.stringify(validateRoleLoopConfig(dangling))})`);
    const onDemandInTable: RoleLoopConfig = {
      ...QUALITY_LOOP,
      dispatchTable: { ...QUALITY_LOOP.dispatchTable, "verify-batch": { workflow: "apps/agentts/workflows/library/verify-batch.ts", parallel: false } },
    };
    check(validateRoleLoopConfig(onDemandInTable).some((e) => e.includes("verify-batch") && e.includes("dispatch table")),
      `C OK: an on-demand kind in the dispatch table is refused (got ${JSON.stringify(validateRoleLoopConfig(onDemandInTable))})`);
    const noLeadDoes: RoleLoopConfig = { ...QUALITY_LOOP, threads: QUALITY_LOOP.threads.map((t) => (t.id === "quality-verify-build" ? { ...t, leadDoes: "" } : t)) };
    check(validateRoleLoopConfig(noLeadDoes).some((e) => e.includes("quality-verify-build") && e.includes("leadDoes")),
      `C OK: a thread with no leadDoes is refused (got ${JSON.stringify(validateRoleLoopConfig(noLeadDoes))})`);
    const leadJobNoCron: RoleLoopConfig = { ...QUALITY_LOOP, threads: QUALITY_LOOP.threads.map((t) => (t.id === "quality-verify-build" ? { ...t, cron: "" } : t)) };
    check(validateRoleLoopConfig(leadJobNoCron).some((e) => e.includes("quality-verify-build") && e.includes("cron")),
      `C OK: a lead-job thread with no cron is refused (got ${JSON.stringify(validateRoleLoopConfig(leadJobNoCron))})`);
    // The lead-job/worker-thread distinction is the table, not
    // the kind name: put "verify-build" in the dispatch table
    // and the verify thread becomes a worker thread (no cron
    // required).
    const verifyRouted: RoleLoopConfig = {
      ...QUALITY_LOOP,
      threads: QUALITY_LOOP.threads.map((t) => (t.id === "quality-verify-build" ? { ...t, cron: "" } : t)),
      dispatchTable: { ...QUALITY_LOOP.dispatchTable, "verify-build": { workflow: "apps/agentts/workflows/library/verify-build.ts", parallel: false } },
    };
    check(validateRoleLoopConfig(verifyRouted).length === 0,
      `C OK: a verify-build thread WITH a dispatch-table entry is a worker thread — no cron required (got ${JSON.stringify(validateRoleLoopConfig(verifyRouted))})`);
  }

  // --- C3: buildRoleLoopInput ---
  check(jobs.length === 0, `C OK: buildRoleLoopInput builds 0 jobs (got ${jobs.length}) — every thread is a lead job, never a job`);
  check(JSON.stringify(qualityInput.run.periodic ?? []) === JSON.stringify([
    { workflow: "message-check", cron: "@hourly", fields: { recipient: "quality" } },
    { workflow: "verify-build", cron: ROUND_CRON, leadJob: true },
    { workflow: "self-review", cron: ROUND_CRON, leadJob: true },
  ]),
    `C OK: buildRoleLoopInput carries the message-check periodic entry from the config, then derives exactly two periodic entries — the verify-build/self-review leadJobs on the round cron (got ${JSON.stringify(qualityInput.run.periodic)})`);
  check(JSON.stringify(Object.keys(qualityInput.run.dispatchTable)) === JSON.stringify(["message-check", "message-send"]),
    `C OK: the built dispatch table carries message-check + message-send (got ${JSON.stringify(Object.keys(qualityInput.run.dispatchTable))})`);
  {
    const broken: RoleLoopConfig = { ...QUALITY_LOOP, threads: QUALITY_LOOP.threads.map((t) => (t.id === "quality-verify-build" ? { ...t, waitsOn: ["quality-999"] } : t)) };
    let threw = "";
    try {
      buildRoleLoopInput(broken, testProject(STATE_DIR, path.join(WORKDIR, "c-broken")), QUALITY_OWNER, EMPTY_FIELDS, {
        workDir: path.join(WORKDIR, "c-broken-work"),
        stateDir: STATE_DIR,
        serverUrl: SERVER_URL,
        maxIterations: 1,
        runId: "quality-c-broken",
        launchedBy: "test-director",
      });
    } catch (e) {
      threw = String(e);
    }
    check(threw.includes("quality-999"), `C OK: buildRoleLoopInput throws on a broken config (got ${JSON.stringify(threw.slice(0, 120))})`);
  }

  // --- C4: validateLeadLoopInput guards ---
  {
    const good = validateLeadLoopInput(qualityInput);
    check(good.length === 0, `C OK: validateLeadLoopInput accepts the built Quality input clean (got ${JSON.stringify(good)})`);
    const badCron = structuredClone(qualityInput);
    (badCron.run.periodic as any[])[0].cron = 42;
    check(validateLeadLoopInput(badCron).some((e) => e.includes("periodic") && e.includes("cron")),
      `C OK: a periodic entry with a non-string cron is refused (got ${JSON.stringify(validateLeadLoopInput(badCron))})`);
    const badLeadJob = structuredClone(qualityInput);
    (badLeadJob.run.periodic as any[])[1].leadJob = "yes";
    check(validateLeadLoopInput(badLeadJob).some((e) => e.includes("verify-build") && e.includes("leadJob")),
      `C OK: a periodic entry with a non-boolean leadJob is refused (got ${JSON.stringify(validateLeadLoopInput(badLeadJob))})`);
    const badFields = structuredClone(qualityInput);
    (badFields.run as any).jobs = [{ jobId: "quality-x", kind: "verify-build", owner: QUALITY_OWNER, bucket: "ready", fields: "not-an-object" }];
    check(validateLeadLoopInput(badFields).some((e) => e.includes("quality-x") && e.includes("fields")),
      `C OK: a job whose fields are not an object is refused (got ${JSON.stringify(validateLeadLoopInput(badFields))})`);
    const dupJob = structuredClone(qualityInput);
    (dupJob.run as any).jobs = [
      { jobId: "quality-x", kind: "verify-build", owner: QUALITY_OWNER, bucket: "ready", fields: {} },
      { jobId: "quality-x", kind: "self-review", owner: QUALITY_OWNER, bucket: "ready", fields: {} },
    ];
    check(validateLeadLoopInput(dupJob).some((e) => e.includes("quality-x") && e.includes("duplicate")),
      `C OK: a duplicate jobId is refused (got ${JSON.stringify(validateLeadLoopInput(dupJob))})`);
    const noCron = structuredClone(qualityInput);
    (noCron.run.periodic as any[])[1].cron = "";
    // The validator refuses the empty cron; its message does not
    // name the entry ("every periodic entry needs a cron string"),
    // so the assertion is on the refusal + the cron wording, not
    // on the entry name.
    check(validateLeadLoopInput(noCron).some((e) => e.includes("cron")),
      `C OK: a periodic entry with no cron is refused (got ${JSON.stringify(validateLeadLoopInput(noCron))})`);
  }

  // --- C5: claimJob on the empty job list ---
  // The loop has no jobs to claim: the lead jobs live in
  // periodic, not in the jobs list, so the claim step has
  // nothing to claim and nothing to skip.
  {
    const c = claimJob(jobs, QUALITY_OWNER, new Set(), new Set(), new Set(), new Set());
    check(c.claimed === null, `C OK: claimJob claims nothing on the empty job list (got ${c.claimed?.jobId ?? "null"})`);
    check(c.skipped.length === 0, `C OK: claimJob skips nothing on the empty job list (got ${c.skipped.length})`);
    check(c.otherOwnerCount === 0, `C OK: claimJob counts no other-owner jobs on the empty job list (got ${c.otherOwnerCount})`);
  }

  // --- C6: the dispatch negative ---
  // No Quality kind is routable: the loop calls into no
  // focused workflow, so it adds no dispatch cases and no
  // ROUTABLE_WORKFLOWS entries. "verify-fix" IS routable —
  // it is the merge's verify-fix workflow, not this loop's
  // verify thread — and it is NOT in this loop's table.
  // "merge" IS routable — it is Landing's merge workflow,
  // not this loop's — and it is NOT in this loop's table.
  check(!ROUTABLE_WORKFLOWS.includes("verify-build") && !ROUTABLE_WORKFLOWS.includes("self-review"),
    `C OK: ROUTABLE_WORKFLOWS carries no Quality thread kind (verify-build/self-review)`);
  check(!ROUTABLE_WORKFLOWS.includes("verify-batch") && !ROUTABLE_WORKFLOWS.includes("fix-round-verify"),
    `C OK: ROUTABLE_WORKFLOWS carries no Quality on-demand kind (verify-batch/fix-round-verify)`);
  check((ROUTABLE_WORKFLOWS as readonly string[]).includes("verify-fix"),
    `C OK: ROUTABLE_WORKFLOWS does carry verify-fix — the merge's workflow, not this loop's verify thread`);
  check(!("verify-fix" in QUALITY_LOOP.dispatchTable),
    "C OK: verify-fix is NOT in this loop's dispatch table — the loop never calls the merge's verify-fix workflow");
  check((ROUTABLE_WORKFLOWS as readonly string[]).includes("merge"),
    `C OK: ROUTABLE_WORKFLOWS does carry merge — Landing's workflow, not this loop's`);
  check(!("merge" in QUALITY_LOOP.dispatchTable),
    "C OK: merge is NOT in this loop's dispatch table — the loop never calls Landing's merge workflow");

  // --- C7: isCronDue for the round cron (UTC evaluation) ---
  // 15:00 UTC is 07:00 PST (the 7am day boundary); 16:00 UTC is
  // 08:00 PST (no round — the day cadence is every 2 hours).
  check(isCronDue(ROUND_CRON, "2026-11-26T15:00:00.000Z"), "C OK: the round cron is due at 15:00 UTC (7am PST)");
  check(!isCronDue(ROUND_CRON, "2026-11-26T16:00:00.000Z"), "C OK: the round cron is not due at 16:00 UTC (8am PST)");
  check(isCronDue(ROUND_CRON, "2026-11-26T23:00:00.000Z"), "C OK: the round cron is due at 23:00 UTC (3pm PST)");
  check(isCronDue(ROUND_CRON, "2026-11-27T03:00:00.000Z"), "C OK: the round cron is due at 03:00 UTC (7pm PST)");
  check(isCronDue(ROUND_CRON, "2026-11-27T07:00:00.000Z"), "C OK: the round cron is due at 07:00 UTC (11pm PST)");
  check(isCronDue(ROUND_CRON, "2026-11-27T11:00:00.000Z"), "C OK: the round cron is due at 11:00 UTC (3am PST)");
  check(!isCronDue(ROUND_CRON, "2026-11-26T00:00:00.000Z"), "C OK: the round cron is not due at 00:00 UTC (4pm PST)");
  check(!isCronDue(ROUND_CRON, "2026-11-26T15:30:00.000Z"), "C OK: the round cron is not due at 15:30 UTC (minute 30)");
  check(!isCronDue(ROUND_CRON, "not-a-date"), "C OK: the round cron is never due on an invalid date");

  // --- C8: the verification protocol ---
  // The verify thread encodes Quality's INDEPENDENT READ (the
  // verification protocol for Quality, not for Implementation):
  // the lead runs the grounding, the copy audit, and the
  // diffs read in full, spawns a verification worker per
  // build for the section re-run, reviews its evidence,
  // and issues the verdict; tsc NOT re-run by Quality, the
  // leg re-run where applicable. This is NOT Implementation's
  // self-verify (manifest audit, code read, typecheck —
  // without a section re-run, without a leg re-run): the two
  // verifications are different, and the section re-run IS
  // part of Quality's — now done by the verification worker,
  // not by the lead directly.
  check(tVerify.leadDoes.includes("grounding") && tVerify.leadDoes.includes("copy audit") && tVerify.leadDoes.includes("diffs read in full"),
    `C OK: the verify thread names grounding + copy audit + diffs read in full (got ${JSON.stringify(tVerify.leadDoes)})`);
  check(tVerify.leadDoes.includes("verification worker") && tVerify.leadDoes.includes("reviews the worker's re-run evidence") && tVerify.leadDoes.includes("final READY judgment is always the lead's"),
    `C OK: the verify thread names the verification worker + the lead's review of its evidence + the lead's final judgment (got ${JSON.stringify(tVerify.leadDoes)})`);
  check(tVerify.leadDoes.includes("the section re-run") && tVerify.leadDoes.includes("tsc NOT re-run"),
    `C OK: the verify thread names the section re-run and tsc NOT re-run by Quality (got ${JSON.stringify(tVerify.leadDoes)})`);
  check(!tVerify.leadDoes.includes("no section re-run") && !tVerify.leadDoes.includes("no leg re-run"),
    "C OK: the verify thread does NOT encode the lead's self-verify protocol — no 'no section re-run' wording for Quality's verification");
  check((tVerify.waitsOn ?? []).length === 0,
    "C OK: the verify thread carries no waitsOn — its work is per-build, independent of the self-review thread");
  {
    const skill = read(path.join(COPY_ROOT, "docs", "skills", "quality.md")) ?? "";
    check(skill.length > 0, "C OK: the Quality boot skill exists and is readable");
    check(skill.includes("grounding") && skill.includes("copy audit") && skill.includes("diffs read in full"),
      "C OK: the skill states the independent read (grounding, copy audit, diffs read in full)");
    check(skill.includes("verification worker") && skill.includes("reviews") && skill.includes("final READY judgment is always the lead's"),
      "C OK: the skill states the verification-worker shape (verification worker + the lead's review of its evidence + the lead's final judgment)");
    check(skill.includes("the section re-run") && skill.includes("tsc NOT re-run"),
      "C OK: the skill states the section re-run and tsc NOT re-run by Quality");
    check(!skill.includes("no section re-run") && !skill.includes("no leg re-run"),
      "C OK: the skill carries no 'no section re-run' wording for Quality's verification — the section re-run IS part of it");
  }

  /* ---------------- §D: live runs ---------------- */

  // ---- Case D1: the round — both lead jobs due at a round
  // time, none due off-round; the lead jobs fire (never
  // dispatched) and the message-check periodic dispatches once
  // (@hourly is due at minute 0). The loop has no worker
  // threads, so the round is the parked iteration (ledger tail
  // + health + liveness) plus the one poll dispatch.
  {
    const loopId = "quality-loop-d1";
    const c1 = buildQualityCase({ name: "d1-round", loopId, runId: "loop-d1-run1", jobFields: {}, maxIterations: 1, now: "2026-11-26T15:00:00Z" });
    const out1 = driveLoop("loop-d1-run1", c1.input);
    if (out1) {
      check(out1.verdict === "completed", `D1 run 1 verdict completed (got ${out1.verdict})`);
      check(JSON.stringify(out1.leadJobsDue) === JSON.stringify(["verify-build", "self-review"]),
        `D1 run 1 leadJobsDue is [verify-build, self-review] — the lead jobs fire on the round cron (got ${JSON.stringify(out1.leadJobsDue)})`);
      check((out1.submitted as any[]).length === 1 && (out1.submitted as any[])[0]?.jobId === "periodic-message-check", `D1 run 1 submitted is exactly the message-check poll — lead jobs are never dispatched (got ${JSON.stringify((out1.submitted as any[]).map((s: any) => s.jobId))})`);
      check((out1.jobs as any[]).length === 1 && (out1.jobs as any[])[0]?.outcome === "pending", `D1 run 1 has one job outcome — the poll pending (dispatched, not yet collected) (got ${JSON.stringify((out1.jobs as any[]).map((j: any) => j.outcome))})`);
      check((out1.collected as any[]).length === 0, `D1 run 1 collected is empty — nothing to collect (got ${(out1.collected as any[]).length})`);
      check(out1.interruptCount === 0, "D1 run 1 no interrupts");
      // The queue holds the loop run's own entry (submitted by
      // `cli run` to drive the loop) plus the message-check
      // sub-run the loop dispatched. The report's `submitted`
      // array (one entry, above) is the dispatch proof.
      check(queueEntries() !== null && queueEntries()!.length === 2 && JSON.stringify(queueEntries()!.map((e) => e.runId)) === JSON.stringify(["loop-d1-run1", "quality-loop-d1-periodic-message-check"]),
        `D1 run 1 the queue holds the loop run + the message-check sub-run (got ${JSON.stringify(queueEntries()?.map((e) => e.runId))})`);
    }
    const live1 = readJson(path.join(STATE_DIR, "liveness", "quality-loop-d1.json"));
    if (live1) {
      check(live1.loopId === loopId && live1.role === "quality" && live1.owner === QUALITY_OWNER,
        `D1 the liveness file names the loop, role, and owner (got ${JSON.stringify(live1.loopId)}/${JSON.stringify(live1.role)}/${JSON.stringify(live1.owner)})`);
      // periodicRunsDone carries the message-check poll: it ran
      // as a synthetic sub-run job (skeleton step 1g). Both lead
      // jobs are recorded as due in the report's leadJobsDue,
      // never dispatched, never a synthetic job.
      check(JSON.stringify(live1.periodicRunsDone) === JSON.stringify(["message-check"]),
        `D1 the liveness periodicRunsDone is [message-check] — the poll ran as a sub-run (got ${JSON.stringify(live1.periodicRunsDone)})`);
      check(live1.jobsClaimed === 1 && live1.jobsCompleted === 0 && live1.jobsPending === 1,
        `D1 the liveness counts are 1/0/1 — the poll claimed, none completed, one pending (got ${JSON.stringify(live1.jobsClaimed)}/${JSON.stringify(live1.jobsCompleted)}/${JSON.stringify(live1.jobsPending)})`);
    } else {
      fail("D1 the liveness file is readable after run 1");
    }
    // Run 2 at 16:00 UTC (8am PST — NOT a round time): no lead
    // job is due. Same loopId, so the liveness seed read runs
    // (the run must not fail on the prior liveness file). The
    // report's submitted/collected lists are CUMULATIVE across
    // runs (seeded from the liveness), so run 2 still carries
    // the run-1 poll under submitted — and collects its result.
    // periodicRunsDone is PER-RUN, not seeded: run 2 skips the
    // poll (already collected, skeleton step 1g), so it reads
    // empty after run 2.
    const c2 = buildQualityCase({ name: "d1-offround", loopId, runId: "loop-d1-run2", jobFields: {}, maxIterations: 1, now: "2026-11-26T16:00:00Z" });
    const out2 = driveLoop("loop-d1-run2", c2.input);
    if (out2) {
      check(out2.verdict === "completed", `D1 run 2 verdict completed (got ${out2.verdict})`);
      check(JSON.stringify(out2.leadJobsDue) === JSON.stringify([]),
        `D1 run 2 leadJobsDue is empty — no lead job fires off-round (got ${JSON.stringify(out2.leadJobsDue)})`);
      check((out2.submitted as any[]).length === 1 && (out2.submitted as any[])[0]?.jobId === "periodic-message-check", `D1 run 2 submitted still carries the run-1 poll (cumulative — not a re-dispatch) (got ${JSON.stringify((out2.submitted as any[]).map((s: any) => s.jobId))})`);
      check((out2.collected as any[]).length === 1 && (out2.collected as any[])[0]?.jobId === "periodic-message-check", `D1 run 2 collects the run-1 poll's sub-run (got ${JSON.stringify((out2.collected as any[]).map((c: any) => c.jobId))})`);
    }
    const live2 = readJson(path.join(STATE_DIR, "liveness", "quality-loop-d1.json"));
    if (live2) {
      check(JSON.stringify(live2.periodicRunsDone) === JSON.stringify([]),
        `D1 the liveness periodicRunsDone is empty after run 2 — the poll was skipped (already collected) (got ${JSON.stringify(live2.periodicRunsDone)})`);
      check(live2.jobsClaimed === 1 && live2.jobsCompleted === 1 && live2.jobsPending === 0,
        `D1 the liveness counts are 1/1/0 after run 2 — the poll claimed + collected, none pending (got ${JSON.stringify(live2.jobsClaimed)}/${JSON.stringify(live2.jobsCompleted)}/${JSON.stringify(live2.jobsPending)})`);
    } else {
      fail("D1 the liveness file is readable after run 2");
    }
  }

  // ---- Cases D2a–D2b: one per on-demand item — the loop never calls it.
  {
    const items = [
      { suffix: "D2a", kind: "verify-batch" },
      { suffix: "D2b", kind: "fix-round-verify" },
    ];
    for (const item of items) {
      const loopId = "quality-loop-" + item.suffix.toLowerCase();
      const runId = "loop-" + item.suffix.toLowerCase() + "-run1";
      const c = buildQualityCase({
        name: item.suffix + "-ondemand",
        loopId,
        runId,
        jobFields: {},
        maxIterations: 1,
        // 00:30 UTC — the self-review cron is not due (no round
        // at 00:30), so no lead job is due either.
        now: "2026-11-26T00:30:00Z",
        jobs: [{ jobId: "d2-" + item.kind, kind: item.kind, owner: QUALITY_OWNER, bucket: "ready", fields: {} }],
      });
      const out = driveLoop(runId, c.input);
      if (out) {
        const job = (out.jobs as any[])[0];
        check(job?.outcome === "refused", `${item.suffix} ${item.kind} refused (got ${job?.outcome})`);
        check(
          typeof job?.reason === "string" && job.reason === "no dispatch-table entry for kind " + item.kind,
          `${item.suffix} refusal names the missing dispatch-table entry for kind ${item.kind} (got ${JSON.stringify(job?.reason)})`,
        );
        check(out.submitted.length === 0, `${item.suffix} nothing submitted for ${item.kind}`);
        check(queueEntry(loopId + "-d2-" + item.kind) === null, `${item.suffix} no queue entry for ${item.kind}`);
        check((out.leadJobsDue as string[]).length === 0, `${item.suffix} no lead job due mid-hour (the lead jobs fire on their cron only)`);
      }
    }
  }

  // ---- Case D3: cross-run liveness resume — a second run at
  // the same round time re-fires the lead jobs (once per loop
  // run, per the skeleton — lead jobs are recorded as due, never
  // dispatched) and the liveness record is durable.
  {
    const loopId = "quality-loop-d3";
    const c1 = buildQualityCase({ name: "d3-resume", loopId, runId: "loop-d3-run1", jobFields: {}, maxIterations: 1, now: "2026-11-26T15:00:00Z" });
    const out1 = driveLoop("loop-d3-run1", c1.input);
    if (out1) {
      check(out1.verdict === "completed", `D3 run 1 verdict completed (got ${out1.verdict})`);
      check(JSON.stringify(out1.leadJobsDue) === JSON.stringify(["verify-build", "self-review"]),
        `D3 run 1 leadJobsDue is [verify-build, self-review] (got ${JSON.stringify(out1.leadJobsDue)})`);
    }
    const live1 = readJson(path.join(STATE_DIR, "liveness", "quality-loop-d3.json"));
    check(live1 !== null && JSON.stringify(live1.periodicRunsDone) === JSON.stringify(["message-check"]),
      `D3 the liveness periodicRunsDone is [message-check] after run 1 — the poll ran (got ${JSON.stringify(live1?.periodicRunsDone)})`);
    check(live1 !== null && live1.jobsClaimed === 1 && live1.jobsCompleted === 0 && live1.jobsPending === 1,
      `D3 the liveness counts are 1/0/1 after run 1 (got ${JSON.stringify(live1?.jobsClaimed)}/${JSON.stringify(live1?.jobsCompleted)}/${JSON.stringify(live1?.jobsPending)})`);
    // Run 2, same loopId, same now: the liveness seed read runs
    // (the run must not fail on the prior liveness file), the
    // lead jobs fire again (once per loop run), and the record
    // stays durable. The report's submitted/collected lists are
    // cumulative: run 2 still carries the run-1 poll under
    // submitted and collects its result; periodicRunsDone is
    // per-run, so it reads empty after run 2 (the poll was
    // skipped — already collected).
    const c2 = buildQualityCase({ name: "d3-resume-2", loopId, runId: "loop-d3-run2", jobFields: {}, maxIterations: 1, now: "2026-11-26T15:00:00Z" });
    const out2 = driveLoop("loop-d3-run2", c2.input);
    if (out2) {
      check(out2.verdict === "completed", `D3 run 2 verdict completed — the run resumes from liveness (got ${out2.verdict})`);
      check(JSON.stringify(out2.leadJobsDue) === JSON.stringify(["verify-build", "self-review"]),
        `D3 run 2 leadJobsDue is [verify-build, self-review] again — lead jobs fire once per loop run (got ${JSON.stringify(out2.leadJobsDue)})`);
      check((out2.submitted as any[]).length === 1 && (out2.submitted as any[])[0]?.jobId === "periodic-message-check", `D3 run 2 submitted still carries the run-1 poll (cumulative — not a re-dispatch) (got ${JSON.stringify((out2.submitted as any[]).map((s: any) => s.jobId))})`);
      check((out2.collected as any[]).length === 1 && (out2.collected as any[])[0]?.jobId === "periodic-message-check", `D3 run 2 collects the run-1 poll's sub-run (got ${JSON.stringify((out2.collected as any[]).map((c: any) => c.jobId))})`);
    }
    const live2 = readJson(path.join(STATE_DIR, "liveness", "quality-loop-d3.json"));
    check(live2 !== null && JSON.stringify(live2.periodicRunsDone) === JSON.stringify([]),
      `D3 the liveness periodicRunsDone is empty after run 2 — the poll was skipped in run 2 (already collected) (got ${JSON.stringify(live2?.periodicRunsDone)})`);
    check(live2 !== null && live2.jobsClaimed === 1 && live2.jobsCompleted === 1 && live2.jobsPending === 0,
      `D3 the liveness counts are 1/1/0 after run 2 (got ${JSON.stringify(live2?.jobsClaimed)}/${JSON.stringify(live2?.jobsCompleted)}/${JSON.stringify(live2?.jobsPending)})`);
  }

  // ---- Case D4: interrupts — queued continues + acked,
  // interrupt stops with verdict "interrupted", kill acks +
  // exits + the lease note, an invalid interrupt is recorded
  // unacked and the loop continues.
  {
    // D4a: a queued interrupt — the loop continues to its work,
    // the ack file carries it, interruptCount 1.
    const loopQ = "quality-loop-d4a";
    queueInterrupt(loopQ, validInterrupt(loopQ, "d4a-q1", "queued", "run the round chain"));
    const cQ = buildQualityCase({
      name: "d4a-queued",
      loopId: loopQ,
      runId: "loop-d4a-run1",
      jobFields: {},
      maxIterations: 1,
      now: "2026-11-26T15:00:00Z",
    });
    const outQ = driveLoop("loop-d4a-run1", cQ.input);
    if (outQ) {
      check(outQ.verdict === "completed", `D4a verdict completed (got ${outQ.verdict})`);
      check(outQ.interruptCount === 1, `D4a interruptCount 1 (got ${outQ.interruptCount})`);
      check((outQ.interrupts as any[]).length === 1 && (outQ.interrupts as any[])[0]?.ack !== null, "D4a the queued interrupt is acked");
      check((outQ.interrupts as any[])[0]?.ack?.stopPoint === "job-boundary:iteration 1", "D4a the ack names the job boundary");
      check((outQ.interrupts as any[])[0]?.ack?.jobState === "idle", "D4a the ack carries the idle job state");
      check(JSON.stringify(outQ.leadJobsDue) === JSON.stringify(["verify-build", "self-review"]),
        `D4a the loop continued past the queued interrupt — the lead jobs still fire (got ${JSON.stringify(outQ.leadJobsDue)})`);
      check((outQ.submitted as any[]).length === 1 && (outQ.submitted as any[])[0]?.jobId === "periodic-message-check", "D4a exactly the message-check poll submitted — lead jobs are never dispatched");
    }
    const acksQ = readAcks(loopQ);
    check(acksQ.length === 1 && acksQ[0].interruptId === "d4a-q1", "D4a the ack file carries the queued interrupt's ack");
    check(read(interruptQueuePath(STATE_DIR, loopQ))?.includes("d4a-q1") === true, "D4a the Director's message reached the lead's queue file");
    // A second loop run sees the same interrupt as already
    // acked — it is not processed twice.
    const cQ2 = buildQualityCase({
      name: "d4a-rerun",
      loopId: loopQ,
      runId: "loop-d4a-run2",
      jobFields: {},
      maxIterations: 1,
      now: "2026-11-26T15:00:00Z",
      jobs: [],
    });
    const outQ2 = driveLoop("loop-d4a-run2", cQ2.input);
    if (outQ2) {
      check(outQ2.interruptCount === 0, `D4a rerun interruptCount 0 — the acked interrupt is not re-processed (got ${outQ2.interruptCount})`);
    }
    check(readAcks(loopQ).length === 1, "D4a rerun appended no second ack");

    // D4b: an interrupt-level interrupt — the loop stops with
    // verdict "interrupted", the ack carries stopPoint +
    // jobState.
    const loopI = "quality-loop-d4b";
    queueInterrupt(loopI, validInterrupt(loopI, "d4b-i1", "interrupt", "run the round chain"));
    const cI = buildQualityCase({
      name: "d4b-interrupt",
      loopId: loopI,
      runId: "loop-d4b-run1",
      jobFields: {},
      maxIterations: 3,
      now: "2026-11-26T15:00:00Z",
      jobs: [],
    });
    const outI = driveLoop("loop-d4b-run1", cI.input);
    if (outI) {
      check(outI.verdict === "interrupted", `D4b verdict interrupted (got ${outI.verdict})`);
      check(outI.interruptCount === 1, "D4b interruptCount 1");
      check((outI.interrupts as any[])[0]?.ack?.stopPoint === "trap-boundary:iteration 1", "D4b the ack names the trap boundary");
      check((outI.notes as string[]).some((n) => n.includes("interrupt d4b-i1") && n.includes("trap-boundary:iteration 1")), "D4b the note names the interrupt + the stop point");
      check(outI.iterations === 0, `D4b the loop stopped before any iteration's work (got ${outI.iterations})`);
    }
    const acksI = readAcks(loopI);
    check(acksI.length === 1 && acksI[0].interruptId === "d4b-i1" && acksI[0].level === "interrupt", "D4b the ack file carries the interrupt's ack");

    // D4c: a kill-level interrupt — ack + exit + the report
    // note names the lease re-queue.
    const loopK = "quality-loop-d4c";
    queueInterrupt(loopK, validInterrupt(loopK, "d4c-k1", "kill", "run the round chain"));
    const cK = buildQualityCase({
      name: "d4c-kill",
      loopId: loopK,
      runId: "loop-d4c-run1",
      jobFields: {},
      maxIterations: 3,
      now: "2026-11-26T15:00:00Z",
      jobs: [],
    });
    const outK = driveLoop("loop-d4c-run1", cK.input);
    if (outK) {
      check(outK.verdict === "interrupted", `D4c verdict interrupted (got ${outK.verdict})`);
      check((outK.interrupts as any[])[0]?.ack?.stopPoint === "kill:iteration 1", "D4c the ack names the kill boundary");
      check(
        (outK.notes as string[]).some((n) => n.includes("kill interrupt d4c-k1") && n.includes("re-queues on its lease")),
        "D4c the note names the kill + the lease re-queue",
      );
    }
    const acksK = readAcks(loopK);
    check(acksK.length === 1 && acksK[0].level === "kill", "D4c the ack file carries the kill's ack");

    // D4d: an invalid interrupt (no countermanded order) — the
    // loop records it unacked and continues.
    const loopBad = "quality-loop-d4d";
    queueInterrupt(loopBad, { ...validInterrupt(loopBad, "d4d-b1", "queued", "run the round chain"), countermandsOrder: "" });
    const cBad = buildQualityCase({
      name: "d4d-invalid",
      loopId: loopBad,
      runId: "loop-d4d-run1",
      jobFields: {},
      maxIterations: 2,
      now: "2026-11-26T15:00:00Z",
      jobs: [],
    });
    const outBad = driveLoop("loop-d4d-run1", cBad.input);
    if (outBad) {
      check(outBad.verdict === "completed", `D4d verdict completed — the invalid interrupt did not stop the loop (got ${outBad.verdict})`);
      check(outBad.interruptCount === 1, "D4d interruptCount 1 (the invalid interrupt is recorded once, not once per iteration)");
      check((outBad.interrupts as any[])[0]?.ack === null, "D4d the invalid interrupt is recorded unacked");
      check(
        (outBad.notes as string[]).some((n) => n.includes("d4d-b1") && n.includes("countermandsOrder")),
        "D4d the note names the invalid interrupt + its error",
      );
    }
    check(readAcks(loopBad).length === 0, "D4d no ack appended for the invalid interrupt");
  }

  // ---- Case D5: a dry-run with an interrupt-level interrupt
  // plans the stop but appends no ack.
  {
    const loopId = "quality-loop-d5";
    queueInterrupt(loopId, validInterrupt(loopId, "d5-i1", "interrupt", "run the round chain"));
    const c = buildQualityCase({
      name: "d5-dryrun",
      loopId,
      runId: "loop-d5-run1",
      jobFields: {},
      maxIterations: 3,
      now: "2026-11-26T15:00:00Z",
      dryRun: true,
      jobs: [],
    });
    const out = driveLoop("loop-d5-run1", c.input);
    if (out) {
      check(out.verdict === "interrupted", `D5 verdict interrupted — the plan shows the stop (got ${out.verdict})`);
      check(out.dryRun === true, "D5 the run is a dry-run");
      check(out.interruptCount === 1, "D5 interruptCount 1 (the plan shows the interrupt)");
      check((out.interrupts as any[])[0]?.ack !== null, "D5 the plan carries the would-be ack");
    }
    check(readAcks(loopId).length === 0, "D5 no ack appended in a dry-run");
    check(fs.existsSync(path.join(STATE_DIR, "liveness", "quality-loop-d5.json")) === false, "D5 no liveness written in a dry-run");
  }
  } finally {
    await stopServer();
  }

  // Kill-class hostile + cross-shift (+2): sole-cause exhaustion
  // exits 137, any genuine FAIL exits 1; recurrence raises the
  // sustained headroom; section attempt >1 starts raised with fresh
  // identities; sustain resets on a dip; a below-final-floor
  // availability refuses by name instead of re-entering.
  {
    const firstKill = externalSigkillHeadroom(1, 1);
    const repeatKill = externalSigkillHeadroom(2, 1);
    const instant = waitForMemoryHeadroom(
      { ...firstKill, deadlineMs: 5_000, sustainMs: 40 },
      { available: () => firstKill.floorBytes, pollMs: 1 },
    );
    check(
      soleKillClassExitCode(["kill-class", "kill-class"], 1) === KILL_CLASS_EXIT_CODE &&
        soleKillClassExitCode(["kill-class", "genuine"], 1) === 1 &&
        soleKillClassExitCode(["genuine"], 0) === 1 &&
        soleKillClassExitCode(["kill-class"], 0) === 1 &&
        soleKillClassExitCode([], 1) === 1 &&
        harnessThrowExitCode(["kill-class"], 1, true) === KILL_CLASS_EXIT_CODE &&
        harnessThrowExitCode([], 1, true) === KILL_CLASS_EXIT_CODE &&
        harnessThrowExitCode(["kill-class"], 1, false) === 1 &&
        harnessThrowExitCode(["genuine"], 1, true) === 1 &&
        harnessThrowExitCode([], 0, false) === 1 &&
        firstKill.floorBytes === 2 * GIB && firstKill.finalFloorBytes === 2 * GIB &&
        firstKill.sustainMs === 30_000 && firstKill.deadlineMs === 600_000 &&
        repeatKill.floorBytes === 3 * GIB && repeatKill.finalFloorBytes === 2.5 * GIB &&
        repeatKill.sustainMs === 60_000 && repeatKill.deadlineMs === 600_000 &&
        instant.met && instant.waitedMs >= 35,
      `KILLCLASS HOSTILE OK: sole-cause kill-class exhaustion exits ${KILL_CLASS_EXIT_CODE} including a harness throw downstream of it, any genuine FAIL or throw exits 1; repeat kill raises headroom ${firstKill.floorBytes}B/${firstKill.sustainMs}ms sustain -> ${repeatKill.floorBytes}B/${repeatKill.sustainMs}ms sustain (final floor ${repeatKill.finalFloorBytes}B), met floor still waits the sustain window (waited ${instant.waitedMs}ms)`,
      "genuine",
    );
    let reads = 0;
    const dipped = waitForMemoryHeadroom(
      { ...repeatKill, deadlineMs: 5_000, sustainMs: 40 },
      { available: () => (++reads === 3 ? 0 : repeatKill.floorBytes), pollMs: 1 },
    );
    const belowFinal = waitForMemoryHeadroom(
      { ...repeatKill, deadlineMs: 30, sustainMs: 5 },
      { available: () => 2_210_082_816, pollMs: 1 },
    );
    check(
      sectionAttemptFrom("2", "") === 2 &&
        sectionAttemptFrom(undefined, "-a3") === 3 &&
        sectionAttemptFrom("bogus", "") === 1 &&
        sectionAttemptFrom("9", "") === 3 &&
        externalSigkillHeadroom(1, 2).floorBytes === repeatKill.floorBytes &&
        externalSigkillHeadroom(1, 2).sustainMs === repeatKill.sustainMs &&
        identitySuffixFor(1) === "" && identitySuffixFor(2) === "-a2" &&
        dipped.met && dipped.waitedMs >= 35 &&
        !belowFinal.met && belowFinal.floorBytes === repeatKill.finalFloorBytes,
      `KILLCLASS CROSS-SHIFT OK: section attempt >1 starts raised (env/suffix, bogus -> 1, capped 3) under fresh identity ${identitySuffixFor(2)}, sustain resets on dip then passes (waited ${dipped.waitedMs}ms), available 2210082816B refuses at raised final floor ${belowFinal.floorBytes}B`,
      "genuine",
    );
  }

  console.log("");
  if (FAILURES.length) {
    console.log(`ROLELOOPQUALITY FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return soleKillClassExitCode(FAILURE_KINDS, KILL_CLASS_EXHAUSTIONS.length);
  }
  console.log("PASS role-loop-quality (inventory check, agentts check, pure unit checks, live scratch-tree runs — all through the CLI on direct)");
  return 0;
}

let code: number;
try {
  code = await main();
} catch (e) {
  // A throw downstream of a kill-class exhaustion is part of
  // the cascade, not a genuine assertion; any other throw is
  // genuine. Sole-cause accounting decides 137 vs 1.
  code = harnessThrowExitCode(FAILURE_KINDS, KILL_CLASS_EXHAUSTIONS.length, killClassFlow);
  console.error(`FAIL: test-role-loop-quality harness threw: ${e instanceof Error ? e.message : String(e)}`);
}
if (code === KILL_CLASS_EXIT_CODE) {
  console.log(
    `KILL-CLASS EXHAUSTION: sole failure cause is ${KILL_CLASS_EXHAUSTIONS.join(" ;; ")}; ` +
      `no genuine FAIL assertion — exiting ${KILL_CLASS_EXIT_CODE} for the section-level staged-headroom retry`,
  );
}
process.exit(code);
