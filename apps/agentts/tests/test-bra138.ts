#!/usr/bin/env bun
/**
 * Plan-driven-work CLI e2e test (Linear BRA-138).
 *
 * `tests/test-bra117.ts` proves plan-driven-work through the Host API
 * (mock mirror + direct with real workers and held gates) but never
 * through the CLI: it has 0 `cli.ts` mentions. The only CLI run was
 * the ad-hoc `~/workspace/verify-bra117.ts`, which is not in
 * `run.sh`. This test commits the CLI procedure that script
 * documents — submit, gate hold, `deliver-gate`, execute, result,
 * all through `bun src/cli.ts` on the direct adapter — over the
 * same proof run test-bra117 drives in-process: the BRA-110 plan
 * (`tests/fixtures/plan-driven-work/bra110-plan-input.json`).
 *
 * What this proves, through the real usage path:
 *   A. Submit through the CLI returns a runId immediately
 *      (`RUN <runId>`, exit 0) and the run is queued, not driven.
 *   B. `queue run --gates hold` drives it to the human gate and
 *      stops: the queue entry is `held`, `result` prints
 *      GATE PENDING (rc 2), and the journal at the gate shows the
 *      plan loop ran (1 plan-draft, 2 aggregates, 1 fix, 4 decide,
 *      1 gate) with the approved plan reconstructible.
 *   C. `deliver-gate` with `{"answer":"approve"}` through the CLI
 *      is accepted, and a second `queue run` drives the run to
 *      `done` — the result JSON is the plan output (2 loops,
 *      converged at 0.98, 3 phases executed in order, 3 deferred,
 *      3 phase reviews, commit ran) with real evidence, not canned
 *      text, and real effects on disk (baseline.txt,
 *      delivery-record.txt).
 *   D. Frozen == executed, proven from the journal: the journaled
 *      approved plan equals the result's plan, exactly one trap
 *      executed each approved phase, no trap executed a deferred
 *      phase, the gate precedes the phase reviews and the commit,
 *      and the phase reviews ran as child runs with their own
 *      journals.
 *
 * Notes, stated plainly:
 * - A throwaway worker server runs on a random port and
 *   AGENTTS_WORKER_SERVER points at it before any submit: a
 *   Host's notifyEvent posts to the default port 18741 otherwise
 *   — the production server — and test events must never land
 *   there (BRA-133).
 * - The journal is read through a read-only in-process Host over
 *   the same state dir (construction drives nothing); the run
 *   itself is driven only by CLI subprocesses.
 * - The plan's job workers are real worker processes spawned by
 *   the direct adapter, exactly as in test-bra117's direct run.
 *
 *   DURABLETS_HOST=<built C host> AGENTTS_DURABLETS_DIR=<durablets>
 *   bun tests/test-bra138.ts
 *   (run.sh sets DURABLETS_HOST and AGENTTS_DURABLETS_DIR and runs
 *   this in tier 1.)
 *   Exit 0 on PASS, 1 on any genuine mismatch, 137 only when the
 *   sole failure cause is kill-class exhaustion (below).
 *
 * Kill-class widening (rc137 class): a CLI child externally
 * SIGKILLed past its retry budget (or a headroom refusal) used
 * to exit rc1, bypassing the section-level rc137 staged-headroom
 * retry. Now failure causes are accounted: sole-cause external-
 * SIGKILL exhaustion / headroom refusal exits 137 named
 * KILL-CLASS EXHAUSTION; any genuine FAIL exits 1. Retry headroom
 * is recurrence-raised and sustained (level 1: 2GiB/30s; level
 * 2+: 3GiB floor, 2.5GiB final floor, 60s; 600s bound, dip
 * resets, refusal by name, never below the final floor), and a
 * section attempt >1 (AGENTTS_SECTION_ATTEMPT, fallback identity
 * suffix) starts raised with fresh identities.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import { Host } from "../src/host";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const WORKFLOW = path.join(ROOT, "workflows", "library", "plan-driven-work.ts");
const FIXTURES = path.join(ROOT, "tests", "fixtures", "plan-driven-work");
const WORKDIR = process.env.BRA138_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bra138-"));
fs.mkdirSync(WORKDIR, { recursive: true });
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
// historical names; attempt >1 namespaces runId/state/outDir so
// a killed attempt's durable state is quarantined, never resumed
// blindly by the section retry.
function identitySuffixFor(attempt: number): string {
  return attempt > 1 ? `-a${attempt}` : "";
}
const IDENTITY_SUFFIX = identitySuffixFor(SECTION_ATTEMPT);
if (SECTION_ATTEMPT > 1) {
  console.log(`bra138: section attempt ${SECTION_ATTEMPT} — external-SIGKILL retry headroom starts at the recurrence-raised requirement, identities namespaced ${IDENTITY_SUFFIX}`);
}
const STATE_DIR = path.join(WORKDIR, `state${IDENTITY_SUFFIX}`);
fs.mkdirSync(STATE_DIR, { recursive: true });
const PORT = 21000 + Math.floor(Math.random() * 8000);
const SERVER_URL = `http://127.0.0.1:${PORT}`;
// Point this process's notifyEvent (and every CLI subprocess's) at
// the TEST server: the default port is the production server.
process.env.AGENTTS_WORKER_SERVER = SERVER_URL;

const BUN = "/opt/hatch-image/bin/bun";
const RUN_ID = `run-bra138-plan${IDENTITY_SUFFIX}`;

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
// Once a leg exhausts/refuses kill-class, every downstream flow
// check fails (if it fails) because the flow never completed,
// not because behaviour mismatched — tag those kill-class. The
// hostile/capture/killclass checks stay genuine: they must pass
// even inside a killing episode.
let killClassFlow = false;
function flowCheck(cond: boolean, msg: string): void {
  check(cond, msg, killClassFlow ? "kill-class" : "genuine");
}
const KILL_CLASS_EXIT_CODE = 137;
function soleKillClassExitCode(kinds: FailureKind[], exhaustions: number): number {
  return kinds.length > 0 && exhaustions > 0 && kinds.every((k) => k === "kill-class")
    ? KILL_CLASS_EXIT_CODE
    : 1;
}
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);

// CLI legs run under a named finite bound with full death capture:
// a spawnSync signal kill leaves status null and often empty
// stdout/stderr, so rc alone collapses an external SIGKILL (the
// OOM/load class, BACKLOG 12521) into a bare rc1 with no evidence
// (rotation 70 drive2). Capture signal+error+elapsed on every leg
// and name them in every failure detail — never a bare rc.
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
// final floor (the old retry-anyway-on-deadline is removed).
// Refusal/exhaustion is kill-class (exit 137 sole-cause),
// handing the section to the section-level retry.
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
function cli(args: string[], timeoutMs: number = CLI_TIMEOUT_MS): CliResult {
  const started = Date.now();
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
    timeout: timeoutMs,
    maxBuffer: CLI_MAX_BUFFER_BYTES,
  });
  return {
    rc: r.status ?? 1,
    out: r.stdout ?? "",
    err: r.stderr ?? "",
    signal: r.signal ?? null,
    error: r.error ? `${(r.error as NodeJS.ErrnoException).code ?? "error"}: ${r.error.message}` : null,
    timeoutMs,
    elapsedMs: Date.now() - started,
  };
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
// Drive legs (`queue run`, the product's resume path) and
// read-only `result` legs retry exactly once on the external-
// SIGKILL signature, resuming the same run identity from the
// durable journal/state — the killed drive's partial progress is
// the resume point, not poison. Mutating legs (submit,
// deliver-gate) share the one run/state identity across A-D, so
// a per-leg fresh-identity quarantine (the bra144 shape) would
// break the flow, and a blind re-submit/re-deliver could double
// the mutation: their budget is the single attempt, an external
// SIGKILL records kill-class exhaustion immediately, and the
// section-level retry re-runs the whole section under fresh
// identities. A second SIGKILL fails the leg with both kills
// named. Exhaustion/refusal sets killClassFlow for downstream
// tagging and returns killClass true.
function cliLeg(
  label: string,
  args: string[],
  mode: "retry" | "single",
): { result: CliResult; killClass: boolean } {
  const first = cli(args);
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
  console.log(`${label} RETRY: external SIGKILL (${cliFailureDetail(first)}); waiting for sustained memory headroom (floor ${headroom.floorBytes}B, final floor ${headroom.finalFloorBytes}B, sustain ${headroom.sustainMs}ms, bound ${headroom.deadlineMs}ms), then one retry resuming ${RUN_ID}`);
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
  const second = cli(args);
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

const SERVER_UP_DEADLINE_MS = 120_000;
async function waitForServer(url: string, deadlineMs: number): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error(`bra138 server did not come up within ${deadlineMs}ms`);
    await sleep(50);
  }
}
let server: Subprocess | null = null;
async function startServer(): Promise<void> {
  server = spawn([BUN, path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", STATE_DIR, "--port", String(PORT)], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env },
  });
  await waitForServer(SERVER_URL, SERVER_UP_DEADLINE_MS);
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

function readQueue(): any[] {
  const p = path.join(STATE_DIR, "queue.json");
  if (!fs.existsSync(p)) return [];
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return [];
  }
}
function queueStatus(runId: string): string | null {
  return readQueue().find((e) => e.runId === runId)?.status ?? null;
}

/** Order-insensitive deep equality for JSON values (copied from
 * test-bra117.ts — the journaled phase and the approved plan's
 * phase may list keys in different orders). */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== (b as unknown[]).length) return false;
    return a.every((v, i) => deepEqual(v, (b as unknown[])[i]));
  }
  const ak = Object.keys(a).sort();
  const bk = Object.keys(b as Record<string, unknown>).sort();
  if (ak.length !== bk.length) return false;
  return ak.every(
    (k, i) =>
      k === bk[i] &&
      deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

function unwrapResult(e: any): unknown {
  const r = e?.result;
  if (r !== null && typeof r === "object" && !Array.isArray(r) && "value" in r) return r.value;
  return r;
}

/** Read-only journal access through an in-process Host over the
 * same state dir. Constructing a Host drives nothing — the run is
 * driven only by CLI subprocesses. */
function readHost(): Host {
  return new Host({ stateDir: STATE_DIR });
}

function allEvents(host: Host, runId: string): any[] {
  const events = host.journal(runId);
  const out = [...events];
  for (const e of events) {
    if (e.event === "fork" && Array.isArray(e.childRuns)) {
      for (const child of e.childRuns) out.push(...host.journal(child));
    }
  }
  return out;
}

function trapCounts(journal: any[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const e of journal) {
    if (e.event === "trap") {
      const key = e.type === "job" ? `job:${e.arg?.spec ?? "?"}` : e.type;
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return counts;
}

function approvedPlanFromJournal(journal: any[]): any | null {
  const plans: any[] = [];
  for (const e of journal) {
    if (e.event !== "trap-dispatched" && e.event !== "trap-result") continue;
    const v = unwrapResult(e);
    if (v !== null && typeof v === "object" && Array.isArray((v as any).phases) && typeof (v as any).request === "string") {
      plans.push(v);
    }
  }
  return plans.length ? plans[plans.length - 1] : null;
}

function loadInput(outDir: string): string {
  const raw = fs.readFileSync(path.join(FIXTURES, "bra110-plan-input.json"), "utf8");
  const resolved = raw.replaceAll("__OUTDIR__", outDir);
  const p = path.join(WORKDIR, `bra110-plan-input${IDENTITY_SUFFIX}.json`);
  fs.writeFileSync(p, resolved);
  return p;
}

function seedOutbox(outDir: string): void {
  fs.mkdirSync(path.join(outDir, "outbox"), { recursive: true });
  for (const n of ["delivery-run-001.json", "delivery-run-002.json", "delivery-run-003.json"]) {
    fs.writeFileSync(path.join(outDir, "outbox", n), JSON.stringify({ run: n }) + "\n");
  }
}

async function main(): Promise<number> {
  // Hostile: bound finite/generous; forced short bound names itself.
  check(Number.isFinite(SERVER_UP_DEADLINE_MS) && SERVER_UP_DEADLINE_MS >= 120_000, `MARGIN OK: server-up bound finite >=120s (got ${SERVER_UP_DEADLINE_MS}ms)`);
  let hostileMsg = "";
  try { await waitForServer("http://127.0.0.1:1", 1); } catch (e) { hostileMsg = String(e); }
  check(hostileMsg.includes("within 1ms"), `MARGIN OK: forced 1ms bound fails naming bound (got ${hostileMsg})`);
  // Hostile: external-SIGKILL classifier pins every neighbouring
  // death; failure detail names signal/error/elapsed/tails.
  {
    const base: CliResult = { rc: 1, out: "out-tail", err: "err-tail", signal: "SIGKILL", error: null, timeoutMs: CLI_TIMEOUT_MS, elapsedMs: 140_000 };
    const detail = cliFailureDetail(base);
    check(
      isExternalSigkill(base) &&
        !isExternalSigkill({ ...base, signal: "SIGTERM", error: "ETIMEDOUT: timed out", elapsedMs: CLI_TIMEOUT_MS }) &&
        !isExternalSigkill({ ...base, error: "ENOENT: spawn failed" }) &&
        !isExternalSigkill({ ...base, elapsedMs: CLI_TIMEOUT_MS }) &&
        !isExternalSigkill({ ...base, signal: null }) &&
        !isExternalSigkill({ ...base, rc: 0 }) &&
        Number.isFinite(CLI_TIMEOUT_MS) && CLI_TIMEOUT_MS >= 900_000 &&
        detail.includes("SIGKILL") && detail.includes("elapsed 140000ms") &&
        detail.includes("out-tail") && detail.includes("err-tail"),
      `CAPTURE OK: classifier retries external SIGKILL only, detail names signal/elapsed/tails (got ${detail})`,
    );
  }
  await startServer();
  try {
    const outDir = path.join(WORKDIR, `bra110${IDENTITY_SUFFIX}`);
    seedOutbox(outDir);
    const inputFile = loadInput(outDir);

    // A. Submit through the CLI.
    console.log("\n=== A. CLI submit ===");
    const sub = cliLeg("SUBMIT", ["run", WORKFLOW, "--run-id", RUN_ID, "--adapter", "direct", "--input-file", inputFile, "--state-dir", STATE_DIR, "--gates", "hold"], "single").result;
    flowCheck(sub.rc === 0, `SUBMIT OK: CLI run exits 0 (${cliFailureDetail(sub)})`);
    flowCheck(sub.out.includes(`RUN ${RUN_ID}`), `SUBMIT OK: submit prints RUN ${RUN_ID} (got ${JSON.stringify(sub.out.slice(0, 120))})`);
    flowCheck(queueStatus(RUN_ID) !== null, `SUBMIT OK: run ${RUN_ID} is queued (got ${queueStatus(RUN_ID) ?? "missing"})`);

    // B. Drive to the gate.
    console.log("\n=== B. queue run holds at the human gate ===");
    const drive1 = cliLeg("GATE", ["queue", "run", "--state-dir", STATE_DIR, "--gates", "hold"], "retry").result;
    flowCheck(drive1.rc === 0, `GATE OK: first queue run exits 0 (${cliFailureDetail(drive1)})`);
    flowCheck(queueStatus(RUN_ID) === "held", `GATE OK: run held at the human gate (got ${queueStatus(RUN_ID) ?? "missing"})`);
    const pending = cliLeg("PENDING", ["result", RUN_ID, "--state-dir", STATE_DIR], "retry").result;
    flowCheck(pending.rc === 2 && pending.out.includes("GATE PENDING"), `GATE OK: result on the held run prints GATE PENDING with rc 2 (got rc ${pending.rc})`);
    {
      const host = readHost();
      const journal = host.journal(RUN_ID);
      const counts = trapCounts(journal);
      flowCheck(counts["job:plan-draft"] === 1, `GATE OK: 1 plan-draft trap (got ${counts["job:plan-draft"]})`);
      flowCheck(counts["job:aggregate"] === 2, `GATE OK: 2 aggregate traps — plan loop ran 2 loops (got ${counts["job:aggregate"]})`);
      flowCheck(counts["job:fix"] === 1, `GATE OK: 1 fix trap — only loop 1 needed fixes (got ${counts["job:fix"]})`);
      flowCheck(counts["decide"] === 4, `GATE OK: 4 decide traps — revise + converged per loop (got ${counts["decide"]})`);
      flowCheck(counts["gate"] === 1, `GATE OK: 1 gate trap (got ${counts["gate"]})`);
      const plan = approvedPlanFromJournal(journal);
      flowCheck(plan !== null, "GATE OK: approved plan reconstructible from the journal");
      if (plan) {
        flowCheck(plan.revisions === 1, `GATE OK: plan revised once (got ${plan.revisions})`);
        flowCheck(Array.isArray(plan.reviewPoints) && plan.reviewPoints.length === 6, `GATE OK: fix added 6 review points (got ${plan.reviewPoints?.length})`);
        flowCheck(plan.phases.length === 6, `GATE OK: plan has 6 phases (got ${plan.phases.length})`);
      }
    }

    // C. Approve at the gate, drive to completion.
    console.log("\n=== C. deliver-gate approve, drive to done ===");
    const ans = cliLeg("APPROVE", ["deliver-gate", RUN_ID, '{"answer":"approve"}', "--state-dir", STATE_DIR, "--adapter", "direct", "--gates", "hold"], "single").result;
    flowCheck(ans.rc === 0, `APPROVE OK: deliver-gate exits 0 (${cliFailureDetail(ans)})`);
    flowCheck(ans.out.includes("gate answer delivered"), `APPROVE OK: deliver-gate confirms the answer (got ${JSON.stringify(ans.out.slice(0, 120))})`);
    const drive2 = cliLeg("DONE", ["queue", "run", "--state-dir", STATE_DIR, "--gates", "hold"], "retry").result;
    flowCheck(drive2.rc === 0, `DONE OK: second queue run exits 0 (${cliFailureDetail(drive2)})`);
    flowCheck(queueStatus(RUN_ID) === "done", `DONE OK: run done after the gate answer (got ${queueStatus(RUN_ID) ?? "missing"})`);
    const res = cliLeg("RESULT", ["result", RUN_ID, "--state-dir", STATE_DIR], "retry").result;
    flowCheck(res.rc === 0, `DONE OK: result exits 0 (${cliFailureDetail(res)})`);
    let out: any = null;
    try {
      out = JSON.parse(res.out);
    } catch {
      fail(`DONE OK: result prints parseable JSON (got ${JSON.stringify(res.out.slice(0, 200))})`, killClassFlow ? "kill-class" : "genuine");
    }
    if (out) {
      flowCheck(out.planLoops === 2, `DONE OK: plan loop converged in 2 loops (got ${out.planLoops})`);
      flowCheck(out.planConverged === true, `DONE OK: plan converged (got ${out.planConverged})`);
      flowCheck(out.planFinalMeanScore === 0.98, `DONE OK: plan final mean score 0.98 (got ${out.planFinalMeanScore})`);
      flowCheck(out.gateRounds === 1, `DONE OK: approved on the first gate round (got ${out.gateRounds})`);
      flowCheck(
        JSON.stringify(out.executed.map((r: any) => r.phase)) === JSON.stringify(["survey-outbox", "record-baseline", "summarize-baseline"]),
        `DONE OK: 3 phases executed, in order (got ${JSON.stringify(out.executed.map((r: any) => r.phase))})`,
      );
      flowCheck(
        JSON.stringify(out.deferred) === JSON.stringify(["submit-production-run", "drive-and-verify-delivery", "record-delivery"]),
        `DONE OK: 3 production phases deferred (got ${JSON.stringify(out.deferred)})`,
      );
      flowCheck(out.phaseReviews.length === 3, `DONE OK: 3 phase reviews (got ${out.phaseReviews.length})`);
      for (const r of out.phaseReviews) {
        flowCheck(r.loops === 1 && r.converged === true && r.finalMeanScore === 0.98, `DONE OK: phase review ${r.phase} converged in 1 loop at 0.98 (got ${JSON.stringify(r)})`);
      }
      flowCheck(out.committed === true, `DONE OK: commit step ran (got ${out.committed})`);
      const survey = out.executed.find((r: any) => r.phase === "survey-outbox");
      flowCheck(
        survey?.evidence?.includes("delivery-run-001.json") && survey?.evidence?.includes("delivery-run-003.json"),
        `DONE OK: survey evidence lists the seeded delivery records (${JSON.stringify(survey?.evidence)})`,
      );
      const baseline = out.executed.find((r: any) => r.phase === "record-baseline");
      flowCheck(baseline?.evidence === "baseline written", `DONE OK: baseline evidence is the real command output (${JSON.stringify(baseline?.evidence)})`);
      const summary = out.executed.find((r: any) => r.phase === "summarize-baseline");
      flowCheck(
        (summary?.evidence ?? "").includes("survey-outbox: ok") && (summary?.evidence ?? "").includes("record-baseline: ok") && (summary?.evidence ?? "").includes("Content hash"),
        `DONE OK: agent phase evidence summarizes the real prior results (${JSON.stringify(summary?.evidence)?.slice(0, 160)})`,
      );
      flowCheck(fs.existsSync(path.join(outDir, "baseline.txt")), "DONE OK: baseline.txt written");
      if (fs.existsSync(path.join(outDir, "baseline.txt"))) {
        const b = fs.readFileSync(path.join(outDir, "baseline.txt"), "utf8");
        flowCheck(b.includes("delivery-run-001.json") && b.includes("delivery-run-003.json"), "DONE OK: baseline.txt carries the outbox listing");
      }
      flowCheck(fs.existsSync(path.join(outDir, "delivery-record.txt")), "DONE OK: delivery-record.txt written (commit leg)");
      if (fs.existsSync(path.join(outDir, "delivery-record.txt"))) {
        flowCheck(
          fs.readFileSync(path.join(outDir, "delivery-record.txt"), "utf8").includes("3 executed, 3 deferred"),
          "DONE OK: delivery record names the executed/deferred counts",
        );
      }
    }

    // D. Frozen == executed, from the journal.
    console.log("\n=== D. frozen == executed (journal) ===");
    if (out) {
      const host = readHost();
      const journal = host.journal(RUN_ID);
      const approved = approvedPlanFromJournal(journal);
      flowCheck(approved !== null, "FROZEN OK: approved plan reconstructible after completion");
      if (approved) {
        flowCheck(deepEqual(approved, out.plan), "FROZEN OK: journaled approved plan equals the result's plan");
        const events = allEvents(host, RUN_ID);
        const executedPhases = approved.phases.filter((p: any) => !out.deferred.includes(p.name));
        flowCheck(executedPhases.length === 3, `FROZEN OK: 3 executed phases in the approved plan (got ${executedPhases.length})`);
        for (const phase of executedPhases) {
          if (phase.kind === "command") {
            const match = events.filter(
              (e: any) =>
                e.event === "trap" && e.type === "exec" && e.arg?.cmd === phase.command && deepEqual(e.arg?.args ?? [], phase.args ?? []),
            );
            flowCheck(match.length === 1, `FROZEN OK: exactly 1 exec trap for command phase "${phase.name}" (got ${match.length})`);
          } else {
            const match = events.filter(
              (e: any) => e.event === "trap" && e.type === "job" && e.arg?.spec === "plan-phase" && deepEqual(e.arg?.input?.phase, phase),
            );
            flowCheck(match.length === 1, `FROZEN OK: exactly 1 plan-phase trap carrying the approved phase "${phase.name}" (got ${match.length})`);
          }
        }
        for (const name of out.deferred) {
          const phase = approved.phases.find((p: any) => p.name === name);
          const match = events.filter(
            (e: any) =>
              e.event === "trap" &&
              ((e.type === "job" && e.arg?.spec === "plan-phase" && e.arg?.input?.phase?.name === name) ||
                (e.type === "exec" && phase?.kind === "command" && e.arg?.cmd === phase.command && deepEqual(e.arg?.args ?? [], phase.args ?? []))),
          );
          flowCheck(match.length === 0, `FROZEN OK: no trap executed deferred phase "${name}" (got ${match.length})`);
        }
        const gateIdx = journal.findIndex((e: any) => e.event === "trap" && e.type === "gate");
        const firstRunIdx = journal.findIndex((e: any) => e.event === "trap" && e.type === "run");
        const commitIdx = journal.findIndex(
          (e: any) => e.event === "trap" && e.type === "exec" && JSON.stringify(e.arg?.args ?? []).includes("delivery-record.txt"),
        );
        flowCheck(gateIdx >= 0 && firstRunIdx > gateIdx, `FROZEN OK: gate trap precedes the phase reviews (gate ${gateIdx}, first run ${firstRunIdx})`);
        flowCheck(gateIdx >= 0 && commitIdx > gateIdx, `FROZEN OK: gate trap precedes the commit (gate ${gateIdx}, commit ${commitIdx})`);
        const runTrapEvents = journal.filter((e: any) => e.event === "trap" && e.type === "run");
        flowCheck(runTrapEvents.length === 3, `FROZEN OK: 3 run traps (phase reviews as child runs, got ${runTrapEvents.length})`);
        for (const t of runTrapEvents) {
          const cj = host.journal(`${t.trapId}/child`);
          const cc = trapCounts(cj);
          flowCheck(
            (cc["job:aggregate"] ?? 0) === 1 && (cc["decide"] ?? 0) === 2,
            `FROZEN OK: child ${t.trapId}/child ran its own review loop (aggregate ${cc["job:aggregate"]}, decide ${cc["decide"]})`,
          );
        }
      }
      const finalCounts = trapCounts(allEvents(host, RUN_ID));
      flowCheck(finalCounts["job:judge"] === 6, `DONE OK: 6 judge traps across the plan loop (3 per loop, got ${finalCounts["job:judge"]})`);
      flowCheck(finalCounts["job:plan-phase"] === 1, `DONE OK: 1 plan-phase trap (got ${finalCounts["job:plan-phase"]})`);
      flowCheck(finalCounts["exec"] === 3, `DONE OK: 3 exec traps — 2 phase commands + commit (got ${finalCounts["exec"]})`);
    }
    // Cross-shift: a fresh CLI process re-reads the finished run
    // from durable state and agrees — state carried across
    // processes, not this process's memory.
    const res2 = cliLeg("CROSS-SHIFT", ["result", RUN_ID, "--state-dir", STATE_DIR], "retry").result;
    let out2: any = null;
    try { out2 = JSON.parse(res2.out); } catch { /* named below */ }
    flowCheck(
      res2.rc === 0 && queueStatus(RUN_ID) === "done" && out2?.committed === true &&
        JSON.stringify(out2?.executed?.map((r: any) => r.phase)) ===
          JSON.stringify(["survey-outbox", "record-baseline", "summarize-baseline"]),
      `CROSS-SHIFT OK: fresh result process re-reads done run from durable state (${cliFailureDetail(res2)})`,
    );
  } finally {
    await stopServer();
  }

  // Kill-class hostile + cross-shift (+2): sole-cause exhaustion
  // exits 137, any genuine FAIL exits 1; recurrence raises the
  // sustained headroom; section attempt >1 starts raised with
  // fresh identities; sustain resets on a dip; a below-final-
  // floor availability refuses by name instead of re-entering.
  // Pure-function checks (explicit attempts, injected memory) so
  // they pass identically on section attempt 1, 2, or 3.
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
        `run-bra138-plan${identitySuffixFor(2)}` === "run-bra138-plan-a2" &&
        identitySuffixFor(1) === "" &&
        dipped.met && dipped.waitedMs >= 35 &&
        !belowFinal.met && belowFinal.floorBytes === repeatKill.finalFloorBytes,
      `KILLCLASS CROSS-SHIFT OK: section attempt >1 starts raised (env/suffix, bogus -> 1), retry identity fresh (run-bra138-plan${identitySuffixFor(2)}), sustain resets on dip then passes (waited ${dipped.waitedMs}ms), available 2210082816B refuses at raised final floor ${belowFinal.floorBytes}B`,
    );
  }

  console.log("");
  if (FAILURES.length) {
    const exitCode = soleKillClassExitCode(FAILURE_KINDS, KILL_CLASS_EXHAUSTIONS.length);
    console.log(`BRA138 FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    if (exitCode === KILL_CLASS_EXIT_CODE) {
      console.log(
        `KILL-CLASS EXHAUSTION: sole failure cause is ${KILL_CLASS_EXHAUSTIONS.join(" ;; ")}; ` +
          `no genuine FAIL assertion — exiting ${KILL_CLASS_EXIT_CODE} for the section-level staged-headroom retry`,
      );
    }
    return exitCode;
  }
  console.log("PASS bra138 plan-driven-work CLI e2e (submit, gate hold, deliver-gate approve, execute, result — all through the CLI on direct; frozen == executed from the journal)");
  return 0;
}

process.exit(await main());
