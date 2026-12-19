#!/usr/bin/env bun
/**
 * Loud validation refusal through `agentts run` on direct
 * (Linear BRA-145).
 *
 * Validation had unit coverage (tests/test-checker.ts) and
 * integration-mock coverage (typed fixtures under the mock-default
 * Host, run-host-suite.ts ~L1141-1226), but no test refused a bad
 * trap output (or bad input) loudly through `agentts run` on
 * direct. The happy path is incidental on every CLI submit; the
 * refusal on the real path was unproven.
 *
 *   A. Bad input: `agentts run` on direct with n as a string (the
 *      fixture requires a number) is refused at submit — rc 1 and
 *      the exact text `REFUSED: input does not match In: $.n: must
 *      be number` — and no queue entry is created.
 *   B. Bad trap output: a job trap whose declared output schema
 *      requires score to be a number, served by a workers-config
 *      worker that returns score as a string. `agentts run --wait`
 *      on direct fails rc 1 with the exact text `ValidationError:
 *      output validation failed for <runId>/trap-0 (attempt 0):
 *      $.score: must be number`; the queue entry is failed; the
 *      journal carries exactly one validation-error event (phase
 *      output, attempt 0, errors[0].path $.score).
 *
 * Kill-class widening (rc137 class, same shape as bra143): a CLI
 * leg retries exactly once on the external-SIGKILL signature,
 * after recurrence-raised sustained memory headroom (below). If
 * the retry is also externally SIGKILLed, or headroom is refused
 * by name at the bound, the leg's checks fail tagged kill-class;
 * when kill-class exhaustion is the sole failure cause the
 * section exits 137 (the existing section-retry code) named in
 * the log, so the section-level staged-headroom retry engages
 * instead of a bare rc1 bypass. Any genuine FAIL exits 1.
 *
 * Notes, stated plainly:
 * - The bad worker script and the workers-config are written into
 *   this test's scratch workdir at runtime (like test-bra106's
 *   scratch lib) — they are test doubles, not committed fixtures.
 * - AGENTTS_WORKER_SERVER points at a closed port: a Host's
 *   notifyEvent must never post test events to the production
 *   server (port 18741) — the BRA-133 lesson. The dead port fails
 *   fast and is swallowed.
 *
 *   bun tests/test-bra145.ts
 *   (run.sh sets DURABLETS_HOST and AGENTTS_DURABLETS_DIR and runs
 *   this in tier 1.)
 *   Exit 0 on PASS, 137 on sole-cause kill-class exhaustion,
 *   1 on any genuine mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKDIR = process.env.BRA145_WORKDIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "bra145-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const STATE_DIR = path.join(WORKDIR, "state");
const WF_TRIVIAL = path.join(ROOT, "tests", "workflows", "workflow-bra145-trivial.ts");
const WF_BADJOB = path.join(ROOT, "tests", "workflows", "workflow-bra145-badjob.ts");
// notifyEvent must never reach the production server (BRA-133).
process.env.AGENTTS_WORKER_SERVER = "http://127.0.0.1:59999";

// Failure-cause accounting: every check is tagged genuine or
// kill-class. A leg's checks are kill-class only when that leg
// recorded external-SIGKILL budget exhaustion (retry also killed)
// or headroom refusal; everything else is genuine by default.
type FailureCause = "genuine" | "kill-class";
interface TaggedFailure {
  msg: string;
  cause: FailureCause;
}
const FAILURES: TaggedFailure[] = [];
let EXHAUSTED_LEGS = 0;
function fail(msg: string, cause: FailureCause = "genuine"): void {
  console.log(`FAIL: ${msg}`);
  FAILURES.push({ msg, cause });
}
function ok(msg: string): void {
  console.log(msg);
}
function check(cond: boolean, msg: string, cause: FailureCause = "genuine"): void {
  if (cond) ok(msg);
  else fail(msg, cause);
}
// Sole-cause kill-class exhaustion exits 137 (the existing
// section-retry code; no distinct code, no format change). Tags
// without a recorded exhaustion, any genuine FAIL, or a clean
// run never exit 137.
function exitCodeForFailures(failures: TaggedFailure[], exhaustedLegs: number): number {
  if (failures.length === 0) return 0;
  if (exhaustedLegs > 0 && failures.every((f) => f.cause === "kill-class")) return 137;
  return 1;
}

// Section attempt from AGENTTS_SECTION_ATTEMPT (the 248th export),
// fallback to a workdir identity suffix -a2/-a3, bogus -> 1,
// capped 3. Attempt > 1 starts raised (headroom level below) and
// runs under fresh identities, so a section retry never
// re-submits a settled/partial runId from the prior attempt.
function parseSectionAttempt(envValue: string | undefined, workdir: string): number {
  if (envValue !== undefined) {
    const n = Number(envValue);
    if (Number.isInteger(n) && n >= 1) return Math.min(n, 3);
    return 1;
  }
  const m = path.basename(workdir).match(/-a([23])$/);
  return m ? Number(m[1]) : 1;
}
const SECTION_ATTEMPT = parseSectionAttempt(process.env.AGENTTS_SECTION_ATTEMPT, WORKDIR);
function identitySuffix(attempt: number, retry: boolean): string {
  return `${attempt > 1 ? `-a${attempt}` : ""}${retry ? "-retry" : ""}`;
}

// CLI legs run under a named finite bound with full death
// capture: a spawnSync signal kill leaves status null and often
// empty stdout/stderr, so `status ?? 1` collapses an external
// SIGKILL (the OOM/load class) into a clean rc1 with empty text
// — rotation 72 bra145 died exactly that way (ok 9, A TEXT got
// empty, signal unrecorded; the capture gap BACKLOG 12391/12536
// never widened here). Capture signal+error+elapsed on every leg
// and name them in the failure detail — never a bare rc.
const CLI_TIMEOUT_MS = 900_000;
const CLI_MAX_BUFFER_BYTES = 16 * 1024 * 1024;

// Recurrence-raised sustained headroom before a kill retry: an
// immediate retry re-enters the same pressure that killed the
// first attempt, and a merely-met floor is same-episode re-entry.
// Level = retry index (1 here, single retry) + max(0, section
// attempt - 1), so a repeat kill across section attempts raises
// the bar. Level 1: 2GiB floor/final sustained 30s. Level 2+:
// 3GiB floor, 2.5GiB final floor, sustained 60s. Bound 600s. The
// floor must be reached, then availability must hold at or above
// the final floor continuously for the sustain window (a dip
// below the final floor resets the clock); bound expiry is a
// refusal by name — never proceed below floor.
const GIB = 1024 * 1024 * 1024;
interface HeadroomPlan {
  level: number;
  floorBytes: number;
  finalFloorBytes: number;
  sustainMs: number;
  boundMs: number;
}
function headroomLevelForAttempt(attempt: number): number {
  return 1 + Math.max(0, attempt - 1);
}
function headroomPlanForLevel(level: number): HeadroomPlan {
  if (level <= 1) {
    return { level: 1, floorBytes: 2 * GIB, finalFloorBytes: 2 * GIB, sustainMs: 30_000, boundMs: 600_000 };
  }
  return { level, floorBytes: 3 * GIB, finalFloorBytes: 2.5 * GIB, sustainMs: 60_000, boundMs: 600_000 };
}
interface HeadroomSample {
  tMs: number;
  availableBytes: number;
}
// Pure sustain evaluation over a sample series, shared by the
// live wait and the hostile/cross-shift checks below.
function sustainedHeadroomReady(samples: HeadroomSample[], plan: HeadroomPlan): boolean {
  let sustainStartMs: number | null = null;
  for (const s of samples) {
    if (sustainStartMs === null) {
      if (s.availableBytes >= plan.floorBytes) sustainStartMs = s.tMs;
    } else if (s.availableBytes < plan.finalFloorBytes) {
      sustainStartMs = null;
    } else if (s.tMs - sustainStartMs >= plan.sustainMs) {
      return true;
    }
  }
  return false;
}
const HEADROOM_POLL_MS = 5_000;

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
function waitForSustainedHeadroom(plan: HeadroomPlan): { ready: boolean; waitedMs: number; availableBytes: number } {
  const started = Date.now();
  const samples: HeadroomSample[] = [];
  for (;;) {
    const elapsedMs = Date.now() - started;
    const availableBytes = availableMemoryBytes();
    samples.push({ tMs: elapsedMs, availableBytes });
    if (sustainedHeadroomReady(samples, plan)) {
      return { ready: true, waitedMs: elapsedMs, availableBytes };
    }
    if (elapsedMs >= plan.boundMs) {
      return { ready: false, waitedMs: elapsedMs, availableBytes };
    }
    Atomics.wait(
      new Int32Array(new SharedArrayBuffer(4)),
      0,
      0,
      Math.min(HEADROOM_POLL_MS, plan.boundMs - elapsedMs),
    );
  }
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
interface LegOutcome {
  killClassExhausted: boolean;
  headroomRefused: boolean;
  headroomLevel: number;
}
// A CLI leg retries exactly once, only on the external-SIGKILL
// signature, under a fresh per-attempt identity (the attempt
// closure namespaces runId + state dir by suffix, so a retry
// never re-submits a settled/partial runId), and only after the
// recurrence-raised sustained headroom above. A second SIGKILL
// or a headroom refusal exhausts the leg kill-class, by name.
function cliWithRetry<T extends { result: CliResult }>(
  label: string,
  attempt: (suffix: string) => T,
): T & LegOutcome {
  const plan = headroomPlanForLevel(headroomLevelForAttempt(SECTION_ATTEMPT));
  const first = attempt(identitySuffix(SECTION_ATTEMPT, false));
  if (!isExternalSigkill(first.result)) {
    return { ...first, killClassExhausted: false, headroomRefused: false, headroomLevel: plan.level };
  }
  console.log(
    `${label} RETRY: external SIGKILL (${cliFailureDetail(first.result)}); ` +
      `waiting for sustained headroom level ${plan.level} (floor ${plan.floorBytes}B, ` +
      `final floor ${plan.finalFloorBytes}B, sustain ${plan.sustainMs}ms, bound ${plan.boundMs}ms), ` +
      `then one retry under fresh identity`,
  );
  const wait = waitForSustainedHeadroom(plan);
  if (!wait.ready) {
    EXHAUSTED_LEGS++;
    console.log(
      `KILL-CLASS HEADROOM REFUSAL: ${label} level ${plan.level} floor ${plan.floorBytes}B / ` +
        `final floor ${plan.finalFloorBytes}B not sustained ${plan.sustainMs}ms within bound ` +
        `${plan.boundMs}ms (waited ${wait.waitedMs}ms, available ${wait.availableBytes}B); ` +
        `refusing to re-enter below floor — leg fails kill-class by name`,
    );
    return { ...first, killClassExhausted: true, headroomRefused: true, headroomLevel: plan.level };
  }
  console.log(
    `${label} RETRY: sustained headroom level ${plan.level} met after ${wait.waitedMs}ms ` +
      `(available ${wait.availableBytes}B); re-running`,
  );
  const second = attempt(identitySuffix(SECTION_ATTEMPT, true));
  if (isExternalSigkill(second.result)) {
    EXHAUSTED_LEGS++;
    console.log(`${label} RETRY: second external SIGKILL (${cliFailureDetail(second.result)}); first kill was (${cliFailureDetail(first.result)})`);
    return { ...second, killClassExhausted: true, headroomRefused: false, headroomLevel: plan.level };
  }
  return { ...second, killClassExhausted: false, headroomRefused: false, headroomLevel: plan.level };
}
function causeFor(leg: LegOutcome): FailureCause {
  return leg.killClassExhausted ? "kill-class" : "genuine";
}

console.log(
  `bra145 section attempt ${SECTION_ATTEMPT}, headroom level ` +
    `${headroomLevelForAttempt(SECTION_ATTEMPT)}, identity suffix ` +
    `"${identitySuffix(SECTION_ATTEMPT, false)}"`,
);

// Hostile: the classifier retries the external SIGKILL only —
// every neighbouring death is pinned — and the failure detail
// names signal/error/elapsed/tails, never a bare rc.
{
  const base: CliResult = { rc: 1, out: "out-tail", err: "err-tail", signal: "SIGKILL", error: null, timeoutMs: CLI_TIMEOUT_MS, elapsedMs: 196_000 };
  const detail = cliFailureDetail(base);
  check(
    isExternalSigkill(base) &&
      !isExternalSigkill({ ...base, signal: "SIGTERM", error: "ETIMEDOUT: timed out", elapsedMs: CLI_TIMEOUT_MS }) &&
      !isExternalSigkill({ ...base, error: "ENOENT: spawn failed" }) &&
      !isExternalSigkill({ ...base, elapsedMs: CLI_TIMEOUT_MS }) &&
      !isExternalSigkill({ ...base, signal: null }) &&
      !isExternalSigkill({ ...base, rc: 0 }) &&
      Number.isFinite(CLI_TIMEOUT_MS) && CLI_TIMEOUT_MS >= 900_000 &&
      detail.includes("SIGKILL") && detail.includes("elapsed 196000ms") &&
      detail.includes("out-tail") && detail.includes("err-tail"),
    `CAPTURE OK: classifier retries external SIGKILL only, detail names signal/elapsed/tails (got ${detail})`,
  );
}

// Hostile: sole-cause kill-class exhaustion exits 137; kill plus
// genuine, genuine-only, and kill tags without a recorded
// exhaustion all exit 1; a clean run exits 0.
{
  const kill: TaggedFailure = { msg: "k", cause: "kill-class" };
  const genuine: TaggedFailure = { msg: "g", cause: "genuine" };
  check(
    exitCodeForFailures([kill], 1) === 137 &&
      exitCodeForFailures([kill, kill], 2) === 137 &&
      exitCodeForFailures([kill, genuine], 1) === 1 &&
      exitCodeForFailures([genuine], 1) === 1 &&
      exitCodeForFailures([genuine], 0) === 1 &&
      exitCodeForFailures([kill], 0) === 1 &&
      exitCodeForFailures([], 0) === 0 &&
      exitCodeForFailures([], 1) === 0,
    `KILLCLASS HOSTILE OK: sole kill-class exhaustion exits 137, kill+genuine / genuine-only / tags-without-exhaustion exit 1`,
  );
}

// Cross-shift: a repeat kill across section attempts raises
// floor/final/sustain; a met floor still waits the sustain; a
// dip below the final floor resets the sustain clock; descent
// to the final floor is allowed at level 2+; the closure76
// observed availability refuses at the raised final floor;
// section-attempt env/suffix/bogus/cap parsing and fresh
// identities across attempts are pinned.
{
  const l1 = headroomPlanForLevel(1);
  const l2 = headroomPlanForLevel(2);
  const l3 = headroomPlanForLevel(3);
  const at = (tMs: number, availableBytes: number): HeadroomSample => ({ tMs, availableBytes });
  check(
    l1.floorBytes === 2 * GIB && l1.finalFloorBytes === 2 * GIB && l1.sustainMs === 30_000 && l1.boundMs === 600_000 &&
      l2.floorBytes === 3 * GIB && l2.finalFloorBytes === 2.5 * GIB && l2.sustainMs === 60_000 && l2.boundMs === 600_000 &&
      l3.floorBytes === l2.floorBytes && l3.finalFloorBytes === l2.finalFloorBytes && l3.sustainMs === l2.sustainMs &&
      headroomLevelForAttempt(1) === 1 && headroomLevelForAttempt(2) === 2 && headroomLevelForAttempt(3) === 3 &&
      // Met floor still waits the full sustain window.
      !sustainedHeadroomReady([at(0, 3 * GIB), at(29_000, 3 * GIB)], l1) &&
      sustainedHeadroomReady([at(0, 3 * GIB), at(30_000, 3 * GIB)], l1) &&
      // Dip below the final floor resets the sustain clock.
      !sustainedHeadroomReady(
        [at(0, 2 * GIB), at(20_000, 2 * GIB), at(25_000, 1 * GIB), at(30_000, 2 * GIB), at(55_000, 2 * GIB)],
        l1,
      ) &&
      sustainedHeadroomReady(
        [at(0, 2 * GIB), at(20_000, 2 * GIB), at(25_000, 1 * GIB), at(30_000, 2 * GIB), at(60_000, 2 * GIB)],
        l1,
      ) &&
      // Level 2+: descent to the final floor holds; below it resets.
      sustainedHeadroomReady([at(0, 3 * GIB), at(60_000, 2.6 * GIB)], l2) &&
      !sustainedHeadroomReady([at(0, 3 * GIB), at(30_000, 2.4 * GIB), at(60_000, 3 * GIB), at(119_000, 3 * GIB)], l2) &&
      sustainedHeadroomReady([at(0, 3 * GIB), at(30_000, 2.4 * GIB), at(60_000, 3 * GIB), at(120_000, 3 * GIB)], l2) &&
      // Closure76 observed availability refuses at the raised final floor.
      !sustainedHeadroomReady([at(0, 2_210_082_816), at(600_000, 2_210_082_816)], l2) &&
      2_210_082_816 < l2.finalFloorBytes &&
      // Section attempt: env wins, suffix fallback, bogus -> 1, capped 3.
      parseSectionAttempt("2", "/x/bra145") === 2 &&
      parseSectionAttempt("3", "/x/bra145-a2") === 3 &&
      parseSectionAttempt("9", "/x/bra145") === 3 &&
      parseSectionAttempt("bogus", "/x/bra145-a2") === 1 &&
      parseSectionAttempt("0", "/x/bra145") === 1 &&
      parseSectionAttempt(undefined, "/x/bra145-a2") === 2 &&
      parseSectionAttempt(undefined, "/x/bra145-a3") === 3 &&
      parseSectionAttempt(undefined, "/x/bra145") === 1 &&
      // Fresh identities across section attempts and the retry.
      identitySuffix(1, false) === "" &&
      identitySuffix(1, true) === "-retry" &&
      identitySuffix(2, false) === "-a2" &&
      identitySuffix(2, true) === "-a2-retry" &&
      identitySuffix(3, false) === "-a3" &&
      new Set([
        identitySuffix(1, false), identitySuffix(1, true),
        identitySuffix(2, false), identitySuffix(2, true),
        identitySuffix(3, false), identitySuffix(3, true),
      ]).size === 6,
    `KILLCLASS CROSS-SHIFT OK: repeat kill raises floor/final/sustain, met floor waits sustain, dip resets, attempt env/suffix/bogus pinned, fresh identities`,
  );
}

function readQueue(stateDir: string = STATE_DIR): any[] {
  const p = path.join(stateDir, "queue.json");
  if (!fs.existsSync(p)) return [];
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return [];
  }
}
function readJournal(runId: string, stateDir: string = STATE_DIR): any[] {
  const p = path.join(stateDir, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs
    .readFileSync(p, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

// ---------------------------------------------------------------- A. bad input refused at submit
{
  const attempt = cliWithRetry("A", (suffix) => {
    const runId = `bra145-bad-input${suffix}`;
    const stateDir = path.join(WORKDIR, `state${suffix}`);
    const result = cli([
      "run", WF_TRIVIAL, "--adapter", "direct", "--state-dir", stateDir,
      "--run-id", runId, "--input", JSON.stringify({ n: "not-a-number" }),
    ]);
    return { result, runId, stateDir };
  });
  const r = attempt.result;
  const runId = attempt.runId;
  const cause = causeFor(attempt);
  const text = `${r.out}\n${r.err}`;
  check(r.rc === 1, `A RC OK: bad input exits 1 (got ${r.rc}; ${cliFailureDetail(r)})`, cause);
  check(
    text.includes("REFUSED: input does not match In: $.n: must be number"),
    `A TEXT OK: refusal names the input, the path, and the failure ("REFUSED: input does not match In: $.n: must be number")${text.includes("REFUSED") ? "" : ` — got: ${text.trim().split("\n").slice(-3).join(" | ").slice(0, 300)} (${cliFailureDetail(r)})`}`,
    cause,
  );
  check(
    !readQueue(attempt.stateDir).some((e) => e.runId === runId),
    `A CLEAN OK: no queue entry was created for the refused run`,
    cause,
  );
}

// ---------------------------------------------------------------- B. bad trap output refused loudly
{
  // The test-double worker: returns score as a string, violating
  // the declared { score: number, label: string } output schema.
  const worker = path.join(WORKDIR, "bad-worker.ts");
  fs.writeFileSync(
    worker,
    `#!/usr/bin/env bun\n` +
      `// Deliberately wrong-typed job result: score as a string.\n` +
      `const payload = JSON.parse(process.argv[2] ?? "{}");\n` +
      `console.log(JSON.stringify({ score: "high", label: "approved" }));\n`,
  );
  const workersConfig = path.join(WORKDIR, "workers-bra145.json");
  fs.writeFileSync(workersConfig, JSON.stringify({ "bra145-score": worker }));

  const attempt = cliWithRetry("B", (suffix) => {
    const runId = `bra145-bad-output${suffix}`;
    const stateDir = path.join(WORKDIR, `state${suffix}`);
    const result = cli([
      "run", WF_BADJOB, "--adapter", "direct", "--state-dir", stateDir,
      "--run-id", runId, "--input", JSON.stringify({ item: "x" }),
      "--workers-config", workersConfig, "--wait",
    ]);
    return { result, runId, stateDir };
  });
  const r = attempt.result;
  const runId = attempt.runId;
  const cause = causeFor(attempt);
  const text = `${r.out}\n${r.err}`;
  check(r.rc === 1, `B RC OK: bad trap output exits 1 (got ${r.rc}; ${cliFailureDetail(r)})`, cause);
  check(
    text.includes(`ValidationError: output validation failed for ${runId}/trap-0 (attempt 0): $.score: must be number`),
    `B TEXT OK: refusal is a ValidationError naming the trap, the attempt, the path, and the failure${text.includes("ValidationError") ? "" : ` — got: ${text.trim().split("\n").slice(-3).join(" | ").slice(0, 300)} (${cliFailureDetail(r)})`}`,
    cause,
  );
  check(
    readQueue(attempt.stateDir).find((e) => e.runId === runId)?.status === "failed",
    `B FAILED OK: queue entry for ${runId} is failed (got ${readQueue(attempt.stateDir).find((e) => e.runId === runId)?.status})`,
    cause,
  );
  const errors = readJournal(runId, attempt.stateDir).filter((e) => e.event === "validation-error");
  check(errors.length === 1, `B JOURNAL OK: exactly 1 validation-error event (got ${errors.length})`, cause);
  if (errors.length === 1) {
    check(
      errors[0].phase === "output" && errors[0].attempt === 0,
      `B JOURNAL OK: phase output, attempt 0 (got ${errors[0].phase}, ${errors[0].attempt})`,
      cause,
    );
    check(
      Array.isArray(errors[0].errors) && errors[0].errors.some((i: any) => i.path === "$.score"),
      `B JOURNAL OK: the precise error (path $.score) is journaled`,
      cause,
    );
  }
  // Cross-shift: a fresh process re-reads the durable queue +
  // journal from disk (guarded reads — named FAIL, never crash)
  // and agrees the run is failed with exactly one
  // validation-error, so the record survives the writing process.
  const readerScript =
    `const fs = require("node:fs"); const path = require("node:path");` +
    `const stateDir = ${JSON.stringify(attempt.stateDir)}; const runId = ${JSON.stringify(runId)};` +
    `let status = null; let validationErrors = -1;` +
    `try { const q = JSON.parse(fs.readFileSync(path.join(stateDir, "queue.json"), "utf8"));` +
    ` status = q.find((e) => e.runId === runId)?.status ?? null; } catch {}` +
    `try { validationErrors = fs.readFileSync(path.join(stateDir, "journals", runId + ".journal"), "utf8")` +
    `.split("\\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })` +
    `.filter((e) => e && e.event === "validation-error").length; } catch {}` +
    `console.log(JSON.stringify({ status, validationErrors }));`;
  const reader = cliWithRetry("B CROSS-SHIFT", () => ({ result: spawnCaptured(["-e", readerScript]) }));
  let reread: any = null;
  try {
    reread = JSON.parse(reader.result.out.trim().split("\n").slice(-1)[0] ?? "");
  } catch {
    reread = null;
  }
  // The cross-shift check's subject is B's durable record, so it
  // is kill-class when either B or the reader leg exhausted.
  const readerCause: FailureCause =
    attempt.killClassExhausted || reader.killClassExhausted ? "kill-class" : "genuine";
  check(
    reader.result.rc === 0 && reread?.status === "failed" && reread?.validationErrors === 1,
    `B CROSS-SHIFT OK: fresh process re-reads failed entry + 1 validation-error from durable state (got ${JSON.stringify(reread)}; ${cliFailureDetail(reader.result)})`,
    readerCause,
  );
}

if (FAILURES.length) {
  const code = exitCodeForFailures(FAILURES, EXHAUSTED_LEGS);
  if (code === 137) {
    console.log(
      `KILL-CLASS EXHAUSTION: sole failure cause is external-SIGKILL budget ` +
        `exhaustion / headroom refusal across ${EXHAUSTED_LEGS} leg(s); no genuine ` +
        `FAIL assertion — exiting 137 for the section-level staged-headroom retry`,
    );
  }
  console.log(`\ntest-bra145: ${FAILURES.length} FAILURE(S)`);
  process.exit(code);
}
console.log(
  "\nPASS bra145 loud validation refusal on direct (bad input refused at submit with the exact text; bad trap output fails the run with a ValidationError naming the trap, path, and failure, journaled once)",
);
