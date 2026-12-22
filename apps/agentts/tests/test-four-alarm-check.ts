// test-four-alarm-check — the four-alarm-check suite.
//
// §A: suite-inventory + run.sh + README §1.37 + CHANGELOG wiring
//     (plus the inventory `check` script).
// §B: `agentts check` on workflows/library/four-alarm-check.ts.
// §C: pure unit checks — the input/record validation, the record
//     build + advance + resume point, the PID-watch line parse /
//     format round-trip, the PID classification (all four kinds),
//     the health response parse, the land-queue parse, the parked
//     determination, the five alarm evaluators (trip + non-trip
//     branches), the verdict derivation (all branches), the
//     Director message payload, and dry-run writes nothing (pure
//     side; the live dry-run is §D G0).
// §D: live runs via the CLI (submit + queue run + result) on
//     scratch state only — never the production port 18741, never
//     the production state dir. The health endpoint is a stub
//     HTTP server on a random port in a SEPARATE process (an
//     in-process Bun.serve cannot answer while a drive runs —
//     the drives use spawnSync, which stalls this process's
//     event loop); the server PID comes from a stub command
//     carried in the input (serverPidCmd); the boot id is read
//     from the real /proc (the test constructs the previous
//     PID-watch line with the real boot id for "unchanged" and
//     a fake one for "replacement"). The workflow sends no
//     messages — it returns the Director message payload, which
//     the test reads from the result.
//
// §D cases (the acceptance leg — hostile + cross-shift from the
// start, the standing rule):
//   H1 the Nov 22 05:22 clean replay — fixture state: a landing
//      3 minutes before the check, the next item primed, no
//      idle leads, tick alive, server up, boot + PID unchanged
//      (PID 39464) → verdict "all-clear", no Director message,
//      the PID watch line appended with PID 39464.
//   H2a (hostile — Alarm 2 tripped): the next item unprimed
//      (the Nov 21 01:56 alarm-2 state) → Alarm 2 trips, the
//      Director message names the numbers + the blocker (the PM
//      writes the scoping doc, Implementation writes the brief).
//   H2b (hostile — server down): /health refuses (a closed
//      port) → the server-down exception, verdict
//      "alarms-tripped", the Director message names the server
//      down.
//   H2c (hostile — a VM replacement that interrupted work):
//      boot changed + a merge in flight → vm-replacement
//      classification, verdict "alarms-tripped", the Director
//      message names the replacement + the merge in flight +
//      the merge dir.
//   X1a (cross-shift — the record persists): the workflow runs
//      with maxSteps 2, stops; a second run resumes from the
//      check record at the first unrecorded step, never
//      re-appends the PID line (the PID-watch file gains
//      exactly one line per run, not two).
//   X1b (cross-shift — the record survives a replacement): a
//      fresh run over H1's record re-runs nothing (the
//      PID-watch file is unchanged, the verdict is all-clear).
//   G0 (guards): cancel mid-run (check-then-act — the run
//      stops, its state is the source of truth) + invalid input
//      refused naming the field + dry-run writes nothing.
//
// Run: bun tests/test-four-alarm-check.ts — run from apps/agentts.
// Exit 0 = all checks pass; any genuine failure exits 1; 137 only
// when the sole failure cause is kill-class exhaustion (below).
// A failed check prints the § + case + detail to stderr.
//
// Kill-class widening (rc137 class, rotation 77 four-alarm-check
// cascade: one CLI submit for run-fac-h2c returned rc1 with empty
// tails and 7 FAILs cascaded, later G0 checks passing): cli() was
// bare spawnSync — no bound, no signal/error capture, rc status??1
// — so an externally SIGKILLed child and a genuine silent exit-1
// were indistinguishable and the rc1 bypassed the section-level
// rc137 staged-headroom retry. Now every CLI leg runs under a
// named bound with signal/error/elapsed/tails captured and named
// in failure detail; failure causes are accounted (genuine |
// kill-class per FAIL, scoped per §D case so a later independent
// case's genuine FAIL is never masked); sole-cause external-
// SIGKILL exhaustion / headroom refusal exits 137 named
// KILL-CLASS EXHAUSTION, any genuine FAIL exits 1. Retry headroom
// is recurrence-raised and sustained (level 1: 2GiB/30s; level
// 2+: 3GiB floor, 2.5GiB final floor, 60s; 600s bound, dip
// resets, refusal by name, never below the final floor), and a
// section attempt >1 (AGENTTS_SECTION_ATTEMPT, fallback workdir
// identity suffix) starts raised with fresh identities (workdir
// + every runId namespaced -aN; attempt 1 names unchanged, so
// run-fac-h2c becomes run-fac-h2c-a2 on the section retry).
// Mutating submit legs are single-attempt (no blind re-submit);
// drive (queue run) and read-only result/inventory/check legs
// retry once resuming the same identity. A harness throw
// downstream of a kill-class exhaustion (same §D case) is part
// of that cascade and exits 137 sole-cause; any other throw is
// genuine and exits 1. Residual named: health stub start
// failure (startHealthServer throw, before any case) stays a
// genuine exit 1, unchanged pre-existing shape.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import {
  FOUR_ALARM_CHECK_STEP_DEFS,
  FOUR_ALARM_CHECK_LAND_QUEUE_READ_BOUND_BYTES,
  validateFourAlarmCheckInput,
  validateFourAlarmCheckRecord,
  buildFourAlarmCheckRecord,
  deriveCheckId,
  fourAlarmCheckRecordPath,
  stepById,
  firstUnrecordedStep,
  advanceStep,
  countSteps,
  parsePidWatchLine,
  formatPidWatchLine,
  classifyPidChange,
  parseHealthResponse,
  parseLandQueue,
  isParked,
  evaluateAlarm1,
  evaluateAlarm2,
  evaluateAlarm3,
  evaluateAlarm4,
  evaluateAlarm5,
  deriveFourAlarmCheckVerdict,
  buildDirectorMessagePayload,
  healthScript,
  serverPidScript,
  bootIdScript,
  pidWatchTailScript,
  appendPidWatchLineScript,
  ledgerTailScript,
  type FourAlarmCheckRecord,
  type AlarmVerdict,
} from "../workflows/library/four-alarm-check";

const ROOT = path.resolve(import.meta.dir, "..");
const REPO = path.resolve(ROOT, "..", "..");
const BASE_WORKDIR =
  process.env.FOURALARMCHECK_WORKDIR ?? fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "four-alarm-check-"));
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
// historical names; attempt >1 namespaces the workdir (all state
// / fixture / cli-state paths under it) and every runId, so a
// killed attempt's durable state is quarantined, never resumed
// blindly by the section retry (run.sh does not wipe this
// section's scratch between attempts).
function identitySuffixFor(attempt: number): string {
  return attempt > 1 ? `-a${attempt}` : "";
}
const IDENTITY_SUFFIX = identitySuffixFor(SECTION_ATTEMPT);
function rid(base: string): string {
  return `${base}${IDENTITY_SUFFIX}`;
}
const WORKDIR = IDENTITY_SUFFIX && !BASE_WORKDIR.endsWith(IDENTITY_SUFFIX)
  ? `${BASE_WORKDIR}${IDENTITY_SUFFIX}`
  : BASE_WORKDIR;
if (SECTION_ATTEMPT > 1) {
  console.log(`four-alarm-check: section attempt ${SECTION_ATTEMPT} — external-SIGKILL retry headroom starts at the recurrence-raised requirement, identities namespaced ${IDENTITY_SUFFIX}`);
}
// run.sh sets FOURALARMCHECK_WORKDIR to $SCRATCH/four-alarm-check — a
// subdirectory that does not exist yet (run.sh creates $SCRATCH, not the
// per-section subdir). Create it here, before anything writes under it —
// without this the §D health stub write throws ENOENT and the whole
// section fails (the tier-1 failure, Dec 6: the direct run used a
// mkdtemp dir that already existed, so it never saw this).
fs.mkdirSync(WORKDIR, { recursive: true });
const STATE_DIR = path.join(WORKDIR, "state");
const BUN = "/opt/hatch-image/bin/bun";
const FAC_WF = path.join(ROOT, "workflows", "library", "four-alarm-check.ts");
// The Nov 22 05:22 check, the clean replay's fixture time.
const NOW = "2026-11-22T05:22:00.000Z";
const BOOT_ID = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();

let passed = 0;
let failed = 0;
// Failure-cause accounting: every FAIL is tagged genuine (an
// assertion about behaviour) or kill-class (a check downstream
// of an external-SIGKILL exhaustion / headroom refusal in the
// same §D case). Only an all-kill-class failure set with a
// recorded exhaustion may exit 137; any genuine FAIL pins 1.
type FailureKind = "genuine" | "kill-class";
const FAILURE_KINDS: FailureKind[] = [];
const KILL_CLASS_EXHAUSTIONS: string[] = [];
// Scoped per case: set when a leg of the current case exhausts
// kill-class, reset at each driveFourAlarmCheck entry and after
// the §A/§B legs, so downstream checks of THAT case tag
// kill-class while a later independent case stays genuine.
let killClassFlow = false;
function check(ok: boolean, label: string, detail = "", kind?: FailureKind): void {
  if (ok) {
    passed++;
    // One " OK:" line per passing check — the tier-1 counter
    // counts " OK:" occurrences, so a silent pass would make the
    // section's checks invisible to it.
    console.log(` OK: ${label}`);
  } else {
    failed++;
    FAILURE_KINDS.push(kind ?? (killClassFlow ? "kill-class" : "genuine"));
    console.error(`FAIL: ${label}${detail ? " — " + detail : ""}`);
  }
}
function fail(label: string, detail = ""): void {
  check(false, label, detail);
}
function eq(actual: unknown, expected: unknown, label: string): void {
  check(actual === expected, label, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
const KILL_CLASS_EXIT_CODE = 137;
function soleKillClassExitCode(kinds: FailureKind[], exhaustions: number): number {
  return kinds.length > 0 && exhaustions > 0 && kinds.every((k) => k === "kill-class")
    ? KILL_CLASS_EXIT_CODE
    : 1;
}
// A harness throw is one more failure, tagged kill-class only
// when it lands inside the same case's kill-class cascade;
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

// CLI legs run under a named finite bound with full death
// capture: a spawnSync signal kill leaves status null and often
// empty stdout/stderr, so rc alone collapses an external
// SIGKILL into a bare rc1 with no evidence (rotation 77,
// run-fac-h2c). Capture signal+error+elapsed on every leg and
// name them plus stdout/stderr tails in every failure detail.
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
function captureResult(
  r: ReturnType<typeof spawnSync>,
  started: number,
): CliResult {
  return {
    rc: r.status ?? 1,
    out: (r.stdout as string | null) ?? "",
    err: (r.stderr as string | null) ?? "",
    signal: r.signal ?? null,
    error: r.error ? `${(r.error as NodeJS.ErrnoException).code ?? "error"}: ${r.error.message}` : null,
    timeoutMs: CLI_TIMEOUT_MS,
    elapsedMs: Date.now() - started,
  };
}
// Direct spawnSync literals (not a generic argv helper) so the
// section-reads scanner still sees src/cli.ts and
// scripts/suite-inventory.ts as this section's reads.
function cli(args: string[]): CliResult {
  const started = Date.now();
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, DQUICKTS: process.env.DQUICKTS ?? `${process.env.HOME}/workspace/dquickts-build-minimal` },
    timeout: CLI_TIMEOUT_MS,
    maxBuffer: CLI_MAX_BUFFER_BYTES,
  });
  return captureResult(r, started);
}
function inventoryCheck(): CliResult {
  const started = Date.now();
  const r = spawnSync(BUN, [path.join(ROOT, "scripts", "suite-inventory.ts"), "check"], {
    encoding: "utf8",
    env: { ...process.env },
    timeout: CLI_TIMEOUT_MS,
    maxBuffer: CLI_MAX_BUFFER_BYTES,
  });
  return captureResult(r, started);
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
// strictly inside the bound. Bound expiry, spawn-error SIGKILL,
// SIGKILL at/after the bound, plain nonzero and clean exits
// never retry, so wedges and real failures are not masked.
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
  const floors = req.floorBytes > req.finalFloorBytes
    ? [req.floorBytes, req.finalFloorBytes]
    : [req.finalFloorBytes];
  const perStage = Math.max(1, Math.ceil(req.deadlineMs / floors.length));
  for (const floorBytes of floors) {
    const stageStart = Date.now();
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
// Drive (`queue run`, the resume path) and read-only legs
// (result, inventory check, agentts check) retry exactly once
// on the external-SIGKILL signature, resuming the same identity.
// Mutating submit legs share run/state identity with their
// case, so a per-leg fresh-identity quarantine would break the
// flow and a blind re-submit could double the mutation: their
// budget is the single attempt, an external SIGKILL records
// kill-class exhaustion immediately, and the section-level
// retry re-runs the whole section under fresh identities.
function cliLeg(
  label: string,
  run: () => CliResult,
  mode: "retry" | "single",
): { result: CliResult; killClass: boolean } {
  const first = run();
  if (!isExternalSigkill(first)) return { result: first, killClass: false };
  sectionSigkills++;
  if (mode === "single") {
    KILL_CLASS_EXHAUSTIONS.push(
      `${label} external SIGKILL on single-attempt mutating leg, no blind re-submit (${cliFailureDetail(first)})`,
    );
    console.log(`${label} KILL-CLASS: external SIGKILL (${cliFailureDetail(first)}); mutating leg not retried in-section — section-level retry re-runs under fresh identities`);
    killClassFlow = true;
    return { result: first, killClass: true };
  }
  const headroom = externalSigkillHeadroom(sectionSigkills, SECTION_ATTEMPT);
  console.log(`${label} RETRY: external SIGKILL (${cliFailureDetail(first)}); waiting for sustained memory headroom (floor ${headroom.floorBytes}B, final floor ${headroom.finalFloorBytes}B, sustain ${headroom.sustainMs}ms, bound ${headroom.deadlineMs}ms), then one retry resuming the same identity`);
  const wait = waitForMemoryHeadroom(headroom);
  if (!wait.met) {
    KILL_CLASS_EXHAUSTIONS.push(
      `${label} headroom refusal after external SIGKILL (final floor ${wait.floorBytes}B sustained ${headroom.sustainMs}ms not met within ${headroom.deadlineMs}ms; first kill ${cliFailureDetail(first)})`,
    );
    console.log(`${label} RETRY: headroom refusal — final floor ${wait.floorBytes}B sustained ${headroom.sustainMs}ms not met within bound ${headroom.deadlineMs}ms (waited ${wait.waitedMs}ms, available ${availableMemoryBytes()} bytes); retry refused below floor, leg fails by name`);
    killClassFlow = true;
    return { result: first, killClass: true };
  }
  console.log(`${label} RETRY: waited ${wait.waitedMs}ms for headroom (available ${availableMemoryBytes()} bytes, floor met ${wait.floorBytes}B sustained ${headroom.sustainMs}ms); re-driving`);
  const second = run();
  if (isExternalSigkill(second)) {
    sectionSigkills++;
    KILL_CLASS_EXHAUSTIONS.push(
      `${label} external-SIGKILL budget exhausted (first kill ${cliFailureDetail(first)}; second kill ${cliFailureDetail(second)})`,
    );
    console.log(`${label} RETRY: second external SIGKILL (${cliFailureDetail(second)}); first kill was (${cliFailureDetail(first)})`);
    killClassFlow = true;
    return { result: second, killClass: true };
  }
  return { result: second, killClass: false };
}

// ------------------------------------------------------------------ fixtures
/** A stub health server as a SEPARATE process on a random port: it
 * answers /health with the canned ok body. It must be a separate
 * process, not an in-process Bun.serve — the §D drives use
 * spawnSync (blocking), which stalls this process's event loop,
 * so an in-process server could not answer while a drive runs
 * and every check would read SERVER DOWN. The stub writes its
 * port to a file; this function waits for the port file + a
 * successful /health fetch before returning. Returns the base
 * URL + a stop function. */
async function startHealthServer(): Promise<{ url: string; stop: () => void }> {
  const stubPath = path.join(WORKDIR, "health-stub.ts");
  const portFile = path.join(WORKDIR, "health-port.txt");
  // Defense in depth alongside the WORKDIR mkdir above: the stub's
  // own directory must exist before the write (a caller that sets
  // FOURALARMCHECK_WORKDIR to a fresh subdir would otherwise throw
  // ENOENT here — the tier-1 failure mode).
  fs.mkdirSync(path.dirname(stubPath), { recursive: true });
  fs.writeFileSync(
    stubPath,
    [
      "const portFile = process.argv[2];",
      "const server = Bun.serve({",
      "  port: 0,",
      "  fetch(req) {",
      "    const u = new URL(req.url);",
      "    if (u.pathname === \"/health\") return new Response(JSON.stringify({ ok: true, jobs: 0, workers: 0, tickPending: false, pendingEvents: 0 }), { headers: { \"content-type\": \"application/json\" } });",
      "    return new Response(\"not found\", { status: 404 });",
      "  },",
      "});",
      "await Bun.write(portFile, String(server.port));",
      "await new Promise(() => {});",
      "",
    ].join("\n"),
  );
  try {
    fs.unlinkSync(portFile);
  } catch {
    // No stale port file — the stub writes a fresh one.
  }
  const child = spawn(BUN, [stubPath, portFile], { stdio: "ignore" });
  const deadline = Date.now() + 15000;
  let port = 0;
  while (Date.now() < deadline) {
    try {
      const text = fs.readFileSync(portFile, "utf8").trim();
      const n = Number(text);
      if (Number.isInteger(n) && n > 0) {
        port = n;
        break;
      }
    } catch {
      // Not written yet.
    }
    await Bun.sleep(100);
  }
  if (port === 0) {
    child.kill();
    throw new Error("health stub server did not write its port file");
  }
  const url = `http://127.0.0.1:${port}/health`;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return { url, stop: () => child.kill() };
    } catch {
      // Not up yet.
    }
    await Bun.sleep(100);
  }
  child.kill();
  throw new Error(`health stub server did not come up on ${url}`);
}

/** The land-queue fixture: one landed entry at the given time. */
function landQueueJson(lastLandedAt: string | null): string {
  return JSON.stringify({
    items: [],
    rotations: [48],
    throughput: {
      landed: lastLandedAt !== null ? [{ order: 81, landedAt: lastLandedAt }] : [],
    },
  });
}

/** The tick state fixture: lastTickAt + tickCount. */
function tickStateJson(lastTickAt: string, tickCount: number): string {
  return JSON.stringify({ lastTickAt, tickCount });
}

/** The ledger fixture: one line carrying the max-ts. */
function ledgerJsonl(ts: string): string {
  return JSON.stringify({ ts, decision: "healthy", tickCount: 70599 }) + "\n";
}

function fourAlarmCheckInput(over: Record<string, any> = {}): Record<string, any> {
  return {
    project: {
      repo: REPO,
      stateDir: path.join(WORKDIR, "fac-state-default"),
      workDir: path.join(WORKDIR, "fac-work-default"),
      goalDir: path.join(WORKDIR, "goal-default"),
      ...over.project,
    },
    run: {
      now: NOW,
      ...over.run,
    },
    owner: "fleet-ops-drill",
    launchedBy: "fleet-ops",
    ...over.top,
  };
}

/** Drive one four-alarm-check input through the CLI (submit +
 * queue run + result) in its own fresh state dir and return the
 * parsed result JSON, or null on a CLI failure. */
function driveFourAlarmCheck(
  baseRunId: string,
  input: unknown,
  cliStateDir: string,
): Record<string, any> | null {
  killClassFlow = false;
  const runId = rid(baseRunId);
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const sub = cliLeg(`SUBMIT ${runId}`, () => cli([
    "run", FAC_WF,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", cliStateDir,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
    "--owner", "fleet-ops-drill",
    "--launched-by", "fleet-ops",
  ]), "single").result;
  check(sub.rc === 0, `SUBMIT: CLI run exits 0 for ${runId} (got ${cliFailureDetail(sub)}: ${(sub.out + sub.err).slice(0, 200)})`);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT: submit prints RUN ${runId}`);
  if (sub.rc !== 0) return null;
  const drive = cliLeg(`DRIVE ${runId}`, () => cli(["queue", "run", "--state-dir", cliStateDir, "--gates", "hold"]), "retry").result;
  check(drive.rc === 0, `DRIVE: queue run exits 0 for ${runId} (got ${cliFailureDetail(drive)}: ${(drive.out + drive.err).slice(0, 300)})`);
  if (drive.rc !== 0) return null;
  const res = cliLeg(`RESULT ${runId}`, () => cli(["result", runId, "--state-dir", cliStateDir]), "retry").result;
  check(res.rc === 0, `RESULT: result exits 0 for ${runId} (got ${cliFailureDetail(res)}: ${(res.out + res.err).slice(0, 300)})`);
  if (res.rc !== 0) return null;
  try {
    return JSON.parse(res.out) as Record<string, any>;
  } catch {
    fail(`RESULT: result for ${runId} is not JSON (got ${JSON.stringify(res.out.slice(0, 200))})`);
    return null;
  }
}

// ------------------------------------------------------------------ §A
function sectionA(): void {
  const inv = JSON.parse(fs.readFileSync(path.join(ROOT, "suite-inventory.json"), "utf8")) as {
    sections: { slug: string; file: string; tier: number; area: string }[];
  };
  const entry = inv.sections.find((s) => s.slug === "four-alarm-check");
  check(entry !== undefined, "A inventory: suite-inventory.json carries the four-alarm-check section");
  eq(entry?.file, "tests/test-four-alarm-check.ts", "A inventory: the section's file is tests/test-four-alarm-check.ts");
  eq(entry?.tier, 1, "A inventory: the section is tier 1");
  eq(entry?.area, "four-alarm-check", "A inventory: the section's area is four-alarm-check");
  const runSh = fs.readFileSync(path.join(ROOT, "run.sh"), "utf8");
  check(runSh.includes("section four-alarm-check 1"), "A run.sh: run.sh declares the four-alarm-check section");
  check(runSh.includes("tests/test-four-alarm-check.ts"), "A run.sh: the section runs tests/test-four-alarm-check.ts");
  const readme = fs.readFileSync(path.join(ROOT, "workflows", "README.md"), "utf8");
  check(readme.includes("### 1.37 `library/four-alarm-check.ts`"), "A README: workflows/README.md carries §1.37 for four-alarm-check.ts");
  const changelog = fs.readFileSync(path.join(REPO, "CHANGELOG.md"), "utf8");
  check(changelog.includes("Four-alarm check"), "A CHANGELOG: CHANGELOG.md carries the four-alarm-check entry");
  check(changelog.includes("No Linear issue exists for this change"), "A CHANGELOG: the entry carries no invented Linear key");
  const invCheck = cliLeg("A inventory check", () => inventoryCheck(), "retry").result;
  check(invCheck.rc === 0, `A inventory check: suite-inventory.ts check exits 0 (got ${cliFailureDetail(invCheck)}: ${(invCheck.out + invCheck.err).slice(0, 200)})`);
  killClassFlow = false;
}

// ------------------------------------------------------------------ §B
function sectionB(): void {
  const r = cliLeg("B check", () => cli(["check", FAC_WF]), "retry").result;
  check(r.rc === 0, `B check: agentts check exits 0 on four-alarm-check.ts (got ${cliFailureDetail(r)}: ${(r.out + r.err).slice(0, 300)})`);
  killClassFlow = false;
}

// ------------------------------------------------------------------ §C
function sectionC(): void {
  // Input validation.
  const good = fourAlarmCheckInput();
  eq(validateFourAlarmCheckInput(good).length, 0, "C input: a valid input has no errors");
  const emptyErrs = validateFourAlarmCheckInput({});
  eq(emptyErrs.length, 3, "C input: an empty object names all three missing fields (project, run, owner)");
  check(emptyErrs.some((e) => e.includes("project")) && emptyErrs.some((e) => e.includes("run")) && emptyErrs.some((e) => e.includes("owner")), "C input: the three errors name project, run, owner");
  const badNow = fourAlarmCheckInput({ run: { now: "not-a-time" } });
  check(validateFourAlarmCheckInput(badNow).some((e) => e.includes("run.now")), "C input: a non-ISO run.now names run.now");
  const badHealth = fourAlarmCheckInput({ run: { healthUrl: "not-a-url" } });
  check(validateFourAlarmCheckInput(badHealth).some((e) => e.includes("run.healthUrl")), "C input: a non-URL healthUrl names run.healthUrl");
  const badNext = fourAlarmCheckInput({ run: { nextItem: { named: "yes" } } });
  check(validateFourAlarmCheckInput(badNext).some((e) => e.includes("nextItem")), "C input: a non-boolean nextItem field names nextItem");
  const badLead = fourAlarmCheckInput({ run: { leadStates: [{ lead: "quality" }] } });
  check(validateFourAlarmCheckInput(badLead).some((e) => e.includes("leadStates")), "C input: a lead state with no waitingOn names leadStates");
  const badUndriven = fourAlarmCheckInput({ run: { authorizedUndriven: { mergeId: "m" } } });
  check(validateFourAlarmCheckInput(badUndriven).some((e) => e.includes("receiptAt")), "C input: an authorized-undriven merge with no receiptAt names receiptAt");

  // Check id + record path.
  eq(deriveCheckId("2026-11-22T05:22:00.000Z"), "four-alarm-check-2026-11-22-0522", "C check id: derived from run.now in UTC");
  eq(fourAlarmCheckRecordPath("/s", "four-alarm-check-2026-11-22-0522"), "/s/four-alarm-check/four-alarm-check-2026-11-22-0522.json", "C record path: stateDir/four-alarm-check/<checkId>.json");

  // Record build + advance + resume point.
  const rec = buildFourAlarmCheckRecord({ checkId: "four-alarm-check-2026-11-22-0522", nowIso: NOW });
  eq(rec.steps.length, 4, "C record: four steps in order");
  eq(rec.steps[0].id, "read-state", "C record: first step is read-state");
  eq(rec.steps[3].id, "report", "C record: last step is report");
  eq(rec.verdict, "open", "C record: a fresh record is open");
  eq(rec.buildInFlight, false, "C record: a fresh record has no build in flight");
  eq(firstUnrecordedStep(rec)?.id, "read-state", "C resume: a fresh record resumes at read-state");
  const adv = advanceStep(rec, "read-state", { status: "done", verdict: { serverUp: true }, recordedAt: NOW });
  check(adv.changed, "C advance: advancing read-state reports changed");
  eq(firstUnrecordedStep(adv.record)?.id, "evaluate", "C resume: after read-state, the resume point is evaluate");
  eq(stepById(adv.record, "read-state")?.status, "done", "C advance: read-state is done");
  const counts = countSteps(adv.record);
  eq(counts.done, 1, "C count: one step done");
  eq(counts.pending, 3, "C count: three steps pending");
  const badRec = validateFourAlarmCheckRecord({ checkId: "c", createdAt: NOW, updatedAt: NOW, steps: [{ id: "read-state", status: "bogus" }] });
  check(badRec.record === null && badRec.errors.length > 0, "C record validation: an unknown step status refuses");
  const okRec = validateFourAlarmCheckRecord(rec);
  check(okRec.record !== null && okRec.errors.length === 0, "C record validation: a built record validates");
  const noBuildRec = validateFourAlarmCheckRecord({ ...rec, buildInFlight: undefined });
  check(noBuildRec.record !== null && noBuildRec.record.buildInFlight === false, "C record validation: a record without buildInFlight defaults it to false");

  // PID-watch line parse / format round-trip.
  const line = "2026-11-22T00:46:17Z boot=877a33b0-5d3f-4151-a2bc-12438c3f7aa6 pid=39464 # 05:22 alarm check: no VM replacement.";
  const parsed = parsePidWatchLine(line);
  eq(parsed?.ts, "2026-11-22T00:46:17Z", "C pid-watch: the ts parses");
  eq(parsed?.boot, "877a33b0-5d3f-4151-a2bc-12438c3f7aa6", "C pid-watch: the boot parses");
  eq(parsed?.pid, 39464, "C pid-watch: the pid parses");
  eq(parsed?.note, "05:22 alarm check: no VM replacement.", "C pid-watch: the note parses");
  eq(formatPidWatchLine(parsed as NonNullable<typeof parsed>), line, "C pid-watch: format round-trips the line");
  const noNote = parsePidWatchLine("2026-11-22T00:46:17Z boot=b pid=1");
  eq(noNote?.note, "", "C pid-watch: a line with no note parses with an empty note");
  eq(formatPidWatchLine(noNote as NonNullable<typeof noNote>), "2026-11-22T00:46:17Z boot=b pid=1", "C pid-watch: a line with no note round-trips");
  eq(parsePidWatchLine("garbage"), null, "C pid-watch: a garbage line returns null");
  eq(parsePidWatchLine(""), null, "C pid-watch: an empty line returns null");

  // PID classification — all four kinds.
  eq(classifyPidChange({ prev: null, cur: { boot: "b1", pid: 1 } }).kind, "first-record", "C pid class: no previous record is first-record");
  eq(classifyPidChange({ prev: { boot: "b1", pid: 1 }, cur: { boot: "b1", pid: 1 } }).kind, "unchanged", "C pid class: same boot + same pid is unchanged");
  eq(classifyPidChange({ prev: { boot: "b1", pid: 1 }, cur: { boot: "b1", pid: 2 } }).kind, "in-vm-restart", "C pid class: same boot + a new pid is in-vm-restart");
  eq(classifyPidChange({ prev: { boot: "b1", pid: 1 }, cur: { boot: "b2", pid: 2 } }).kind, "vm-replacement", "C pid class: a new boot is vm-replacement");
  check(classifyPidChange({ prev: { boot: "b1", pid: 1 }, cur: { boot: "b2", pid: 2 } }).reason.includes("b2"), "C pid class: the replacement reason names the new boot");

  // Health response parse — the /health jobs/workers counters do NOT count the merge driver.
  const health = parseHealthResponse(JSON.stringify({ ok: true, jobs: 0, workers: 0, tickPending: false, pendingEvents: 0 }));
  eq(health?.ok, true, "C health: ok:true parses");
  eq(health?.jobs, 0, "C health: jobs 0 parses (and does NOT mean no driver — the counters never count the driver)");
  eq(parseHealthResponse("not json"), null, "C health: unparseable JSON returns null");
  eq(parseHealthResponse(JSON.stringify({ jobs: 0 })), null, "C health: a body with no ok returns null");
  eq(parseHealthResponse(JSON.stringify({ ok: false, jobs: 0, workers: 0 }))?.ok, false, "C health: ok:false parses (the server is down)");

  // Land-queue parse.
  const lq = parseLandQueue(landQueueJson("2026-11-22T05:19:00.000Z"));
  eq(lq?.lastLandedAt, "2026-11-22T05:19:00.000Z", "C land queue: the last landedAt parses");
  eq(lq?.throughputLanded, 1, "C land queue: one landed entry");
  eq(parseLandQueue("not json"), null, "C land queue: unparseable JSON returns null");
  eq(parseLandQueue(landQueueJson(null))?.lastLandedAt, null, "C land queue: no landed entries means no last landing");

  // Parked determination.
  eq(isParked({ lastLandingAt: "2026-11-21T05:22:00.000Z", lastBuildAt: "2026-11-21T05:22:00.000Z", nowIso: NOW }), true, "C parked: no landing + no build for over 12h is parked");
  eq(isParked({ lastLandingAt: "2026-11-22T05:19:00.000Z", lastBuildAt: "2026-11-22T05:19:00.000Z", nowIso: NOW }), false, "C parked: a landing 3 minutes ago is not parked");
  eq(isParked({ lastLandingAt: null, lastBuildAt: "2026-11-21T05:22:00.000Z", nowIso: NOW }), false, "C parked: a null landing time cannot establish parked (if unsure, alarm)");

  // Alarm 1 — spawn miss.
  const a1Tripped = evaluateAlarm1({
    buildInFlight: false,
    authorizedUndriven: { mergeId: "m", receiptAt: "2026-11-22T04:30:00.000Z" },
    nowIso: NOW,
  });
  eq(a1Tripped.tripped, true, "C alarm 1: an authorized merge with no driver 52 minutes after receipt trips");
  check(a1Tripped.evidence.includes("52"), "C alarm 1: the evidence names the minutes since receipt");
  eq(evaluateAlarm1({ buildInFlight: false, authorizedUndriven: null, nowIso: NOW }).tripped, false, "C alarm 1: no authorized-undriven merge means nothing is owed");
  eq(evaluateAlarm1({ buildInFlight: true, authorizedUndriven: { mergeId: "m", receiptAt: "2026-11-22T04:30:00.000Z" }, nowIso: NOW }).tripped, false, "C alarm 1: a build in flight means the pipeline is not cold");
  const a1Early = evaluateAlarm1({ buildInFlight: false, authorizedUndriven: { mergeId: "m", receiptAt: "2026-11-22T05:10:00.000Z" }, nowIso: NOW });
  eq(a1Early.tripped, false, "C alarm 1: 12 minutes after receipt is inside the 30-minute bar");
  const a1NoReceipt = evaluateAlarm1({ buildInFlight: false, authorizedUndriven: { mergeId: "m", receiptAt: null, issuedAt: "2026-11-22T04:30:00.000Z" }, nowIso: NOW });
  eq(a1NoReceipt.tripped, false, "C alarm 1: no receipt evidence is a delivery failure (defect 4), never a spawn failure");
  check(a1NoReceipt.reason.includes("delivery failure"), "C alarm 1: the no-receipt reason names the delivery failure");

  // Alarm 2 — next item primed.
  const primed = { named: true, briefed: true, designApproved: true, builderAssigned: true, order: "order-83" };
  eq(evaluateAlarm2({ nextItem: primed }).tripped, false, "C alarm 2: a named + briefed + approved + assigned next item does not trip");
  const unprimed = evaluateAlarm2({ nextItem: { named: false, briefed: false, designApproved: false, builderAssigned: false, order: "order-83" } });
  eq(unprimed.tripped, true, "C alarm 2: an unprimed next item trips");
  eq(unprimed.owner, "program-management", "C alarm 2: the owner is the PM (scoping doc) — Implementation writes the brief, named in the reason");
  check(unprimed.reason.includes("Implementation"), "C alarm 2: the reason names Implementation (the brief)");
  eq(evaluateAlarm2({ nextItem: null }).tripped, true, "C alarm 2: no next item carried trips (never silent about the gap)");

  // Alarm 3 — lead idle.
  const idle = evaluateAlarm3({
    leads: [
      { lead: "quality", lastTurnAt: "2026-11-22T04:30:00.000Z", waitingOn: "director", waitingSince: "2026-11-22T04:30:00.000Z", waitingOnBuild: false },
      { lead: "implementation", lastTurnAt: NOW, waitingOn: null, waitingSince: null, waitingOnBuild: false },
    ],
    nowIso: NOW,
  });
  eq(idle.tripped, true, "C alarm 3: a lead idle 52 minutes waiting on a person trips");
  check(idle.evidence.includes("quality") && idle.evidence.includes("director"), "C alarm 3: the evidence names the lead + who it waits on");
  eq(evaluateAlarm3({ leads: [{ lead: "quality", lastTurnAt: NOW, waitingOn: "merge", waitingSince: "2026-11-22T04:30:00.000Z", waitingOnBuild: true }], nowIso: NOW }).tripped, false, "C alarm 3: waiting on a build in flight is normal sequencing, not idle");
  eq(evaluateAlarm3({ leads: [{ lead: "quality", lastTurnAt: NOW, waitingOn: "director", waitingSince: "2026-11-22T05:10:00.000Z", waitingOnBuild: false }], nowIso: NOW }).tripped, false, "C alarm 3: 12 minutes idle is inside the 30-minute bar");
  eq(evaluateAlarm3({ leads: [], nowIso: NOW }).tripped, false, "C alarm 3: no lead states carried does not trip");

  // Alarm 4 — landing gap.
  const a4Tripped = evaluateAlarm4({ lastLandingAt: "2026-11-21T21:00:00.000Z", nowIso: NOW, inWakingHours: true, parked: false });
  eq(a4Tripped.tripped, true, "C alarm 4: a landing gap over ~7h in waking hours trips");
  eq(evaluateAlarm4({ lastLandingAt: "2026-11-22T05:19:00.000Z", nowIso: NOW, inWakingHours: true, parked: false }).tripped, false, "C alarm 4: a landing 3 minutes ago does not trip");
  eq(evaluateAlarm4({ lastLandingAt: "2026-11-21T21:00:00.000Z", nowIso: NOW, inWakingHours: false, parked: false }).tripped, false, "C alarm 4: outside waking hours does not trip");
  eq(evaluateAlarm4({ lastLandingAt: "2026-11-21T21:00:00.000Z", nowIso: NOW, inWakingHours: true, parked: true }).tripped, false, "C alarm 4: parked (no landing + no build for over 12h) does not trip");
  eq(evaluateAlarm4({ lastLandingAt: null, nowIso: NOW, inWakingHours: true, parked: false }).tripped, false, "C alarm 4: a null last landing is unmeasurable, not tripped");
  eq(evaluateAlarm4({ lastLandingAt: "2026-11-21T21:00:00.000Z", nowIso: NOW, inWakingHours: true, parked: false, standingNonFire: { cause: "settled", sinceCheckId: "four-alarm-check-2026-11-21-2100" } }).tripped, false, "C alarm 4: a standing non-fire covers the unchanged state");

  // Alarm 5 — handoff latency (both halves).
  const a5Landing = evaluateAlarm5({
    buildInFlight: false,
    lastLandingAt: "2026-11-22T05:00:00.000Z",
    nextItemPrimed: true,
    nextItemOrder: "order-82",
    lastCopyAt: "2026-11-22T04:00:00.000Z",
    nowIso: NOW,
  });
  eq(a5Landing.tripped, true, "C alarm 5: a landing 22 minutes ago + primed next item + no copy since trips");
  eq(evaluateAlarm5({ buildInFlight: false, lastLandingAt: "2026-11-22T05:19:00.000Z", nextItemPrimed: true, nextItemOrder: "order-82", lastCopyAt: "2026-11-22T04:00:00.000Z", nowIso: NOW }).tripped, false, "C alarm 5: a landing 3 minutes ago is inside the 5-minute handoff bar");
  const a5Prime = evaluateAlarm5({
    buildInFlight: false,
    lastLandingAt: "2026-11-22T05:19:00.000Z",
    nextItemPrimed: true,
    driverSpawnAt: "2026-11-22T04:30:00.000Z",
    nextOrder: "order-82",
    nextOrderCopyAt: "2026-11-22T04:00:00.000Z",
    inputBuildInFlight: false,
    nowIso: NOW,
  });
  eq(a5Prime.tripped, true, "C alarm 5: a driver spawned 52 minutes ago + no fresh copy for the next order trips");
  eq(evaluateAlarm5({ buildInFlight: true, lastLandingAt: "2026-11-22T05:00:00.000Z", nextItemPrimed: true, nextItemOrder: "order-82", lastCopyAt: "2026-11-22T04:00:00.000Z", nowIso: NOW }).tripped, false, "C alarm 5: a build in flight means the handoff is already moving");

  // Verdict derivation (all branches).
  const allDone: FourAlarmCheckRecord = {
    ...buildFourAlarmCheckRecord({ checkId: "four-alarm-check-2026-11-22-0522", nowIso: NOW }),
    steps: FOUR_ALARM_CHECK_STEP_DEFS.map((d) => ({ id: d.id, spec: d.spec, status: "done" as const, refusal: null, verdict: null, recordedAt: NOW })),
  };
  eq(deriveFourAlarmCheckVerdict(allDone, false), "all-clear", "C verdict: all four steps done + no trip is all-clear");
  eq(deriveFourAlarmCheckVerdict(allDone, true), "dry-run", "C verdict: dry-run wins over all-clear");
  const trippedRec: FourAlarmCheckRecord = {
    ...allDone,
    alarms: [{ alarm: 2, tripped: true, reason: "next item unprimed", evidence: "order-83", owner: "program-management", standing: null }],
  };
  eq(deriveFourAlarmCheckVerdict(trippedRec, false), "alarms-tripped", "C verdict: a tripped alarm is alarms-tripped");
  const downRec: FourAlarmCheckRecord = {
    ...allDone,
    readState: { landQueueBytes: 100, landQueueOverBound: false, landQueueOverTrigger: false, lastLandedAt: "2026-11-22T05:19:00.000Z", tickAlive: true, tickLastAt: NOW, tickCount: 1, ledgerMaxTs: NOW, serverUp: false, health: null, serverPid: 39464, bootId: BOOT_ID, prevPidWatch: null },
  };
  eq(deriveFourAlarmCheckVerdict(downRec, false), "alarms-tripped", "C verdict: a down server is alarms-tripped (the server-down exception)");
  const overBoundRec: FourAlarmCheckRecord = {
    ...allDone,
    readState: { ...downRec.readState as NonNullable<FourAlarmCheckRecord["readState"]>, serverUp: true, landQueueBytes: FOUR_ALARM_CHECK_LAND_QUEUE_READ_BOUND_BYTES + 1, landQueueOverBound: true },
  };
  eq(deriveFourAlarmCheckVerdict(overBoundRec, false), "alarms-tripped", "C verdict: a land queue over the read bound is alarms-tripped");
  const vmRec: FourAlarmCheckRecord = {
    ...allDone,
    buildInFlight: true,
    pidClassification: { kind: "vm-replacement", reason: "boot b1 -> b2" },
  };
  eq(deriveFourAlarmCheckVerdict(vmRec, false), "alarms-tripped", "C verdict: a VM replacement that interrupted a build is alarms-tripped");
  const vmRoutineRec: FourAlarmCheckRecord = { ...vmRec, buildInFlight: false };
  eq(deriveFourAlarmCheckVerdict(vmRoutineRec, false), "all-clear", "C verdict: a routine VM replacement (no build in flight) is all-clear");
  const refusedRec: FourAlarmCheckRecord = { ...allDone, verdict: "refused" };
  eq(deriveFourAlarmCheckVerdict(refusedRec, false), "refused", "C verdict: a refused record is refused");
  const openRec = buildFourAlarmCheckRecord({ checkId: "four-alarm-check-2026-11-22-0522", nowIso: NOW });
  eq(deriveFourAlarmCheckVerdict(openRec, false), "refused", "C verdict: an open record with pending steps is refused (no Director message)");

  // Director message payload.
  const noTrip = buildDirectorMessagePayload({
    checkId: "four-alarm-check-2026-11-22-0522",
    nowIso: NOW,
    alarms: [],
    serverUp: true,
    pidClassification: { kind: "unchanged", reason: "same boot + pid" },
    lastLandingAt: "2026-11-22T05:19:00.000Z",
  });
  eq(noTrip, null, "C payload: no trip + server up returns null (stay silent)");
  const trippedPayload = buildDirectorMessagePayload({
    checkId: "four-alarm-check-2026-11-22-0522",
    nowIso: NOW,
    alarms: [{ alarm: 2, tripped: true, reason: "next item unprimed", evidence: "order-83 has no brief", owner: "program-management", standing: null }],
    serverUp: true,
    pidClassification: { kind: "unchanged", reason: "same boot + pid" },
    lastLandingAt: "2026-11-22T05:19:00.000Z",
  });
  eq(trippedPayload?.to, "director", "C payload: a trip goes to the Director");
  check((trippedPayload?.body ?? "").includes("Alarm 2"), "C payload: the body names the tripped alarm");
  check((trippedPayload?.body ?? "").includes("order-83 has no brief"), "C payload: the body carries the evidence");
  check((trippedPayload?.owners ?? []).includes("program-management"), "C payload: the owners name the PM");
  const vmPayload = buildDirectorMessagePayload({
    checkId: "four-alarm-check-2026-11-22-0522",
    nowIso: NOW,
    alarms: [],
    serverUp: true,
    pidClassification: { kind: "vm-replacement", reason: "boot b1 -> b2, pid 1 -> 2" },
    lastLandingAt: "2026-11-22T05:19:00.000Z",
    buildInFlight: true,
    mergeDirPath: "/home/hatch/tmp/order-merge",
  });
  check((vmPayload?.body ?? "").includes("VM REPLACEMENT INTERRUPTED WORK"), "C payload: a replacement that interrupted work names it");
  check((vmPayload?.body ?? "").includes("/home/hatch/tmp/order-merge"), "C payload: the message names the merge dir");
  check((vmPayload?.owners ?? []).includes("landing"), "C payload: the interrupted-work message names Landing");
  const downPayload = buildDirectorMessagePayload({
    checkId: "four-alarm-check-2026-11-22-0522",
    nowIso: NOW,
    alarms: [],
    serverUp: false,
    pidClassification: null,
    lastLandingAt: null,
  });
  check((downPayload?.body ?? "").includes("SERVER DOWN"), "C payload: a down server names it");
  check((downPayload?.subject ?? "").includes("SERVER DOWN"), "C payload: the subject names the server down");

  // Trap-script builders.
  check(healthScript("http://127.0.0.1:18741/health").includes("curl"), "C scripts: the health script curls the URL");
  check(healthScript("http://127.0.0.1:18741/health").includes("HEALTH_DOWN"), "C scripts: the health script prints HEALTH_DOWN on failure");
  check(serverPidScript("echo 39464").includes("echo 39464"), "C scripts: the server-PID script carries the input command");
  check(bootIdScript().includes("/proc/sys/kernel/random/boot_id"), "C scripts: the boot-id script reads /proc boot_id");
  check(pidWatchTailScript("/p/watch.txt").includes("tail -n 1"), "C scripts: the PID-watch tail script tails the file");
  check(appendPidWatchLineScript("/p/watch.txt", "2026-11-22T00:46:17Z boot=b pid=1").includes(">>"), "C scripts: the PID-watch append script appends + reads back");
  check(ledgerTailScript("/p/ledger.jsonl").includes("tail -n 1"), "C scripts: the ledger tail script tails the ledger");
}

// ------------------------------------------------------------------ §D
function writeFixture(rel: string, content: string): string {
  const p = path.join(WORKDIR, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

function h1Input(args: {
  stateDir: string;
  workDir: string;
  goalDir: string;
  landQueuePath: string;
  tickStatePath: string;
  tickLedgerPath: string;
  pidWatchPath: string;
  healthUrl: string;
  checkId: string;
  runId?: string;
  maxSteps?: number;
  dryRun?: boolean;
  runOver?: Record<string, unknown>;
}): Record<string, any> {
  return fourAlarmCheckInput({
    project: { stateDir: args.stateDir, workDir: args.workDir, goalDir: args.goalDir },
    run: {
      now: NOW,
      checkId: args.checkId,
      landQueuePath: args.landQueuePath,
      tickStatePath: args.tickStatePath,
      tickLedgerPath: args.tickLedgerPath,
      pidWatchPath: args.pidWatchPath,
      healthUrl: args.healthUrl,
      serverPidCmd: "echo 39464",
      buildInFlight: { inFlight: false },
      nextItem: { named: true, briefed: true, designApproved: true, builderAssigned: true, order: "order-83" },
      leadStates: [],
      lastLandingAt: "2026-11-22T05:19:00.000Z",
      lastBuildAt: "2026-11-22T05:19:00.000Z",
      lastCopyAt: "2026-11-22T05:20:00.000Z",
      inWakingHours: true,
      ...(args.runId !== undefined ? { runId: args.runId } : {}),
      ...(args.maxSteps !== undefined ? { maxSteps: args.maxSteps } : {}),
      ...(args.dryRun !== undefined ? { dryRun: args.dryRun } : {}),
      ...(args.runOver ?? {}),
    },
  });
}

async function sectionD(): Promise<void> {
  const health = await startHealthServer();
  try {
    const landQueue = writeFixture("land-queue.json", landQueueJson("2026-11-22T05:19:00.000Z"));
    const tickState = writeFixture("tick/state.json", tickStateJson(NOW, 70599));
    const ledger = writeFixture("tick-liveness-ledger.jsonl", ledgerJsonl("2026-11-22T05:21:00.000Z"));
    // The previous PID-watch line: the real boot id + PID 39464 (unchanged).
    const prevLine = formatPidWatchLine({ ts: "2026-11-22T04:52:00.000Z", boot: BOOT_ID, pid: 39464, note: "04:52 alarm check" });
    const pidWatch = writeFixture("server-pid-watch.txt", prevLine + "\n");

    // H1 — the Nov 22 05:22 clean replay.
    const h1State = path.join(WORKDIR, "h1-state");
    const h1PidWatch = writeFixture("h1-pid-watch.txt", prevLine + "\n");
    const h1 = driveFourAlarmCheck(
      "run-fac-h1",
      h1Input({
        stateDir: h1State,
        workDir: path.join(WORKDIR, "h1-work"),
        goalDir: path.join(WORKDIR, "h1-goal"),
        landQueuePath: landQueue,
        tickStatePath: tickState,
        tickLedgerPath: ledger,
        pidWatchPath: h1PidWatch,
        healthUrl: health.url,
        checkId: "four-alarm-check-2026-11-22-0522",
      }),
      path.join(WORKDIR, "h1-cli-state"),
    );
    eq(h1?.verdict, "all-clear", "D H1: the clean replay is all-clear");
    eq(h1?.steps?.done, 4, "D H1: all four steps done");
    eq(h1?.directorMessage, null, "D H1: all-clear returns no Director message (stay silent)");
    eq((h1?.alarms as AlarmVerdict[] | undefined)?.filter((a) => a.tripped).length, 0, "D H1: no alarm tripped");
    eq(h1?.pidClassification?.kind, "unchanged", "D H1: boot + PID unchanged");
    const h1WatchLines = fs.readFileSync(h1PidWatch, "utf8").trim().split("\n").filter(Boolean);
    eq(h1WatchLines.length, 2, "D H1: the PID-watch file gains exactly one line");
    check(h1WatchLines[1].includes("pid=39464"), "D H1: the appended PID-watch line carries PID 39464");
    check(h1WatchLines[1].includes(BOOT_ID), "D H1: the appended PID-watch line carries the real boot id");
    const h1Record = ((): FourAlarmCheckRecord => { try { return JSON.parse(fs.readFileSync(path.join(h1State, "four-alarm-check", "four-alarm-check-2026-11-22-0522.json"), "utf8")) as FourAlarmCheckRecord; } catch { return {} as FourAlarmCheckRecord; } })();
    eq(h1Record.verdict, "all-clear", "D H1: the check record is all-clear");
    eq(h1Record.readState?.serverUp, true, "D H1: the record carries server up");
    eq(h1Record.readState?.tickAlive, true, "D H1: the record carries tick alive");

    // H2a — Alarm 2 tripped (the Nov 21 01:56 alarm-2 state: next item unprimed).
    const h2aPidWatch = writeFixture("h2a-pid-watch.txt", prevLine + "\n");
    const h2a = driveFourAlarmCheck(
      "run-fac-h2a",
      h1Input({
        stateDir: path.join(WORKDIR, "h2a-state"),
        workDir: path.join(WORKDIR, "h2a-work"),
        goalDir: path.join(WORKDIR, "h2a-goal"),
        landQueuePath: landQueue,
        tickStatePath: tickState,
        tickLedgerPath: ledger,
        pidWatchPath: h2aPidWatch,
        healthUrl: health.url,
        checkId: "four-alarm-check-2026-11-22-0522",
        runOver: {
          nextItem: { named: false, briefed: false, designApproved: false, builderAssigned: false, order: "order-83" },
        },
      }),
      path.join(WORKDIR, "h2a-cli-state"),
    );
    eq(h2a?.verdict, "alarms-tripped", "D H2a: an unprimed next item is alarms-tripped");
    eq((h2a?.alarms as AlarmVerdict[] | undefined)?.find((a) => a.alarm === 2)?.tripped, true, "D H2a: Alarm 2 trips");
    check(String((h2a?.directorMessage as { body: string } | null)?.body ?? "").includes("Alarm 2"), "D H2a: the Director message names Alarm 2");
    check(String((h2a?.directorMessage as { body: string } | null)?.body ?? "").includes("Implementation"), "D H2a: the Director message names Implementation (the brief)");
    check(((h2a?.directorMessage as { owners: string[] } | null)?.owners ?? []).includes("program-management"), "D H2a: the Director message names the PM as owner");

    // H2b — server down (a closed port: /health refuses).
    const h2bPidWatch = writeFixture("h2b-pid-watch.txt", prevLine + "\n");
    const h2b = driveFourAlarmCheck(
      "run-fac-h2b",
      h1Input({
        stateDir: path.join(WORKDIR, "h2b-state"),
        workDir: path.join(WORKDIR, "h2b-work"),
        goalDir: path.join(WORKDIR, "h2b-goal"),
        landQueuePath: landQueue,
        tickStatePath: tickState,
        tickLedgerPath: ledger,
        pidWatchPath: h2bPidWatch,
        healthUrl: "http://127.0.0.1:9/health",
        checkId: "four-alarm-check-2026-11-22-0522",
      }),
      path.join(WORKDIR, "h2b-cli-state"),
    );
    eq(h2b?.verdict, "alarms-tripped", "D H2b: a down server is alarms-tripped (the server-down exception)");
    eq(h2b?.serverUp, false, "D H2b: the report carries server down");
    check(String((h2b?.directorMessage as { body: string } | null)?.body ?? "").includes("SERVER DOWN"), "D H2b: the Director message names the server down");

    // H2c — a VM replacement that interrupted work (fake boot + a merge in flight).
    const h2cPrev = formatPidWatchLine({ ts: "2026-11-22T04:52:00.000Z", boot: "11111111-2222-3333-4444-555555555555", pid: 39464, note: "04:52 alarm check" });
    const h2cPidWatch = writeFixture("h2c-pid-watch.txt", h2cPrev + "\n");
    const h2cMergeDir = path.join(WORKDIR, "h2c-merge");
    fs.mkdirSync(h2cMergeDir, { recursive: true });
    const h2c = driveFourAlarmCheck(
      "run-fac-h2c",
      h1Input({
        stateDir: path.join(WORKDIR, "h2c-state"),
        workDir: path.join(WORKDIR, "h2c-work"),
        goalDir: path.join(WORKDIR, "h2c-goal"),
        landQueuePath: landQueue,
        tickStatePath: tickState,
        tickLedgerPath: ledger,
        pidWatchPath: h2cPidWatch,
        healthUrl: health.url,
        checkId: "four-alarm-check-2026-11-22-0522",
        runOver: {
          buildInFlight: { inFlight: true, order: "order-81" },
          mergeDirPath: h2cMergeDir,
        },
      }),
      path.join(WORKDIR, "h2c-cli-state"),
    );
    eq(h2c?.verdict, "alarms-tripped", "D H2c: a replacement that interrupted work is alarms-tripped");
    eq(h2c?.pidClassification?.kind, "vm-replacement", "D H2c: the PID classification is vm-replacement");
    check(String((h2c?.directorMessage as { body: string } | null)?.body ?? "").includes("VM REPLACEMENT INTERRUPTED WORK"), "D H2c: the Director message names the interrupted work");
    check(String((h2c?.directorMessage as { body: string } | null)?.body ?? "").includes(h2cMergeDir), "D H2c: the Director message names the merge dir");
    check(((h2c?.directorMessage as { owners: string[] } | null)?.owners ?? []).includes("landing"), "D H2c: the interrupted-work message names Landing");

    // X1a — resume: run with maxSteps 2, stop; a second run resumes (never re-appends the PID line).
    const x1aState = path.join(WORKDIR, "x1a-state");
    const x1aPidWatch = writeFixture("x1a-pid-watch.txt", prevLine + "\n");
    const x1aFirst = driveFourAlarmCheck(
      "run-fac-x1a-1",
      h1Input({
        stateDir: x1aState,
        workDir: path.join(WORKDIR, "x1a-work"),
        goalDir: path.join(WORKDIR, "x1a-goal"),
        landQueuePath: landQueue,
        tickStatePath: tickState,
        tickLedgerPath: ledger,
        pidWatchPath: x1aPidWatch,
        healthUrl: health.url,
        checkId: "four-alarm-check-2026-11-22-0522",
        maxSteps: 2,
      }),
      path.join(WORKDIR, "x1a-cli-state"),
    );
    eq(x1aFirst?.steps?.done, 2, "D X1a: the first run stops after two steps (read-state + evaluate)");
    const x1aRecordMid = ((): FourAlarmCheckRecord => { try { return JSON.parse(fs.readFileSync(path.join(x1aState, "four-alarm-check", "four-alarm-check-2026-11-22-0522.json"), "utf8")) as FourAlarmCheckRecord; } catch { return {} as FourAlarmCheckRecord; } })();
    eq(x1aRecordMid.steps?.find((s) => s.id === "read-state")?.status, "done", "D X1a: read-state is done in the mid-check record");
    eq(x1aRecordMid.steps?.find((s) => s.id === "evaluate")?.status, "done", "D X1a: evaluate is done in the mid-check record");
    eq(x1aRecordMid.steps?.find((s) => s.id === "pid-watch")?.status, "pending", "D X1a: pid-watch is still pending in the mid-check record");
    const linesBeforeResume = fs.readFileSync(x1aPidWatch, "utf8").trim().split("\n").filter(Boolean).length;
    eq(linesBeforeResume, 1, "D X1a: the first run appends no PID line (it stops before pid-watch)");
    const x1aSecond = driveFourAlarmCheck(
      "run-fac-x1a-2",
      h1Input({
        stateDir: x1aState,
        workDir: path.join(WORKDIR, "x1a-work"),
        goalDir: path.join(WORKDIR, "x1a-goal"),
        landQueuePath: landQueue,
        tickStatePath: tickState,
        tickLedgerPath: ledger,
        pidWatchPath: x1aPidWatch,
        healthUrl: health.url,
        checkId: "four-alarm-check-2026-11-22-0522",
      }),
      path.join(WORKDIR, "x1a-cli-state"),
    );
    eq(x1aSecond?.verdict, "all-clear", "D X1a: the second run completes the check from the record");
    eq(x1aSecond?.steps?.done, 4, "D X1a: all four steps done after the resume");
    const linesAfterResume = fs.readFileSync(x1aPidWatch, "utf8").trim().split("\n").filter(Boolean).length;
    eq(linesAfterResume, 2, "D X1a: the resume appends exactly one PID line (never re-appends)");

    // X1b — the record survives: a fresh run over H1's record re-runs nothing.
    const h1WatchBefore = fs.readFileSync(h1PidWatch, "utf8");
    const x1b = driveFourAlarmCheck(
      "run-fac-x1b",
      h1Input({
        stateDir: h1State,
        workDir: path.join(WORKDIR, "h1-work"),
        goalDir: path.join(WORKDIR, "h1-goal"),
        landQueuePath: landQueue,
        tickStatePath: tickState,
        tickLedgerPath: ledger,
        pidWatchPath: h1PidWatch,
        healthUrl: health.url,
        checkId: "four-alarm-check-2026-11-22-0522",
      }),
      path.join(WORKDIR, "h1-cli-state"),
    );
    eq(x1b?.verdict, "all-clear", "D X1b: a re-run over a done record returns all-clear");
    eq(fs.readFileSync(h1PidWatch, "utf8"), h1WatchBefore, "D X1b: the re-run appends no PID line (the record is done)");

    // G0 — guards: cancel, invalid input, dry-run.
    const g0State = path.join(WORKDIR, "g0-state");
    const g0Queue = path.join(g0State, "queue.json");
    fs.mkdirSync(g0State, { recursive: true });
    fs.writeFileSync(g0Queue, JSON.stringify([{ runId: rid("run-fac-g0-cancel"), status: "cancelled" }]));
    const g0PidWatch = writeFixture("g0-pid-watch.txt", prevLine + "\n");
    const g0Cancel = driveFourAlarmCheck(
      "run-fac-g0-cancel",
      h1Input({
        stateDir: g0State,
        workDir: path.join(WORKDIR, "g0-work"),
        goalDir: path.join(WORKDIR, "g0-goal"),
        landQueuePath: landQueue,
        tickStatePath: tickState,
        tickLedgerPath: ledger,
        pidWatchPath: g0PidWatch,
        healthUrl: health.url,
        checkId: "four-alarm-check-2026-11-22-0522",
        runId: rid("run-fac-g0-cancel"),
      }),
      path.join(WORKDIR, "g0-cli-state"),
    );
    eq(g0Cancel?.verdict, "cancelled", "D G0 cancel: a cancelled run refuses as cancelled");
    eq(g0Cancel?.cancelChecked, true, "D G0 cancel: the cancel check ran");
    const g0BadFile = path.join(WORKDIR, "input-g0-bad.json");
    const g0Bad = fourAlarmCheckInput({ run: { now: "not-a-time" } });
    fs.writeFileSync(g0BadFile, JSON.stringify(g0Bad));
    killClassFlow = false;
    const g0BadSub = cliLeg(`SUBMIT ${rid("run-fac-g0-bad")}`, () => cli(["run", FAC_WF, "--run-id", rid("run-fac-g0-bad"), "--input-file", g0BadFile, "--state-dir", path.join(WORKDIR, "g0-cli-state-2"), "--adapter", "direct", "--clock", "real", "--gates", "hold", "--owner", "fleet-ops-drill", "--launched-by", "fleet-ops"]), "single").result;
    check(g0BadSub.rc === 0, `D G0 invalid: the CLI run exits 0 for a schema-passing invalid input (got ${cliFailureDetail(g0BadSub)})`);
    const g0BadDrive = cliLeg(`DRIVE ${rid("run-fac-g0-bad")}`, () => cli(["queue", "run", "--state-dir", path.join(WORKDIR, "g0-cli-state-2"), "--gates", "hold"]), "retry").result;
    check(g0BadDrive.rc === 0, `D G0 invalid: the queue run exits 0 (got ${cliFailureDetail(g0BadDrive)})`);
    const g0BadRes = cliLeg(`RESULT ${rid("run-fac-g0-bad")}`, () => cli(["result", rid("run-fac-g0-bad"), "--state-dir", path.join(WORKDIR, "g0-cli-state-2")]), "retry").result;
    const g0BadJson = ((): Record<string, any> => { try { return JSON.parse(g0BadRes.out) as Record<string, any>; } catch { return {}; } })();
    eq(g0BadJson.verdict, "refused", "D G0 invalid: a non-ISO run.now refuses");
    check(String((g0BadJson.notes ?? []).join(" ")).includes("run.now"), "D G0 invalid: the refusal names run.now");
    const dryRecordPath = path.join(WORKDIR, "g0-dry-state", "four-alarm-check", "four-alarm-check-2026-11-22-0522.json");
    const dryPidWatch = writeFixture("g0-dry-pid-watch.txt", prevLine + "\n");
    const dryRes = driveFourAlarmCheck(
      "run-fac-g0-dry2",
      h1Input({
        stateDir: path.join(WORKDIR, "g0-dry-state"),
        workDir: path.join(WORKDIR, "g0-dry-work"),
        goalDir: path.join(WORKDIR, "g0-dry-goal"),
        landQueuePath: landQueue,
        tickStatePath: tickState,
        tickLedgerPath: ledger,
        pidWatchPath: dryPidWatch,
        healthUrl: health.url,
        checkId: "four-alarm-check-2026-11-22-0522",
        dryRun: true,
      }),
      path.join(WORKDIR, "g0-dry-cli-state"),
    );
    eq(dryRes?.verdict, "dry-run", "D G0 dry-run: a dry run returns dry-run");
    check(!fs.existsSync(dryRecordPath), "D G0 dry-run: a dry run writes no record");
    eq(fs.readFileSync(dryPidWatch, "utf8").trim().split("\n").filter(Boolean).length, 1, "D G0 dry-run: a dry run appends no PID line");
  } finally {
    health.stop();
  }
}

// ------------------------------------------------------------------ main
async function main(): Promise<void> {
  sectionA();
  sectionB();
  sectionC();
  await sectionD();
  // Kill-class hostile + cross-shift (+2): sole-cause exhaustion
  // exits 137, any genuine FAIL exits 1; recurrence raises the
  // sustained headroom; section attempt >1 starts raised with
  // fresh identities; sustain resets on a dip; a below-final-
  // floor availability refuses by name instead of re-entering.
  // Pure-function checks (explicit attempts, injected memory) so
  // they pass identically on section attempt 1, 2, or 3, and are
  // tagged genuine: they must pass even inside a killing episode.
  killClassFlow = false;
  {
    const firstKill = externalSigkillHeadroom(1, 1);
    const repeatKill = externalSigkillHeadroom(2, 1);
    const instant = waitForMemoryHeadroom(
      { ...firstKill, deadlineMs: 5_000, sustainMs: 40 },
      { available: () => firstKill.floorBytes, pollMs: 1 },
    );
    const killed: CliResult = { rc: 1, out: "out-tail", err: "err-tail", signal: "SIGKILL", error: null, timeoutMs: CLI_TIMEOUT_MS, elapsedMs: 140_000 };
    const detail = cliFailureDetail(killed);
    check(
      isExternalSigkill(killed) &&
        !isExternalSigkill({ ...killed, signal: "SIGTERM", error: "ETIMEDOUT: timed out", elapsedMs: CLI_TIMEOUT_MS }) &&
        !isExternalSigkill({ ...killed, error: "ENOENT: spawn failed" }) &&
        !isExternalSigkill({ ...killed, elapsedMs: CLI_TIMEOUT_MS }) &&
        !isExternalSigkill({ ...killed, signal: null }) &&
        !isExternalSigkill({ ...killed, rc: 0 }) &&
        Number.isFinite(CLI_TIMEOUT_MS) && CLI_TIMEOUT_MS >= 900_000 &&
        detail.includes("SIGKILL") && detail.includes("elapsed 140000ms") &&
        detail.includes("out-tail") && detail.includes("err-tail") &&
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
      `KILLCLASS HOSTILE: killed submit child named/bounded (classifier retries external SIGKILL only, detail names signal/elapsed/tails: ${detail}), sole-cause kill-class exhaustion exits ${KILL_CLASS_EXIT_CODE} including a harness throw downstream of it, any genuine FAIL or throw exits 1; repeat kill raises headroom ${firstKill.floorBytes}B/${firstKill.sustainMs}ms sustain -> ${repeatKill.floorBytes}B/${repeatKill.sustainMs}ms sustain (final floor ${repeatKill.finalFloorBytes}B), met floor still waits the sustain window (waited ${instant.waitedMs}ms)`,
      "",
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
        externalSigkillHeadroom(1, 2).floorBytes === repeatKill.floorBytes &&
        externalSigkillHeadroom(1, 2).sustainMs === repeatKill.sustainMs &&
        `run-fac-h2c${identitySuffixFor(2)}` === "run-fac-h2c-a2" &&
        identitySuffixFor(1) === "" &&
        dipped.met && dipped.waitedMs >= 35 &&
        !belowFinal.met && belowFinal.floorBytes === repeatKill.finalFloorBytes,
      `KILLCLASS CROSS-SHIFT: section attempt >1 starts raised (env/suffix, bogus -> 1), retry identity fresh (run-fac-h2c${identitySuffixFor(2)}), sustain resets on dip then passes (waited ${dipped.waitedMs}ms), available 2210082816B refuses at raised final floor ${belowFinal.floorBytes}B`,
      "",
      "genuine",
    );
  }
  console.log(`PASS four-alarm-check (${passed} passed, ${failed} failed)`);
  if (failed > 0) {
    const exitCode = soleKillClassExitCode(FAILURE_KINDS, KILL_CLASS_EXHAUSTIONS.length);
    if (exitCode === KILL_CLASS_EXIT_CODE) {
      console.log(
        `KILL-CLASS EXHAUSTION: sole failure cause is ${KILL_CLASS_EXHAUSTIONS.join(" ;; ")}; ` +
          `no genuine FAIL assertion — exiting ${KILL_CLASS_EXIT_CODE} for the section-level staged-headroom retry`,
      );
    }
    process.exit(exitCode);
  }
}

main().catch((e) => {
  // A throw downstream of a kill-class exhaustion is part of
  // the cascade, not a genuine assertion; any other throw is
  // genuine. Sole-cause accounting decides 137 vs 1.
  failed++;
  const exitCode = harnessThrowExitCode(
    FAILURE_KINDS,
    KILL_CLASS_EXHAUSTIONS.length,
    killClassFlow,
  );
  console.error(`FAIL: four-alarm-check harness threw: ${e instanceof Error ? e.message : String(e)}`);
  console.log(`PASS four-alarm-check (${passed} passed, ${failed} failed)`);
  if (exitCode === KILL_CLASS_EXIT_CODE) {
    console.log(
      `KILL-CLASS EXHAUSTION: sole failure cause is ${KILL_CLASS_EXHAUSTIONS.join(" ;; ")}; ` +
        `no genuine FAIL assertion — exiting ${KILL_CLASS_EXIT_CODE} for the section-level staged-headroom retry`,
    );
  }
  process.exit(exitCode);
});
