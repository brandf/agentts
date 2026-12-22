// test-bra160 — the dynamic scheduler suite (BRA-160).
//
// §A: inventory (suite-inventory.json + run.sh + README §1.18).
// §B: `agentts check` on workflows/library/scheduler.ts
//     (entry reassignRun(SchedulerInput)).
// §C: pure unit checks — DispatchScheduler owner routing
//     (owner-only decide, owner-preferred job/exec, priority
//     dominates owner, steal deepest + deterministic tiebreak,
//     serial-commit mutex, aging/cost preserved, v1 regression),
//     detectDeadOwners (lease-expiry trigger + silence threshold),
//     the reassign parsers/report/script-builder.
// §D: live runs on scratch servers/state only — never the
//     production port 18741, never the production state dir, never
//     the real Linear. A test that submits in-process sets
//     AGENTTS_WORKER_SERVER to the throwaway server (random port)
//     before submitting.
//
// §D cases:
//   D1 decide owner-only: a non-owner worker never claims a decide;
//     the owner does.
//   D2 owner idle: another looper claims a job/exec job (steal).
//   D-R dedup retag (2611dee1): a re-dispatch with the OLD tag after
//     reassignment adopts the deduped job with the NEW tag.
//   D3 dead-owner trigger: a short lease expires on the owner's
//     claimed job, GET /owners shows leaseExpiredRequeues > 0,
//     detectDeadOwners flags the owner, POST /reassign-run succeeds
//     and the new owner's worker claims the job.
//   D4 pending decide retagged (+ the no-decide case).
//   D5 serial-commit: a second spec-"merge" job is not takeable
//     while one runs; the higher-priority merge is selected first
//     once clear.
//   D-G gate frees the thread: a gate-held run parks (suspended);
//     another run completes and a pool job is claimed meanwhile.
//   D6 stdout cap: the §D responses/summaries stay well under ~60KB.
//   W1 reassign workflow happy path (drive through the CLI on
//     direct; queue entry + runs entry owner == new on disk).
//   W2 dry-run (nothing called).
//   W3 owner missing (failed).
//   W4 cancelled run (failed, nothing written; the queue entry is
//     seeded like test-bra251 case H).
//   W5 run not found (failed).
//   W6 null run (failed, no throw — the line-4610 filing): a direct
//     call with run: null returns a failed report naming the missing
//     run object, and a run missing a field with workDir set is
//     refused without the workDir being created (the mkdir moved
//     after validation). Driven direct, not through the CLI: the
//     engine refuses run: null at submit ("$.run: must be object"),
//     so the CLI path cannot reach reassignRun — the direct call is
//     the workflow-level contract, and it returns before any trap.
//
// Run: bun tests/test-bra160.ts — run from apps/agentts.
// Exit 0 = all checks pass; any genuine failure exits 1; exit
// 137 only when the sole failure cause is kill-class exhaustion
// (below). A failed check prints the § + case + detail to stderr.
// §D runs take ~10s (the D3 lease wait + the D5 affinity-hold wait).
//
// Kill-class widening (rc137 class): a CLI leg externally
// SIGKILLed on both attempts (or a headroom refusal) used to exit
// rc1, bypassing the section-level rc137 staged-headroom retry.
// Now failure causes are accounted genuine | kill-class per FAIL:
// sole-cause external-SIGKILL exhaustion / headroom refusal exits
// 137 named KILL-CLASS EXHAUSTION; any genuine FAIL exits 1.
// Retry headroom is recurrence-raised and sustained (level 1:
// 2GiB/30s; level 2+: 3GiB floor, 2.5GiB final floor, 60s; 600s
// bound, dip resets, refusal by name, never below the final
// floor), and a section attempt >1 (AGENTTS_SECTION_ATTEMPT,
// fallback workdir suffix) starts raised with namespaced
// runIds/workdir. Submit legs keep the queue-entry evidence
// semantics: entry present = proven, no re-submit; absent +
// SIGKILL = retry the same identity only when safe, else
// kill-class exhaustion for the section retry. Server-start
// (Dec 22 slice 5): the child's exit signal is captured while
// waiting for health — an external SIGKILL of the server child
// is kill-class exhaustion (sole-cause exits 137 named); a
// bound expiry with the child alive, or any other exit, is a
// genuine fatal rc1 naming the bound/signal.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import {
  DispatchScheduler,
  detectDeadOwners,
  type QueuedJobView,
  type WorkerView,
  type OwnerLivenessSignal,
  type SelectionOptions,
} from "../src/scheduler";
import reassignRun from "../workflows/library/scheduler";
import {
  reassignScript,
  parseReassignSummary,
  buildReassignReport,
  reassignErrorMessage,
  SCHEDULER_KNOWN_LIMIT,
  SCHEDULER_BUN_PATH,
} from "../workflows/library/scheduler";

const ROOT = path.resolve(import.meta.dir, "..");
const REPO = path.resolve(ROOT, "..", "..");
const BASE_WORKDIR =
  process.env.BRA160_WORKDIR ?? fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "bra160-"));
// Section attempt (1-based): the section-level rc137 retry
// exports AGENTTS_SECTION_ATTEMPT; the workdir identity suffix
// (-a2/-a3) is the fallback when the env marker is absent.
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
// historical names; attempt >1 namespaces the fixed runIds and
// nests the workdir, so a killed attempt's durable state (queue
// entries, registry entries, seeded state dirs) is quarantined,
// never resumed blindly or collided with by the section retry.
function identitySuffixFor(attempt: number): string {
  return attempt > 1 ? `-a${attempt}` : "";
}
const IDENTITY_SUFFIX = identitySuffixFor(SECTION_ATTEMPT);
function rid(runId: string): string {
  return `${runId}${IDENTITY_SUFFIX}`;
}
const WORKDIR = SECTION_ATTEMPT > 1 ? path.join(BASE_WORKDIR, `attempt${IDENTITY_SUFFIX}`) : BASE_WORKDIR;
fs.mkdirSync(WORKDIR, { recursive: true });
if (SECTION_ATTEMPT > 1) {
  console.log(`bra160: section attempt ${SECTION_ATTEMPT} — external-SIGKILL retry headroom starts at the recurrence-raised requirement, identities namespaced ${IDENTITY_SUFFIX}`);
}
const STATE_DIR = path.join(WORKDIR, "state");
const SERVER_DIR = STATE_DIR;
const PORT = 30000 + Math.floor(Math.random() * 20000);
const SERVER_URL = `http://127.0.0.1:${PORT}`;
const BUN = SCHEDULER_BUN_PATH;
const SCHEDULER_WF = path.join(ROOT, "workflows", "library", "scheduler.ts");
const NOW = Date.now();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
// Failure-cause accounting: every FAIL is tagged genuine (an
// assertion about behaviour) or kill-class (a check downstream
// of an external-SIGKILL exhaustion / headroom refusal). Only an
// all-kill-class failure set with a recorded exhaustion may exit
// 137; any genuine FAIL pins exit 1. Once a leg exhausts/refuses
// kill-class, downstream flow checks fail (if they fail) because
// the flow never completed, not because behaviour mismatched —
// killClassFlow tags those kill-class by default. The pure /
// hostile / cross-shift checks stay genuine (genuineScope or an
// explicit kind): they must pass even inside a killing episode.
type FailureKind = "genuine" | "kill-class";
const FAILURE_KINDS: FailureKind[] = [];
const KILL_CLASS_EXHAUSTIONS: string[] = [];
let killClassFlow = false;
let forceGenuine = false;
function genuineScope<T>(fn: () => T): T {
  const prev = forceGenuine;
  forceGenuine = true;
  try {
    return fn();
  } finally {
    forceGenuine = prev;
  }
}
function defaultFailureKind(): FailureKind {
  return forceGenuine || !killClassFlow ? "genuine" : "kill-class";
}
function check(ok: boolean, label: string, detail = "", kind: FailureKind = defaultFailureKind()): void {
  if (ok) {
    passed++;
    // One " OK:" line per passing check — the tier-1 counter
    // counts " OK:" occurrences, so a silent pass would make the
    // section's checks invisible to it (as in the first tier-1
    // run: 54 sections, 0 FAIL, but the total stayed at the 2537
    // baseline because this section printed only its summary line).
    console.log(` OK: ${label}`);
  } else {
    failed++;
    FAILURE_KINDS.push(kind);
    console.error(`FAIL: ${label}${detail ? " — " + detail : ""}`);
  }
}
function fail(label: string, detail = "", kind: FailureKind = defaultFailureKind()): void {
  check(false, label, detail, kind);
}
function eq(actual: unknown, expected: unknown, label: string, detail = "", kind: FailureKind = defaultFailureKind()): void {
  check(
    actual === expected,
    label,
    `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}${detail ? " — " + detail : ""}`,
    kind,
  );
}
const KILL_CLASS_EXIT_CODE = 137;
function soleKillClassExitCode(kinds: FailureKind[], exhaustions: number): number {
  return kinds.length > 0 && exhaustions > 0 && kinds.every((k) => k === "kill-class")
    ? KILL_CLASS_EXIT_CODE
    : 1;
}
function recordKillClassExhaustion(msg: string): void {
  KILL_CLASS_EXHAUSTIONS.push(msg);
  killClassFlow = true;
}
// Server-start death classification (Dec 22 slice 5): only an
// external SIGKILL signature is kill-class; other signals/codes
// and bound expiry with a live child are genuine.
function serverStartDeathKind(signal: string | null, code: number | null): FailureKind {
  return signal === "SIGKILL" ? "kill-class" : "genuine";
}
const SERVER_KILL_CLASS_TAG = "SERVER-KILL-CLASS:";

// CLI-leg capture (BACKLOG 12391): a CLI child killed under drive
// load used to read as a bare rc1 with empty stderr (spawnSync
// signal/error dropped by `status ?? 1`), so the death class was
// unnameable mid-drive and downstream verdicts cascaded undefined.
// Every leg now captures signal+error+elapsed+stdout/stderr tails
// under a named bound; detail is appended to err only on
// signal/error, so clean-path text is unchanged. Retry exactly
// once, only on the external-SIGKILL signature (rc!=0, SIGKILL,
// no spawn error, elapsed strictly inside the bound — a timeout
// kill carries an error and never retries), after recurrence-
// raised sustained headroom (below). Check/result/queue-run legs
// re-enter directly (read-only / resume). Submit legs never
// blindly re-submit a settled runId: retry only when no queue
// entry exists for the runId (child died before enqueue, same
// identity safe); if an entry appeared during the killed
// attempt, the submit is proven by that durable evidence and RUN
// is reconstructed from it, with the kill named in err — never a
// fabricated success (an entry that already existed before the
// attempt proves nothing). A second SIGKILL, a headroom refusal,
// or an unsafe submit retry (corrupt / pre-existing queue
// evidence) records kill-class exhaustion: downstream FAILs tag
// kill-class and sole-cause exhaustion exits 137 for the
// section-level staged-headroom retry under fresh identities.
const CLI_TIMEOUT_MS = 900_000;
const CLI_MAX_BUFFER = 16 * 1024 * 1024;
// After an external SIGKILL, wait for recurrence-raised sustained
// memory headroom before re-entering — an immediate retry, or one
// at a merely-met floor, re-enters the same episode that killed
// the attempt. Level 1 (first kill, section attempt 1): 2GiB
// sustained 30s, final floor 2GiB. Level 2+ (repeat kill in this
// section, or section attempt >1 — itself recurrence evidence):
// 3GiB floor, 2.5GiB final floor, 60s sustain. Bound 600s; stages
// descend floor -> final only; a dip below the stage floor resets
// the sustain clock; expiry refuses the retry by name — never
// proceed below the final floor (the old 180s/1GiB retry-anyway-
// on-deadline gate is removed).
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
      try {
        Atomics.wait(
          new Int32Array(new SharedArrayBuffer(4)), 0, 0,
          Math.min(pollMs, Math.max(1, perStage - (now - stageStart))),
        );
      } catch { break; }
    }
  }
  return { waitedMs: Date.now() - started, met: false, floorBytes: floors[floors.length - 1] };
}
// Section-wide external-SIGKILL count: a repeat kill on a later
// leg is recurrence evidence and raises that leg's headroom.
let sectionSigkills = 0;
type LegResult = { rc: number; out: string; err: string; signal: string | null; error?: string; elapsedMs: number };
function legDetail(r: LegResult): string {
  const tail = (s: string) => JSON.stringify(s.slice(-300));
  return `signal=${r.signal ?? "none"} error=${r.error ?? "none"} elapsedMs=${r.elapsedMs} boundMs=${CLI_TIMEOUT_MS} stdoutTail=${tail(r.out)} stderrTail=${tail(r.err)}`;
}
function isExternalSigkill(r: LegResult): boolean {
  return r.rc !== 0 && r.signal === "SIGKILL" && !r.error && r.elapsedMs < CLI_TIMEOUT_MS;
}
// Headroom gate before the single retry: the kill is counted
// first (recurrence evidence), then the raised sustained floor
// must hold. Refusal records kill-class exhaustion by name and
// returns false — the leg fails as kill-class, never re-enters
// below the final floor.
function headroomGate(label: string, first: LegResult): boolean {
  sectionSigkills++;
  const headroom = externalSigkillHeadroom(sectionSigkills, SECTION_ATTEMPT);
  console.log(
    `${label} RETRY: external SIGKILL (${legDetail(first)}); ` +
      `waiting for sustained memory headroom (floor ${headroom.floorBytes}B, final floor ${headroom.finalFloorBytes}B, sustain ${headroom.sustainMs}ms, bound ${headroom.deadlineMs}ms), then one retry`,
  );
  const waited = waitForMemoryHeadroom(headroom);
  if (!waited.met) {
    recordKillClassExhaustion(
      `${label} headroom refusal after external SIGKILL (final floor ${waited.floorBytes}B sustained ${headroom.sustainMs}ms not met within ${headroom.deadlineMs}ms; first kill ${legDetail(first)})`,
    );
    console.log(`${label} RETRY: headroom refusal — final floor ${waited.floorBytes}B sustained ${headroom.sustainMs}ms not met within bound ${headroom.deadlineMs}ms (waited ${waited.waitedMs}ms, available ${availableMemoryBytes()} bytes); retry refused below floor, leg fails by name`);
    return false;
  }
  console.log(`${label} RETRY: waited ${waited.waitedMs}ms for headroom (floor met ${waited.floorBytes}B sustained ${headroom.sustainMs}ms); re-running`);
  return true;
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
function capturedLeg(label: string, command: string, args: string[], opts: { cwd?: string; env?: Record<string, string | undefined>; input?: string }, retryOnSigkill: boolean): LegResult {
  const first = runLegOnce(command, args, opts);
  if (!retryOnSigkill || !isExternalSigkill(first)) return first;
  if (!headroomGate(label, first)) return first;
  const second = runLegOnce(command, args, opts);
  if (isExternalSigkill(second)) {
    sectionSigkills++;
    recordKillClassExhaustion(
      `${label} external-SIGKILL budget exhausted (first kill ${legDetail(first)}; second kill ${legDetail(second)})`,
    );
    second.err += `[capture] first attempt also SIGKILLed: ${legDetail(first)}\n`;
  } else if (second.rc === 0) {
    second.err += `[capture] recovered after external SIGKILL on first attempt: ${legDetail(first)}\n`;
  }
  return second;
}

function cli(args: string[], extraEnv: Record<string, string> = {}): { rc: number; out: string; err: string } {
  const opts = { cwd: ROOT, env: { ...process.env, AGENTTS_WORKER_SERVER: SERVER_URL, DQUICKTS: process.env.DQUICKTS ?? `${process.env.HOME}/workspace/dquickts-build-minimal`, ...extraEnv } };
  const command = [path.join(ROOT, "src", "cli.ts"), ...args];
  const runId = args[0] === "run" ? argValue(args, "--run-id") : undefined;
  const stateDir = argValue(args, "--state-dir");
  if (!runId || !stateDir) {
    const label = `bra160 leg [${args.slice(0, 2).join(" ")}]`;
    const r = capturedLeg(label, BUN, command, opts, true);
    return { rc: r.rc, out: r.out, err: r.err };
  }
  const label = `bra160 submit ${runId}`;
  const before = queueEntryEvidence(stateDir, runId);
  const proven = (dead: LegResult, ev: QueueEvidence, prior?: LegResult) => ({
    rc: 0,
    out: dead.out.includes(`RUN ${runId}`) ? dead.out : `RUN ${runId}\n${dead.out}`,
    err: dead.err +
      (prior ? `[capture] first attempt also SIGKILLed: ${legDetail(prior)}\n` : "") +
      `[capture] submit proven by queue entry for ${runId} (status=${ev.kind === "present" ? ev.status : ev.kind}); no re-submit\n`,
  });
  const first = runLegOnce(BUN, command, opts);
  if (!isExternalSigkill(first)) return { rc: first.rc, out: first.out, err: first.err };
  const afterFirst = queueEntryEvidence(stateDir, runId);
  if (before.kind !== "present" && afterFirst.kind === "present") {
    sectionSigkills++;
    return proven(first, afterFirst);
  }
  if (afterFirst.kind === "corrupt" || before.kind === "present") {
    // Retry is not safe (a blind re-submit could double the
    // mutation, or the evidence cannot prove the first attempt
    // did not enqueue): kill-class exhaustion, section retry
    // re-runs under fresh identities.
    sectionSigkills++;
    recordKillClassExhaustion(
      `${label} external SIGKILL with unsafe submit retry (queue evidence before=${before.kind} after=${afterFirst.kind}; kill ${legDetail(first)})`,
    );
    return { rc: first.rc, out: first.out, err: first.err + `[capture] no submit retry: queue evidence before=${before.kind} after=${afterFirst.kind}\n` };
  }
  if (!headroomGate(label, first)) return { rc: first.rc, out: first.out, err: first.err };
  const second = runLegOnce(BUN, command, opts);
  if (isExternalSigkill(second)) {
    sectionSigkills++;
    const afterSecond = queueEntryEvidence(stateDir, runId);
    if (afterSecond.kind === "present") return proven(second, afterSecond, first);
    recordKillClassExhaustion(
      `${label} external-SIGKILL budget exhausted (first kill ${legDetail(first)}; second kill ${legDetail(second)}; queue evidence after=${afterSecond.kind})`,
    );
    second.err += `[capture] first attempt also SIGKILLed: ${legDetail(first)}\n`;
    return { rc: second.rc, out: second.out, err: second.err };
  }
  if (second.rc === 0) second.err += `[capture] recovered after external SIGKILL on first attempt: ${legDetail(first)}\n`;
  return { rc: second.rc, out: second.out, err: second.err };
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

let server: ReturnType<typeof spawn> | null = null;
// Named generous finite bounds (BACKLOG 12740): under drive load a
// slow-starting worker blew the old fixed unnamed 10s server-up
// deadline and the throw orphaned the spawned child (rotation 71
// triage 6). Expiry names the bound; the child is killed before
// rethrowing, never orphaned holding the port.
const SERVER_UP_DEADLINE_MS = 120_000;
const LEASE_EXPIRY_POLL_DEADLINE_MS = 120_000;
async function waitForServer(boundMs: number): Promise<void> {
  const deadline = Date.now() + boundMs;
  for (;;) {
    const child = server as unknown as { exitCode: number | null; signalCode: string | null } | null;
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      const kind = serverStartDeathKind(child.signalCode, child.exitCode);
      throw new Error(
        (kind === "kill-class" ? SERVER_KILL_CLASS_TAG + " " : "") +
        `bra160 server child died before health (signal=${child.signalCode} code=${child.exitCode})`,
      );
    }
    try {
      const res = await fetch(`${SERVER_URL}/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) {
      throw new Error(`bra160 server did not come up within ${boundMs}ms (SERVER_UP_DEADLINE_MS=${SERVER_UP_DEADLINE_MS})`);
    }
    await sleep(50);
  }
}
async function startServer(boundMs: number = SERVER_UP_DEADLINE_MS): Promise<void> {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  server = spawn(BUN, [path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", SERVER_DIR, "--port", String(PORT)], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env },
  });
  try {
    await waitForServer(boundMs);
  } catch (e) {
    // Kill the spawned child before rethrowing: an expiry must not
    // orphan a slow-starting server holding the port (BACKLOG 12740).
    await stopServer();
    throw e;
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

async function httpJson(url: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}
function enqueue(body: Record<string, unknown>): Promise<{ status: number; body: any }> {
  return httpJson(`${SERVER_URL}/enqueue`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
function getJob(workerId: string, ownerSession?: string, waitMs = 0): Promise<{ status: number; body: any }> {
  const q = new URLSearchParams({ workerId, waitMs: String(waitMs) });
  if (ownerSession !== undefined) q.set("ownerSession", ownerSession);
  return httpJson(`${SERVER_URL}/get-job?${q.toString()}`);
}
function owners(): Promise<{ status: number; body: any }> {
  return httpJson(`${SERVER_URL}/owners`);
}
function jobs(): Promise<{ status: number; body: any }> {
  return httpJson(`${SERVER_URL}/jobs`);
}
function reassign(runId: string, newOwner: string): Promise<{ status: number; body: any }> {
  return httpJson(`${SERVER_URL}/reassign-run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ runId, newOwner }),
  });
}
function completeJob(jobId: string, workerId: string): Promise<{ status: number; body: any }> {
  return httpJson(`${SERVER_URL}/complete-job`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jobId, workerId }),
  });
}

function readJson(p: string): Record<string, any> | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, any>;
  } catch {
    return null;
  }
}
function queueEntries(stateDir: string): Array<Record<string, any>> {
  const q = readJson(path.join(stateDir, "queue.json"));
  return Array.isArray(q) ? q : [];
}
function queueEntry(stateDir: string, runId: string): Record<string, any> | undefined {
  return queueEntries(stateDir).find((e) => e.runId === runId);
}

/** Submit a target run (queue entry only, never driven) so the
 * reassign endpoint has a run record to update. The input is a
 * valid reassignRun input targeting itself. */
function submitTargetRun(runId: string, owner: string, newOwner: string): void {
  const input = {
    project: { linearProject: "P-BRA-2", repo: REPO, stateDir: STATE_DIR, roster: {} },
    run: {
      reassignId: `BRA-160-TARGET-${runId}`,
      targetRunId: runId,
      newOwner,
      serverUrl: SERVER_URL,
      workDir: path.join(WORKDIR, `target-${runId}`),
    },
    launchedBy: "director",
    owner,
  };
  const inputFile = path.join(WORKDIR, `input-target-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const sub = cli([
    "run", SCHEDULER_WF,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", STATE_DIR,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
    "--owner", owner, "--launched-by", "director",
  ]);
  check(sub.rc === 0, `SUBMIT: target run ${runId} submits (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT: submit prints RUN ${runId}`);
}

/** Drive one reassignRun input through the CLI (submit + queue run
 * + result) in its own fresh state dir (so leftover queued target
 * runs in STATE_DIR are never driven by accident) and return the
 * parsed result JSON, or null on a CLI failure. */
function driveReassign(
  runId: string,
  input: unknown,
  stateDir: string,
): Record<string, any> | null {
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  // The queue entry's owner/launchedBy come from the CLI flags
  // (BRA-211), not from the workflow input — pass them so the
  // entry carries the owner the workflow input names.
  const ownerFlag = (input as any)?.owner as string | undefined;
  const launchedByFlag = (input as any)?.launchedBy as string | undefined;
  const sub = cli([
    "run", SCHEDULER_WF,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", stateDir,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
    ...(ownerFlag ? ["--owner", ownerFlag] : []),
    "--launched-by", launchedByFlag ?? "director",
  ]);
  check(sub.rc === 0, `SUBMIT: CLI run exits 0 for ${runId} (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT: submit prints RUN ${runId}`);
  if (sub.rc !== 0) return null;
  const drive = cli(["queue", "run", "--state-dir", stateDir, "--gates", "hold"]);
  check(drive.rc === 0, `DRIVE: queue run exits 0 for ${runId} (got ${drive.rc}: ${(drive.out + drive.err).slice(0, 300)})`);
  if (drive.rc !== 0) return null;
  const res = cli(["result", runId, "--state-dir", stateDir]);
  check(res.rc === 0, `RESULT: result exits 0 for ${runId} (got ${res.rc}: ${(res.out + res.err).slice(0, 300)})`);
  if (res.rc !== 0) return null;
  try {
    return JSON.parse(res.out) as Record<string, any>;
  } catch {
    fail(`RESULT: result for ${runId} is not JSON (got ${JSON.stringify(res.out.slice(0, 200))})`);
    return null;
  }
}

function reassignInput(over: Record<string, any> = {}): Record<string, any> {
  return {
    project: { linearProject: "P-BRA-2", repo: REPO, stateDir: STATE_DIR, roster: {}, ...over.project },
    run: {
      reassignId: "BRA-160-W",
      targetRunId: rid("run-bra160-W1"),
      newOwner: "owner-newW1",
      serverUrl: SERVER_URL,
      workDir: path.join(WORKDIR, "w1"),
      ...over.run,
    },
    launchedBy: "director",
    owner: "owner-newW1",
    ...over.top,
  };
}

// ------------------------------------------------------------------ §A
function sectionA(): void {
  const inv = readJson(path.join(ROOT, "suite-inventory.json"));
  const sections = Array.isArray((inv as any)?.sections) ? (inv as any).sections : [];
  const bra160 = sections.find((s: any) => s.slug === "bra160");
  check(!!bra160, "A inventory: suite-inventory.json has a bra160 section");
  eq(bra160?.file, "tests/test-bra160.ts", "A inventory: bra160 file is tests/test-bra160.ts");
  eq(bra160?.tier, 1, "A inventory: bra160 is tier 1");
  const runSh = fs.readFileSync(path.join(ROOT, "run.sh"), "utf8");
  check(runSh.includes("section bra160 1"), "A inventory: run.sh has a bra160 section");
  const readme = fs.readFileSync(path.join(ROOT, "workflows", "README.md"), "utf8");
  check(readme.includes("### 1.18"), "A inventory: workflows/README.md has §1.18 (scheduler)");
}

// ------------------------------------------------------------------ §B
function sectionB(): void {
  const r = cli(["check", SCHEDULER_WF]);
  check(r.rc === 0, `B check: agentts check exits 0 on scheduler.ts (got ${r.rc}: ${(r.out + r.err).slice(0, 300)})`);
  check(
    r.out.includes("CHECK OK") && r.out.includes("entry reassignRun(SchedulerInput)"),
    `B check: entry is reassignRun(SchedulerInput) (got ${JSON.stringify(r.out.slice(0, 200))})`,
  );
}

// ------------------------------------------------------------------ §C
// Priority scale (Linear): 1 urgent, 2 high, 3 medium, 4 low.
function jobView(over: Partial<QueuedJobView> & { jobId: string }): QueuedJobView {
  return {
    jobId: over.jobId,
    spec: over.spec ?? "judge",
    enqueuedAt: over.enqueuedAt ?? NOW - 10_000,
    priority: over.priority ?? 3,
    estDurationMs: over.estDurationMs ?? null,
    isDecision: over.isDecision ?? false,
    targetSession: over.targetSession ?? null,
  };
}
function workerView(over: Partial<WorkerView> & { id: string }): WorkerView {
  return {
    id: over.id,
    lastSpec: over.lastSpec ?? null,
    lastCompletedAt: over.lastCompletedAt ?? null,
    completedAtBySpec: over.completedAtBySpec ?? {},
    ownerSession: over.ownerSession ?? null,
  };
}
/** Selection with no affinity worker anywhere (the 4th arg is
 * required by the interface). */
function sel(
  sched: DispatchScheduler,
  worker: WorkerView,
  jobs: QueuedJobView[],
  opts?: SelectionOptions,
) {
  return sched.selectJobForWorker(worker, jobs, NOW, () => null, opts);
}

function sectionC(): void {
  const sched = new DispatchScheduler();

  // C1 owner-only decide: a non-owner worker never claims a decide;
  // the owner does. A decide for another owner is not takeable for
  // this worker at all.
  {
    const jobs = [
      jobView({ jobId: "d1", isDecision: true, spec: "decide", targetSession: "L-B", priority: 2 }),
      jobView({ jobId: "j1", targetSession: "L-A", priority: 3 }),
    ];
    const r = sel(sched, workerView({ id: "W-A", ownerSession: "L-A" }), jobs);
    eq(r.job?.jobId, "j1", "C1 decide: non-owner worker takes the own job, not the foreign decide");
    eq(r.decision, "owner-own", "C1 decide: decision is owner-own");
    const r2 = sel(sched, workerView({ id: "W-A", ownerSession: "L-A" }), [jobs[0]]);
    eq(r2.job, null, "C1 decide: only a foreign decide queued -> no job for this worker");
    eq(r2.decision, "none-owner", "C1 decide: decision is none-owner");
    const r3 = sel(sched, workerView({ id: "W-B", ownerSession: "L-B" }), [jobs[0]]);
    eq(r3.job?.jobId, "d1", "C1 decide: the owner claims its decide");
    eq(r3.decision, "owner-own", "C1 decide: owner claim is owner-own");
    const r4 = sel(sched, workerView({ id: "W-legacy", ownerSession: null }), [jobs[0]]);
    eq(r4.job, null, "C1 decide: a legacy worker (no owner session) never claims an owner-tagged decide");
    eq(r4.decision, "none-owner", "C1 decide: legacy worker decision is none-owner");
  }

  // C2 priority dominates owner: an Urgent job for a cold worker
  // beats a Medium job for the warm owner — the tier is picked
  // first, the owner partition inside it.
  {
    const jobs = [
      jobView({ jobId: "j-urgent", targetSession: "L-B", priority: 1 }),
      jobView({ jobId: "j-med", targetSession: "L-A", priority: 3 }),
    ];
    const r = sel(sched, workerView({ id: "W-A", ownerSession: "L-A" }), jobs);
    eq(r.job?.jobId, "j-urgent", "C2 priority: Urgent foreign job beats Medium own job");
    eq(r.decision, "owner-steal", "C2 priority: decision is owner-steal");
  }

  // C3 steal deepest + deterministic tiebreak: steal from the
  // deepest other-owner queue; ties break on the oldest job's age,
  // then the owner id lexically.
  {
    const jobs = [
      jobView({ jobId: "b1", targetSession: "L-B", enqueuedAt: NOW - 50_000 }),
      jobView({ jobId: "b2", targetSession: "L-B", enqueuedAt: NOW - 40_000 }),
      jobView({ jobId: "c1", targetSession: "L-C", enqueuedAt: NOW - 30_000 }),
    ];
    const r = sel(sched, workerView({ id: "W-A", ownerSession: "L-A" }), jobs);
    eq(r.job?.jobId, "b1", "C3 steal: steals from the deepest other-owner queue (L-B, 2 jobs)");
    eq(r.decision, "owner-steal", "C3 steal: decision is owner-steal");
    const tie = [
      jobView({ jobId: "b1", targetSession: "L-B", enqueuedAt: NOW - 50_000 }),
      jobView({ jobId: "c1", targetSession: "L-C", enqueuedAt: NOW - 100_000 }),
    ];
    const r2 = sel(sched, workerView({ id: "W-A", ownerSession: "L-A" }), tie);
    eq(r2.job?.jobId, "c1", "C3 steal: tie on depth breaks on the oldest job's age (L-C)");
    const lex = [
      jobView({ jobId: "b1", targetSession: "L-B", enqueuedAt: NOW - 50_000 }),
      jobView({ jobId: "c1", targetSession: "L-C", enqueuedAt: NOW - 50_000 }),
    ];
    const r3 = sel(sched, workerView({ id: "W-A", ownerSession: "L-A" }), lex);
    eq(r3.job?.jobId, "b1", "C3 steal: equal depth + age breaks on the owner id lexically (L-B)");
  }

  // C4 serial-commit mutex: a queued job of a serial spec is not
  // takeable while one runs; the higher-priority serial job is
  // selected first once clear.
  {
    const jobs = [
      jobView({ jobId: "m-low", spec: "merge", priority: 4, enqueuedAt: NOW - 20_000 }),
      jobView({ jobId: "n1", spec: "judge", priority: 4, enqueuedAt: NOW - 10_000 }),
    ];
    const r = sel(sched, workerView({ id: "W-1" }), jobs, { runningSpecs: new Set(["merge"]) });
    eq(r.job?.jobId, "n1", "C4 serial: merge job not takeable while one runs — the normal job is picked");
    const r2 = sel(sched, workerView({ id: "W-1" }), jobs, { runningSpecs: new Set() });
    eq(r2.job?.jobId, "m-low", "C4 serial: once clear, the older merge job is picked");
    const both = [
      jobView({ jobId: "m-low", spec: "merge", priority: 4 }),
      jobView({ jobId: "m-high", spec: "merge", priority: 2 }),
    ];
    const r3 = sel(sched, workerView({ id: "W-1" }), both, { runningSpecs: new Set() });
    eq(r3.job?.jobId, "m-high", "C4 serial: higher-priority merge selected first once clear");
  }

  // C5 aging + cost preserved (v1 factors still order inside a
  // tier): an old Medium ages into the High tier and wins by age
  // (fallback-oldest — the tier holds both jobs, so no priority
  // beat); a known cost orders inside a tier (shortest-first).
  {
    const jobs = [
      jobView({ jobId: "fresh-high", priority: 2, enqueuedAt: NOW - 1_000 }),
      jobView({ jobId: "old-med", priority: 3, enqueuedAt: NOW - 400_000 }),
    ];
    const r = sel(sched, workerView({ id: "W-1" }), jobs);
    eq(r.job?.jobId, "old-med", "C5 aging: an old Medium (age > 300s aging step) ties the fresh High and wins by age");
    eq(r.decision, "fallback-oldest", "C5 aging: decision is fallback-oldest (the tier holds both jobs)");
    const cost = [
      jobView({ jobId: "slow", priority: 3, enqueuedAt: NOW - 10_000, estDurationMs: 9_000 }),
      jobView({ jobId: "fast", priority: 3, enqueuedAt: NOW - 10_000, estDurationMs: 1_000 }),
    ];
    const r2 = sel(sched, workerView({ id: "W-1" }), cost);
    eq(r2.job?.jobId, "fast", "C5 cost: shortest estimated cost wins inside the tier");
    eq(r2.decision, "shortest-first", "C5 cost: decision is shortest-first");
  }

  // C6 v1 regression: a queue with no owner tags behaves exactly
  // as v1 did — the exact decisions the v1 suite asserts.
  {
    const jobs = [
      jobView({ jobId: "p-high", priority: 2, enqueuedAt: NOW - 5_000 }),
      jobView({ jobId: "p-med", priority: 3, enqueuedAt: NOW - 5_000 }),
    ];
    const r = sel(sched, workerView({ id: "W-1" }), jobs);
    eq(r.job?.jobId, "p-high", "C6 v1: highest priority first");
    eq(r.decision, "priority", "C6 v1: decision is priority");
    check(r.reason.includes("beats 1 lower-priority takeable job(s)"), "C6 v1: priority reason names the beaten count");
    const aff = [
      jobView({ jobId: "j-aff", spec: "judge", priority: 3, enqueuedAt: NOW - 5_000 }),
      jobView({ jobId: "j-other", spec: "fix", priority: 3, enqueuedAt: NOW - 5_000 }),
    ];
    const warm = workerView({
      id: "W-warm",
      lastSpec: "judge",
      lastCompletedAt: NOW - 60_000,
      completedAtBySpec: { judge: NOW - 60_000 },
    });
    const r2 = sel(sched, warm, aff);
    eq(r2.job?.jobId, "j-aff", "C6 v1: affinity-match — the warm worker gets its spec");
    eq(r2.decision, "affinity-match", "C6 v1: decision is affinity-match");
    const held = [
      jobView({ jobId: "j-res", spec: "judge", priority: 3, enqueuedAt: NOW - 1_000 }),
      jobView({ jobId: "j-free", spec: "fix", priority: 3, enqueuedAt: NOW - 5_000 }),
    ];
    const r3 = sched.selectJobForWorker(warm, held, NOW, (spec) => (spec === "judge" ? "W-warm" : null));
    eq(r3.job?.jobId, "j-res", "C6 v1: affinity-reserved — the in-hold job reserved for this worker wins");
    eq(r3.decision, "affinity-reserved", "C6 v1: decision is affinity-reserved");
    const empty = sel(sched, workerView({ id: "W-1" }), []);
    eq(empty.job, null, "C6 v1: empty queue -> no job");
    eq(empty.decision, "none-available", "C6 v1: empty queue decision is none-available");
  }

  // C7 legacy worker steals a job (not a decide) from another
  // owner — untargeted jobs + steals, never an owner-tagged decide.
  {
    const jobs = [jobView({ jobId: "j-foreign", targetSession: "L-B", priority: 3 })];
    const r = sel(sched, workerView({ id: "W-legacy", ownerSession: null }), jobs);
    eq(r.job?.jobId, "j-foreign", "C7 legacy: a legacy worker steals a job from another owner");
    eq(r.decision, "owner-steal", "C7 legacy: decision is owner-steal");
  }

  // C8 detectDeadOwners: lease expiry is the trigger, silence is
  // the threshold; a healthy owner is never a candidate.
  {
    const sig = (over: Partial<OwnerLivenessSignal> & { ownerSession: string }): OwnerLivenessSignal => ({
      ownerSession: over.ownerSession,
      lastSeenAt: over.lastSeenAt ?? null,
      runningJobs: over.runningJobs ?? 0,
      leaseExpiredRequeues: over.leaseExpiredRequeues ?? 0,
    });
    const c1 = detectDeadOwners([sig({ ownerSession: "L-dead", leaseExpiredRequeues: 1, lastSeenAt: null })], NOW);
    eq(c1.length, 1, "C8 dead: lease expiry + never seen -> candidate");
    eq(c1[0]?.ownerSession, "L-dead", "C8 dead: candidate names the owner");
    const c2 = detectDeadOwners([sig({ ownerSession: "L-old", leaseExpiredRequeues: 1, lastSeenAt: NOW - 400_000 })], NOW);
    eq(c2.length, 1, "C8 dead: lease expiry + last seen 400s ago (> 300s silence) -> candidate");
    const c3 = detectDeadOwners([sig({ ownerSession: "L-recent", leaseExpiredRequeues: 1, lastSeenAt: NOW - 100_000 })], NOW);
    eq(c3.length, 0, "C8 dead: lease expiry + last seen 100s ago (< 300s silence) -> not a candidate");
    const c4 = detectDeadOwners([sig({ ownerSession: "L-clean", leaseExpiredRequeues: 0, lastSeenAt: null })], NOW);
    eq(c4.length, 0, "C8 dead: no lease expiry -> not a candidate even when never seen");
    const c5 = detectDeadOwners(
      [sig({ ownerSession: "L-custom", leaseExpiredRequeues: 1, lastSeenAt: NOW - 90_000 })],
      NOW,
      { silenceMs: 60_000 },
    );
    eq(c5.length, 1, "C8 dead: custom silenceMs 60s flags a 90s silence");
    const c6 = detectDeadOwners(
      [sig({ ownerSession: "L-custom2", leaseExpiredRequeues: 1, lastSeenAt: NOW - 30_000 })],
      NOW,
      { silenceMs: 60_000 },
    );
    eq(c6.length, 0, "C8 dead: custom silenceMs 60s does not flag a 30s silence");
  }

  // C9 parsers + report + script builder.
  {
    const s = parseReassignSummary('{"ok":true,"runId":"r1","oldOwner":"L-old","newOwner":"L-new","retaggedQueued":2,"retaggedRunning":1,"decideRetagged":true,"pendingDecideJobId":"job-9"}');
    eq(s.runId, "r1", "C9 parse: runId");
    eq(s.retaggedQueued, 2, "C9 parse: retaggedQueued");
    eq(s.pendingDecideJobId, "job-9", "C9 parse: pendingDecideJobId");
    const s2 = parseReassignSummary('some log line\n{"ok":true,"runId":"r2","oldOwner":null,"newOwner":"L-new","retaggedQueued":0,"retaggedRunning":0,"decideRetagged":false,"pendingDecideJobId":null}\n');
    eq(s2.runId, "r2", "C9 parse: the JSON line is found among log lines");
    eq(s2.oldOwner, null, "C9 parse: oldOwner null survives");
    let threw = false;
    try {
      parseReassignSummary("no json here");
    } catch {
      threw = true;
    }
    check(threw, "C9 parse: no JSON line throws");
    threw = false;
    try {
      parseReassignSummary('{"ok":false,"runId":"r3","newOwner":"L-new","retaggedQueued":0,"retaggedRunning":0,"decideRetagged":false,"pendingDecideJobId":null}');
    } catch {
      threw = true;
    }
    check(threw, "C9 parse: ok false throws");
    threw = false;
    try {
      parseReassignSummary('{"ok":true,"runId":"r4","newOwner":"L-new","retaggedQueued":0,"retaggedRunning":0,"decideRetagged":false,"pendingDecideJobId":5}');
    } catch {
      threw = true;
    }
    check(threw, "C9 parse: non-string pendingDecideJobId throws");

    const rep = buildReassignReport({
      reassignId: "BRA-160-C9",
      verdict: "reassigned",
      dryRun: false,
      owner: "L-new",
      launchedBy: "director",
      cancelChecked: true,
      cancelled: false,
      targetRunId: "r1",
      oldOwner: "L-old",
      newOwner: "L-new",
      retaggedQueued: 2,
      retaggedRunning: 1,
      decideRetagged: false,
      pendingDecideJobId: null,
    });
    eq(rep.verdict, "reassigned", "C9 report: verdict reassigned");
    check(rep.notes.some((n) => n.includes("no pending decide")), "C9 report: no-decide is named in notes");
    check(rep.knownLimit === SCHEDULER_KNOWN_LIMIT, "C9 report: the known limit is carried verbatim");
    const rep2 = buildReassignReport({
      reassignId: "BRA-160-C9b",
      verdict: "reassigned",
      dryRun: false,
      owner: "L-new",
      cancelChecked: true,
      cancelled: false,
      targetRunId: "r1",
      oldOwner: "L-old",
      newOwner: "L-new",
      retaggedQueued: 0,
      retaggedRunning: 0,
      decideRetagged: true,
      pendingDecideJobId: "job-9",
    });
    check(rep2.notes.some((n) => n.includes("no queued or running jobs")), "C9 report: zero retagged is named in notes");

    const script = reassignScript({
      bunPath: BUN,
      scriptPath: REPO + "/apps/agentts/scripts/scheduler-reassign.ts",
      serverUrl: "http://127.0.0.1:18741",
      targetRunId: "run-x",
      newOwner: "L-new",
      outFile: "/tmp/out.json",
    });
    check(script.includes("--server"), "C9 script: --server flag");
    check(script.includes("--run"), "C9 script: --run flag");
    check(script.includes("--new-owner"), "C9 script: --new-owner flag");
    check(script.includes("--out"), "C9 script: --out flag");
    check(script.includes("scheduler-reassign.ts"), "C9 script: script path");
    check(script.includes("run-x"), "C9 script: target run id");
    eq(reassignErrorMessage(""), "(no output)", "C9 error: empty output");
    eq(reassignErrorMessage("ERROR boom\nsecond line"), "ERROR boom", "C9 error: first line only");
  }
}

// ------------------------------------------------------------------ §D
async function sectionD(): Promise<void> {
  // MARGIN hostile + cross-shift (BACKLOG 12740): a forced 1ms
  // server-up bound expires naming the bound and kills the child
  // (no orphan holding the port); the shipped bound is finite
  // >=120s and the real start comes up clean on the same port
  // after the killed hostile attempt.
  {
    let hostileErr = "";
    try { await startServer(1); } catch (e) { hostileErr = e instanceof Error ? e.message : String(e); }
    check(hostileErr.includes("within 1ms") && server === null, `MARGIN HOSTILE: forced 1ms server-up bound expires naming the bound, child killed, no orphan (err ${JSON.stringify(hostileErr)})`, "", "genuine");
  }
  await startServer();
  check(Number.isFinite(SERVER_UP_DEADLINE_MS) && SERVER_UP_DEADLINE_MS >= 120_000 && server !== null && typeof server.pid === "number" && server.pid > 0, `MARGIN CROSS-SHIFT: shipped bound finite >=120s (${SERVER_UP_DEADLINE_MS}ms) and the server comes up clean on the same port after the killed hostile attempt`, "", "genuine");
  // Dec 22 slice 5 hostile: external SIGKILL of the server child
  // is captured as kill-class (tagged), not a bare bound expiry;
  // then the server restarts clean for the rest of §D.
  {
    const victim = server as unknown as { kill: (sig: number) => void; exited: Promise<number> };
    victim.kill(9);
    await victim.exited;
    let killErr = "";
    try { await waitForServer(5_000); } catch (e) { killErr = e instanceof Error ? e.message : String(e); }
    check(killErr.includes(SERVER_KILL_CLASS_TAG) && killErr.includes("signal=SIGKILL"),
      `SERVER-KILL HOSTILE OK: SIGKILLed server child captured kill-class named (err ${JSON.stringify(killErr)})`, "", "genuine");
    server = null;
    await startServer();
    check(server !== null, `SERVER-KILL CROSS-SHIFT OK: server restarts clean after SIGKILL capture`, "", "genuine");
  }
  try {
    // The gate fixture workflow, written once here and reused by
    // the W1 setup (the target run parks at its gate, so its
    // registry entry persists) and by D-G. It lives in WORKDIR
    // (scratch) and imports src/agentts by absolute path — it is
    // test scaffolding, not a library workflow.
    const fixture = path.join(WORKDIR, "probe-gate.ts");
    fs.writeFileSync(
      fixture,
      [
        `import { gate } from "${ROOT}/src/agentts";`,
        "export interface ProbeGateInput { n: number }",
        "export interface ProbeGateOutput { held: boolean }",
        "export default function probeGate(input: ProbeGateInput): ProbeGateOutput {",
        '  const ans = gate({ question: "probe gate — approve?", options: ["approve", "reject"] });',
        "  return { held: ans.answer === \"approve\" };",
        "}",
        "",
      ].join("\n"),
    );

    // D5 FIRST: the serial-commit case needs an empty queue —
    // leftover queued jobs from earlier cases would be takeable
    // and pollute the "not takeable" assertion. A second
    // spec-"merge" job is not takeable while one runs; the
    // higher-priority merge is selected first once clear.
    {
      const low = await enqueue({ trapId: "m-low", spec: "merge", runId: rid("run-d5"), priority: 4 });
      const high = await enqueue({ trapId: "m-high", spec: "merge", runId: rid("run-d5"), priority: 2 });
      check(low.status === 200 && high.status === 200, "D5 serial: both merge jobs enqueue");
      const first = await getJob("W-s1", undefined, 0);
      eq(first.body?.job?.jobId, high.body.jobId, "D5 serial: the higher-priority merge is claimed first");
      const blocked = await getJob("W-s2", undefined, 0);
      eq(blocked.body?.job, null, "D5 serial: the second merge is not takeable while one runs");
      const done = await completeJob(high.body.jobId, "W-s1");
      eq(done.status, 200, "D5 serial: completing the running merge answers 200", JSON.stringify(done.body)?.slice(0, 200));
      // The affinity hold (2s) would keep the merge spec reserved
      // for W-s1 right after its completion — wait it out so the
      // claim proves the serial lock, not the hold.
      await sleep(2_200);
      const second = await getJob("W-s2", undefined, 0);
      eq(second.body?.job?.jobId, low.body.jobId, "D5 serial: once clear, the second merge is claimable");
    }

    // D1 decide owner-only over HTTP: a non-owner worker never
    // claims a decide; the owner does. The non-owner steals the
    // job instead (owner-preferred, not exclusive).
    {
      const d = await enqueue({ trapId: "trap-D1-decide", spec: "decide", isDecision: true, runId: rid("run-d1"), targetSession: "L-B", priority: 2 });
      check(d.status === 200 && d.body?.deduped !== true, "D1 decide: decide enqueues", JSON.stringify(d.body)?.slice(0, 200));
      const j = await enqueue({ trapId: "trap-D1-job", spec: "judge", runId: rid("run-d1"), targetSession: "L-B", priority: 3 });
      check(j.status === 200, "D1 decide: job enqueues");
      const nonOwner = await getJob("W-A", "L-A", 0);
      eq(nonOwner.body?.job?.jobId, j.body.jobId, "D1 decide: non-owner worker gets the job, not the decide");
      // The get-job response carries only the fields the worker
      // needs (no targetSession/isDecision) — the tag is asserted
      // via GET /jobs, which returns the full job objects.
      const jobsAfterSteal = await jobs();
      const stolen = (jobsAfterSteal.body?.jobs as any[] | undefined)?.find((x) => x.jobId === j.body.jobId);
      eq(stolen?.targetSession, "L-B", "D1 decide: the stolen job keeps its tag");
      eq(stolen?.status, "running", "D1 decide: the stolen job is running");
      eq(stolen?.workerId, "W-A", "D1 decide: the stolen job is assigned to the non-owner worker");
      const owner = await getJob("W-B", "L-B", 0);
      eq(owner.body?.job?.jobId, d.body.jobId, "D1 decide: the owner claims its decide");
      const jobsAfterClaim = await jobs();
      const claimed = (jobsAfterClaim.body?.jobs as any[] | undefined)?.find((x) => x.jobId === d.body.jobId);
      eq(claimed?.isDecision, true, "D1 decide: the claimed job is the decide");
      eq(claimed?.status, "running", "D1 decide: the decide is running");
      eq(claimed?.workerId, "W-B", "D1 decide: the decide is assigned to the owner worker");
    }

    // D2 owner idle: another looper claims a job/exec job (steal).
    // The owner never presented a worker; the pipeline does not
    // stall on it.
    {
      const j = await enqueue({ trapId: "trap-D2", spec: "judge", runId: rid("run-d2"), targetSession: "L-A", priority: 3 });
      check(j.status === 200, "D2 idle: job enqueues");
      const other = await getJob("W-C", "L-C", 0);
      eq(other.body?.job?.jobId, j.body.jobId, "D2 idle: another looper steals the idle owner's job");
    }

    // D-R dedup retag (2611dee1): a re-dispatch with the OLD tag
    // after reassignment adopts the deduped job with the NEW tag.
    {
      submitTargetRun(rid("run-bra160-R"), "owner-old", "owner-new");
      const e1 = await enqueue({ trapId: "trap-R", spec: "judge", runId: rid("run-bra160-R"), targetSession: "owner-old", priority: 3 });
      check(e1.body?.deduped !== true, "D-R dedup: first enqueue is not deduped");
      const jobR = e1.body?.jobId as string;
      check(typeof jobR === "string" && jobR !== "", "D-R dedup: first enqueue returns a job id");
      const r = await reassign(rid("run-bra160-R"), "owner-new");
      eq(r.status, 200, "D-R dedup: reassign answers 200", JSON.stringify(r.body)?.slice(0, 200));
      eq(r.body?.retaggedQueued, 1, "D-R dedup: one queued job retagged");
      eq(r.body?.oldOwner, "owner-old", "D-R dedup: old owner named");
      const e2 = await enqueue({ trapId: "trap-R", spec: "judge", runId: rid("run-bra160-R"), targetSession: "owner-old", priority: 3 });
      eq(e2.body?.deduped, true, "D-R dedup: re-enqueue with the STALE old tag dedupes");
      eq(e2.body?.jobId, jobR, "D-R dedup: the deduped re-enqueue adopts the same job");
      const all = await jobs();
      const job = (all.body?.jobs as any[] | undefined)?.find((x) => x.jobId === jobR);
      eq(job?.targetSession, "owner-new", "D-R dedup: the deduped job carries the NEW tag, not the stale one");
      const e3 = await enqueue({ trapId: "trap-R", spec: "judge", runId: rid("run-bra160-R"), targetSession: "owner-new", priority: 3 });
      eq(e3.body?.deduped, true, "D-R dedup: re-enqueue with the new tag also dedupes");
      eq(e3.body?.jobId, jobR, "D-R dedup: still the same job");
    }

    // D3 dead-owner trigger: a short lease expires on the owner's
    // claimed job, GET /owners shows leaseExpiredRequeues > 0,
    // detectDeadOwners flags the owner, POST /reassign-run succeeds
    // and the new owner's worker claims the job.
    {
      submitTargetRun(rid("run-bra160-D3"), "owner-dead", "owner-new3");
      const e = await enqueue({ trapId: "trap-D3", spec: "judge", runId: rid("run-bra160-D3"), targetSession: "owner-dead", priority: 2, leaseMs: 300 });
      check(e.status === 200, "D3 dead: job enqueues");
      const claim = await getJob("W-dead", "owner-dead", 0);
      eq(claim.body?.job?.jobId, e.body.jobId, "D3 dead: the dead owner's worker claims the job");
      // Poll GET /owners until the sweep has expired the lease
      // (the sweep runs every 1s + on every request; the lease is
      // 300ms, so this is fast — the poll is robustness, not a
      // fixed sleep).
      let signal: any = null;
      const deadline = Date.now() + LEASE_EXPIRY_POLL_DEADLINE_MS;
      while (Date.now() < deadline) {
        const o = await owners();
        signal = (o.body?.owners as any[] | undefined)?.find((x) => x.ownerSession === "owner-dead");
        if (signal && signal.leaseExpiredRequeues >= 1) break;
        await sleep(250);
      }
      check(!!signal && signal.leaseExpiredRequeues >= 1, "D3 dead: GET /owners shows leaseExpiredRequeues > 0 for the dead owner", JSON.stringify(signal)?.slice(0, 300));
      const candidates = detectDeadOwners(
        (await owners()).body.owners.map((o: any) => ({
          ownerSession: o.ownerSession,
          lastSeenAt: o.lastSeenAt,
          runningJobs: o.runningJobs,
          leaseExpiredRequeues: o.leaseExpiredRequeues,
        })),
        Date.now(),
        { silenceMs: 500 },
      );
      check(candidates.some((c) => c.ownerSession === "owner-dead"), "D3 dead: detectDeadOwners flags the owner with a short silence threshold");
      const r = await reassign(rid("run-bra160-D3"), "owner-new3");
      eq(r.status, 200, "D3 dead: reassign answers 200", JSON.stringify(r.body)?.slice(0, 200));
      const after = await getJob("W-new3", "owner-new3", 0);
      eq(after.body?.job?.jobId, e.body.jobId, "D3 dead: the new owner's worker claims the re-queued job");
      const jobsAfterReassign = await jobs();
      const retagged = (jobsAfterReassign.body?.jobs as any[] | undefined)?.find((x) => x.jobId === e.body.jobId);
      eq(retagged?.targetSession, "owner-new3", "D3 dead: the claimed job carries the new tag");
      // Complete it: the 300ms lease would otherwise expire again
      // and again, leaving a live priority-2 job that pollutes
      // later cases' selections (notably D-G's pool claim).
      const done3 = await completeJob(e.body.jobId, "W-new3");
      eq(done3.status, 200, "D3 dead: the new owner completes the claimed job", JSON.stringify(done3.body)?.slice(0, 200));
    }

    // D4 pending decide retagged (+ the no-decide case).
    {
      submitTargetRun(rid("run-bra160-D4"), "owner-old4", "owner-new4");
      const d = await enqueue({ trapId: "dec-D4", spec: "decide", isDecision: true, runId: rid("run-bra160-D4"), targetSession: "owner-old4", priority: 2 });
      check(d.status === 200, "D4 decide: decide enqueues");
      const r = await reassign(rid("run-bra160-D4"), "owner-new4");
      eq(r.status, 200, "D4 decide: reassign answers 200");
      eq(r.body?.decideRetagged, true, "D4 decide: decideRetagged is true");
      eq(r.body?.pendingDecideJobId, d.body.jobId, "D4 decide: pendingDecideJobId names the decide");
      submitTargetRun(rid("run-bra160-D4b"), "owner-old4b", "owner-new4b");
      const r2 = await reassign(rid("run-bra160-D4b"), "owner-new4b");
      eq(r2.status, 200, "D4 decide: no-decide reassign answers 200");
      eq(r2.body?.decideRetagged, false, "D4 decide: no pending decide -> decideRetagged false");
      eq(r2.body?.pendingDecideJobId, null, "D4 decide: no pending decide -> pendingDecideJobId null");
    }

    // W1 setup: the target run needs BOTH a queue entry and a
    // registry entry, so the workflow's reassign can be asserted
    // against both on disk. A run that completes or fails on its
    // FIRST slice has its registry entry DELETED (a terminal-first-
    // slice run deletes the entry; its attribution lives on the
    // queue entry) — so the target must SUSPEND: submit the probe-
    // gate fixture as the target run and drive it with --gates
    // hold, so it parks at its gate and its registry entry persists
    // (status suspended, owner old). The queue run also drives the
    // earlier queued target runs (D-R, D3, D4) — their assertions
    // already ran, and their inputs reassign themselves
    // idempotently.
    {
      const gInputFile = path.join(WORKDIR, "input-target-run-bra160-W1.json");
      fs.writeFileSync(gInputFile, JSON.stringify({ n: 1 }));
      const sub = cli([
        "run", fixture,
        "--run-id", rid("run-bra160-W1"),
        "--input-file", gInputFile,
        "--state-dir", STATE_DIR,
        "--adapter", "direct", "--clock", "real", "--gates", "hold",
        "--owner", "owner-oldW1", "--launched-by", "director",
      ]);
      check(sub.rc === 0, `W1 setup: target run submits (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
      const drive = cli(["queue", "run", "--state-dir", STATE_DIR, "--gates", "hold"]);
      check(drive.rc === 0, `W1 setup: queue run exits 0 (the target parks, the others complete) (got ${drive.rc}: ${(drive.out + drive.err).slice(0, 300)})`);
      const qe = queueEntry(STATE_DIR, rid("run-bra160-W1"));
      eq(qe?.status, "held", "W1 setup: the target's queue entry is held after the drive");
      eq(qe?.owner, "owner-oldW1", "W1 setup: the target's queue entry owner is the old owner");
      const reg = readJson(path.join(STATE_DIR, "runs", `${rid("run-bra160-W1")}.json`));
      check(!!reg, "W1 setup: the target has a registry entry after the drive");
      eq(reg?.owner, "owner-oldW1", "W1 setup: the target's registry entry owner is the old owner");
      eq(reg?.status, "suspended", "W1 setup: the target's registry entry is suspended");
    }

    // W1 reassign workflow happy path: drive through the CLI on
    // direct; the queue entry + registry entry owner == new on disk.
    let w1OutFile = "";
    {
      const e = await enqueue({ trapId: "trap-W1", spec: "judge", runId: rid("run-bra160-W1"), targetSession: "owner-oldW1", priority: 3 });
      check(e.status === 200, "W1 happy: job enqueues");
      const w1State = path.join(WORKDIR, "w1-state");
      const input = reassignInput({
        project: { stateDir: w1State },
        run: { reassignId: "BRA-160-W1", targetRunId: rid("run-bra160-W1"), newOwner: "owner-newW1", workDir: path.join(WORKDIR, "w1"), runId: rid("run-bra160-W1-wf") },
      });
      const res = driveReassign(rid("run-bra160-W1-wf"), input, w1State);
      eq(res?.verdict, "reassigned", "W1 happy: verdict reassigned", JSON.stringify(res)?.slice(0, 300));
      eq(res?.retaggedQueued, 1, "W1 happy: one queued job retagged");
      eq(res?.oldOwner, "owner-oldW1", "W1 happy: old owner named");
      eq(res?.newOwner, "owner-newW1", "W1 happy: new owner named");
      eq(res?.cancelChecked, true, "W1 happy: the cancel check ran");
      eq(res?.cancelled, false, "W1 happy: not cancelled");
      eq(queueEntry(STATE_DIR, rid("run-bra160-W1"))?.owner, "owner-newW1", "W1 happy: the queue entry owner is new on disk");
      const reg = readJson(path.join(STATE_DIR, "runs", `${rid("run-bra160-W1")}.json`));
      eq(reg?.owner, "owner-newW1", "W1 happy: the registry entry owner is new on disk");
      w1OutFile = path.join(WORKDIR, "w1", "reassign-response.json");
      const out = readJson(w1OutFile);
      check(!!out, "W1 happy: the full reassign response is on disk");
      eq(out?.runId, rid("run-bra160-W1"), "W1 happy: the response names the target run");
    }

    // W2 dry-run: the plan is clean and nothing was called.
    {
      submitTargetRun(rid("run-bra160-W2"), "owner-oldW2", "owner-newW2");
      const e = await enqueue({ trapId: "trap-W2", spec: "judge", runId: rid("run-bra160-W2"), targetSession: "owner-oldW2", priority: 3 });
      check(e.status === 200, "W2 dry-run: job enqueues");
      const w2State = path.join(WORKDIR, "w2-state");
      const input = reassignInput({
        project: { stateDir: w2State },
        run: { reassignId: "BRA-160-W2", targetRunId: rid("run-bra160-W2"), newOwner: "owner-newW2", workDir: path.join(WORKDIR, "w2"), dryRun: true, runId: rid("run-bra160-W2-wf") },
      });
      const res = driveReassign(rid("run-bra160-W2-wf"), input, w2State);
      eq(res?.verdict, "dry-run", "W2 dry-run: verdict dry-run", JSON.stringify(res)?.slice(0, 300));
      eq(res?.retaggedQueued, 0, "W2 dry-run: nothing retagged");
      const all = await jobs();
      const job = (all.body?.jobs as any[] | undefined)?.find((x) => x.jobId === e.body.jobId);
      eq(job?.targetSession, "owner-oldW2", "W2 dry-run: the job still carries the OLD tag — nothing was called");
      eq(queueEntry(STATE_DIR, rid("run-bra160-W2"))?.owner, "owner-oldW2", "W2 dry-run: the queue entry owner is unchanged");
      check(!fs.existsSync(path.join(WORKDIR, "w2", "reassign-response.json")), "W2 dry-run: no reassign response file — the script never ran");
    }

    // W3 owner missing: refuse loudly, writing nothing.
    {
      const w3State = path.join(WORKDIR, "w3-state");
      const input = reassignInput({
        project: { stateDir: w3State },
        run: { reassignId: "BRA-160-W3", targetRunId: rid("run-bra160-W2"), newOwner: "owner-newW2", workDir: path.join(WORKDIR, "w3") },
        top: { owner: "" },
      });
      const res = driveReassign(rid("run-bra160-W3-wf"), input, w3State);
      eq(res?.verdict, "failed", "W3 owner: verdict failed", JSON.stringify(res)?.slice(0, 300));
      check(
        (res?.notes as string[] | undefined)?.some((n) => n.includes("no owner")),
        "W3 owner: the failure names the missing owner",
      );
      check(!fs.existsSync(path.join(WORKDIR, "w3", "reassign-response.json")), "W3 owner: no reassign response file — nothing was called");
    }

    // W4 cancelled run: refuse before the reassign step, writing
    // nothing. The queue entry is seeded like test-bra251 case H:
    // a scratch state dir with a hand-crafted cancelled entry for
    // the workflow's own run id.
    {
      const cancelState = path.join(WORKDIR, "cancel-state");
      fs.mkdirSync(cancelState, { recursive: true });
      fs.writeFileSync(path.join(cancelState, "queue.json"), JSON.stringify([{ runId: rid("run-bra160-W4"), status: "cancelled" }]));
      const w4State = path.join(WORKDIR, "w4-state");
      const input = reassignInput({
        project: { stateDir: cancelState },
        run: { reassignId: "BRA-160-W4", targetRunId: rid("run-bra160-W2"), newOwner: "owner-newW2", workDir: path.join(WORKDIR, "w4"), runId: rid("run-bra160-W4") },
      });
      const res = driveReassign(rid("run-bra160-W4"), input, w4State);
      eq(res?.verdict, "failed", "W4 cancelled: verdict failed", JSON.stringify(res)?.slice(0, 300));
      eq(res?.cancelled, true, "W4 cancelled: cancelled is true");
      eq(res?.cancelChecked, true, "W4 cancelled: the cancel check ran");
      check(!fs.existsSync(path.join(WORKDIR, "w4", "reassign-response.json")), "W4 cancelled: no reassign response file — nothing was written");
    }

    // W5 run not found: the server refuses, the workflow reports
    // failed — and nothing was retagged.
    {
      const w5State = path.join(WORKDIR, "w5-state");
      const input = reassignInput({
        project: { stateDir: w5State },
        run: { reassignId: "BRA-160-W5", targetRunId: rid("run-bra160-nope"), newOwner: "owner-newW5", workDir: path.join(WORKDIR, "w5"), runId: rid("run-bra160-W5-wf") },
      });
      const res = driveReassign(rid("run-bra160-W5-wf"), input, w5State);
      eq(res?.verdict, "failed", "W5 not-found: verdict failed", JSON.stringify(res)?.slice(0, 300));
      check(
        (res?.notes as string[] | undefined)?.some((n) => n.includes("no run") || n.includes("not found")),
        "W5 not-found: the failure names the missing run",
      );
    }

    // W6/W6b are direct in-process calls, not downstream of any
    // leg: their FAILs stay genuine even if an earlier leg
    // exhausted kill-class.
    forceGenuine = true;
    // W6 null run: a direct call with run: null returns a failed
    // report naming the missing run object — no throw. The ids are
    // the honest empty (""), because there is no run to read them
    // from. No trap runs, so the direct call is safe in-process.
    {
      let threw: unknown = null;
      let res: Record<string, any> | null = null;
      try {
        res = reassignRun({
          project: { linearProject: "P-BRA-2", repo: REPO, stateDir: STATE_DIR, roster: {} },
          run: null,
          launchedBy: "director",
          owner: "owner-x",
        } as any) as unknown as Record<string, any>;
      } catch (e) {
        threw = e;
      }
      check(threw === null, "W6 null-run: no throw", threw ? String(threw) : "");
      eq(res?.verdict, "failed", "W6 null-run: verdict failed", JSON.stringify(res)?.slice(0, 300));
      check(
        (res?.notes as string[] | undefined)?.some((n) => n.includes("no run object")),
        "W6 null-run: the failure names the missing run object",
      );
      eq(res?.reassignId, "", "W6 null-run: reassignId is the honest empty");
      eq(res?.targetRunId, "", "W6 null-run: targetRunId is the honest empty");
      eq(res?.newOwner, "", "W6 null-run: newOwner is the honest empty");
      eq(res?.cancelChecked, false, "W6 null-run: the cancel check did not run");
    }

    // W6b refused input writes nothing: a run with workDir set but
    // serverUrl missing is refused, and the workDir is NOT created —
    // the mkdir moved after validation.
    {
      const w6bDir = path.join(WORKDIR, "w6b");
      const res = reassignRun({
        project: { linearProject: "P-BRA-2", repo: REPO, stateDir: STATE_DIR, roster: {} },
        run: { reassignId: "BRA-160-W6b", targetRunId: rid("run-bra160-W2"), newOwner: "owner-newW2", workDir: w6bDir },
        launchedBy: "director",
        owner: "owner-newW2",
      } as any) as unknown as Record<string, any>;
      eq(res?.verdict, "failed", "W6b refused: verdict failed", JSON.stringify(res)?.slice(0, 300));
      check(
        (res?.notes as string[] | undefined)?.some((n) => n.includes("no serverUrl")),
        "W6b refused: the failure names the missing serverUrl",
      );
      check(!fs.existsSync(w6bDir), "W6b refused: the workDir was NOT created — nothing was written");
    }
    forceGenuine = false;

    // D-G gate frees the thread: a gate-held run parks (held /
    // suspended); another run completes and a pool job is claimed
    // meanwhile. Reuses the fixture written at the top of §D.
    {
      const gState = path.join(WORKDIR, "g-state");
      const gInputFile = path.join(WORKDIR, "input-run-bra160-G.json");
      fs.writeFileSync(gInputFile, JSON.stringify({ n: 1 }));
      const sub = cli([
        "run", fixture,
        "--run-id", rid("run-bra160-G"),
        "--input-file", gInputFile,
        "--state-dir", gState,
        "--adapter", "direct", "--clock", "real", "--gates", "hold",
      ]);
      check(sub.rc === 0, `D-G gate: probe run submits (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 300)})`);
      const drive = cli(["queue", "run", "--state-dir", gState, "--gates", "hold"]);
      // The queue-run rc for a parked run is recorded, not
      // asserted here: the parked status below is the assertion.
      console.log(`D-G gate: queue run rc for the parked run: ${drive.rc}`);
      // The QUEUE entry status for a gate-held run is "held"; the
      // REGISTRY entry status is "suspended" (host.ts: the queue
      // entry's status set is queued|running|held|done|failed|
      // cancelled; the registry entry's is running|suspended|done|
      // failed).
      eq(queueEntry(gState, rid("run-bra160-G"))?.status, "held", "D-G gate: the gate-held run parks (queue entry held)");
      const gReg = readJson(path.join(gState, "runs", `${rid("run-bra160-G")}.json`));
      eq(gReg?.status, "suspended", "D-G gate: the gate-held run parks (registry entry suspended)");
      // Another run completes while the probe is parked.
      const g2State = path.join(WORKDIR, "g2-state");
      const input = reassignInput({
        project: { stateDir: g2State },
        run: { reassignId: "BRA-160-G2", targetRunId: rid("run-bra160-W2"), newOwner: "owner-newW2", workDir: path.join(WORKDIR, "g2"), dryRun: true },
      });
      const res = driveReassign(rid("run-bra160-G2-wf"), input, g2State);
      eq(res?.verdict, "dry-run", "D-G gate: another run completes while the probe is parked", JSON.stringify(res)?.slice(0, 300));
      // A pool job is claimed meanwhile.
      const e = await enqueue({ trapId: "trap-G", spec: "judge", runId: rid("run-g"), priority: 3 });
      check(e.status === 200, "D-G gate: pool job enqueues");
      // The affinity hold (2s): W-new3 completed a "judge" job in
      // D3, so a fresh "judge" job is held for W-new3 until the
      // hold expires — wait it out so the claim proves the pool
      // serves other runs, not the hold.
      await sleep(2_200);
      // Drain-to-fresh: earlier §D cases leave jobs in the shared
      // pool. Once §D runs past the 300s lease/aging threshold,
      // those leftovers are lease-requeued and aged ahead of the
      // fresh priority-3 job, so a single claim returns a leftover
      // instead of the fresh job (the D-G flake, BACKLOG heading
      // 6370). The property under test is that the fresh job is
      // claimed while the probe is parked, not that it is claimed
      // first — claim until the fresh job is reached, naming any
      // leftovers drained on failure.
      const drained: string[] = [];
      let claimedFresh = false;
      for (let attempt = 0; attempt < 32; attempt++) {
        const claim = await getJob("W-G", undefined, 0);
        const claimedId = claim.body?.job?.jobId as string | undefined;
        if (claimedId === undefined) break;
        if (claimedId === e.body.jobId) {
          claimedFresh = true;
          break;
        }
        drained.push(claimedId);
      }
      check(
        claimedFresh,
        "D-G gate: a pool job is claimed while the probe is parked",
        `fresh job ${JSON.stringify(e.body.jobId)} not claimed; drained leftovers ${JSON.stringify(drained)}`,
      );
    }

    // D6 stdout cap: the §D responses/summaries stay well under
    // ~60KB (the exec-trap stdout cap — Quality probe: 59,561 B passes,
    // 64,111 B crashes).
    {
      check(w1OutFile !== "", "D6 cap: W1 wrote its response file");
      if (w1OutFile && fs.existsSync(w1OutFile)) {
        const size = fs.statSync(w1OutFile).size;
        check(size < 60_000, `D6 cap: the W1 reassign response is ${size} bytes (< 60,000)`);
        check(size < 10_000, `D6 cap: the W1 reassign response is ${size} bytes (< 10,000 — one line would do)`);
      } else {
        fail("D6 cap: the W1 reassign response file is missing");
      }
      const all = await jobs();
      const size = JSON.stringify(all.body).length;
      check(size < 60_000, `D6 cap: the /jobs listing is ${size} bytes (< 60,000)`);
    }
  } finally {
    await stopServer();
  }
}

// Kill-class hostile + cross-shift (+2): sole-cause exhaustion
// exits 137, any genuine FAIL exits 1; recurrence raises the
// sustained headroom; section attempt >1 starts raised with fresh
// identities; sustain resets on a dip; a below-final-floor
// availability refuses by name instead of re-entering.
function killclassChecks(): void {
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
      serverStartDeathKind("SIGKILL", null) === "kill-class" &&
      serverStartDeathKind("SIGTERM", null) === "genuine" &&
      serverStartDeathKind(null, 1) === "genuine" &&
      serverStartDeathKind(null, null) === "genuine",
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
      sectionAttemptFrom("9", "") === 3 &&
      externalSigkillHeadroom(1, 2).floorBytes === repeatKill.floorBytes &&
      externalSigkillHeadroom(1, 2).sustainMs === repeatKill.sustainMs &&
      identitySuffixFor(1) === "" &&
      `run-d5${identitySuffixFor(2)}` === "run-d5-a2" &&
      `run-d1${identitySuffixFor(3)}` === "run-d1-a3" &&
      dipped.met && dipped.waitedMs >= 35 &&
      !belowFinal.met && belowFinal.floorBytes === repeatKill.finalFloorBytes,
    `KILLCLASS CROSS-SHIFT OK: section attempt >1 starts raised (env/suffix, bogus -> 1, capped 3), runId identities fresh (run-d5${identitySuffixFor(2)}), sustain resets on dip then passes (waited ${dipped.waitedMs}ms), available 2210082816B refuses at raised final floor ${belowFinal.floorBytes}B`,
  );
}

// ------------------------------------------------------------------ main
async function main(): Promise<void> {
  genuineScope(() => sectionA());
  sectionB();
  genuineScope(() => captureChecks());
  genuineScope(() => killclassChecks());
  genuineScope(() => sectionC());
  await sectionD();
  console.log(`bra160: ${passed} passed, ${failed} failed`);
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
  const msg = e instanceof Error ? e.message : String(e);
  console.error(`bra160: fatal: ${msg}`);
  // Server-start external SIGKILL (Dec 22 slice 5): record the
  // exhaustion so sole-cause (no genuine FAIL) exits 137 named.
  if (msg.includes(SERVER_KILL_CLASS_TAG)) {
    recordKillClassExhaustion(msg);
    FAILURE_KINDS.push("kill-class");
  }
  // A fatal throw downstream of a recorded kill-class exhaustion
  // with no genuine FAIL is still sole-cause kill-class; any
  // other fatal exits 1.
  const exitCode = soleKillClassExitCode(FAILURE_KINDS, KILL_CLASS_EXHAUSTIONS.length);
  if (exitCode === KILL_CLASS_EXIT_CODE) {
    console.error(
      `KILL-CLASS EXHAUSTION: sole failure cause is ${KILL_CLASS_EXHAUSTIONS.join(" ;; ")}; ` +
        `no genuine FAIL assertion — exiting ${KILL_CLASS_EXIT_CODE} for the section-level staged-headroom retry`,
    );
  }
  process.exit(exitCode);
});
