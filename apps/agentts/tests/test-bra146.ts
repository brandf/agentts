#!/usr/bin/env bun
/**
 * `agentts run` on direct refuses a workflow whose generic cannot
 * be extracted (Linear BRA-146).
 *
 * Extraction refusal had unit + integration-mock coverage plus the
 * `agentts check` CLI (tests/test-bra106.ts §D), but the submit-path
 * refusal — `agentts run` on direct refusing a workflow whose
 * generic cannot be extracted — was untested. The failure cases in
 * test-bra106.ts are mock/check only.
 *
 * The negative controls are the same scratch files as test-bra106
 * §D (a lib with judgeOne<X> calling job<JudgeIn<X>, Verdict>):
 *   A. Never-called generic: `agentts run` refuses with
 *      "unresolved type parameter X" — and no queue entry is
 *      created (the run never starts).
 *   B. Inferred call (no explicit type arguments): `agentts run`
 *      refuses with "explicit type arguments".
 *   C. Two instantiations of one spec with different types:
 *      `agentts run` refuses with "conflicting contracts for trap
 *      key `job:judge-one`".
 *   D. Positive control: the same instantiation twice extracts OK
 *      — `agentts check` passes (CHECK OK). It is check-only: a
 *      `run` would need a worker for the judge-one spec, which is
 *      unregistered, so the run path is out of scope here.
 *   E. Kill-class exhaustion signalling + recurrence-raised
 *      headroom: a CLI leg externally SIGKILLed on both attempts
 *      (or refused its retry by the headroom floor) while this
 *      lean parent survives used to exit rc1, so the section-level
 *      rc137 staged-headroom retry never engaged, and the old
 *      180s/1GiB wait could re-enter instantly inside the same
 *      load episode (the closure76 bra143 leg-B shape; bra146
 *      shares the rc1-bypass shape). When the sole failure cause
 *      is external-SIGKILL budget exhaustion or a headroom refusal
 *      (no genuine FAIL assertion), this section now exits 137 by
 *      name so the section retry engages; genuine FAILs still exit
 *      1 and never retry. The SIGKILL retry waits for 2GiB
 *      sustained 30s (final floor 2GiB, 600s bound, no descent
 *      into the episode); a repeat kill — or a section attempt
 *      >1 (AGENTTS_SECTION_ATTEMPT from the section retry, or the
 *      derived identity suffix) — raises to 3GiB sustained 60s
 *      with a 2.5GiB final floor. Expiry refuses the retry by
 *      name instead of proceeding below floor.
 *
 * Notes, stated plainly:
 * - The scratch lib imports the agentts module by absolute path
 *   (the test knows ROOT); a relative import cannot resolve from a
 *   temp dir — the same device as test-bra106 §D.
 * - AGENTTS_WORKER_SERVER points at a closed port: a Host's
 *   notifyEvent must never post test events to the production
 *   server (port 18741) — the BRA-133 lesson. The dead port fails
 *   fast and is swallowed.
 *
 *   bun tests/test-bra146.ts
 *   (run.sh sets DURABLETS_HOST and AGENTTS_DURABLETS_DIR and runs
 *   this in tier 1.)
 *   Exit 0 on PASS, 1 on any genuine mismatch, 137 only when the
 *   sole failure cause is kill-class exhaustion (section E).
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKDIR = process.env.BRA146_WORKDIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "bra146-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const STATE_DIR = path.join(WORKDIR, "state");
const SCRATCH = path.join(WORKDIR, "scratch");
fs.mkdirSync(SCRATCH, { recursive: true });
// notifyEvent must never reach the production server (BRA-133).
process.env.AGENTTS_WORKER_SERVER = "http://127.0.0.1:59999";

const FAILURES: string[] = [];
// Failure-cause accounting (section E): every FAIL is tagged
// genuine (an assertion about behaviour) or kill-class (a check
// downstream of an external-SIGKILL exhaustion / headroom
// refusal). Only an all-kill-class failure set with a recorded
// exhaustion may exit 137; any genuine FAIL pins exit 1.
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
// Sole-cause kill-class exit (section E): 137 iff there is at
// least one failure, every failure is kill-class, and an
// exhaustion/refusal was recorded. Anything else is 1 — a genuine
// FAIL must never be retried away by the section retry.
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
// — rotation 72 bra146 died exactly that way (ok 10, NEG
// MULTI-INSTANTIATION TEXT got empty, signal unrecorded; the capture gap BACKLOG 12391/12536
// never widened here). Capture signal+error+elapsed on every leg
// and name them in the failure detail — never a bare rc.
const CLI_TIMEOUT_MS = 900_000;
const CLI_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const OOM_RETRY_POLL_MS = 5_000;
// Recurrence-raised external-SIGKILL headroom (section E): the
// closure76 episode killed CLI children repeatedly with retry
// floors already met and instant waits, so a met floor alone is
// not evidence the episode ended. The first SIGKILL retry waits
// for 2GiB sustained 30s (final floor 2GiB, no descent into the
// episode, 600s bound); a repeat kill — or a section attempt
// >1, which is itself recurrence evidence — raises to 3GiB
// sustained 60s with a 2.5GiB final floor (600s bound). Expiry
// refuses the retry by name and the sole-cause exit hands the
// section to the section-level staged retry instead of burning
// more attempts inside the same episode.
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
// exports AGENTTS_SECTION_ATTEMPT; the derived identity suffix
// (-a2, -a3 on the workdir) is the fallback when the env marker
// is absent. Bogus values degrade to 1, never crash the section.
function sectionAttemptFrom(envValue: string | undefined, suffix: string): number {
  const fromEnv = Number.parseInt(envValue ?? "", 10);
  const fromSuffix = suffix.startsWith("-a") ? Number.parseInt(suffix.slice(2), 10) : 1;
  const attempt = Math.max(
    Number.isFinite(fromEnv) && fromEnv >= 1 ? fromEnv : 1,
    Number.isFinite(fromSuffix) && fromSuffix >= 1 ? fromSuffix : 1,
  );
  return Math.min(attempt, 3);
}
const WORKDIR_ATTEMPT_SUFFIX = path.basename(WORKDIR).match(/-a\d+$/)?.[0] ?? "";
const SECTION_ATTEMPT = sectionAttemptFrom(process.env.AGENTTS_SECTION_ATTEMPT, WORKDIR_ATTEMPT_SUFFIX);
if (SECTION_ATTEMPT > 1) {
  console.log(`bra146: section attempt ${SECTION_ATTEMPT} — external-SIGKILL retry headroom starts at the recurrence-raised requirement, identities namespaced -a${SECTION_ATTEMPT}`);
}
// Fresh identity per (leg, section attempt, retry): a retry never
// re-submits a settled/partial runId, and a section re-run never
// reuses a prior attempt's runId or state dir even when the
// workdir itself is carried across attempts.
function legIdentity(
  label: string,
  sectionAttempt: number,
  retry: boolean,
): { runId: string; stateDirName: string } {
  const suffix = `${sectionAttempt > 1 ? `-a${sectionAttempt}` : ""}${retry ? "-retry" : ""}`;
  return {
    runId: `bra146-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}${suffix}`,
    stateDirName: `state${suffix}`,
  };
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
interface HeadroomResult {
  waitedMs: number;
  met: boolean;
  floorBytes: number;
}
// Staged sustained-availability wait: try the floor, then (only
// when it exceeds the final floor) the final floor, each for an
// equal share of the bound; the floor must hold continuously for
// sustainMs and any dip resets the clock. A double-read confirm
// is not a window — instant waits at a met floor inside a
// killing episode are the failure this replaces. Never returns
// met below the final floor.
function waitForMemoryHeadroom(
  req: HeadroomRequirement,
  opts?: { available?: () => number; pollMs?: number },
): HeadroomResult {
  const available = opts?.available ?? availableMemoryBytes;
  const pollMs = opts?.pollMs ?? OOM_RETRY_POLL_MS;
  const floors = req.floorBytes <= req.finalFloorBytes
    ? [req.finalFloorBytes]
    : [req.floorBytes, req.finalFloorBytes];
  const perStageMs = Math.max(1, Math.ceil(req.deadlineMs / floors.length));
  const started = Date.now();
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
      if (now - stageStart >= perStageMs) break;
      Atomics.wait(
        new Int32Array(new SharedArrayBuffer(4)), 0, 0,
        Math.min(pollMs, Math.max(1, perStageMs - (now - stageStart))),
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
// signature, under a fresh per-attempt identity (legIdentity
// namespaces runId + state dir by section attempt and retry, so
// a retry never re-submits a settled/partial runId). The retry
// waits for the recurrence-raised sustained headroom; expiry
// refuses the retry by name instead of proceeding below floor.
// A second SIGKILL exhausts the budget with both kills named.
// Either exhaustion marks the leg kill-class (section E): its
// downstream checks are tagged kill-class, so a sole-cause
// failure set exits 137 for the section-level staged retry.
function cliWithRetry<T extends { result: CliResult }>(
  label: string,
  attempt: (retry: boolean) => T,
): { value: T; killClass: boolean } {
  const first = attempt(false);
  if (!isExternalSigkill(first.result)) return { value: first, killClass: false };
  const headroom = externalSigkillHeadroom(1, SECTION_ATTEMPT);
  console.log(
    `${label} RETRY: external SIGKILL (${cliFailureDetail(first.result)}); waiting for recurrence-raised ` +
      `headroom (floor ${headroom.floorBytes}B sustained ${headroom.sustainMs}ms, final floor ` +
      `${headroom.finalFloorBytes}B, bound ${headroom.deadlineMs}ms), then one retry under fresh identity`,
  );
  const wait = waitForMemoryHeadroom(headroom);
  if (!wait.met) {
    KILL_CLASS_EXHAUSTIONS.push(
      `${label} headroom refusal after external SIGKILL (final floor ${wait.floorBytes}B sustained ` +
        `${headroom.sustainMs}ms not met within bound ${headroom.deadlineMs}ms, waited ${wait.waitedMs}ms, ` +
        `available ${availableMemoryBytes()} bytes)`,
    );
    console.log(
      `${label} RETRY: headroom final floor ${wait.floorBytes}B sustained ${headroom.sustainMs}ms not met ` +
        `within bound ${headroom.deadlineMs}ms (waited ${wait.waitedMs}ms, available ` +
        `${availableMemoryBytes()} bytes) — retry refused below floor, leg fails by name`,
    );
    return { value: first, killClass: true };
  }
  console.log(
    `${label} RETRY: waited ${wait.waitedMs}ms for headroom (floor met ${wait.floorBytes}B sustained ` +
      `${headroom.sustainMs}ms, available ${availableMemoryBytes()} bytes); re-running under fresh identity`,
  );
  const second = attempt(true);
  if (isExternalSigkill(second.result)) {
    KILL_CLASS_EXHAUSTIONS.push(
      `${label} external-SIGKILL budget exhausted (first kill ${cliFailureDetail(first.result)}; ` +
        `second kill ${cliFailureDetail(second.result)})`,
    );
    console.log(`${label} RETRY: second external SIGKILL (${cliFailureDetail(second.result)}); first kill was (${cliFailureDetail(first.result)})`);
    return { value: second, killClass: true };
  }
  return { value: second, killClass: false };
}

// Hostile: the classifier retries the external SIGKILL only —
// every neighbouring death is pinned — and the failure detail
// names signal/error/elapsed/tails, never a bare rc.
{
  const base: CliResult = { rc: 1, out: "out-tail", err: "err-tail", signal: "SIGKILL", error: null, timeoutMs: CLI_TIMEOUT_MS, elapsedMs: 328_000 };
  const detail = cliFailureDetail(base);
  check(
    isExternalSigkill(base) &&
      !isExternalSigkill({ ...base, signal: "SIGTERM", error: "ETIMEDOUT: timed out", elapsedMs: CLI_TIMEOUT_MS }) &&
      !isExternalSigkill({ ...base, error: "ENOENT: spawn failed" }) &&
      !isExternalSigkill({ ...base, elapsedMs: CLI_TIMEOUT_MS }) &&
      !isExternalSigkill({ ...base, signal: null }) &&
      !isExternalSigkill({ ...base, rc: 0 }) &&
      Number.isFinite(CLI_TIMEOUT_MS) && CLI_TIMEOUT_MS >= 900_000 &&
      detail.includes("SIGKILL") && detail.includes("elapsed 328000ms") &&
      detail.includes("out-tail") && detail.includes("err-tail"),
    `CAPTURE OK: classifier retries external SIGKILL only, detail names signal/elapsed/tails (got ${detail})`,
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

// The scratch lib imports the agentts module by absolute path (the
// test knows ROOT); a relative import cannot resolve from a temp dir.
fs.writeFileSync(
  path.join(SCRATCH, "lib.ts"),
  `import { job } from "${ROOT}/src/agentts";\n` +
    `export interface JudgeIn<X> { item: X; n: number }\n` +
    `export interface Verdict { score: number }\n` +
    `export function judgeOne<X>(item: X, n: number): Verdict {\n` +
    `  return job<JudgeIn<X>, Verdict>({ spec: "judge-one", input: { item, n } });\n` +
    `}\n`,
);
function scratchWorkflow(name: string, body: string): string {
  const p = path.join(SCRATCH, name);
  fs.writeFileSync(p, body);
  return p;
}

/** `agentts run` on direct must refuse loudly, with the needle in
 * the output, and must not create a queue entry. */
function expectRunRefusal(label: string, workflow: string, input: unknown, needle: string): void {
  const { value: attempt, killClass } = cliWithRetry(label, (retry) => {
    const identity = legIdentity(label, SECTION_ATTEMPT, retry);
    const stateDir = path.join(WORKDIR, identity.stateDirName);
    const result = cli([
      "run", workflow, "--adapter", "direct", "--state-dir", stateDir,
      "--run-id", identity.runId, "--input", JSON.stringify(input),
    ]);
    return { result, runId: identity.runId, stateDir };
  });
  const r = attempt.result;
  const runId = attempt.runId;
  const text = `${r.out}\n${r.err}`;
  const kind: FailureKind = killClass ? "kill-class" : "genuine";
  check(r.rc !== 0, `${label} RC OK: agentts run exits non-zero (got ${r.rc}; ${cliFailureDetail(r)})`, kind);
  check(
    text.includes(needle),
    `${label} TEXT OK: refusal names the cause ("${needle}")${text.includes(needle) ? "" : ` — got: ${text.trim().split("\n").slice(-3).join(" | ").slice(0, 300)} (${cliFailureDetail(r)})`}`,
    kind,
  );
  check(
    !readQueue(attempt.stateDir).some((e) => e.runId === runId),
    `${label} CLEAN OK: no queue entry was created for the refused run`,
    kind,
  );
}

const wfNever = scratchWorkflow(
  "workflow-never.ts",
  `import { judgeOne } from "./lib";\n` +
    `export interface In { x: string }\n` +
    `export interface Out { ok: boolean }\n` +
    `export default function wf(input: In): Out { return { ok: true }; }\n`,
);
expectRunRefusal("NEG NEVER-CALLED", wfNever, { x: "a" }, "unresolved type parameter X");

const wfInfer = scratchWorkflow(
  "workflow-infer.ts",
  `import { judgeOne, type Verdict } from "./lib";\n` +
    `export interface WorkItem { text: string }\n` +
    `export interface In { item: WorkItem }\n` +
    `export interface Out { score: number }\n` +
    `export default function wf(input: In): Out {\n` +
    `  const v: Verdict = judgeOne(input.item, 3);\n` +
    `  return { score: v.score };\n` +
    `}\n`,
);
expectRunRefusal("NEG INFERRED", wfInfer, { item: { text: "hi" } }, "explicit type arguments");

const wfMulti = scratchWorkflow(
  "workflow-multi.ts",
  `import { judgeOne, type Verdict } from "./lib";\n` +
    `export interface WorkItem { text: string }\n` +
    `export interface OtherItem { n: number }\n` +
    `export interface In { a: WorkItem; b: OtherItem }\n` +
    `export interface Out { s1: number; s2: number }\n` +
    `export default function wf(input: In): Out {\n` +
    `  const v1: Verdict = judgeOne<WorkItem>(input.a, 1);\n` +
    `  const v2: Verdict = judgeOne<OtherItem>(input.b, 2);\n` +
    `  return { s1: v1.score, s2: v2.score };\n` +
    `}\n`,
);
expectRunRefusal("NEG MULTI-INSTANTIATION", wfMulti, { a: { text: "hi" }, b: { n: 1 } }, "conflicting contracts for trap key `job:judge-one`");

// ---------------------------------------------------------------- D. positive control (check only)
{
  const wfTwice = scratchWorkflow(
    "workflow-twice.ts",
    `import { judgeOne, type Verdict } from "./lib";\n` +
      `export interface WorkItem { text: string }\n` +
      `export interface In { a: WorkItem; b: WorkItem }\n` +
      `export interface Out { s1: number; s2: number }\n` +
      `export default function wf(input: In): Out {\n` +
      `  const v1: Verdict = judgeOne<WorkItem>(input.a, 1);\n` +
      `  const v2: Verdict = judgeOne<WorkItem>(input.b, 2);\n` +
      `  return { s1: v1.score, s2: v2.score };\n` +
      `}\n`,
  );
  const { value: attempt, killClass } = cliWithRetry("TWICE-SAME", (retry) => {
    const stateDir = path.join(WORKDIR, legIdentity("TWICE-SAME", SECTION_ATTEMPT, retry).stateDirName);
    return { result: cli(["check", wfTwice, "--state-dir", stateDir]), stateDir };
  });
  const r = attempt.result;
  check(
    r.rc === 0 && `${r.out}\n${r.err}`.includes("CHECK OK"),
    `TWICE-SAME OK: same instantiation twice passes agentts check (rc ${r.rc}; ${cliFailureDetail(r)})`,
    killClass ? "kill-class" : "genuine",
  );
  // Cross-shift: a fresh check process against the carried state
  // dir re-reads what the refusal legs left on disk and still
  // passes, so the positive control survives the writing process.
  const reread = cliWithRetry("TWICE-SAME CROSS-SHIFT", () => ({
    result: cli(["check", wfTwice, "--state-dir", attempt.stateDir]),
  }));
  check(
    reread.value.result.rc === 0 && `${reread.value.result.out}\n${reread.value.result.err}`.includes("CHECK OK"),
    `TWICE-SAME CROSS-SHIFT OK: fresh check process re-reads carried state and passes (rc ${reread.value.result.rc}; ${cliFailureDetail(reread.value.result)})`,
    reread.killClass ? "kill-class" : "genuine",
  );
}

// ---------------------------------------------------------------- E. kill-class signalling + recurrence-raised headroom
{
  // Hostile: sole-cause kill-class exhaustion exits 137 (the code
  // the section-level staged retry engages on); any genuine FAIL
  // mixed in, a genuine-only set, or kill-class tags with no
  // recorded exhaustion all exit 1 — a real failure must never be
  // retried away. Recurrence raises the requirement: the repeat
  // kill's floor/final-floor/sustain all exceed the first kill's,
  // whose sustain window alone forbids instant re-entry at a met
  // floor.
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
      repeatKill.floorBytes > firstKill.floorBytes &&
      repeatKill.finalFloorBytes > firstKill.finalFloorBytes &&
      repeatKill.sustainMs > firstKill.sustainMs &&
      instant.met && instant.waitedMs >= 35,
    `KILL-CLASS HOSTILE OK: sole-cause kill-class exhaustion exits ${KILL_CLASS_EXIT_CODE}, any genuine FAIL exits 1; repeat kill raises headroom ${firstKill.floorBytes}B/${firstKill.sustainMs}ms sustain -> ${repeatKill.floorBytes}B/${repeatKill.sustainMs}ms sustain (final floor ${repeatKill.finalFloorBytes}B, bound ${repeatKill.deadlineMs}ms), met floor still waits the sustain window (waited ${instant.waitedMs}ms)`,
  );
  // Cross-shift: a section attempt >1 starts at the raised
  // requirement (env marker or identity suffix, bogus degrades to
  // 1) with fresh runId/state identities, the sustain clock
  // resets on a dip and then passes, and the closure76 episode's
  // observed ~2.21GB available refuses at the raised final floor
  // instead of re-entering instantly.
  let reads = 0;
  const dipped = waitForMemoryHeadroom(
    { ...repeatKill, deadlineMs: 5_000, sustainMs: 40 },
    { available: () => (++reads === 3 ? 0 : repeatKill.floorBytes), pollMs: 1 },
  );
  const closure76Available = waitForMemoryHeadroom(
    { ...repeatKill, deadlineMs: 30, sustainMs: 5 },
    { available: () => 2_210_082_816, pollMs: 1 },
  );
  const attempt1 = legIdentity("NEG NEVER-CALLED", 1, false);
  const attempt2 = legIdentity("NEG NEVER-CALLED", 2, false);
  const attempt2Retry = legIdentity("NEG NEVER-CALLED", 2, true);
  check(
    sectionAttemptFrom("2", "") === 2 &&
      sectionAttemptFrom(undefined, "-a3") === 3 &&
      sectionAttemptFrom("bogus", "") === 1 &&
      externalSigkillHeadroom(1, 2).floorBytes === repeatKill.floorBytes &&
      externalSigkillHeadroom(1, 2).finalFloorBytes === repeatKill.finalFloorBytes &&
      externalSigkillHeadroom(1, 2).sustainMs === repeatKill.sustainMs &&
      attempt2.runId !== attempt1.runId &&
      attempt2.stateDirName !== attempt1.stateDirName &&
      attempt2Retry.runId !== attempt2.runId &&
      attempt2Retry.stateDirName !== attempt2.stateDirName &&
      dipped.met && dipped.waitedMs >= 35 &&
      !closure76Available.met && closure76Available.floorBytes === repeatKill.finalFloorBytes,
    `KILL-CLASS CROSS-SHIFT OK: section attempt >1 starts raised (env/suffix, bogus -> 1) with fresh identities (${attempt1.runId} -> ${attempt2.runId} -> ${attempt2Retry.runId}), sustain resets on dip then passes (waited ${dipped.waitedMs}ms), closure76 available 2210082816B refuses at raised final floor ${repeatKill.finalFloorBytes}B`,
  );
}

if (FAILURES.length) {
  const exitCode = soleKillClassExitCode(FAILURE_KINDS, KILL_CLASS_EXHAUSTIONS.length);
  console.log(`\ntest-bra146: ${FAILURES.length} FAILURE(S)`);
  if (exitCode === KILL_CLASS_EXIT_CODE) {
    console.log(
      `KILL-CLASS EXHAUSTION: sole failure cause is ${KILL_CLASS_EXHAUSTIONS.join(" ;; ")}; ` +
        `no genuine FAIL assertion — exiting ${KILL_CLASS_EXIT_CODE} for the section-level staged-headroom retry`,
    );
  }
  process.exit(exitCode);
}
console.log(
  "\nPASS bra146 agentts run refuses an unextractable generic on direct (never-called, inferred, and conflicting-instantiation cases all refuse loudly with the exact cause; the same instantiation twice checks green)",
);
