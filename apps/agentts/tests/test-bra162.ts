#!/usr/bin/env bun
/**
 * Mock-mode briefing run without judgmentsPath (Linear BRA-162).
 *
 * The defect: the workflow passed `judgmentsPath: input.judgmentsPath`
 * into the judge job unconditionally, but the input type declares it
 * optional — so a mock-mode run with no judgments file failed at the
 * judge step with "JsonBoundaryError: $.input.judgmentsPath is
 * undefined". The fix is the conditional spread in
 * workflows/dogfood/daily-ai-briefing.ts (landed with the BRA-111
 * runner build): the key is omitted when there is no path, and the
 * handler treats an absent key the same as a non-string one — so a
 * mock run reaches the mock adapter's neutral-5 fixture instead of
 * dying at the trap boundary.
 *
 * What this proves:
 *   A. Source-level: the judge job input carries judgmentsPath only
 *      behind the conditional spread, and no unconditional
 *      `judgmentsPath: input.judgmentsPath` remains in the workflow.
 *   B. E2E (the regression): a mock-mode CLI run with NO
 *      judgmentsPath completes — exit 0, the full edition result,
 *      the Monday htmlPath. This is the run the defect killed.
 *   C. E2E (trial path unchanged): the same mock run WITH a
 *      neutral-5 judgments file completes with the identical
 *      selection — supplying verdicts still works exactly as before.
 *
 * The direct-adapter path without verdicts is intentionally
 * unchanged: the handler fails loudly ("no LLM judge available"),
 * pinned by test-bra124 section D — a mock run is the only path
 * that must complete without judgments, because the mock adapter
 * answers the judge job from its fixture.
 *
 *   E. Retry budget: both mock CLI legs retry up to three
 *      attempts only on the external-SIGKILL signature (closure73:
 *      both legs were SIGKILLed under load, capture named them,
 *      nothing recovered them — section rc1, so the run.sh section
 *      budget never reaches an inner CLI leg). Fresh per-attempt
 *      runDir identity, escalated headroom gates; INPUT/RC checks
 *      emit exactly once per leg and downstream path checks use
 *      the winning attempt's runDir.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-bra162.ts
 *   (run.sh sets DURABLETS_HOST and AGENTTS_DURABLETS_DIR and runs
 *   this in tier 1.)
 *   Exit 0 on PASS, 1 on any genuine mismatch, 137 only when the
 *   sole failure cause is kill-class exhaustion (below).
 *
 * Kill-class widening (rc137 class): a mock CLI child externally
 * SIGKILLed on all three attempts (or a headroom refusal) used to
 * exit rc1, bypassing the section-level rc137 staged-headroom
 * retry. Now failure causes are accounted: sole-cause external-
 * SIGKILL exhaustion / headroom refusal exits 137 named KILL-CLASS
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
const WORKDIR = process.env.BRA162_WORKDIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "bra162-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const GOAL_DIR = "/home/hatch/workspace/goals/daily-ai-research-briefing";
const VENV_PYTHON = path.join(GOAL_DIR, "hidden_files", ".venv", "bin", "python");
const WORKFLOW = path.join(ROOT, "workflows", "dogfood", "daily-ai-briefing.ts");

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

// Capture (rotation-69 triage 3): the with-judgments CLI child
// was signal-killed under load and the RC FAIL line named neither
// signal nor error — status null, stderr empty. Every CLI leg
// failure now names status, signal, error, and both output tails
// [R-cli-leg-empty-stderr-capture] (BACKLOG heading 12391).
// Closure73 widening (rc137 OOM/load class, BACKLOG heading
// 12533): both mock CLI legs were external-SIGKILLed under load
// (status null, signal SIGKILL, error none, empty tails); capture
// named the kills but nothing recovered them, and section rc1
// means the run.sh section retry budget never reaches an inner
// CLI leg. The legs now retry up to three attempts ONLY on the
// external-SIGKILL signature, under fresh per-attempt identity,
// mirroring test-bra130's runWithSigkillRetries.
const CLI_TIMEOUT_MS = 900_000;
const CLI_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
// After an external SIGKILL, wait for recurrence-raised sustained
// memory headroom before re-entering — an immediate retry, or one
// at a merely-met floor, re-enters the same episode that killed
// the attempt. Level 1 (first kill, section attempt 1): 2GiB
// sustained 30s, final floor 2GiB. Level 2+ (repeat kill in this
// section, or section attempt >1 — itself recurrence evidence):
// 3GiB floor, 2.5GiB final floor, 60s sustain. Bound 600s; a dip
// below the stage floor resets the sustain clock; expiry refuses
// the retry by name — never proceed below the final floor (the
// old retry-anyway-on-deadline is removed). Refusal/exhaustion is
// kill-class (exit 137 sole-cause), handing the section to the
// section-level retry.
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
// historical names; attempt >1 namespaces the per-leg runDirs.
const IDENTITY_SUFFIX = SECTION_ATTEMPT > 1 ? `-a${SECTION_ATTEMPT}` : "";
if (SECTION_ATTEMPT > 1) {
  console.log(`bra162: section attempt ${SECTION_ATTEMPT} — external-SIGKILL retry headroom starts at the recurrence-raised requirement, identities namespaced ${IDENTITY_SUFFIX}`);
}
// Fresh identity per attempt, suffix applied exactly once (the
// bra132 double-suffix trap: downstream reads use the winning
// attempt's runDir verbatim, never re-suffix it).
const ATTEMPT_SUFFIXES = ["", "-retry", "-retry2"] as const;

interface CliResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
  stdout?: string | null;
  stderr?: string | null;
  elapsedMs?: number;
  timeoutMs?: number;
}
function cliFailureDetail(run: CliResult): string {
  if (run.status === 0) return "";
  const tail = (s: string | null | undefined) => String(s ?? "").trim().slice(-200);
  return (
    `status ${run.status}, signal ${run.signal ?? "none"}, ` +
    `error ${run.error ? `${(run.error as NodeJS.ErrnoException).code ?? run.error.name}: ${run.error.message}` : "none"}` +
    (run.elapsedMs !== undefined ? `, elapsed ${run.elapsedMs}ms` : "") +
    (run.timeoutMs !== undefined ? `, bound ${run.timeoutMs}ms` : "") +
    `; stdout tail: ${tail(run.stdout)}; stderr tail: ${tail(run.stderr)}`
  );
}
// External-kill signature: SIGKILL, no spawn error, elapsed
// strictly inside the bound — the kernel/load kill. Bound expiry
// (SIGTERM + ETIMEDOUT), spawn-error SIGKILL, SIGKILL at/after
// the bound, plain nonzero exit, and clean exit never retry, so
// wedges and real failures are not masked.
function isExternalSigkill(r: CliResult): boolean {
  return (
    r.status !== 0 &&
    r.signal === "SIGKILL" &&
    !r.error &&
    (r.elapsedMs ?? 0) < (r.timeoutMs ?? CLI_TIMEOUT_MS)
  );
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

// Shared retry helper for both mock CLI legs: up to three
// attempts, retrying ONLY on the external-SIGKILL signature (a
// repeated kill earns the second retry; any non-SIGKILL result —
// pass, plain failure, bound expiry, spawn error — stops
// immediately, so real failures are never masked or re-entered).
// Each retry first waits for recurrence-raised sustained headroom
// (level 1 2GiB/30s, level 2+ 3GiB floor / 2.5GiB final / 60s,
// 600s bound) and runs under the next fresh attempt suffix.
// Headroom refusal and budget exhaustion are recorded kill-class
// and named with every kill, in order.
interface RetryOutcome<T> {
  value: T;
  kills: CliResult[];
  attempts: number;
  killClass: boolean;
}
function killSummary(kills: CliResult[]): string {
  return kills.map((k, i) => `kill ${i + 1} (${cliFailureDetail(k)})`).join("; ");
}
// Section-wide external-SIGKILL count: a repeat kill on a later
// leg is recurrence evidence and raises that leg's headroom.
let sectionSigkills = 0;
function runWithSigkillRetries<T>(
  label: string,
  attempt: (suffix: string) => T,
  resultOf: (value: T) => CliResult,
  wait: (req: HeadroomRequirement) => HeadroomResult = (req) => waitForMemoryHeadroom(req),
  log: (msg: string) => void = (msg) => console.log(msg),
): RetryOutcome<T> {
  const kills: CliResult[] = [];
  for (let i = 0; i < ATTEMPT_SUFFIXES.length; i++) {
    const value = attempt(ATTEMPT_SUFFIXES[i]);
    const result = resultOf(value);
    if (!isExternalSigkill(result)) return { value, kills, attempts: i + 1, killClass: false };
    kills.push(result);
    sectionSigkills++;
    if (i === ATTEMPT_SUFFIXES.length - 1) {
      KILL_CLASS_EXHAUSTIONS.push(
        `${label} external-SIGKILL budget exhausted (${ATTEMPT_SUFFIXES.length} attempts); all kills: ${killSummary(kills)}`,
      );
      log(`${label} RETRY: attempt ${i + 1} external SIGKILL — retry budget exhausted (${ATTEMPT_SUFFIXES.length} attempts); all kills: ${killSummary(kills)}`);
      return { value, kills, attempts: i + 1, killClass: true };
    }
    const headroom = externalSigkillHeadroom(sectionSigkills, SECTION_ATTEMPT);
    log(
      `${label} RETRY: attempt ${i + 1} external SIGKILL (${cliFailureDetail(result)}); ` +
        `waiting for sustained memory headroom (floor ${headroom.floorBytes}B, final floor ${headroom.finalFloorBytes}B, sustain ${headroom.sustainMs}ms, bound ${headroom.deadlineMs}ms), ` +
        `then retry ${i + 1} under fresh identity "${ATTEMPT_SUFFIXES[i + 1]}"`,
    );
    const waited = wait(headroom);
    if (!waited.met) {
      KILL_CLASS_EXHAUSTIONS.push(
        `${label} headroom refusal after external SIGKILL (final floor ${waited.floorBytes}B sustained ${headroom.sustainMs}ms not met within ${headroom.deadlineMs}ms; kills so far: ${killSummary(kills)})`,
      );
      log(`${label} RETRY: headroom refusal — final floor ${waited.floorBytes}B sustained ${headroom.sustainMs}ms not met within bound ${headroom.deadlineMs}ms (waited ${waited.waitedMs}ms, available ${availableMemoryBytes()} bytes); retry refused below floor, leg fails by name`);
      return { value, kills, attempts: i + 1, killClass: true };
    }
    log(`${label} RETRY: waited ${waited.waitedMs}ms for headroom (floor met ${waited.floorBytes}B sustained ${headroom.sustainMs}ms); re-running`);
  }
  throw new Error("unreachable: retry loop always returns");
}
// Per-attempt runDir: the suffix is applied exactly once, here.
// State, scratch, input (and judgments) all live inside it, so a
// retry never reuses a killed attempt's partial state.
function attemptRunDir(label: string, suffix: string): string {
  return path.join(WORKDIR, `${label}${IDENTITY_SUFFIX}${suffix}`);
}

// ---------------------------------------------------------------- A. source-level
const workflowSrc = fs.readFileSync(WORKFLOW, "utf8");
check(
  workflowSrc.includes("...(input.judgmentsPath ? { judgmentsPath: input.judgmentsPath } : {})"),
  "A SPREAD OK: the judge job input carries judgmentsPath only behind the conditional spread",
);
check(
  !workflowSrc.includes("judgmentsPath: input.judgmentsPath,"),
  "A NOUNCOND OK: no unconditional judgmentsPath: input.judgmentsPath remains in the workflow",
);

// ---------------------------------------------------------------- B/C. run-level: CLI + briefing mock adapter
const DURABLETS_HOST = process.env.DURABLETS_HOST;
if (!DURABLETS_HOST) {
  fail("B HOST OK: DURABLETS_HOST is not set — run via run.sh or export it (a built C host)");
  console.log("\ntest-bra162: 1 FAILURE(S)");
  process.exit(1);
}

interface MockOutcome {
  result: any;
  runDir: string;
  kind: FailureKind;
}
function mockRun(label: string, withJudgments: boolean): MockOutcome {
  const tag = label.toUpperCase();
  const outcome = runWithSigkillRetries(
    tag,
    (suffix) => {
      const runDir = attemptRunDir(label, suffix);
      const scratch = path.join(runDir, "scratch");
      const input: any = {
        dateLabel: "Wednesday, November 18, 2026",
        editionDate: "2026-11-18",
        mock: true,
        readCount: 5,
        scratchDir: scratch,
        selectCount: 5,
        venvPython: VENV_PYTHON,
        windowDays: 7,
      };
      fs.mkdirSync(runDir, { recursive: true });
      if (withJudgments) {
        const judgmentsPath = path.join(runDir, "judgments.json");
        fs.writeFileSync(
          judgmentsPath,
          JSON.stringify({
            scores: [1, 2, 3, 4, 5, 6, 7].map((n) => ({
              id: `2611.9000${n}`,
              consequence: 5,
              reasons: "Mock fixture: neutral consequence 5.",
              evidence: "",
            })),
          }),
        );
        input.judgmentsPath = judgmentsPath;
      }
      const inputPath = path.join(runDir, "input.json");
      fs.writeFileSync(inputPath, JSON.stringify(input));
      // INPUT check emits exactly once per leg (first attempt);
      // retries rewrite the input inside their fresh runDir
      // without re-emitting the check.
      if (suffix === "") {
        const written = JSON.parse(fs.readFileSync(inputPath, "utf8"));
        check(
          withJudgments ? typeof written.judgmentsPath === "string" : !("judgmentsPath" in written),
          withJudgments
            ? `${tag} INPUT OK: the with-judgments input carries judgmentsPath`
            : `${tag} INPUT OK: the no-judgments input carries no judgmentsPath key`,
        );
      }
      const started = Date.now();
      const r = spawnSync(
        BUN,
        [
          path.join(ROOT, "src", "cli.ts"),
          "run",
          WORKFLOW,
          "--adapter",
          "briefing",
          "--input-file",
          inputPath,
          "--state-dir",
          path.join(runDir, "state"),
          "--wait",
        ],
        {
          encoding: "utf8",
          env: { ...process.env, AGENTTS_BRIEFING_MOCK: "1", DURABLETS_HOST },
          cwd: ROOT,
          timeout: CLI_TIMEOUT_MS,
          maxBuffer: CLI_MAX_BUFFER_BYTES,
        },
      );
      const cliRun: CliResult = {
        status: r.status,
        signal: r.signal,
        error: r.error,
        stdout: r.stdout,
        stderr: r.stderr,
        elapsedMs: Date.now() - started,
        timeoutMs: CLI_TIMEOUT_MS,
      };
      return { cliRun, runDir };
    },
    (a) => a.cliRun,
  );
  const { cliRun, runDir } = outcome.value;
  const kind: FailureKind = outcome.killClass ? "kill-class" : "genuine";
  // RC check emits exactly once per leg, after the retry budget
  // settles; prior kills are named in the same line.
  check(
    cliRun.status === 0,
    `${tag} RC OK: CLI mock run exits 0 (got ${cliRun.status}${cliRun.status === 0 ? "" : `; ${cliFailureDetail(cliRun)}`}${outcome.kills.length ? `; prior kills: ${killSummary(outcome.kills)}` : ""})`,
    kind,
  );
  if (cliRun.status !== 0) return { result: null, runDir, kind };
  const out = cliRun.stdout ?? "";
  const jsonText = out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1);
  try {
    return { result: JSON.parse(jsonText), runDir, kind };
  } catch {
    fail(`${tag} JSON OK: CLI stdout parses as the result JSON (got ${JSON.stringify(out.slice(0, 200))})`, kind);
    return { result: null, runDir, kind };
  }
}

// Hostile: a child that kills itself with empty stderr — the
// rotation-69 shape — must be named by signal in the detail.
// Cross-shift: the next clean child exits 0 with empty detail,
// so the capture never poisons a passing leg.
const hostileRun = spawnSync(BUN, ["-e", "process.kill(process.pid, 'SIGKILL')"], { encoding: "utf8" });
check(
  hostileRun.status === null && cliFailureDetail(hostileRun).includes("signal SIGKILL"),
  `D CAPTURE OK: a signal-killed child with empty stderr is named by signal (got: ${cliFailureDetail(hostileRun)})`,
);
const cleanRun = spawnSync(BUN, ["-e", "process.exit(0)"], { encoding: "utf8" });
check(
  cleanRun.status === 0 && cliFailureDetail(cleanRun) === "",
  `D CROSS OK: the clean child after the killed one exits 0 with empty failure detail (got status ${cleanRun.status})`,
);

// Hostile (E RETRY): the retry budget itself, driven through
// the real helper with scripted deaths — kill,kill,pass succeeds
// on the third attempt under "-retry2" behind the escalated
// gate; a triple kill exhausts naming all three kills; a
// non-SIGKILL result never retries (first attempt or after a
// kill), and neighbouring deaths (bound expiry, spawn error,
// SIGKILL at the bound) never classify as external. Identity
// runDirs carry each suffix exactly once (no double-suffix).
{
  const kill = (elapsedMs: number): CliResult => ({ status: null, signal: "SIGKILL", stdout: "", stderr: "", elapsedMs, timeoutMs: CLI_TIMEOUT_MS });
  const pass: CliResult = { status: 0, signal: null, stdout: "{}", stderr: "", elapsedMs: 1_000, timeoutMs: CLI_TIMEOUT_MS };
  const plainFail: CliResult = { status: 1, signal: null, stdout: "", stderr: "boom", elapsedMs: 2_000, timeoutMs: CLI_TIMEOUT_MS };
  const scripted = (results: CliResult[]) => {
    const suffixes: string[] = [];
    const waits: HeadroomRequirement[] = [];
    const logs: string[] = [];
    const outcome = runWithSigkillRetries<CliResult>(
      "E HOSTILE",
      (suffix) => {
        suffixes.push(suffix);
        return results[suffixes.length - 1];
      },
      (r) => r,
      (req) => {
        waits.push(req);
        return { waitedMs: 0, met: true, floorBytes: req.floorBytes };
      },
      (msg) => logs.push(msg),
    );
    return { outcome, suffixes, waits, logs: logs.join("\n") };
  };
  const kkp = scripted([kill(111_000), kill(222_000), pass]);
  const kkk = scripted([kill(111_000), kill(222_000), kill(333_000)]);
  const nf = scripted([plainFail]);
  const knf = scripted([kill(111_000), plainFail]);
  const runDirs = ATTEMPT_SUFFIXES.map((suffix) => path.basename(attemptRunDir("no-judgments", suffix)));
  check(
    kkp.outcome.value.status === 0 && kkp.outcome.attempts === 3 && kkp.outcome.kills.length === 2 &&
      JSON.stringify(kkp.suffixes) === JSON.stringify(["", "-retry", "-retry2"]) &&
      JSON.stringify(kkp.waits.map((w) => [w.deadlineMs, w.floorBytes, w.finalFloorBytes, w.sustainMs])) ===
        JSON.stringify([[600_000, 2 * GIB, 2 * GIB, 30_000], [600_000, 3 * GIB, 2.5 * GIB, 60_000]]) &&
      kkk.outcome.attempts === 3 && kkk.outcome.kills.length === 3 &&
      kkk.logs.includes("elapsed 111000ms") && kkk.logs.includes("elapsed 222000ms") && kkk.logs.includes("elapsed 333000ms") &&
      kkk.logs.includes("retry budget exhausted") &&
      nf.outcome.attempts === 1 && nf.waits.length === 0 &&
      knf.outcome.attempts === 2 && knf.waits.length === 1 &&
      !isExternalSigkill({ ...kill(CLI_TIMEOUT_MS), signal: "SIGTERM", error: new Error("ETIMEDOUT") }) &&
      !isExternalSigkill({ ...kill(1_000), error: new Error("ENOENT") }) &&
      !isExternalSigkill(kill(CLI_TIMEOUT_MS)) &&
      Number.isFinite(CLI_TIMEOUT_MS) && CLI_TIMEOUT_MS === 900_000 && CLI_MAX_BUFFER_BYTES === 16 * 1024 * 1024 &&
      JSON.stringify(runDirs) === JSON.stringify(["no-judgments", "no-judgments-retry", "no-judgments-retry2"]),
    `E RETRY OK: kill,kill,pass succeeds on attempt 3 (-retry2, recurrence-raised sustained headroom gates); triple kill exhausts naming all kills; non-SIGKILL never retries; suffix applied exactly once (kkp attempts ${kkp.outcome.attempts}, kkk kills ${kkk.outcome.kills.length}, nf attempts ${nf.outcome.attempts}, knf attempts ${knf.outcome.attempts})`,
  );
  // Cross-shift (E CROSS-SHIFT): the next leg after a killed leg
  // starts clean — first attempt under its own unsuffixed runDir,
  // distinct derivation per leg, no kills or suffix carried over.
  const legAfterKill = scripted([pass]);
  const distinct = new Set([
    attemptRunDir("no-judgments", ""),
    attemptRunDir("no-judgments", "-retry"),
    attemptRunDir("with-judgments", ""),
    attemptRunDir("with-judgments", "-retry"),
  ]);
  check(
    legAfterKill.outcome.attempts === 1 && legAfterKill.outcome.kills.length === 0 &&
      JSON.stringify(legAfterKill.suffixes) === JSON.stringify([""]) &&
      legAfterKill.waits.length === 0 && distinct.size === 4,
    `E CROSS-SHIFT OK: clean leg after a killed leg starts unsuffixed with no carried kills; per-leg runDir derivation is distinct (attempts ${legAfterKill.outcome.attempts}, distinct runDirs ${distinct.size})`,
  );
  // Scripted deaths above are not section recurrence evidence and
  // their scripted exhaustion must not arm the 137 exit.
  sectionSigkills = 0;
  KILL_CLASS_EXHAUSTIONS.length = 0;
}

const EXPECTED_SELECTED = ["2611.90001", "2611.90002", "2611.90003", "2611.90004", "2611.90005"];
const noJudgmentsOutcome = mockRun("no-judgments", false);
const resultNoJudgments = noJudgmentsOutcome.result;
if (resultNoJudgments) {
  check(resultNoJudgments.editionDate === "2026-11-18", `B DATE OK: result editionDate is 2026-11-18 (got ${resultNoJudgments.editionDate})`, noJudgmentsOutcome.kind);
  check(resultNoJudgments.mustReadId === "2611.90001", `B MUST OK: must-read is 2611.90001 (got ${resultNoJudgments.mustReadId})`, noJudgmentsOutcome.kind);
  check(
    JSON.stringify(resultNoJudgments.selectedIds) === JSON.stringify(EXPECTED_SELECTED),
    `B SELECT OK: selected is the mock fixture's 5 (got ${JSON.stringify(resultNoJudgments.selectedIds)})`, noJudgmentsOutcome.kind,
  );
  check(
    resultNoJudgments.htmlPath === `${path.join(noJudgmentsOutcome.runDir, "scratch", "files")}/ai-briefings-week-2026-11-16.html`,
    `B HTML OK: htmlPath is the Monday file (got ${resultNoJudgments.htmlPath})`, noJudgmentsOutcome.kind,
  );
  check(
    resultNoJudgments.markdownPath === `${path.join(noJudgmentsOutcome.runDir, "scratch", "files")}/ai-briefing-2026-11-18/2026-11-18-ai-research-briefing.md`,
    `B MD OK: markdownPath unchanged (got ${resultNoJudgments.markdownPath})`, noJudgmentsOutcome.kind,
  );
  check(
    resultNoJudgments.indexPath === `${path.join(noJudgmentsOutcome.runDir, "scratch", "files")}/ai-briefings.html`,
    `B INDEX OK: indexPath unchanged (got ${resultNoJudgments.indexPath})`, noJudgmentsOutcome.kind,
  );
}

const withJudgmentsOutcome = mockRun("with-judgments", true);
const resultWithJudgments = withJudgmentsOutcome.result;
if (resultWithJudgments && resultNoJudgments) {
  check(resultWithJudgments.mustReadId === resultNoJudgments.mustReadId, `C MUST OK: the with-judgments run picks the same must-read (got ${resultWithJudgments.mustReadId})`, withJudgmentsOutcome.kind);
  check(
    JSON.stringify(resultWithJudgments.selectedIds) === JSON.stringify(resultNoJudgments.selectedIds),
    `C SELECT OK: the with-judgments run selects identically (got ${JSON.stringify(resultWithJudgments.selectedIds)})`, withJudgmentsOutcome.kind,
  );
  check(
    resultWithJudgments.htmlPath === `${path.join(withJudgmentsOutcome.runDir, "scratch", "files")}/ai-briefings-week-2026-11-16.html`,
    `C HTML OK: the with-judgments htmlPath is the Monday file under its winning run dir (got ${resultWithJudgments.htmlPath})`, withJudgmentsOutcome.kind,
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
      path.basename(attemptRunDir("no-judgments", "-retry")) !== "no-judgments" &&
      dipped.met && dipped.waitedMs >= 35 &&
      !belowFinal.met && belowFinal.floorBytes === repeatKill.finalFloorBytes,
    `KILLCLASS CROSS-SHIFT OK: section attempt >1 starts raised (env/suffix, bogus -> 1), retry identity fresh (${path.basename(attemptRunDir("no-judgments", "-retry"))}), sustain resets on dip then passes (waited ${dipped.waitedMs}ms), available 2210082816B refuses at raised final floor ${belowFinal.floorBytes}B`,
  );
}

// ---------------------------------------------------------------- verdict
if (FAILURES.length) {
  const exitCode = soleKillClassExitCode(FAILURE_KINDS, KILL_CLASS_EXHAUSTIONS.length);
  console.log(`\ntest-bra162: ${FAILURES.length} FAILURE(S)`);
  if (exitCode === KILL_CLASS_EXIT_CODE) {
    console.log(
      `KILL-CLASS EXHAUSTION: sole failure cause is ${KILL_CLASS_EXHAUSTIONS.join(" ;; ")}; ` +
        `no genuine FAIL assertion — exiting ${KILL_CLASS_EXIT_CODE} for the section-level staged-headroom retry`,
    );
  }
  process.exit(exitCode);
}
console.log(
  "\nPASS bra162 mock-mode briefing without judgmentsPath (judge job omits the key when absent; mock run completes with no judgments file; the with-judgments trial run selects identically)",
);
