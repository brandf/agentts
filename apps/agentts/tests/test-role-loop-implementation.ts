#!/usr/bin/env bun
/**
 * Tests for the Implementation role process loop (the fourth of
 * the six role loops) + the Implementation skill's loop wiring.
 * The interrupt protocol is shared machinery (built once with
 * the PM loop) — this file wires it in for Implementation's
 * threads, it does not rebuild it.
 *
 * The Implementation loop is a named configuration of the
 * generic role-loop skeleton (leadLoop): its thread table lives
 * in workflows/library/role-loops.ts (IMPLEMENTATION_LOOP), its
 * boot skill in docs/skills/implementation.md. The loop calls
 * into no focused workflow — all three threads are lead jobs,
 * so the dispatch table carries message-check + message-send,
 * and the loop dispatches nothing but the hourly inbox poll on
 * its own cadence (message-send is dispatched on demand by a
 * lead's workflow, never by the loop).
 * The workers the loop spawns (the build worker, the fix-round
 * worker, the driver-skeleton worker) are spawned BY the lead's
 * jobs, not loop threads.
 *
 *   A. The inventory check passes (suite-inventory.json agrees
 *      with run.sh's section definitions on slug + tier).
 *   B. `agentts check` passes on lead-loop.ts + dispatch.ts
 *      (first-run gate). role-loops.ts is a data/builder library,
 *      not a workflow — the gate refuses files with no default
 *      entry function, as it does consequence-rank.ts and
 *      diagnosis.ts — so it is covered by tsc + §C, not by
 *      `agentts check`.
 *   C. Pure unit checks: IMPLEMENTATION_LOOP config shape (3
 *      lead-job threads: prime + verify + self-review, all
 *      parallel, all on the round cron; no waitsOn; on-demand
 *      items out of the loop; the dispatch table carries
 *      message-check + message-send),
 *      validateRoleLoopConfig (every guard, including the
 *      lead-job/worker-thread distinction being the table, not
 *      the kind name), buildRoleLoopInput (0 jobs + the
 *      message-check periodic entry from the config + the three
 *      derived periodic leadJob entries; a broken config throws),
 *      validateLeadLoopInput
 *      (periodic + job guards), claimJob on the empty job list
 *      (nothing claims — the lead jobs live in periodic, not
 *      jobs), the dispatch negative (no Implementation kind is
 *      routable; "verify-fix" is the merge's workflow, not this
 *      loop's), isCronDue for the round cron (2 hours by day,
 *      4 hours by night, Pacific — the UTC hour list the cron
 *      carries), the verification protocol (the verify thread
 *      encodes the current protocol: the lead runs the
 *      mechanical checks — manifest audit, typecheck, tier-1
 *      counts — and the reviewing worker does the code read
 *      — NO section re-run, NO leg re-run).
 *   D. Live runs through the CLI on direct against scratch
 *      trees, asserting verdicts AND on-disk results: D1 the
 *      round — all three lead jobs due at a round time, none
 *      due off-round, nothing submitted, nothing dispatched;
 *      D2a–D2b one case per on-demand item (fix-round,
 *      driver-skeleton) — a job of that kind is refused, the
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
 *   there (BRA-133). The state dir is wiped at startup so re-runs
 *   are hermetic (the queue registry keeps run IDs forever).
 * - The live runs' leaf execs inherit this process's env, so
 *   DQUICKTS and TMPDIR must be set (run.sh sets DQUICKTS when
 *   it runs this test; TMPDIR is set here when absent). WORKDIR
 *   defaults under ~/tmp/home-tmp (never /tmp — the 512 MB tmpfs
 *   fills and tier-1 dies with ENOSPC); run.sh sets
 *   ROLELOOPIMPLEMENTATION_WORKDIR to the scratch dir.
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
 * - The verification protocol is a lead judgment, not a workflow
 *   step: the loop records the verify thread as due and the lead
 *   does the verification (the mechanical checks + the reviewing
 *   worker's code review, judged by the lead). §C8 asserts the
 *   thread table + the skill encode the current protocol
 *   (manifest audit, typecheck, tier-1 counts, reviewing worker
 *   — no section re-run, no leg re-run); §D does not
 *   execute a verification.
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-role-loop-implementation.ts
 *   (run.sh sets DQUICKTS when it runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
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
  IMPLEMENTATION_LOOP,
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
const WORKDIR = process.env.ROLELOOPIMPLEMENTATION_WORKDIR || fs.mkdtempSync(path.join(HOME_TMP, "role-loop-implementation-"));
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
/** The Implementation lead owns loop runs (brief: owner is the driving session). */
const IMPL_OWNER = "3e85493f-f748-4bcd-bec6-94be9c25b282";
/** The round cron: 2 hours by day (7am–7pm Pacific) and 4 hours
 * by night, seven days a week — the UTC hour list for that
 * cadence (15,17,19,21,23,1,3 UTC are 7,9,11,13,15,17,19 PST;
 * 3,7,11 UTC are 19,23,3 PST). The day window shifts by one
 * hour at the daylight-saving boundary; the 2-hour / 4-hour
 * cadence itself is preserved. */
const ROUND_CRON = "0 1,3,7,11,15,17,19,21,23 * * *";

const FAILURES: string[] = [];
function fail(msg: string): void {
  console.log(`FAIL: ${msg}`);
  FAILURES.push(msg);
}
function ok(msg: string): void {
  console.log(msg);
}
function check(cond: boolean, msg: string): void {
  if (cond) ok(msg);
  else fail(msg);
}
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);

function cli(args: string[], stdinText?: string): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
    input: stdinText,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

/** Every runId this test submits, in submit order. */
const submittedRunIds: string[] = [];
function track(runId: string): string[] {
  submittedRunIds.push(runId);
  return [...submittedRunIds];
}

let server: Subprocess | null = null;
async function startServer(): Promise<void> {
  server = spawn([BUN, path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", STATE_DIR, "--port", String(PORT)], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env },
  });
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      const res = await fetch(`${SERVER_URL}/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error("role-loop-implementation server did not come up");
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
  const drive = cli(["queue", "run", "--state-dir", STATE_DIR, "--clock", "real", "--gates", "hold"]);
  if (drive.rc !== 0 && drive.rc !== 1) {
    fail(`DRIVE: queue run exits ${drive.rc} (expected 0 or 1): ${(drive.out + drive.err).slice(0, 300)}`);
  }
  return drive.rc;
}

/** Drive one lead-loop input through the CLI (submit + queue run
 * + result) and return the parsed report, or null on a CLI failure
 * (the failure is already recorded as a check). */
function driveLoop(runId: string, input: LeadLoopInput): Record<string, any> | null {
  track(runId);
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const sub = cli([
    "run", LEAD_LOOP,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", STATE_DIR,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
  ]);
  check(sub.rc === 0, `SUBMIT OK: CLI run exits 0 for ${runId} (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT OK: submit prints RUN ${runId} (got ${JSON.stringify(sub.out.slice(0, 120))})`);
  if (sub.rc !== 0) return null;
  driveQueue();
  const res = cli(["result", runId, "--state-dir", STATE_DIR]);
  check(res.rc === 0, `RESULT OK: result exits 0 for ${runId} (got ${res.rc}: ${(res.out + res.err).slice(0, 300)})`);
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
    roster: { implementation: IMPL_OWNER },
    thresholds: {},
    workDir: path.join(baseDir, "project-work"),
    resumeDir: path.join(baseDir, "project-resume"),
  };
}

/** Build an Implementation loop input for one §D case: the
 * Implementation config with a per-case loopId, the
 * launcher-supplied job fields, and the run options. The builder
 * is the authority — the case never builds the input by hand. */
function buildImplementationCase(args: {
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
  const config: RoleLoopConfig = { ...IMPLEMENTATION_LOOP, loopId: args.loopId };
  const input = buildRoleLoopInput(config, testProject(STATE_DIR, dir), IMPL_OWNER, args.jobFields, {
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
      loopId: "implementation-loop",
      role: "implementation",
      jobs: [],
      dispatchTable: {},
      periodic: [
        { workflow: "prime", cron: ROUND_CRON, leadJob: true },
        { workflow: "verify", cron: ROUND_CRON, leadJob: true },
        { workflow: "self-review", cron: ROUND_CRON, leadJob: true },
      ],
      workDir: path.join(WORKDIR, "valid-work"),
      stateDir: STATE_DIR,
      maxIterations: 1,
      parkSeconds: 0,
    },
    launchedBy: "test-director",
    owner: IMPL_OWNER,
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
  await startServer();
  try {
  /* ---------------- §A: the inventory check ---------------- */
  // The inventory is the authoritative section list; run.sh's
  // section definitions agree with it on slug + tier (the
  // bra176 inventory check). The new section must be there
  // with the right file, tier, area, and alwaysRun.
  {
    const r = spawnSync(BUN, [path.join(ROOT, "scripts", "suite-inventory.ts"), "check"], {
      encoding: "utf8",
      cwd: ROOT,
      env: { ...process.env },
    });
    check(r.status === 0, `A OK: suite-inventory check exits 0 (got ${r.status}: ${(r.stdout + r.stderr).slice(0, 200)})`);
    check(
      /inventory check passed: \d+ sections, run\.sh agrees/.test(r.stdout ?? ""),
      `A OK: check prints the agreement line (got ${JSON.stringify((r.stdout ?? "").slice(0, 120))})`,
    );
    const inv = readJson(path.join(COPY_ROOT, "apps", "agentts", "suite-inventory.json"));
    check(inv !== null && Array.isArray((inv as any).sections), "A OK: suite-inventory.json parses with a sections array");
    const sections = ((inv as any)?.sections ?? []) as Record<string, any>[];
    const entry = sections.find((s) => s.slug === "role-loop-implementation");
    check(entry !== undefined, "A OK: suite-inventory.json carries the role-loop-implementation entry");
    if (entry !== undefined) {
      check(entry.file === "tests/test-role-loop-implementation.ts", `A OK: role-loop-implementation file is tests/test-role-loop-implementation.ts (got ${entry.file})`);
      check(entry.tier === 1, `A OK: role-loop-implementation tier is 1 (got ${entry.tier})`);
      check(entry.area === "lead-loop", `A OK: role-loop-implementation area is lead-loop (got ${entry.area})`);
      check(entry.alwaysRun === false, `A OK: role-loop-implementation alwaysRun is false (got ${entry.alwaysRun})`);
      check(typeof entry.estSeconds === "number" && entry.estSeconds > 0, `A OK: role-loop-implementation estSeconds is a positive number (got ${entry.estSeconds})`);
      check(typeof entry.label === "string" && entry.label.length > 0, "A OK: role-loop-implementation carries a non-empty label");
    }
    const runSh = read(path.join(COPY_ROOT, "apps", "agentts", "run.sh")) ?? "";
    check(runSh.includes("section role-loop-implementation 1"), "A OK: run.sh carries the role-loop-implementation section");
    const invIndex = sections.findIndex((s) => s.slug === "role-loop-implementation");
    const landingIndex = sections.findIndex((s) => s.slug === "role-loop-landing");
    const briefIndex = sections.findIndex((s) => s.slug === "daily-brief");
    // The invariant is ORDERING ("sits between"), not strict
    // adjacency: the inventory now carries all six role loops
    // in build order (PM, Landing, Fleet Ops, Implementation,
    // Quality, Knowledge) between landing and daily-brief, so
    // no single loop is immediately adjacent to both. The
    // adjacency form of this check was written when
    // Implementation was the only loop between Landing and
    // daily-brief; it fails on the current inventory (landing
    // 89, implementation 91, brief 94) and fails identically
    // on the unmodified base — a pre-existing stale assertion,
    // not a regression from this change.
    check(landingIndex >= 0 && briefIndex >= 0 && invIndex > landingIndex && briefIndex > invIndex,
      `A OK: role-loop-implementation sits between role-loop-landing and daily-brief in the inventory (landing ${landingIndex}, implementation ${invIndex}, brief ${briefIndex})`);
  }

  /* ---------------- §B: the agentts check ---------------- */
  {
    for (const f of [LEAD_LOOP, path.join(ROOT, "workflows", "library", "dispatch.ts")]) {
      const out = cli(["check", f, "--allow-unknown-exports"]);
      check(out.rc === 0, `B OK: agentts check passes for ${path.basename(f)} (rc ${out.rc}: ${(out.out + out.err).slice(0, 200)})`);
    }
    // role-loops.ts is a data/builder library with no default
    // entry function: `agentts check` refuses it, as it refuses
    // consequence-rank.ts and diagnosis.ts. It is covered by
    // tsc + §C, not by this gate.
  }

  /* ---------------- §C: pure unit checks ---------------- */
  const EMPTY_FIELDS: Record<string, Record<string, JsonValue>> = {
    "implementation-prime": {},
    "implementation-verify": {},
    "implementation-self-review": {},
  };
  // The builder's output for the Implementation config (the shape
  // every §C claim case and every §D case builds from).
  const implInput = buildRoleLoopInput(IMPLEMENTATION_LOOP, testProject(STATE_DIR, path.join(WORKDIR, "c-base")), IMPL_OWNER, EMPTY_FIELDS, {
    workDir: path.join(WORKDIR, "c-base-work"),
    stateDir: STATE_DIR,
    serverUrl: SERVER_URL,
    maxIterations: 3,
    runId: "implementation-c-base",
    launchedBy: "test-director",
  });
  const jobs = implInput.run.jobs;

  // --- C1: the IMPLEMENTATION_LOOP table shape ---
  check(IMPLEMENTATION_LOOP.role === "implementation", `C OK: IMPLEMENTATION_LOOP role is implementation (got ${IMPLEMENTATION_LOOP.role})`);
  check(IMPLEMENTATION_LOOP.loopId === "implementation-loop", `C OK: IMPLEMENTATION_LOOP loopId is implementation-loop (got ${IMPLEMENTATION_LOOP.loopId})`);
  check(IMPLEMENTATION_LOOP.threads.length === 3, `C OK: IMPLEMENTATION_LOOP has 3 threads (got ${IMPLEMENTATION_LOOP.threads.length})`);
  const threadIds = IMPLEMENTATION_LOOP.threads.map((t) => t.id);
  check(JSON.stringify(threadIds) === JSON.stringify(["implementation-prime", "implementation-verify", "implementation-self-review"]),
    `C OK: thread ids are implementation-prime/verify/self-review in input order (got ${threadIds.join(",")})`);
  const threadKinds = IMPLEMENTATION_LOOP.threads.map((t) => t.kind);
  check(JSON.stringify(threadKinds) === JSON.stringify(["prime", "verify", "self-review"]),
    `C OK: thread kinds are prime/verify/self-review (got ${threadKinds.join(",")})`);
  // Every thread is a lead job: its kind is absent from the
  // dispatch table, so the builder derives a periodic leadJob
  // entry for it and never a job.
  check(IMPLEMENTATION_LOOP.threads.every((t) => !(t.kind in IMPLEMENTATION_LOOP.dispatchTable)),
    "C OK: every thread kind is absent from the dispatch table — all three threads are lead jobs");
  const tPrime = IMPLEMENTATION_LOOP.threads.find((t) => t.id === "implementation-prime")!;
  check(tPrime.cron === ROUND_CRON, `C OK: implementation-prime carries the round cron — a lead job always fires on its cron (got ${tPrime.cron})`);
  const tVerify = IMPLEMENTATION_LOOP.threads.find((t) => t.id === "implementation-verify")!;
  check(tVerify.cron === ROUND_CRON, `C OK: implementation-verify carries the round cron — a lead job always fires on its cron (got ${tVerify.cron})`);
  const tSelf = IMPLEMENTATION_LOOP.threads.find((t) => t.id === "implementation-self-review")!;
  check(tSelf.cron === ROUND_CRON, `C OK: implementation-self-review carries the round cron — a lead job always fires on its cron (got ${tSelf.cron})`);
  const groupings = IMPLEMENTATION_LOOP.threads.map((t) => t.grouping);
  check(JSON.stringify(groupings) === JSON.stringify(["parallel", "parallel", "parallel"]),
    `C OK: groupings are parallel/parallel/parallel — the three lead jobs are independent (got ${groupings.join(",")})`);
  check(IMPLEMENTATION_LOOP.threads.every((t) => (t.waitsOn ?? []).length === 0),
    "C OK: no thread carries waitsOn — no thread consumes another's output");
  check(IMPLEMENTATION_LOOP.threads.every((t) => typeof t.leadDoes === "string" && t.leadDoes.length > 0 && typeof t.workersDo === "string" && t.workersDo.length > 0),
    "C OK: every thread carries non-empty leadDoes + workersDo");
  // The prime + self-review threads are lead-only (no worker);
  // the verify thread has a worker (the reviewing worker) — it
  // is still a lead job (its kind is absent from the dispatch
  // table, asserted above), the worker does the code read.
  check(IMPLEMENTATION_LOOP.threads.find((t) => t.id === "implementation-prime")!.workersDo.includes("none — the lead's own job") &&
    IMPLEMENTATION_LOOP.threads.find((t) => t.id === "implementation-self-review")!.workersDo.includes("none — the lead's own job"),
    "C OK: the prime + self-review threads' workersDo says the lead does it — no worker thread exists for them");
  check(tVerify.workersDo.includes("reviewing worker") && tVerify.workersDo.includes("BLOCKING") && tVerify.workersDo.includes("NOTE"),
    `C OK: the verify thread's workersDo names the reviewing worker + the BLOCKING/NOTE classification (got ${JSON.stringify(tVerify.workersDo)})`);
  check(IMPLEMENTATION_LOOP.onDemand.length === 2, `C OK: IMPLEMENTATION_LOOP has 2 on-demand items (got ${IMPLEMENTATION_LOOP.onDemand.length})`);
  const onDemandKinds = IMPLEMENTATION_LOOP.onDemand.map((o) => o.kind);
  check(JSON.stringify(onDemandKinds) === JSON.stringify(["fix-round", "driver-skeleton"]),
    `C OK: on-demand kinds are fix-round + driver-skeleton (got ${onDemandKinds.join(",")})`);
  check(IMPLEMENTATION_LOOP.onDemand.every((o) => !(o.kind in IMPLEMENTATION_LOOP.dispatchTable)),
    "C OK: no on-demand kind is in the dispatch table — the loop never calls them");
  check(JSON.stringify(Object.keys(IMPLEMENTATION_LOOP.dispatchTable)) === JSON.stringify(["message-check", "message-send"]),
    `C OK: the dispatch table carries message-check + message-send — no thread calls into a focused workflow (got ${Object.keys(IMPLEMENTATION_LOOP.dispatchTable).join(",")})`);
  check(IMPLEMENTATION_LOOP.periodic.length === 1 && IMPLEMENTATION_LOOP.periodic[0].workflow === "message-check" && IMPLEMENTATION_LOOP.periodic[0].cron === "@hourly" && (IMPLEMENTATION_LOOP.periodic[0].fields as Record<string, unknown>)?.recipient === "implementation", `C OK: IMPLEMENTATION_LOOP carries exactly one extra periodic entry — the message-check poll (got ${IMPLEMENTATION_LOOP.periodic.length})`);

  // --- C2: validateRoleLoopConfig guards ---
  {
    const good = validateRoleLoopConfig(IMPLEMENTATION_LOOP);
    check(good.length === 0, `C OK: validateRoleLoopConfig accepts IMPLEMENTATION_LOOP clean (got ${JSON.stringify(good)})`);
    const dup: RoleLoopConfig = { ...IMPLEMENTATION_LOOP, threads: [...IMPLEMENTATION_LOOP.threads, { ...IMPLEMENTATION_LOOP.threads[0] }] };
    check(validateRoleLoopConfig(dup).some((e) => e.includes("implementation-prime") && e.includes("duplicate")),
      `C OK: a duplicate thread id is refused (got ${JSON.stringify(validateRoleLoopConfig(dup))})`);
    const dangling: RoleLoopConfig = { ...IMPLEMENTATION_LOOP, threads: IMPLEMENTATION_LOOP.threads.map((t) => (t.id === "implementation-verify" ? { ...t, waitsOn: ["implementation-999"] } : t)) };
    check(validateRoleLoopConfig(dangling).some((e) => e.includes("implementation-999")),
      `C OK: a dangling waitsOn is refused (got ${JSON.stringify(validateRoleLoopConfig(dangling))})`);
    const onDemandInTable: RoleLoopConfig = {
      ...IMPLEMENTATION_LOOP,
      dispatchTable: { ...IMPLEMENTATION_LOOP.dispatchTable, "fix-round": { workflow: "apps/agentts/workflows/library/fix-round.ts", parallel: false } },
    };
    check(validateRoleLoopConfig(onDemandInTable).some((e) => e.includes("fix-round") && e.includes("dispatch table")),
      `C OK: an on-demand kind in the dispatch table is refused (got ${JSON.stringify(validateRoleLoopConfig(onDemandInTable))})`);
    const noLeadDoes: RoleLoopConfig = { ...IMPLEMENTATION_LOOP, threads: IMPLEMENTATION_LOOP.threads.map((t) => (t.id === "implementation-verify" ? { ...t, leadDoes: "" } : t)) };
    check(validateRoleLoopConfig(noLeadDoes).some((e) => e.includes("implementation-verify") && e.includes("leadDoes")),
      `C OK: a thread with no leadDoes is refused (got ${JSON.stringify(validateRoleLoopConfig(noLeadDoes))})`);
    const leadJobNoCron: RoleLoopConfig = { ...IMPLEMENTATION_LOOP, threads: IMPLEMENTATION_LOOP.threads.map((t) => (t.id === "implementation-prime" ? { ...t, cron: "" } : t)) };
    check(validateRoleLoopConfig(leadJobNoCron).some((e) => e.includes("implementation-prime") && e.includes("cron")),
      `C OK: a lead-job thread with no cron is refused (got ${JSON.stringify(validateRoleLoopConfig(leadJobNoCron))})`);
    // The lead-job/worker-thread distinction is the table, not
    // the kind name: put "prime" in the dispatch table and the
    // prime thread becomes a worker thread (no cron required).
    const primeRouted: RoleLoopConfig = {
      ...IMPLEMENTATION_LOOP,
      threads: IMPLEMENTATION_LOOP.threads.map((t) => (t.id === "implementation-prime" ? { ...t, cron: "" } : t)),
      dispatchTable: { ...IMPLEMENTATION_LOOP.dispatchTable, prime: { workflow: "apps/agentts/workflows/library/prime.ts", parallel: false } },
    };
    check(validateRoleLoopConfig(primeRouted).length === 0,
      `C OK: a prime thread WITH a dispatch-table entry is a worker thread — no cron required (got ${JSON.stringify(validateRoleLoopConfig(primeRouted))})`);
  }

  // --- C3: buildRoleLoopInput ---
  check(jobs.length === 0, `C OK: buildRoleLoopInput builds 0 jobs (got ${jobs.length}) — every thread is a lead job, never a job`);
  check(JSON.stringify(implInput.run.periodic ?? []) === JSON.stringify([
    { workflow: "message-check", cron: "@hourly", fields: { recipient: "implementation" } },
    { workflow: "prime", cron: ROUND_CRON, leadJob: true },
    { workflow: "verify", cron: ROUND_CRON, leadJob: true },
    { workflow: "self-review", cron: ROUND_CRON, leadJob: true },
  ]),
    `C OK: buildRoleLoopInput carries the message-check periodic entry from the config, then derives exactly three periodic entries — the prime/verify/self-review leadJobs on the round cron (got ${JSON.stringify(implInput.run.periodic)})`);
  check(JSON.stringify(Object.keys(implInput.run.dispatchTable)) === JSON.stringify(["message-check", "message-send"]),
    `C OK: the built dispatch table carries message-check + message-send (got ${JSON.stringify(Object.keys(implInput.run.dispatchTable))})`);
  {
    const broken: RoleLoopConfig = { ...IMPLEMENTATION_LOOP, threads: IMPLEMENTATION_LOOP.threads.map((t) => (t.id === "implementation-verify" ? { ...t, waitsOn: ["implementation-999"] } : t)) };
    let threw = "";
    try {
      buildRoleLoopInput(broken, testProject(STATE_DIR, path.join(WORKDIR, "c-broken")), IMPL_OWNER, EMPTY_FIELDS, {
        workDir: path.join(WORKDIR, "c-broken-work"),
        stateDir: STATE_DIR,
        serverUrl: SERVER_URL,
        maxIterations: 1,
        runId: "implementation-c-broken",
        launchedBy: "test-director",
      });
    } catch (e) {
      threw = String(e);
    }
    check(threw.includes("implementation-999"), `C OK: buildRoleLoopInput throws on a broken config (got ${JSON.stringify(threw.slice(0, 120))})`);
  }

  // --- C4: validateLeadLoopInput guards ---
  {
    const good = validateLeadLoopInput(implInput);
    check(good.length === 0, `C OK: validateLeadLoopInput accepts the built Implementation input clean (got ${JSON.stringify(good)})`);
    const badCron = structuredClone(implInput);
    (badCron.run.periodic as any[])[0].cron = 42;
    check(validateLeadLoopInput(badCron).some((e) => e.includes("periodic") && e.includes("cron")),
      `C OK: a periodic entry with a non-string cron is refused (got ${JSON.stringify(validateLeadLoopInput(badCron))})`);
    const badLeadJob = structuredClone(implInput);
    (badLeadJob.run.periodic as any[])[2].leadJob = "yes";
    check(validateLeadLoopInput(badLeadJob).some((e) => e.includes("verify") && e.includes("leadJob")),
      `C OK: a periodic entry with a non-boolean leadJob is refused (got ${JSON.stringify(validateLeadLoopInput(badLeadJob))})`);
    const badFields = structuredClone(implInput);
    (badFields.run as any).jobs = [{ jobId: "implementation-x", kind: "prime", owner: IMPL_OWNER, bucket: "ready", fields: "not-an-object" }];
    check(validateLeadLoopInput(badFields).some((e) => e.includes("implementation-x") && e.includes("fields")),
      `C OK: a job whose fields are not an object is refused (got ${JSON.stringify(validateLeadLoopInput(badFields))})`);
    const dupJob = structuredClone(implInput);
    (dupJob.run as any).jobs = [
      { jobId: "implementation-x", kind: "prime", owner: IMPL_OWNER, bucket: "ready", fields: {} },
      { jobId: "implementation-x", kind: "verify", owner: IMPL_OWNER, bucket: "ready", fields: {} },
    ];
    check(validateLeadLoopInput(dupJob).some((e) => e.includes("implementation-x") && e.includes("duplicate")),
      `C OK: a duplicate jobId is refused (got ${JSON.stringify(validateLeadLoopInput(dupJob))})`);
    const noCron = structuredClone(implInput);
    (noCron.run.periodic as any[])[2].cron = "";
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
    const c = claimJob(jobs, IMPL_OWNER, new Set(), new Set(), new Set(), new Set());
    check(c.claimed === null, `C OK: claimJob claims nothing on the empty job list (got ${c.claimed?.jobId ?? "null"})`);
    check(c.skipped.length === 0, `C OK: claimJob skips nothing on the empty job list (got ${c.skipped.length})`);
    check(c.otherOwnerCount === 0, `C OK: claimJob counts no other-owner jobs on the empty job list (got ${c.otherOwnerCount})`);
  }

  // --- C6: the dispatch negative ---
  // No Implementation kind is routable: the loop calls into
  // no focused workflow, so it adds no dispatch cases and no
  // ROUTABLE_WORKFLOWS entries. "verify-fix" IS routable —
  // it is the merge's verify-fix workflow, not this loop's
  // verify thread — and it is NOT in this loop's table.
  check(!ROUTABLE_WORKFLOWS.includes("prime") && !ROUTABLE_WORKFLOWS.includes("verify") && !ROUTABLE_WORKFLOWS.includes("self-review"),
    `C OK: ROUTABLE_WORKFLOWS carries no Implementation thread kind (prime/verify/self-review)`);
  check(!ROUTABLE_WORKFLOWS.includes("fix-round") && !ROUTABLE_WORKFLOWS.includes("driver-skeleton"),
    `C OK: ROUTABLE_WORKFLOWS carries no Implementation on-demand kind (fix-round/driver-skeleton)`);
  check((ROUTABLE_WORKFLOWS as readonly string[]).includes("verify-fix"),
    `C OK: ROUTABLE_WORKFLOWS does carry verify-fix — the merge's workflow, not this loop's verify thread`);
  check(!("verify-fix" in IMPLEMENTATION_LOOP.dispatchTable),
    "C OK: verify-fix is NOT in this loop's dispatch table — the loop never calls the merge's verify-fix workflow");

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
  // The verify thread encodes the CURRENT protocol: the lead
  // runs the mechanical checks from the raw artifacts
  // (manifest audit, typecheck, tier-1 counts three ways) and
  // the reviewing worker does the code read — NO section re-run,
  // NO leg re-run. The scoping doc's wording ("tier-1 re-runs,
  // leg re-runs") is the old protocol and does not govern this
  // thread. The skill states the same protocol.
  check(tVerify.leadDoes.includes("manifest audit") && tVerify.leadDoes.includes("typecheck") && tVerify.leadDoes.includes("tier-1 counts"),
    `C OK: the verify thread names the mechanical checks (manifest audit + typecheck + tier-1 counts) (got ${JSON.stringify(tVerify.leadDoes)})`);
  check(tVerify.leadDoes.includes("reviewing worker") && tVerify.leadDoes.includes("two review rounds") && tVerify.leadDoes.includes("final READY judgment is always the lead's"),
    `C OK: the verify thread names the reviewing worker + the two-round bounce cap + the lead's final judgment (got ${JSON.stringify(tVerify.leadDoes)})`);
  check(tVerify.leadDoes.includes("code read is the reviewing worker's, not the lead's"),
    `C OK: the verify thread states the code read is the reviewing worker's, not the lead's (got ${JSON.stringify(tVerify.leadDoes)})`);
  check(tVerify.leadDoes.includes("no section re-run") && tVerify.leadDoes.includes("no leg re-run"),
    `C OK: the verify thread names NO section re-run and NO leg re-run (got ${JSON.stringify(tVerify.leadDoes)})`);
  check((tVerify.waitsOn ?? []).length === 0,
    "C OK: the verify thread carries no waitsOn — its work is per-build, so the parallelization lands here without disturbing the prime thread");
  {
    const skill = read(path.join(COPY_ROOT, "docs", "skills", "implementation.md")) ?? "";
    check(skill.length > 0, "C OK: the Implementation boot skill exists and is readable");
    check(skill.includes("reviewing worker") && skill.includes("two rounds") && skill.includes("final READY judgment is always the lead's"),
      "C OK: the skill states the reviewing-worker shape (reviewing worker + two-round bounce cap + the lead's final judgment)");
    check(skill.includes("NO section re-run") && skill.includes("NO leg re-run"),
      "C OK: the skill states NO section re-run and NO leg re-run");
    check(!skill.includes("re-runs the tier-1 sections") && !skill.includes("re-runs the leg"),
      "C OK: the skill carries no old-protocol re-run wording");
    check(!skill.includes("verify kind + dispatch case") && !skill.includes("Verification is serial today"),
      "C OK: the skill carries no dispatch-case anticipation and no serial-verification wording");
  }

  /* ---------------- §D: live runs ---------------- */

  // ---- Case D1: the round — all three lead jobs due at a
  // round time, none due off-round; the lead jobs fire (never
  // dispatched) and the message-check periodic dispatches once
  // (@hourly is due at minute 0). The loop has no worker
  // threads, so the round is the parked iteration (ledger tail
  // + health + liveness) plus the one poll dispatch.
  {
    const loopId = "implementation-loop-d1";
    const c1 = buildImplementationCase({ name: "d1-round", loopId, runId: "loop-d1-run1", jobFields: {}, maxIterations: 1, now: "2026-11-26T15:00:00Z" });
    const out1 = driveLoop("loop-d1-run1", c1.input);
    if (out1) {
      check(out1.verdict === "completed", `D1 run 1 verdict completed (got ${out1.verdict})`);
      check(JSON.stringify(out1.leadJobsDue) === JSON.stringify(["prime", "verify", "self-review"]),
        `D1 run 1 leadJobsDue is [prime, verify, self-review] — the lead jobs fire on the round cron (got ${JSON.stringify(out1.leadJobsDue)})`);
      check((out1.submitted as any[]).length === 1 && (out1.submitted as any[])[0]?.jobId === "periodic-message-check", `D1 run 1 submitted is exactly the message-check poll — lead jobs are never dispatched (got ${JSON.stringify((out1.submitted as any[]).map((s: any) => s.jobId))})`);
      check((out1.jobs as any[]).length === 1 && (out1.jobs as any[])[0]?.outcome === "pending", `D1 run 1 has one job outcome — the poll pending (dispatched, not yet collected) (got ${JSON.stringify((out1.jobs as any[]).map((j: any) => j.outcome))})`);
      check((out1.collected as any[]).length === 0, `D1 run 1 collected is empty — nothing to collect (got ${(out1.collected as any[]).length})`);
      check(out1.interruptCount === 0, "D1 run 1 no interrupts");
      // The queue holds the loop run's own entry (submitted by
      // `cli run` to drive the loop) plus the message-check
      // sub-run the loop dispatched. The report's `submitted`
      // array (one entry, above) is the dispatch proof.
      check(queueEntries() !== null && queueEntries()!.length === 2 && JSON.stringify(queueEntries()!.map((e) => e.runId)) === JSON.stringify(["loop-d1-run1", "implementation-loop-d1-periodic-message-check"]),
        `D1 run 1 the queue holds the loop run + the message-check sub-run (got ${JSON.stringify(queueEntries()?.map((e) => e.runId))})`);
    }
    const live1 = readJson(path.join(STATE_DIR, "liveness", "implementation-loop-d1.json"));
    if (live1) {
      check(live1.loopId === loopId && live1.role === "implementation" && live1.owner === IMPL_OWNER,
        `D1 the liveness file names the loop, role, and owner (got ${JSON.stringify(live1.loopId)}/${JSON.stringify(live1.role)}/${JSON.stringify(live1.owner)})`);
      // periodicRunsDone carries the message-check poll: it ran
      // as a synthetic sub-run job (skeleton step 1g). The three
      // lead jobs are recorded as due in the report's
      // leadJobsDue, never dispatched, never a synthetic job —
      // the brief's "periodicRunsDone carries all three"
      // expectation was wrong about the skeleton; this assertion
      // states the skeleton's behavior.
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
    const c2 = buildImplementationCase({ name: "d1-offround", loopId, runId: "loop-d1-run2", jobFields: {}, maxIterations: 1, now: "2026-11-26T16:00:00Z" });
    const out2 = driveLoop("loop-d1-run2", c2.input);
    if (out2) {
      check(out2.verdict === "completed", `D1 run 2 verdict completed (got ${out2.verdict})`);
      check(JSON.stringify(out2.leadJobsDue) === JSON.stringify([]),
        `D1 run 2 leadJobsDue is empty — no lead job fires off-round (got ${JSON.stringify(out2.leadJobsDue)})`);
      check((out2.submitted as any[]).length === 1 && (out2.submitted as any[])[0]?.jobId === "periodic-message-check", `D1 run 2 submitted still carries the run-1 poll (cumulative — not a re-dispatch) (got ${JSON.stringify((out2.submitted as any[]).map((s: any) => s.jobId))})`);
      check((out2.collected as any[]).length === 1 && (out2.collected as any[])[0]?.jobId === "periodic-message-check", `D1 run 2 collects the run-1 poll's sub-run (got ${JSON.stringify((out2.collected as any[]).map((c: any) => c.jobId))})`);
    }
    const live2 = readJson(path.join(STATE_DIR, "liveness", "implementation-loop-d1.json"));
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
      { suffix: "D2a", kind: "fix-round" },
      { suffix: "D2b", kind: "driver-skeleton" },
    ];
    for (const item of items) {
      const loopId = "implementation-loop-" + item.suffix.toLowerCase();
      const runId = "loop-" + item.suffix.toLowerCase() + "-run1";
      const c = buildImplementationCase({
        name: item.suffix + "-ondemand",
        loopId,
        runId,
        jobFields: {},
        maxIterations: 1,
        // 00:30 UTC — the self-review cron is not due (no round
        // at 00:30), so no lead job is due either.
        now: "2026-11-26T00:30:00Z",
        jobs: [{ jobId: "d2-" + item.kind, kind: item.kind, owner: IMPL_OWNER, bucket: "ready", fields: {} }],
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
    const loopId = "implementation-loop-d3";
    const c1 = buildImplementationCase({ name: "d3-resume", loopId, runId: "loop-d3-run1", jobFields: {}, maxIterations: 1, now: "2026-11-26T15:00:00Z" });
    const out1 = driveLoop("loop-d3-run1", c1.input);
    if (out1) {
      check(out1.verdict === "completed", `D3 run 1 verdict completed (got ${out1.verdict})`);
      check(JSON.stringify(out1.leadJobsDue) === JSON.stringify(["prime", "verify", "self-review"]),
        `D3 run 1 leadJobsDue is [prime, verify, self-review] (got ${JSON.stringify(out1.leadJobsDue)})`);
    }
    const live1 = readJson(path.join(STATE_DIR, "liveness", "implementation-loop-d3.json"));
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
    const c2 = buildImplementationCase({ name: "d3-resume-2", loopId, runId: "loop-d3-run2", jobFields: {}, maxIterations: 1, now: "2026-11-26T15:00:00Z" });
    const out2 = driveLoop("loop-d3-run2", c2.input);
    if (out2) {
      check(out2.verdict === "completed", `D3 run 2 verdict completed — the run resumes from liveness (got ${out2.verdict})`);
      check(JSON.stringify(out2.leadJobsDue) === JSON.stringify(["prime", "verify", "self-review"]),
        `D3 run 2 leadJobsDue is [prime, verify, self-review] again — lead jobs fire once per loop run (got ${JSON.stringify(out2.leadJobsDue)})`);
      check((out2.submitted as any[]).length === 1 && (out2.submitted as any[])[0]?.jobId === "periodic-message-check", `D3 run 2 submitted still carries the run-1 poll (cumulative — not a re-dispatch) (got ${JSON.stringify((out2.submitted as any[]).map((s: any) => s.jobId))})`);
      check((out2.collected as any[]).length === 1 && (out2.collected as any[])[0]?.jobId === "periodic-message-check", `D3 run 2 collects the run-1 poll's sub-run (got ${JSON.stringify((out2.collected as any[]).map((c: any) => c.jobId))})`);
    }
    const live2 = readJson(path.join(STATE_DIR, "liveness", "implementation-loop-d3.json"));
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
    const loopQ = "implementation-loop-d4a";
    queueInterrupt(loopQ, validInterrupt(loopQ, "d4a-q1", "queued", "run the round chain"));
    const cQ = buildImplementationCase({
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
      check(JSON.stringify(outQ.leadJobsDue) === JSON.stringify(["prime", "verify", "self-review"]),
        `D4a the loop continued past the queued interrupt — the lead jobs still fire (got ${JSON.stringify(outQ.leadJobsDue)})`);
      check((outQ.submitted as any[]).length === 1 && (outQ.submitted as any[])[0]?.jobId === "periodic-message-check", "D4a exactly the message-check poll submitted — lead jobs are never dispatched");
    }
    const acksQ = readAcks(loopQ);
    check(acksQ.length === 1 && acksQ[0].interruptId === "d4a-q1", "D4a the ack file carries the queued interrupt's ack");
    check(read(interruptQueuePath(STATE_DIR, loopQ))?.includes("d4a-q1") === true, "D4a the Director's message reached the lead's queue file");
    // A second loop run sees the same interrupt as already
    // acked — it is not processed twice.
    const cQ2 = buildImplementationCase({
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
    const loopI = "implementation-loop-d4b";
    queueInterrupt(loopI, validInterrupt(loopI, "d4b-i1", "interrupt", "run the round chain"));
    const cI = buildImplementationCase({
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
    const loopK = "implementation-loop-d4c";
    queueInterrupt(loopK, validInterrupt(loopK, "d4c-k1", "kill", "run the round chain"));
    const cK = buildImplementationCase({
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
    const loopBad = "implementation-loop-d4d";
    queueInterrupt(loopBad, { ...validInterrupt(loopBad, "d4d-b1", "queued", "run the round chain"), countermandsOrder: "" });
    const cBad = buildImplementationCase({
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
    const loopId = "implementation-loop-d5";
    queueInterrupt(loopId, validInterrupt(loopId, "d5-i1", "interrupt", "run the round chain"));
    const c = buildImplementationCase({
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
    check(fs.existsSync(path.join(STATE_DIR, "liveness", "implementation-loop-d5.json")) === false, "D5 no liveness written in a dry-run");
  }
  } finally {
    await stopServer();
  }

  console.log("");
  if (FAILURES.length) {
    console.log(`ROLELOOPIMPLEMENTATION FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return 1;
  }
  console.log("PASS role-loop-implementation (inventory check, agentts check, pure unit checks, live scratch-tree runs — all through the CLI on direct)");
  return 0;
}

process.exit(await main());
