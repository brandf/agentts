// test-director-loop — the Director loop suite.
//
// §A: suite-inventory + run.sh + README §1.36 + CHANGELOG wiring
//     (plus the inventory `check` script).
// §B: `agentts check` on workflows/library/director-loop.ts.
// §C: pure unit checks — the input/record validation, the record
//     build + advance + resume point, the merge-delivery parse,
//     verifyHandoffArrival (the report-worker fix — the Nov 25
//     misread-case replay), the report-facts extraction, the
//     judgment validation, the payload builders, the verdict
//     derivation (all branches), the Linear close script + output
//     parse, and dry-run writes nothing (pure side; the live
//     dry-run is §D G0).
// §D: live runs via the CLI (submit + queue run + result) on
//     scratch state only — never the production port 18741, never
//     the production state dir, never the real Linear (the close
//     step points at a stub linear bin that records its args and
//     returns a canned save_issue envelope). The director loop
//     dispatches no slot-targeted traps, so no scratch server is
//     needed: its steps are exec traps (file reads, the Linear
//     CLI) + pure computation. A test that needs a server would
//     start one on a random port, as the traps test does.
//
// §D cases (the acceptance leg — hostile + cross-shift from the
// start, the standing rule):
//   H1 the full round — a staged merged delivery, two issues
//      closed (stub Linear), two reports + two judgments, two
//      claimed handoffs (one arrived, one not) → verdict
//      "complete", every step done, the landing report with
//      four recipients, the exec report with the arrivals
//      verified from the turns.
//   H2a (hostile — a failed merge): a delivery with verdict
//      "failed" → the round completes but claims no landing
//      (landingReport null) and the exec report carries the
//      failed verdict.
//   H2b (hostile — a report with no judgment): the report is
//      surfaced, the verdict is "complete-with-surfaced", the
//      surfaced report is named, the round is not held for it.
//   H2c (hostile — a judgment citing a task id the report never
//      mentions): the read-judge step refuses, the round is
//      refused, no exec report is returned.
//   X1a (cross-shift — the record persists): the workflow runs
//      to the close step, stops; a second run resumes from the
//      round record at the first unrecorded step, never
//      restarts the sequence, never re-closes (the stub
//      Linear's call log shows each issue closed once).
//   X1b (cross-shift — the record survives a replacement): the
//      record file exists after H1; a fresh run with the same
//      recordPath reads it and does not re-run done steps (the
//      stub Linear's call log is unchanged).
//   G0 (guards): cancel mid-run (check-then-act — the run
//      stops, its state is the source of truth) + invalid input
//      refused naming the field + dry-run writes nothing.
//
// Run: bun tests/test-director-loop.ts — run from apps/agentts.
// Exit 0 = all checks pass; any genuine failure exits 1; 137
// only when the sole failure cause is kill-class exhaustion
// (below). A failed check prints the § + case + detail to
// stderr and the summary exits with that code.
//
// Kill-class widening (rc137 class): a CLI child externally
// SIGKILLed past its retry budget (or a headroom refusal) used
// to surface as a bare rc1 with empty stdout/stderr tails
// (rotation 77: the run-dl-g0-cancel submit, 4 cascading FAILs,
// cause unverifiable from the log), bypassing the section-level
// rc137 staged-headroom retry. Now every CLI leg runs under a
// named bound with signal/error/elapsed/tails capture, failure
// causes are accounted (sole-cause external-SIGKILL exhaustion
// / headroom refusal exits 137 named KILL-CLASS EXHAUSTION; any
// genuine FAIL exits 1), retry headroom is recurrence-raised
// and sustained (level 1: 2GiB/30s; level 2+: 3GiB floor,
// 2.5GiB final floor, 60s; 600s bound, dip resets, refusal by
// name, never below the final floor), and a section attempt >1
// (AGENTTS_SECTION_ATTEMPT, fallback identity suffix) starts
// raised with fresh workdir/run identities — a retry never
// reuses run-dl-g0-cancel or any prior attempt's state.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

import {
  DIRECTOR_LOOP_STEP_DEFS,
  validateDirectorLoopInput,
  validateDirectorLoopRecord,
  buildDirectorLoopRecord,
  deriveRoundId,
  directorLoopRecordPath,
  stepById,
  firstUnrecordedStep,
  advanceStep,
  countSteps,
  parseMergeDelivery,
  verifyHandoffArrival,
  extractReportFacts,
  validateJudgment,
  buildJudgmentPayload,
  buildLandingReportPayload,
  buildExecReportPayload,
  deriveDirectorLoopVerdict,
  linearCloseScript,
  parseLinearCloseOutput,
  type DirectorLoopRecord,
} from "../workflows/library/director-loop";

const ROOT = path.resolve(import.meta.dir, "..");
const REPO = path.resolve(ROOT, "..", "..");
const BASE_WORKDIR =
  process.env.DIRECTORLOOP_WORKDIR ?? fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "director-loop-"));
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
// historical names; attempt >1 namespaces the workdir (every
// state/work/input/stub path under it) and every runId, so a
// killed attempt's durable state is quarantined and a retry
// never reuses e.g. run-dl-g0-cancel.
function identitySuffixFor(attempt: number): string {
  return attempt > 1 ? `-a${attempt}` : "";
}
function runIdFor(base: string, attempt: number): string {
  return `${base}${identitySuffixFor(attempt)}`;
}
const IDENTITY_SUFFIX = identitySuffixFor(SECTION_ATTEMPT);
const WORKDIR = `${BASE_WORKDIR}${IDENTITY_SUFFIX}`;
fs.mkdirSync(WORKDIR, { recursive: true });
if (SECTION_ATTEMPT > 1) {
  console.log(`director-loop: section attempt ${SECTION_ATTEMPT} — external-SIGKILL retry headroom starts at the recurrence-raised requirement, identities namespaced ${IDENTITY_SUFFIX}`);
}
const STATE_DIR = path.join(WORKDIR, "state");
const BUN = "/opt/hatch-image/bin/bun";
const DL_WF = path.join(ROOT, "workflows", "library", "director-loop.ts");
const NOW = "2026-12-05T18:30:00.000Z";

let passed = 0;
let failed = 0;
// Failure-cause accounting: every FAIL is tagged genuine (an
// assertion about behaviour) or kill-class (a check downstream
// of an external-SIGKILL exhaustion / headroom refusal). Only an
// all-kill-class failure set with a recorded exhaustion may exit
// 137; any genuine FAIL pins exit 1. Once a leg exhausts/refuses
// kill-class, downstream flow checks fail (if they fail) because
// the flow never completed, not because behaviour mismatched —
// they tag kill-class by default; the hostile/cross-shift checks
// pass "genuine" explicitly: they must pass even inside a
// killing episode.
type FailureKind = "genuine" | "kill-class";
const FAILURE_KINDS: FailureKind[] = [];
const KILL_CLASS_EXHAUSTIONS: string[] = [];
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
const KILL_CLASS_EXIT_CODE = 137;
function soleKillClassExitCode(kinds: FailureKind[], exhaustions: number): number {
  return kinds.length > 0 && exhaustions > 0 && kinds.every((k) => k === "kill-class")
    ? KILL_CLASS_EXIT_CODE
    : 1;
}
function eq(actual: unknown, expected: unknown, label: string): void {
  check(actual === expected, label, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

// CLI legs run under a named finite bound with full death
// capture: a spawnSync signal kill leaves status null and often
// empty stdout/stderr, so rc alone collapses an external
// SIGKILL (the OOM/load class) into a bare rc1 with empty tails
// — the rotation-77 run-dl-g0-cancel cascade. Capture
// signal+error+elapsed on every leg and name them, with tails,
// in every failure detail — never a bare `got 1: `.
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
// final floor. Refusal/exhaustion is kill-class (exit 137
// sole-cause), handing the section to the section-level retry.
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
// The spawnSync call sites keep their literal script paths
// (cli.ts below, suite-inventory.ts in §A) so scan-reads still
// follows them transitively into the section-reads map.
function captureSpawn(
  run: () => ReturnType<typeof spawnSync>,
  timeoutMs: number = CLI_TIMEOUT_MS,
): CliResult {
  const started = Date.now();
  const r = run();
  return {
    rc: r.status ?? 1,
    out: (r.stdout as string | null) ?? "",
    err: (r.stderr as string | null) ?? "",
    signal: r.signal ?? null,
    error: r.error ? `${(r.error as NodeJS.ErrnoException).code ?? "error"}: ${r.error.message}` : null,
    timeoutMs,
    elapsedMs: Date.now() - started,
  };
}
function cli(args: string[], timeoutMs: number = CLI_TIMEOUT_MS): CliResult {
  return captureSpawn(
    () =>
      spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
        encoding: "utf8",
        env: { ...process.env, DQUICKTS: process.env.DQUICKTS ?? `${process.env.HOME}/workspace/dquickts-build-minimal` },
        timeout: timeoutMs,
        maxBuffer: CLI_MAX_BUFFER_BYTES,
      }),
    timeoutMs,
  );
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
// Section-wide external-SIGKILL count: a repeat kill on a later
// leg is recurrence evidence and raises that leg's headroom.
let sectionSigkills = 0;
// Drive legs (`queue run`, the product's resume path — X1a proves
// a re-run resumes from the round record and never re-closes) and
// read-only legs (`result`, `check`, inventory check) retry
// exactly once on the external-SIGKILL signature, resuming the
// same run identity from durable state. Mutating submit legs
// share the run/state identity with the drive that follows, so a
// blind re-submit could double the mutation or collide with the
// killed submit's queued run: their budget is the single
// attempt, an external SIGKILL records kill-class exhaustion
// immediately, and the section-level retry re-runs the whole
// section under fresh identities. A second SIGKILL fails the leg
// with both kills named. Exhaustion/refusal sets killClassFlow
// for downstream tagging and returns killClass true.
function spawnLeg(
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
function cliLeg(
  label: string,
  args: string[],
  mode: "retry" | "single",
): { result: CliResult; killClass: boolean } {
  return spawnLeg(label, () => cli(args), mode);
}

// ------------------------------------------------------------------ fixtures
const TASK_IMPL = "961f8794-5377-4daf-9901-1561f89078cf";
const TASK_QUALITY = "4ac24e31-3a78-4743-bf2b-f57481792a60";

function mergedDelivery(): Record<string, unknown> {
  return {
    runId: "director-loop-drill-merge",
    workflowPath: "workflows/library/merge.ts",
    status: "done",
    output: {
      mergeId: "DIRECTOR-LOOP-DRILL-MERGE",
      authorization: { authorizer: "Landing (Landing Lead)", authorizedAt: "2026-12-05T10:00:00Z", channel: "side_chat" },
      verdict: "merged",
      dryRun: false,
      applied: ["apps/agentts/workflows/library/director-loop.ts", "apps/agentts/tests/test-director-loop.ts"],
      planned: ["apps/agentts/workflows/library/director-loop.ts", "apps/agentts/tests/test-director-loop.ts"],
      alreadyApplied: [],
      conflicts: [],
      typecheck: { exitCode: 0 },
      suite: { sectionsRan: 90, totalOk: 7820, allPassed: true, failedSections: [] },
      tier1BaselineRecordUpdated: true,
      resumedSections: 0,
    },
    deliveredAt: "2026-12-05T10:05:00.000Z",
    deliveredBy: "tick-agent",
  };
}

function failedDelivery(): Record<string, unknown> {
  const d = mergedDelivery();
  (d.output as Record<string, unknown>).verdict = "failed";
  ((d.output as Record<string, unknown>).suite as Record<string, unknown>).allPassed = false;
  ((d.output as Record<string, unknown>).suite as Record<string, unknown>).failedSections = ["preflight"];
  return d;
}

function reportText(lead: string, hour: string, taskId: string, origination: string): string {
  return (
    `# ${lead} ${hour} report — drill fixture\n\n` +
    `## §0 READY\n\n` +
    `Standing: judgment task ${taskId}. Origination ${origination} ACCEPTED.\n\n` +
    `The round's work, verified first-hand.\n`
  );
}

/** The Nov 25 misread case, as the report worker saw it: Fleet
 * Ops' 07:19 report prose claims the 06:52 check handoff "did
 * arrive (07:00:09)" — but the timestamp does not appear in the
 * report at all, and the Director verified by grep that the
 * handoff never arrived in the Director's chat. The turn list
 * below is the Director's chat turns for that window: no turn
 * carries the 0652 handoff. */
const NOV25_TURNS = [
  { seq: 173600, timestamp: "2026-11-25T15:30:00Z", text: "Brandon: what are the open decisions?" },
  { seq: 173601, timestamp: "2026-11-25T15:31:00Z", text: "Director: the 07:19 Fleet Ops report is in; the gap is 129." },
  { seq: 173602, timestamp: "2026-11-25T15:32:00Z", text: "Director: Knowledge's 07:19 report handoff is pending, ~19 min overdue." },
];

const NOV25_ARRIVED_TURNS = [
  ...NOV25_TURNS,
  { seq: 173603, timestamp: "2026-11-25T15:33:00Z", text: "Fleet Ops: the 06:52 check handoff arrived (0652)." },
];

/** A stub linear bin: records its argv to a log file and prints
 * a canned save_issue envelope for the issue id in the args. */
function writeLinearStub(stubPath: string, logPath: string): void {
  fs.mkdirSync(path.dirname(stubPath), { recursive: true });
  const script = [
    "#!/bin/sh",
    "echo \"$@\" >> " + JSON.stringify(logPath),
    "ID=$(printf '%s' \"$@\" | sed -n 's/.*\"id\": *\"\\([^\"]*\\)\".*/\\1/p')",
    "printf '%s' \"{\\\"result\\\":{\\\"content\\\":[{\\\"text\\\": \\\"{\\\\\\\"id\\\\\\\": \\\\\\\"$ID\\\\\\\", \\\\\\\"state\\\\\\\": \\\\\\\"Done\\\\\\\"}\\\"}]}}\"",
    "",
  ].join("\n");
  fs.writeFileSync(stubPath, script);
  fs.chmodSync(stubPath, 0o755);
}

function directorLoopInput(over: Record<string, any> = {}): Record<string, any> {
  return {
    project: {
      repo: REPO,
      stateDir: path.join(WORKDIR, "dl-state-default"),
      workDir: path.join(WORKDIR, "dl-work-default"),
      ...over.project,
    },
    run: {
      hour: "09:19",
      now: NOW,
      ...over.run,
    },
    owner: "director-drill",
    launchedBy: "director",
    ...over.top,
  };
}

/** Drive one director-loop input through the CLI (submit +
 * queue run + result) in its own fresh state dir and return the
 * parsed result JSON, or null on a CLI failure. */
function driveDirectorLoop(
  runId: string,
  input: unknown,
  cliStateDir: string,
): Record<string, any> | null {
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const sub = cliLeg(`SUBMIT ${runId}`, [
    "run", DL_WF,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", cliStateDir,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
    "--owner", "director-drill",
    "--launched-by", "director",
  ], "single").result;
  check(sub.rc === 0, `SUBMIT: CLI run exits 0 for ${runId} (${cliFailureDetail(sub)})`);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT: submit prints RUN ${runId}`);
  if (sub.rc !== 0) return null;
  const drive = cliLeg(`DRIVE ${runId}`, ["queue", "run", "--state-dir", cliStateDir, "--gates", "hold"], "retry").result;
  check(drive.rc === 0, `DRIVE: queue run exits 0 for ${runId} (${cliFailureDetail(drive)})`);
  if (drive.rc !== 0) return null;
  const res = cliLeg(`RESULT ${runId}`, ["result", runId, "--state-dir", cliStateDir], "retry").result;
  check(res.rc === 0, `RESULT: result exits 0 for ${runId} (${cliFailureDetail(res)})`);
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
  const entry = inv.sections.find((s) => s.slug === "director-loop");
  check(entry !== undefined, "A inventory: suite-inventory.json carries the director-loop section");
  eq(entry?.file, "tests/test-director-loop.ts", "A inventory: the section's file is tests/test-director-loop.ts");
  eq(entry?.tier, 1, "A inventory: the section is tier 1");
  eq(entry?.area, "director-loop", "A inventory: the section's area is director-loop");
  const runSh = fs.readFileSync(path.join(ROOT, "run.sh"), "utf8");
  check(runSh.includes("section director-loop 1"), "A run.sh: run.sh declares the director-loop section");
  check(runSh.includes("tests/test-director-loop.ts"), "A run.sh: the section runs tests/test-director-loop.ts");
  const readme = fs.readFileSync(path.join(ROOT, "workflows", "README.md"), "utf8");
  check(readme.includes("### 1.36 `library/director-loop.ts`"), "A README: workflows/README.md carries §1.36 for director-loop.ts");
  const changelog = fs.readFileSync(path.join(REPO, "CHANGELOG.md"), "utf8");
  check(changelog.includes("Director loop"), "A CHANGELOG: CHANGELOG.md carries the Director loop entry");
  check(changelog.includes("No Linear issue exists for this change"), "A CHANGELOG: the entry carries no invented Linear key");
  const invCheck = spawnLeg(
    "A inventory check",
    () =>
      captureSpawn(() =>
        spawnSync(BUN, [path.join(ROOT, "scripts", "suite-inventory.ts"), "check"], {
          encoding: "utf8",
          env: { ...process.env },
          timeout: CLI_TIMEOUT_MS,
          maxBuffer: CLI_MAX_BUFFER_BYTES,
        }),
      ),
    "retry",
  ).result;
  check(invCheck.rc === 0, `A inventory check: suite-inventory.ts check exits 0 (${cliFailureDetail(invCheck)})`);
}

// ------------------------------------------------------------------ §B
function sectionB(): void {
  const r = cliLeg("B check", ["check", DL_WF], "retry").result;
  check(r.rc === 0, `B check: agentts check exits 0 on director-loop.ts (${cliFailureDetail(r)})`);
}

// ------------------------------------------------------------------ §C
function sectionC(): void {
  // Input validation.
  const good = directorLoopInput();
  eq(validateDirectorLoopInput(good).length, 0, "C input: a valid input has no errors");
  const emptyErrs = validateDirectorLoopInput({});
  eq(emptyErrs.length, 3, "C input: an empty object names all three missing fields (project, run, owner)");
  check(emptyErrs.some((e) => e.includes("project")) && emptyErrs.some((e) => e.includes("run")) && emptyErrs.some((e) => e.includes("owner")), "C input: the three errors name project, run, owner");
  const noHour = directorLoopInput({ run: { hour: "" } });
  check(validateDirectorLoopInput(noHour).some((e) => e.includes("run.hour")), "C input: an empty hour names run.hour");
  const badVerdict = directorLoopInput({ run: { judgments: [{ lead: "quality", reportPath: "q.md", verdict: "fire", taskId: "x" }] } });
  check(validateDirectorLoopInput(badVerdict).some((e) => e.includes("verdict")), "C input: an unknown judgment verdict names the verdict");
  const badTurn = directorLoopInput({ run: { handoffTurns: [{ seq: "1", timestamp: "t", text: "x" }] } });
  check(validateDirectorLoopInput(badTurn).some((e) => e.includes("seq")), "C input: a non-numeric turn seq names seq");

  // Round id + record path.
  eq(deriveRoundId("2026-12-05T18:30:00.000Z"), "director-loop-2026-12-05-1830", "C round id: derived from run.now in UTC");
  eq(directorLoopRecordPath("/s", "director-loop-2026-12-05-1830"), "/s/director-loop/director-loop-2026-12-05-1830.json", "C record path: stateDir/director-loop/<roundId>.json");

  // Record build + advance + resume point.
  const rec = buildDirectorLoopRecord({ roundId: "r1", hour: "09:19", nowIso: NOW });
  eq(rec.steps.length, 5, "C record: five steps in order");
  eq(rec.steps[0].id, "verify", "C record: first step is verify");
  eq(rec.steps[4].id, "exec-report", "C record: last step is exec-report");
  eq(rec.verdict, "open", "C record: a fresh record is open");
  eq(firstUnrecordedStep(rec)?.id, "verify", "C resume: a fresh record resumes at verify");
  const adv = advanceStep(rec, "verify", { status: "done", verdict: { mergeId: "m" }, recordedAt: NOW });
  check(adv.changed, "C advance: advancing verify reports changed");
  eq(firstUnrecordedStep(adv.record)?.id, "close", "C resume: after verify, the resume point is close");
  eq(stepById(adv.record, "verify")?.status, "done", "C advance: verify is done");
  const counts = countSteps(adv.record);
  eq(counts.done, 1, "C count: one step done");
  eq(counts.pending, 4, "C count: four steps pending");
  const badRec = validateDirectorLoopRecord({ roundId: "r1", hour: "09:19", steps: [{ id: "verify", status: "bogus" }], createdAt: NOW, updatedAt: NOW });
  check(badRec.record === null && badRec.errors.length > 0, "C record validation: an unknown step status refuses");
  const okRec = validateDirectorLoopRecord(rec);
  check(okRec.record !== null && okRec.errors.length === 0, "C record validation: a built record validates");

  // Merge-delivery parse.
  const merged = parseMergeDelivery(JSON.stringify(mergedDelivery()));
  check(merged !== null, "C delivery: a merged delivery parses");
  eq(merged?.verdict, "merged", "C delivery: the verdict is merged");
  eq(merged?.appliedEqualsPlanned, true, "C delivery: applied equals planned");
  eq(merged?.appliedCount, 2, "C delivery: two files applied");
  eq(merged?.conflictsEmpty, true, "C delivery: no conflicts");
  eq(merged?.typecheckPassed, true, "C delivery: typecheck passed");
  eq(merged?.suitePassed, true, "C delivery: the suite passed");
  eq(merged?.sectionsRan, 90, "C delivery: 90 sections ran");
  eq(merged?.totalOk, 7820, "C delivery: 7,820 OK");
  eq(merged?.baselineUpdated, true, "C delivery: the baseline record updated");
  const failed = parseMergeDelivery(JSON.stringify(failedDelivery()));
  check(failed !== null, "C delivery: a failed delivery parses (a failure is a check, not a throw)");
  eq(failed?.verdict, "failed", "C delivery: the failed verdict is recorded");
  eq(failed?.suitePassed, false, "C delivery: the failed suite does not pass");
  eq(failed?.failedSections.join(","), "preflight", "C delivery: the failed section is named");
  eq(parseMergeDelivery("not json"), null, "C delivery: unparseable JSON returns null");
  eq(parseMergeDelivery(JSON.stringify({ runId: "x" })), null, "C delivery: a delivery with no output returns null");
  eq(parseMergeDelivery(JSON.stringify({ output: { mergeId: "m", verdict: "bogus" } })), null, "C delivery: an unknown verdict returns null");

  // verifyHandoffArrival — the report-worker fix, Nov 25 replay.
  const notArrived = verifyHandoffArrival(NOV25_TURNS, "0652");
  eq(notArrived.arrived, false, "C arrival: the 0652 handoff has no turn — not arrived");
  eq(notArrived.seq, null, "C arrival: not arrived carries no seq");
  eq(notArrived.timestamp, null, "C arrival: not arrived carries no timestamp (never invented)");
  const arrived = verifyHandoffArrival(NOV25_ARRIVED_TURNS, "0652");
  eq(arrived.arrived, true, "C arrival: a turn carrying 0652 is arrived");
  eq(arrived.seq, 173603, "C arrival: the arrival cites the turn's seq");
  eq(arrived.timestamp, "2026-11-25T15:33:00Z", "C arrival: the arrival cites the turn's timestamp");
  const firstWins = verifyHandoffArrival(
    [
      { seq: 5, timestamp: "t5", text: "handoff 0652 landed" },
      { seq: 3, timestamp: "t3", text: "handoff 0652 landed" },
    ],
    "0652",
  );
  eq(firstWins.seq, 3, "C arrival: the first turn carrying the handoff governs (earliest seq)");
  const empty = verifyHandoffArrival([], "0652");
  eq(empty.arrived, false, "C arrival: no turns means not arrived");

  // Report-facts extraction.
  const implText = reportText("Implementation", "09:19", TASK_IMPL, "[R-run-end-not-tier1-done]");
  const facts = extractReportFacts(implText, "/r/implementation-2026-12-05-0919.md");
  eq(facts.lead, "implementation", "C facts: the lead is extracted from the title");
  eq(facts.hour, "09:19", "C facts: the hour is extracted");
  eq(facts.ready, true, "C facts: §0 READY is read");
  check(facts.taskIds.includes(TASK_IMPL), "C facts: the cited task id is extracted");
  check(facts.originations.includes("[R-run-end-not-tier1-done]"), "C facts: the origination head is extracted");

  // Judgment validation.
  const goodJ = { lead: "implementation", reportPath: "/r/implementation-2026-12-05-0919.md", verdict: "top-grade" as const, taskId: TASK_IMPL, origination: "[R-run-end-not-tier1-done]" };
  eq(validateJudgment(goodJ, facts).length, 0, "C judgment: a judgment matching the report validates");
  const wrongTask = { ...goodJ, taskId: "00000000-0000-4000-8000-000000000000" };
  check(validateJudgment(wrongTask, facts).some((e) => e.includes("not cited in the report")), "C judgment: a task id the report never cites is refused");
  const wrongLead = { ...goodJ, lead: "quality" };
  check(validateJudgment(wrongLead, facts).some((e) => e.includes("does not match the report's lead")), "C judgment: a lead that does not match the report is refused");
  const wrongPath = { ...goodJ, reportPath: "/r/other.md" };
  check(validateJudgment(wrongPath, facts).some((e) => e.includes("does not match the report file")), "C judgment: a reportPath that does not match the file is refused");

  // Payload builders.
  const jp = buildJudgmentPayload({ judgment: goodJ, roundId: "r1" });
  eq(jp.to, "implementation", "C payload: the judgment payload goes to the lead");
  eq(jp.taskId, TASK_IMPL, "C payload: the judgment payload carries the task id");
  const lr = buildLandingReportPayload({
    roundId: "r1",
    mergeCheck: merged as NonNullable<ReturnType<typeof parseMergeDelivery>>,
    closedIssues: ["BRA-216"],
  });
  eq(lr.to.length, 4, "C payload: the landing report goes to four leads");
  check(lr.to.includes("quality") && lr.to.includes("landing") && lr.to.includes("implementation") && lr.to.includes("program-management"), "C payload: the four relay recipients are implementation, quality, program-management, landing");
  eq(lr.mergeId, "DIRECTOR-LOOP-DRILL-MERGE", "C payload: the landing report names the merge");
  const er = buildExecReportPayload({
    roundId: "r1",
    hour: "09:19",
    merge: merged,
    judgments: [jp],
    surfaced: [],
    handoffs: [notArrived, arrived],
    landQueueBytes: 29465,
  });
  eq(er.to, "brandon", "C payload: the exec report goes to Brandon");
  eq(er.handoffs.length, 2, "C payload: the exec report carries both handoff arrivals");
  eq(er.landQueueBytes, 29465, "C payload: the exec report carries the land-queue size");

  // Verdict derivation (all branches).
  const allDone: DirectorLoopRecord = {
    ...buildDirectorLoopRecord({ roundId: "r1", hour: "09:19", nowIso: NOW }),
    steps: DIRECTOR_LOOP_STEP_DEFS.map((d) => ({ id: d.id, spec: d.spec, status: "done" as const, refusal: null, verdict: null, recordedAt: NOW })),
  };
  eq(deriveDirectorLoopVerdict(allDone, false), "complete", "C verdict: all five steps done is complete");
  eq(deriveDirectorLoopVerdict(allDone, true), "dry-run", "C verdict: dry-run wins over complete");
  const surfacedRec: DirectorLoopRecord = {
    ...allDone,
    steps: allDone.steps.map((s) => (s.id === "read-judge" ? { ...s, status: "surfaced" as const } : s)),
  };
  eq(deriveDirectorLoopVerdict(surfacedRec, false), "complete-with-surfaced", "C verdict: four done + one surfaced is complete-with-surfaced");
  const refusedRec: DirectorLoopRecord = { ...allDone, verdict: "refused" };
  eq(deriveDirectorLoopVerdict(refusedRec, false), "refused", "C verdict: a refused record is refused");
  const openRec = buildDirectorLoopRecord({ roundId: "r1", hour: "09:19", nowIso: NOW });
  eq(deriveDirectorLoopVerdict(openRec, false), "refused", "C verdict: an open record with pending steps is refused (no exec report)");

  // Linear close script + output parse.
  const cmd = linearCloseScript({ linearBin: "/opt/hatch/bin/linear", issueId: "BRA-216" });
  check(cmd.includes("call-tool --name save_issue"), "C linear: the close command calls save_issue");
  check(cmd.includes("BRA-216"), "C linear: the close command names the issue");
  check(cmd.includes('"state":"Done"') || cmd.includes('"state": "Done"'), "C linear: the close command sets state Done");
  const envelope = JSON.stringify({
    result: { content: [{ text: JSON.stringify({ id: "BRA-216", state: "Done" }) }] },
  });
  eq(parseLinearCloseOutput(envelope, "BRA-216").state, "Done", "C linear: the close output parses to Done");
  let threw = false;
  try {
    parseLinearCloseOutput(envelope, "BRA-999");
  } catch {
    threw = true;
  }
  check(threw, "C linear: a close returning the wrong issue id throws");
  threw = false;
  try {
    parseLinearCloseOutput("not json", "BRA-216");
  } catch {
    threw = true;
  }
  check(threw, "C linear: unparseable output throws");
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
  deliveryPath: string;
  reportPaths: string[];
  judgments: Record<string, unknown>[];
  linearBin: string;
  roundId: string;
  claimedHandoffs?: string[];
  handoffTurns?: Record<string, unknown>[];
  landQueuePath?: string;
  maxSteps?: number;
  runId?: string;
}): Record<string, any> {
  return directorLoopInput({
    project: { stateDir: args.stateDir, workDir: args.workDir },
    run: {
      hour: "09:19",
      roundId: args.roundId,
      deliveryPath: args.deliveryPath,
      issuesToClose: ["BRA-216", "BRA-749"],
      reportPaths: args.reportPaths,
      judgments: args.judgments,
      linearBin: args.linearBin,
      claimedHandoffs: args.claimedHandoffs ?? ["0652", "173712"],
      handoffTurns: args.handoffTurns ?? NOV25_ARRIVED_TURNS,
      landQueuePath: args.landQueuePath,
      ...(args.maxSteps !== undefined ? { maxSteps: args.maxSteps } : {}),
      ...(args.runId !== undefined ? { runId: args.runId } : {}),
    },
  });
}

async function sectionD(): Promise<void> {
  const stubLog = path.join(WORKDIR, "linear-calls.log");
  const stubBin = path.join(WORKDIR, "linear-stub");
  writeLinearStub(stubBin, stubLog);
  fs.writeFileSync(stubLog, "");

  const implReport = writeFixture("reports/implementation-2026-12-05-0919.md", reportText("Implementation", "09:19", TASK_IMPL, "[R-run-end-not-tier1-done]"));
  const qualityReport = writeFixture("reports/quality-2026-12-05-0919.md", reportText("Quality", "09:19", TASK_QUALITY, "[R-brandon-answer-freshness]"));
  const landQueue = writeFixture("land-queue.json", JSON.stringify({ items: [], rotations: [] }));
  const mergedPath = writeFixture("deliveries/drill-merged.json", JSON.stringify(mergedDelivery()));
  const failedPath = writeFixture("deliveries/drill-failed.json", JSON.stringify(failedDelivery()));

  const judgments = [
    { lead: "implementation", reportPath: implReport, verdict: "top-grade", taskId: TASK_IMPL, origination: "[R-run-end-not-tier1-done]" },
    { lead: "quality", reportPath: qualityReport, verdict: "top-grade", taskId: TASK_QUALITY, origination: "[R-brandon-answer-freshness]" },
  ];

  // H1 — the full round.
  const h1State = path.join(WORKDIR, "h1-state");
  const h1 = driveDirectorLoop(
    runIdFor("run-dl-h1", SECTION_ATTEMPT),
    h1Input({
      stateDir: h1State,
      workDir: path.join(WORKDIR, "h1-work"),
      deliveryPath: mergedPath,
      reportPaths: [implReport, qualityReport],
      judgments,
      linearBin: stubBin,
      roundId: "director-loop-2026-12-05-0919",
      landQueuePath: landQueue,
    }),
    path.join(WORKDIR, "h1-cli-state"),
  );
  eq(h1?.verdict, "complete", "D H1: the full round completes");
  eq(h1?.steps?.done, 5, "D H1: all five steps done");
  eq(h1?.mergeCheck?.verdict, "merged", "D H1: the merge check records merged");
  eq(h1?.mergeCheck?.totalOk, 7820, "D H1: the merge check carries 7,820 OK");
  eq((h1?.closedIssues as unknown[])?.length, 2, "D H1: two issues closed");
  check((h1?.closedIssues as { closedVia: string }[])?.every((c) => c.closedVia === "linear"), "D H1: both issues closed in Linear (stub)");
  eq((h1?.judgments as unknown[])?.length, 2, "D H1: two judgments recorded");
  check((h1?.landingReport as { to: string[] } | null)?.to.length === 4, "D H1: the landing report goes to four leads");
  eq((h1?.landingReport as { mergeId: string } | null)?.mergeId, "DIRECTOR-LOOP-DRILL-MERGE", "D H1: the landing report names the merge");
  const h1Handoffs = (h1?.execReport as { handoffs: { handoffId: string; arrived: boolean; seq: number | null }[] } | null)?.handoffs ?? [];
  eq(h1Handoffs.length, 2, "D H1: the exec report carries both claimed handoffs");
  eq(h1Handoffs.find((h) => h.handoffId === "0652")?.arrived, true, "D H1: the 0652 handoff arrived (a turn carries it)");
  eq(h1Handoffs.find((h) => h.handoffId === "0652")?.seq, 173603, "D H1: the 0652 arrival cites the turn seq");
  eq(h1Handoffs.find((h) => h.handoffId === "173712")?.arrived, false, "D H1: the 173712 handoff has no turn — not arrived");
  let h1Record: DirectorLoopRecord | null = null;
  try {
    h1Record = JSON.parse(fs.readFileSync(path.join(h1State, "director-loop", "director-loop-2026-12-05-0919.json"), "utf8")) as DirectorLoopRecord;
  } catch { /* named by the check below */ }
  eq(h1Record?.verdict, "complete", "D H1: the round record is complete");
  const stubCallsAfterH1 = fs.readFileSync(stubLog, "utf8").trim().split("\n").filter(Boolean);
  eq(stubCallsAfterH1.length, 2, "D H1: the stub Linear was called twice (one per issue)");

  // H2a — a failed merge: the round completes but claims no landing.
  const h2a = driveDirectorLoop(
    runIdFor("run-dl-h2a", SECTION_ATTEMPT),
    h1Input({
      stateDir: path.join(WORKDIR, "h2a-state"),
      workDir: path.join(WORKDIR, "h2a-work"),
      deliveryPath: failedPath,
      reportPaths: [implReport, qualityReport],
      judgments,
      linearBin: stubBin,
      roundId: "director-loop-2026-12-05-1019",
      landQueuePath: landQueue,
    }),
    path.join(WORKDIR, "h2a-cli-state"),
  );
  eq(h2a?.verdict, "complete", "D H2a: a failed merge still completes the round");
  eq(h2a?.mergeCheck?.verdict, "failed", "D H2a: the merge check records failed");
  eq(h2a?.landingReport, null, "D H2a: no landing report on a failed merge (no landing claimed)");
  check((h2a?.execReport as { merge: { verdict: string } } | null)?.merge.verdict === "failed", "D H2a: the exec report carries the failed verdict");

  // H2b — a report with no judgment is surfaced, not judged.
  const h2b = driveDirectorLoop(
    runIdFor("run-dl-h2b", SECTION_ATTEMPT),
    h1Input({
      stateDir: path.join(WORKDIR, "h2b-state"),
      workDir: path.join(WORKDIR, "h2b-work"),
      deliveryPath: mergedPath,
      reportPaths: [implReport, qualityReport],
      judgments: [judgments[0]],
      linearBin: stubBin,
      roundId: "director-loop-2026-12-05-1119",
      landQueuePath: landQueue,
    }),
    path.join(WORKDIR, "h2b-cli-state"),
  );
  eq(h2b?.verdict, "complete-with-surfaced", "D H2b: one surfaced report is complete-with-surfaced");
  eq((h2b?.surfaced as unknown[])?.length, 1, "D H2b: one report surfaced");
  eq((h2b?.surfaced as { lead: string }[])?.[0]?.lead, "quality", "D H2b: the surfaced report is Quality's");
  eq((h2b?.judgments as unknown[])?.length, 1, "D H2b: one judgment recorded (the surfaced report is never judged)");

  // H2c — a judgment citing a task id the report never mentions refuses.
  const h2c = driveDirectorLoop(
    runIdFor("run-dl-h2c", SECTION_ATTEMPT),
    h1Input({
      stateDir: path.join(WORKDIR, "h2c-state"),
      workDir: path.join(WORKDIR, "h2c-work"),
      deliveryPath: mergedPath,
      reportPaths: [implReport],
      judgments: [{ lead: "implementation", reportPath: implReport, verdict: "top-grade", taskId: "00000000-0000-4000-8000-000000000000", origination: null }],
      linearBin: stubBin,
      roundId: "director-loop-2026-12-05-1219",
      landQueuePath: landQueue,
    }),
    path.join(WORKDIR, "h2c-cli-state"),
  );
  eq(h2c?.verdict, "refused", "D H2c: a judgment citing an uncited task id refuses the round");
  eq(h2c?.execReport, null, "D H2c: a refused round returns no exec report");
  check(String((h2c?.notes ?? []).join(" ")).includes("not cited in the report"), "D H2c: the refusal names the uncited task id");

  // X1a — resume: run to the close step, stop; a second run resumes.
  const x1aState = path.join(WORKDIR, "x1a-state");
  const x1aCli = path.join(WORKDIR, "x1a-cli-state");
  const x1aFirst = driveDirectorLoop(
    runIdFor("run-dl-x1a-1", SECTION_ATTEMPT),
    h1Input({
      stateDir: x1aState,
      workDir: path.join(WORKDIR, "x1a-work"),
      deliveryPath: mergedPath,
      reportPaths: [implReport, qualityReport],
      judgments,
      linearBin: stubBin,
      roundId: "director-loop-2026-12-05-1319",
      landQueuePath: landQueue,
      maxSteps: 2,
    }),
    x1aCli,
  );
  eq(x1aFirst?.steps?.done, 2, "D X1a: the first run stops after two steps (verify + close)");
  let x1aRecordMid: DirectorLoopRecord | null = null;
  try {
    x1aRecordMid = JSON.parse(fs.readFileSync(path.join(x1aState, "director-loop", "director-loop-2026-12-05-1319.json"), "utf8")) as DirectorLoopRecord;
  } catch { /* named by the checks below */ }
  eq(x1aRecordMid?.steps.find((s) => s.id === "verify")?.status, "done", "D X1a: verify is done in the mid-round record");
  eq(x1aRecordMid?.steps.find((s) => s.id === "close")?.status, "done", "D X1a: close is done in the mid-round record");
  eq(x1aRecordMid?.steps.find((s) => s.id === "read-judge")?.status, "pending", "D X1a: read-judge is still pending in the mid-round record");
  const callsBeforeResume = fs.readFileSync(stubLog, "utf8").trim().split("\n").filter(Boolean).length;
  const x1aSecond = driveDirectorLoop(
    runIdFor("run-dl-x1a-2", SECTION_ATTEMPT),
    h1Input({
      stateDir: x1aState,
      workDir: path.join(WORKDIR, "x1a-work"),
      deliveryPath: mergedPath,
      reportPaths: [implReport, qualityReport],
      judgments,
      linearBin: stubBin,
      roundId: "director-loop-2026-12-05-1319",
      landQueuePath: landQueue,
    }),
    x1aCli,
  );
  eq(x1aSecond?.verdict, "complete", "D X1a: the second run completes the round from the record");
  eq(x1aSecond?.steps?.done, 5, "D X1a: all five steps done after the resume");
  const callsAfterResume = fs.readFileSync(stubLog, "utf8").trim().split("\n").filter(Boolean).length;
  eq(callsAfterResume, callsBeforeResume, "D X1a: the resume never re-closes (the stub Linear call count is unchanged)");

  // X1b — the record survives: a fresh run over H1's record re-runs nothing.
  const callsBeforeX1b = fs.readFileSync(stubLog, "utf8").trim().split("\n").filter(Boolean).length;
  const x1b = driveDirectorLoop(
    runIdFor("run-dl-x1b", SECTION_ATTEMPT),
    h1Input({
      stateDir: h1State,
      workDir: path.join(WORKDIR, "h1-work"),
      deliveryPath: mergedPath,
      reportPaths: [implReport, qualityReport],
      judgments,
      linearBin: stubBin,
      roundId: "director-loop-2026-12-05-0919",
      landQueuePath: landQueue,
    }),
    path.join(WORKDIR, "h1-cli-state"),
  );
  eq(x1b?.verdict, "complete", "D X1b: a re-run over a done record returns complete");
  const callsAfterX1b = fs.readFileSync(stubLog, "utf8").trim().split("\n").filter(Boolean).length;
  eq(callsAfterX1b, callsBeforeX1b, "D X1b: the re-run re-closes nothing (the stub Linear call count is unchanged)");

  // G0 — guards: cancel, invalid input, dry-run.
  const g0State = path.join(WORKDIR, "g0-state");
  const g0Queue = path.join(g0State, "queue.json");
  fs.mkdirSync(g0State, { recursive: true });
  fs.writeFileSync(g0Queue, JSON.stringify([{ runId: runIdFor("run-dl-g0-cancel", SECTION_ATTEMPT), status: "cancelled" }]));
  const g0Cancel = driveDirectorLoop(
    runIdFor("run-dl-g0-cancel", SECTION_ATTEMPT),
    h1Input({
      stateDir: g0State,
      workDir: path.join(WORKDIR, "g0-work"),
      deliveryPath: mergedPath,
      reportPaths: [implReport],
      judgments: [judgments[0]],
      linearBin: stubBin,
      roundId: "director-loop-2026-12-05-1419",
      landQueuePath: landQueue,
      runId: runIdFor("run-dl-g0-cancel", SECTION_ATTEMPT),
    }),
    path.join(WORKDIR, "g0-cli-state"),
  );
  eq(g0Cancel?.verdict, "cancelled", "D G0 cancel: a cancelled run refuses as cancelled");
  eq(g0Cancel?.cancelChecked, true, "D G0 cancel: the cancel check ran");
  const g0BadFile = path.join(WORKDIR, "input-g0-bad.json");
  const g0Bad = directorLoopInput({ run: { hour: "" } });
  fs.writeFileSync(g0BadFile, JSON.stringify(g0Bad));
  const g0BadSub = cliLeg(`SUBMIT ${runIdFor("run-dl-g0-bad", SECTION_ATTEMPT)}`, ["run", DL_WF, "--run-id", runIdFor("run-dl-g0-bad", SECTION_ATTEMPT), "--input-file", g0BadFile, "--state-dir", path.join(WORKDIR, "g0-cli-state-2"), "--adapter", "direct", "--clock", "real", "--gates", "hold", "--owner", "director-drill", "--launched-by", "director"], "single").result;
  check(g0BadSub.rc === 0, `D G0 invalid: the CLI run exits 0 for a schema-passing invalid input (${cliFailureDetail(g0BadSub)})`);
  const g0BadDrive = cliLeg("DRIVE g0-bad", ["queue", "run", "--state-dir", path.join(WORKDIR, "g0-cli-state-2"), "--gates", "hold"], "retry").result;
  check(g0BadDrive.rc === 0, `D G0 invalid: the queue run exits 0 (${cliFailureDetail(g0BadDrive)})`);
  const g0BadRes = cliLeg("RESULT g0-bad", ["result", runIdFor("run-dl-g0-bad", SECTION_ATTEMPT), "--state-dir", path.join(WORKDIR, "g0-cli-state-2")], "retry").result;
  let g0BadJson: Record<string, any> = {};
  try {
    g0BadJson = JSON.parse(g0BadRes.out) as Record<string, any>;
  } catch { /* named by the checks below */ }
  eq(g0BadJson.verdict, "refused", "D G0 invalid: an empty hour refuses");
  check(String((g0BadJson.notes ?? []).join(" ")).includes("run.hour"), "D G0 invalid: the refusal names run.hour");
  const dryRecordPath = path.join(WORKDIR, "g0-dry-state", "director-loop", "director-loop-2026-12-05-1519.json");
  const dryInput = h1Input({
    stateDir: path.join(WORKDIR, "g0-dry-state"),
    workDir: path.join(WORKDIR, "g0-dry-work"),
    deliveryPath: mergedPath,
    reportPaths: [implReport],
    judgments: [judgments[0]],
    linearBin: stubBin,
    roundId: "director-loop-2026-12-05-1519",
    landQueuePath: landQueue,
  });
  (dryInput.run as Record<string, unknown>).dryRun = true;
  const dryRes = driveDirectorLoop(runIdFor("run-dl-g0-dry2", SECTION_ATTEMPT), dryInput, path.join(WORKDIR, "g0-dry-cli-state"));
  eq(dryRes?.verdict, "dry-run", "D G0 dry-run: a dry run returns dry-run");
  check(!fs.existsSync(dryRecordPath), "D G0 dry-run: a dry run writes no record");
}

// ------------------------------------------------------------------ main
// Kill-class hostile + cross-shift (+2): a killed submit child
// is named/bounded, sole-cause exhaustion exits 137, any genuine
// FAIL exits 1; recurrence raises the sustained headroom;
// section attempt >1 starts raised with fresh identities (a
// retry never reuses run-dl-g0-cancel); sustain resets on a dip;
// below-final-floor availability refuses by name instead of
// re-entering. Pure-function checks (explicit attempts, injected
// memory) so they pass identically on section attempt 1, 2, or 3,
// and tagged genuine so they must pass inside a killing episode.
function sectionKillClass(): void {
  const firstKill = externalSigkillHeadroom(1, 1);
  const repeatKill = externalSigkillHeadroom(2, 1);
  const base: CliResult = { rc: 1, out: "out-tail", err: "err-tail", signal: "SIGKILL", error: null, timeoutMs: CLI_TIMEOUT_MS, elapsedMs: 140_000 };
  const detail = cliFailureDetail(base);
  const instant = waitForMemoryHeadroom(
    { ...firstKill, deadlineMs: 5_000, sustainMs: 40 },
    { available: () => firstKill.floorBytes, pollMs: 1 },
  );
  check(
    isExternalSigkill(base) &&
      !isExternalSigkill({ ...base, signal: "SIGTERM", error: "ETIMEDOUT: timed out", elapsedMs: CLI_TIMEOUT_MS }) &&
      !isExternalSigkill({ ...base, error: "ENOENT: spawn failed" }) &&
      !isExternalSigkill({ ...base, elapsedMs: CLI_TIMEOUT_MS }) &&
      !isExternalSigkill({ ...base, signal: null }) &&
      !isExternalSigkill({ ...base, rc: 0 }) &&
      Number.isFinite(CLI_TIMEOUT_MS) && CLI_TIMEOUT_MS >= 900_000 &&
      detail.includes("SIGKILL") && detail.includes("elapsed 140000ms") &&
      detail.includes("out-tail") && detail.includes("err-tail") &&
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
    `KILLCLASS HOSTILE: killed submit child named/bounded (classifier retries external SIGKILL only, detail names signal/elapsed/tails: ${detail}), sole-cause kill-class exhaustion exits ${KILL_CLASS_EXIT_CODE}, any genuine FAIL exits 1; repeat kill raises headroom ${firstKill.floorBytes}B/${firstKill.sustainMs}ms sustain -> ${repeatKill.floorBytes}B/${repeatKill.sustainMs}ms sustain (final floor ${repeatKill.finalFloorBytes}B), met floor still waits the sustain window (waited ${instant.waitedMs}ms)`,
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
      runIdFor("run-dl-g0-cancel", 2) === "run-dl-g0-cancel-a2" &&
      runIdFor("run-dl-g0-cancel", 1) === "run-dl-g0-cancel" &&
      identitySuffixFor(1) === "" &&
      dipped.met && dipped.waitedMs >= 35 &&
      !belowFinal.met && belowFinal.floorBytes === repeatKill.finalFloorBytes,
    `KILLCLASS CROSS-SHIFT: kill then retry passes under fresh identity (section attempt >1 starts raised, env/suffix, bogus -> 1; retry run identity ${runIdFor("run-dl-g0-cancel", 2)} never reuses run-dl-g0-cancel), sustain resets on dip then passes (waited ${dipped.waitedMs}ms), available 2210082816B refuses at raised final floor ${belowFinal.floorBytes}B`,
    "",
    "genuine",
  );
}

async function main(): Promise<void> {
  sectionA();
  sectionB();
  sectionC();
  await sectionD();
  sectionKillClass();
  console.log(`PASS director-loop (${passed} passed, ${failed} failed)`);
  if (failed > 0) {
    const exitCode = soleKillClassExitCode(FAILURE_KINDS, KILL_CLASS_EXHAUSTIONS.length);
    if (exitCode === KILL_CLASS_EXIT_CODE) {
      console.error(
        `KILL-CLASS EXHAUSTION: sole failure cause is ${KILL_CLASS_EXHAUSTIONS.join(" ;; ")}; ` +
          `no genuine FAIL assertion — exiting ${KILL_CLASS_EXIT_CODE} for the section-level staged-headroom retry`,
      );
    }
    process.exit(exitCode);
  }
}

main().catch((e) => {
  // A throw downstream of a kill-class exhaustion is part of the
  // cascade, not a genuine assertion; any other throw is genuine.
  failed++;
  FAILURE_KINDS.push(killClassFlow ? "kill-class" : "genuine");
  console.error(`FAIL: director-loop harness threw: ${e instanceof Error ? e.message : String(e)}`);
  console.log(`PASS director-loop (${passed} passed, ${failed} failed)`);
  const exitCode = soleKillClassExitCode(FAILURE_KINDS, KILL_CLASS_EXHAUSTIONS.length);
  if (exitCode === KILL_CLASS_EXIT_CODE) {
    console.error(
      `KILL-CLASS EXHAUSTION: sole failure cause is ${KILL_CLASS_EXHAUSTIONS.join(" ;; ")}; ` +
        `no genuine FAIL assertion — exiting ${KILL_CLASS_EXIT_CODE} for the section-level staged-headroom retry`,
    );
  }
  process.exit(exitCode);
});
