#!/usr/bin/env bun
/**
 * CLI+direct happy paths for any() and race() (Linear BRA-144).
 *
 * all() has a CLI+direct e2e test (test-bra90.ts FORK, N-branch
 * all()), but any() and race() had only mock coverage plus
 * Host-API-direct failure paths (test-bra121.ts). No CLI+direct
 * happy path existed for either.
 *
 * Fixture tests/workflows/workflow-bra144-any-race.ts suspends its
 * winning branches on real sleep traps (5ms) and proves the losers
 * never run via a marker file only a loser's exec would write:
 *   A. any() — the first branch throws, the 5ms branch returns
 *      "fast", the exec branch would write "slow" to the marker.
 *      Run through the CLI with --wait on direct: done, winner
 *      "fast", marker empty (the loser never ran).
 *   B. race() — the first branch returns "fast" after a 5ms sleep;
 *      the exec branch would write "slow" and the third would
 *      throw. Submitted through the CLI, driven by a separate
 *      `queue run` process, read back with `result`: done, winner
 *      "fast", marker empty.
 * (Sequential driver: the first branch is always the first
 * settler — workflow-race.ts documents that true time-based racing
 * needs the real scheduler (M3). These paths prove the join
 * mechanics in array order, not a wall-clock race.)
 *
 * Notes, stated plainly:
 * - AGENTTS_WORKER_SERVER points at a closed port: these runs have
 *   no job traps, but a Host's notifyEvent must never post test
 *   events to the production server (port 18741) — the BRA-133
 *   lesson. The dead port fails fast and is swallowed.
 * - The 5ms sleep is a real suspension, not a placeholder; the
 *   winner does not depend on wall-clock ordering between branches
 *   (sequential driver), so there is no flaky timing assertion.
 *
 *   bun tests/test-bra144.ts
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
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKDIR = process.env.BRA144_WORKDIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "bra144-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const WF = path.join(ROOT, "tests", "workflows", "workflow-bra144-any-race.ts");
// No job traps in this fixture, but notifyEvent must never reach the
// production server (BRA-133): point it at a closed port.
process.env.AGENTTS_WORKER_SERVER = "http://127.0.0.1:59999";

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

// CLI legs run under a named finite bound with full death
// capture: a spawnSync signal kill leaves status null and often
// empty stdout/stderr, so `status ?? 1` collapses an external
// SIGKILL (the OOM/load class) into a clean rc1 with empty text
// — closure73 bra144 died exactly that way (single attempt,
// ok 10, rc1, leg A `run --wait` empty output, signal
// unrecorded; the capture gap BACKLOG 12391 never widened here,
// and the old unnamed 120s bound was also below in-drive child
// runtimes). Capture signal+error+elapsed+tails on every leg
// and name them in the failure detail — never a bare rc.
const CLI_TIMEOUT_MS = 900_000;
const CLI_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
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
// historical names; attempt >1 namespaces runId/state/marker.
const IDENTITY_SUFFIX = SECTION_ATTEMPT > 1 ? `-a${SECTION_ATTEMPT}` : "";
if (SECTION_ATTEMPT > 1) {
  console.log(`bra144: section attempt ${SECTION_ATTEMPT} — external-SIGKILL retry headroom starts at the recurrence-raised requirement, identities namespaced ${IDENTITY_SUFFIX}`);
}
function legIdentity(base: string, retrySuffix: string): string {
  return `${base}${IDENTITY_SUFFIX}${retrySuffix}`;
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
// strictly inside the bound — the kernel/load kill. Bound expiry
// (SIGTERM + ETIMEDOUT), spawn-error SIGKILL, SIGKILL at/after the
// bound, plain nonzero exit, and clean exit never retry, so
// wedges and real failures are not masked.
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
function spawnCaptured(argv: string[]): CliResult {
  const started = Date.now();
  const r = spawnSync(BUN, argv, {
    encoding: "utf8",
    env: { ...process.env },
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
function cli(args: string[]): CliResult {
  return spawnCaptured([path.join(ROOT, "src", "cli.ts"), ...args]);
}
// A CLI leg retries exactly once, only on the external-SIGKILL
// signature. Submit/run legs take a fresh per-attempt identity
// (the attempt closure namespaces runId + state dir + marker by
// suffix): leg A's `run --wait` fuses submit+drive under the
// fixed runId bra144-any, so a killed child may or may not have
// enqueued/driven/settled it — proving that from queue evidence
// (the P2 pattern) is strictly more machinery than quarantining
// the dead attempt in its own state dir and re-running under
// bra144-any-retry, and it can never blindly re-submit a settled
// runId. Drive (`queue run`, the product's resume path) and
// `result` (read-only) legs re-enter the same identity directly.
// A second SIGKILL fails the leg with both kills named.
// Section-wide external-SIGKILL count: a repeat kill on a later
// leg is recurrence evidence and raises that leg's headroom.
let sectionSigkills = 0;
function cliWithRetry<T extends { result: CliResult }>(
  label: string,
  attempt: (suffix: string) => T,
): T & { killClass: boolean } {
  const first = attempt("");
  if (!isExternalSigkill(first.result)) return { ...first, killClass: false };
  sectionSigkills++;
  const headroom = externalSigkillHeadroom(sectionSigkills, SECTION_ATTEMPT);
  console.log(`${label} RETRY: external SIGKILL (${cliFailureDetail(first.result)}); waiting for sustained memory headroom (floor ${headroom.floorBytes}B, final floor ${headroom.finalFloorBytes}B, sustain ${headroom.sustainMs}ms, bound ${headroom.deadlineMs}ms), then one retry`);
  const wait = waitForMemoryHeadroom(headroom);
  if (!wait.met) {
    KILL_CLASS_EXHAUSTIONS.push(
      `${label} headroom refusal after external SIGKILL (final floor ${wait.floorBytes}B sustained ${headroom.sustainMs}ms not met within ${headroom.deadlineMs}ms; first kill ${cliFailureDetail(first.result)})`,
    );
    console.log(`${label} RETRY: headroom refusal — final floor ${wait.floorBytes}B sustained ${headroom.sustainMs}ms not met within bound ${headroom.deadlineMs}ms (waited ${wait.waitedMs}ms, available ${availableMemoryBytes()} bytes); retry refused below floor, leg fails by name`);
    return { ...first, killClass: true };
  }
  console.log(`${label} RETRY: waited ${wait.waitedMs}ms for headroom (available ${availableMemoryBytes()} bytes, floor met ${wait.floorBytes}B sustained ${headroom.sustainMs}ms); re-running under a fresh identity`);
  const second = attempt("-retry");
  if (isExternalSigkill(second.result)) {
    sectionSigkills++;
    KILL_CLASS_EXHAUSTIONS.push(
      `${label} external-SIGKILL budget exhausted (first kill ${cliFailureDetail(first.result)}; second kill ${cliFailureDetail(second.result)})`,
    );
    console.log(`${label} RETRY: second external SIGKILL (${cliFailureDetail(second.result)}); first kill was (${cliFailureDetail(first.result)})`);
    return { ...second, killClass: true };
  }
  return { ...second, killClass: false };
}

// Hostile: the classifier retries the external SIGKILL only —
// every neighbouring death is pinned — and the failure detail
// names signal/error/elapsed/tails, never a bare rc or empty text.
{
  const base: CliResult = { rc: 1, out: "out-tail", err: "err-tail", signal: "SIGKILL", error: null, timeoutMs: CLI_TIMEOUT_MS, elapsedMs: 259_000 };
  const detail = cliFailureDetail(base);
  check(
    isExternalSigkill(base) &&
      !isExternalSigkill({ ...base, signal: "SIGTERM", error: "ETIMEDOUT: timed out", elapsedMs: CLI_TIMEOUT_MS }) &&
      !isExternalSigkill({ ...base, error: "ENOENT: spawn failed" }) &&
      !isExternalSigkill({ ...base, elapsedMs: CLI_TIMEOUT_MS }) &&
      !isExternalSigkill({ ...base, signal: null }) &&
      !isExternalSigkill({ ...base, rc: 0 }) &&
      Number.isFinite(CLI_TIMEOUT_MS) && CLI_TIMEOUT_MS >= 900_000 &&
      CLI_MAX_BUFFER_BYTES === 16 * 1024 * 1024 &&
      detail.includes("SIGKILL") && detail.includes("elapsed 259000ms") &&
      detail.includes("out-tail") && detail.includes("err-tail"),
    `CAPTURE OK: classifier retries external SIGKILL only, detail names signal/elapsed/tails (got ${detail})`,
  );
}

function parseJson(out: string): any | null {
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
}
// Guarded read: a missing/corrupt queue is a named FAIL in the
// check detail, never a crash and never silently an empty queue.
function readQueue(stateDir: string): { entries: any[]; error: string | null } {
  const p = path.join(stateDir, "queue.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!Array.isArray(parsed)) return { entries: [], error: `queue.json is not an array (${typeof parsed})` };
    return { entries: parsed, error: null };
  } catch (e) {
    return { entries: [], error: `queue read failed: ${(e as Error).message}` };
  }
}
function markerExists(marker: string): { exists: boolean; error: string | null } {
  try {
    return { exists: fs.existsSync(marker), error: null };
  } catch (e) {
    return { exists: true, error: `marker stat failed: ${(e as Error).message}` };
  }
}

// ---------------------------------------------------------------- A. any() via --wait
let aFinal: { runId: string; stateDir: string; marker: string } | null = null;
{
  const attempt = cliWithRetry("A", (suffix) => {
    const runId = legIdentity("bra144-any", suffix);
    const stateDir = path.join(WORKDIR, `state-a${IDENTITY_SUFFIX}${suffix}`);
    const marker = path.join(WORKDIR, `${runId}.marker`);
    const result = cli([
      "run", WF, "--adapter", "direct", "--state-dir", stateDir,
      "--run-id", runId, "--input", JSON.stringify({ mode: "any", markerFile: marker }), "--wait",
    ]);
    return { result, runId, stateDir, marker };
  });
  aFinal = attempt;
  const r = attempt.result;
  const aKind: FailureKind = attempt.killClass ? "kill-class" : "genuine";
  check(r.rc === 0, `A CLI OK: any() run --wait exited 0 (got ${r.rc}; ${cliFailureDetail(r)})`, aKind);
  const res = parseJson(r.out);
  check(
    res !== null && res.winner === "fast",
    `A ANY OK: any() returns the first success "fast" (got ${JSON.stringify(res)?.slice(0, 120)}; ${cliFailureDetail(r)})`, aKind,
  );
  const q = readQueue(attempt.stateDir);
  check(
    q.error === null && q.entries.find((e) => e.runId === attempt.runId)?.status === "done",
    `A ANY OK: queue entry for ${attempt.runId} is done (got ${q.entries.find((e) => e.runId === attempt.runId)?.status ?? "absent"}${q.error ? `; ${q.error}` : ""})`, aKind,
  );
  const m = markerExists(attempt.marker);
  check(
    !m.exists && m.error === null,
    `A LOSER OK: the losing exec branch never ran — marker file absent (would contain "slow")${m.error ? ` (${m.error})` : ""}`, aKind,
  );
}

// ---------------------------------------------------------------- B. race() via submit + queue run + result
let bFinal: { runId: string; stateDir: string; marker: string } | null = null;
{
  const submit = cliWithRetry("B SUBMIT", (suffix) => {
    const runId = legIdentity("bra144-race", suffix);
    const stateDir = path.join(WORKDIR, `state-b${IDENTITY_SUFFIX}${suffix}`);
    const marker = path.join(WORKDIR, `${runId}.marker`);
    const result = cli([
      "run", WF, "--adapter", "direct", "--state-dir", stateDir,
      "--run-id", runId, "--input", JSON.stringify({ mode: "race", markerFile: marker }),
    ]);
    return { result, runId, stateDir, marker };
  });
  bFinal = submit;
  const s = submit.result;
  const bSubmitKind: FailureKind = submit.killClass ? "kill-class" : "genuine";
  check(
    s.rc === 0 && s.out.includes(`RUN ${submit.runId}`),
    `B SUBMIT OK: race() submitted through the CLI (rc ${s.rc}; ${cliFailureDetail(s)})`, bSubmitKind,
  );
  // Drive leg re-enters the same state dir on retry: `queue run`
  // is the resume path, so a killed drive is re-driven, never
  // re-submitted.
  const drive = cliWithRetry("B DRIVE", () => ({
    result: cli(["queue", "run", "--state-dir", submit.stateDir]),
  }));
  const d = drive.result;
  const bDriveKind: FailureKind = submit.killClass || drive.killClass ? "kill-class" : "genuine";
  check(d.rc === 0, `B DRIVE OK: queue run exited 0 (got ${d.rc}; ${cliFailureDetail(d)})`, bDriveKind);
  const q = readQueue(submit.stateDir);
  check(
    q.error === null && q.entries.find((e) => e.runId === submit.runId)?.status === "done",
    `B DRIVE OK: queue entry for ${submit.runId} is done (got ${q.entries.find((e) => e.runId === submit.runId)?.status ?? "absent"}${q.error ? `; ${q.error}` : ""}; ${cliFailureDetail(d)})`, bDriveKind,
  );
  const resLeg = cliWithRetry("B RESULT", () => ({
    result: cli(["result", submit.runId, "--state-dir", submit.stateDir]),
  }));
  const res = resLeg.result;
  const bResultKind: FailureKind = submit.killClass || drive.killClass || resLeg.killClass ? "kill-class" : "genuine";
  check(res.rc === 0, `B RESULT OK: result exited 0 (got ${res.rc}; ${cliFailureDetail(res)})`, bResultKind);
  const out = parseJson(res.out);
  check(
    out !== null && out.winner === "fast",
    `B RACE OK: race() returns the first settler "fast" (got ${JSON.stringify(out)?.slice(0, 120)}; ${cliFailureDetail(res)})`, bResultKind,
  );
  const m = markerExists(submit.marker);
  check(
    !m.exists && m.error === null,
    `B LOSER OK: the losing branches never ran — marker file absent (would contain "slow")${m.error ? ` (${m.error})` : ""}`, bResultKind,
  );
}

// Cross-shift: a fresh process re-reads the durable queue state
// for both legs from disk (guarded reads — named FAIL, never
// crash) and agrees both entries are done with markers absent,
// so the record survives the writing processes.
{
  const readerScript =
    `const fs = require("node:fs"); const path = require("node:path");` +
    `const legs = ${JSON.stringify([aFinal, bFinal])};` +
    `const out = legs.map((leg) => {` +
    ` let status = null; let error = null; let marker = null;` +
    ` try { const q = JSON.parse(fs.readFileSync(path.join(leg.stateDir, "queue.json"), "utf8"));` +
    `  status = Array.isArray(q) ? (q.find((e) => e.runId === leg.runId)?.status ?? null) : null;` +
    `  if (!Array.isArray(q)) error = "queue.json is not an array"; } catch (e) { error = String(e && e.message || e); }` +
    ` try { marker = fs.existsSync(leg.marker); } catch (e) { error = String(e && e.message || e); }` +
    ` return { runId: leg.runId, status, marker, error }; });` +
    `console.log(JSON.stringify(out));`;
  const reader = cliWithRetry("CROSS-SHIFT", () => ({ result: spawnCaptured(["-e", readerScript]) }));
  let reread: any = null;
  try {
    reread = JSON.parse(reader.result.out.trim().split("\n").slice(-1)[0] ?? "");
  } catch {
    reread = null;
  }
  check(
    reader.result.rc === 0 && Array.isArray(reread) && reread.length === 2 &&
      reread.every((l: any) => l.status === "done" && l.marker === false && l.error === null),
    `CROSS-SHIFT OK: fresh process re-reads both done entries + absent markers from durable state (got ${JSON.stringify(reread)}; ${cliFailureDetail(reader.result)})`,
    reader.killClass || KILL_CLASS_EXHAUSTIONS.length > 0 ? "kill-class" : "genuine",
  );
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
      firstKill.floorBytes === 2 * GIB && firstKill.finalFloorBytes === 2 * GIB &&
      firstKill.sustainMs === 30_000 && firstKill.deadlineMs === 600_000 &&
      repeatKill.floorBytes === 3 * GIB && repeatKill.finalFloorBytes === 2.5 * GIB &&
      repeatKill.sustainMs === 60_000 && repeatKill.deadlineMs === 600_000 &&
      instant.met && instant.waitedMs >= 35,
    `KILLCLASS HOSTILE OK: sole-cause kill-class exhaustion exits ${KILL_CLASS_EXIT_CODE}, any genuine FAIL exits 1; repeat kill raises headroom ${firstKill.floorBytes}B/${firstKill.sustainMs}ms sustain -> ${repeatKill.floorBytes}B/${repeatKill.sustainMs}ms sustain (final floor ${repeatKill.finalFloorBytes}B), met floor still waits the sustain window (waited ${instant.waitedMs}ms)`,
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
      externalSigkillHeadroom(1, 2).floorBytes === repeatKill.floorBytes &&
      externalSigkillHeadroom(1, 2).sustainMs === repeatKill.sustainMs &&
      legIdentity("bra144-any", "-retry") !== "bra144-any" &&
      dipped.met && dipped.waitedMs >= 35 &&
      !belowFinal.met && belowFinal.floorBytes === repeatKill.finalFloorBytes,
    `KILLCLASS CROSS-SHIFT OK: section attempt >1 starts raised (env/suffix, bogus -> 1), retry identity fresh (${legIdentity("bra144-any", "-retry")}), sustain resets on dip then passes (waited ${dipped.waitedMs}ms), available 2210082816B refuses at raised final floor ${belowFinal.floorBytes}B`,
  );
}

if (FAILURES.length) {
  const exitCode = soleKillClassExitCode(FAILURE_KINDS, KILL_CLASS_EXHAUSTIONS.length);
  console.log(`\ntest-bra144: ${FAILURES.length} FAILURE(S)`);
  if (exitCode === KILL_CLASS_EXIT_CODE) {
    console.log(
      `KILL-CLASS EXHAUSTION: sole failure cause is ${KILL_CLASS_EXHAUSTIONS.join(" ;; ")}; ` +
        `no genuine FAIL assertion — exiting ${KILL_CLASS_EXIT_CODE} for the section-level staged-headroom retry`,
    );
  }
  process.exit(exitCode);
}
console.log(
  "\nPASS bra144 any()/race() CLI+direct happy paths (any() returns the first success, race() the first settler, both through the CLI on direct with real sleep traps; the losing branches never ran)",
);
