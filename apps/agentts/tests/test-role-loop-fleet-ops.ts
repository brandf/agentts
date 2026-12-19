#!/usr/bin/env bun
/**
 * Tests for the Fleet Ops role process loop (the third of the six
 * role loops) + the Fleet Ops skill's loop wiring. The interrupt
 * protocol is shared machinery (built once with the PM loop) —
 * this file wires it in for Fleet Ops' threads, it does not
 * rebuild it.
 *
 * The Fleet Ops loop is a named configuration of the generic
 * role-loop skeleton (leadLoop): its thread table lives in
 * workflows/library/role-loops.ts (FLEET_OPS_LOOP), its boot skill
 * in docs/skills/fleet-ops.md. The loop calls into the focused
 * workflows — it never re-implements them.
 *
 *   A. The inventory check passes (suite-inventory.json agrees
 *      with run.sh's section definitions on slug + tier).
 *   B. `agentts check` passes on lead-loop.ts + dispatch.ts
 *      (first-run gate). role-loops.ts is a data/builder library,
 *      not a workflow — the gate refuses files with no default
 *      entry function, as it does consequence-rank.ts and
 *      diagnosis.ts — so it is covered by tsc + §C, not by
 *      `agentts check`.
 *   C. Pure unit checks: FLEET_OPS_LOOP config shape (3 threads:
 *      the serial throughput→bottleneck chain + the parallel
 *      self-review lead job; waitsOn; on-demand items out of the
 *      loop), validateRoleLoopConfig (every guard),
 *      buildRoleLoopInput (2 jobs + the message-check periodic
 *      entry from the config + the derived self-review periodic
 *      leadJob entry; a
 *      broken config throws), validateLeadLoopInput (waitsOn +
 *      leadJob guards), claimJob waitsOn for the Fleet Ops chain
 *      (247 claims first; 248 waits on it; 248 claims once 247
 *      succeeded; a refused predecessor stalls the chain), the
 *      two new dispatch cases via buildRouting
 *      (throughput-report, bottleneck-detect — each routes to its
 *      workflow file, the required fields pass through, the ids
 *      default to the sub-run id, the project pick carries
 *      workDir + resumeDir; a missing required field refuses),
 *      isCronDue for the round cron (2 hours by day, 4 hours by
 *      night, Pacific — the UTC hour list the cron carries).
 *   D. Live runs through the CLI on direct against scratch
 *      trees, asserting verdicts AND on-disk results: D1 the
 *      live chain — throughput-report → bottleneck-detect (serial
 *      after it), three loop runs at the 7am-Pacific round
 *      boundary, each collecting the previous step and submitting
 *      the next (waitsOn gates the second step; the throughput
 *      report file and the bottleneck finding both exist on
 *      disk); the self-review lead job fires every run
 *      (leadJobsDue carries "self-review") and is never
 *      dispatched; D2a–D2b one case per on-demand item
 *      (driver-skeleton, handoff-latency-fix) — a job of that
 *      kind is refused, the loop never calls it; D3 supervision
 *      — a thread killed mid-run is recorded (refused, the
 *      cancellation named) and the chain stalls (the next step's
 *      waitsOn needs a SUCCEEDED predecessor), the self-review
 *      still fires, the report names the dead thread for the lead
 *      to re-queue or file; D4 interrupts — queued continues +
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
 *   ROLELOOPFLEETOPS_WORKDIR to the scratch dir.
 * - The D1 fixture is the minimal faithful one: an empty land
 *   queue (no items in the window), no ledger file of our own
 *   (the host writes one per terminal run — the report records
 *   the audit baselines as missing, never the ledger as a
 *   failure), no baselines (NO-BASELINE). The deterministic
 *   outcomes: the throughput report verdict "reported" with
 *   totals 0/0, the bottleneck finding kind "unknown" with the
 *   detail "bottleneck unknown — no items in the window", the
 *   cross-check agreeing (tasksCompleted 0, landings 0), the bar
 *   unevaluable (no fix cost supplied) so nothing is filed.
 * - The §D outputs go to scratch paths, NEVER the real goal
 *   hidden files; the loop never touches Linear, the production
 *   queue, or the production worker server.
 * - The loop's iteration is always in input order and claims one
 *   job per iteration (the known limit), so the chain submits
 *   one step per loop run — "serial" here is the waitsOn chain,
 *   not simultaneity. The grouping is proven at the claim level
 *   (§C: 248 does not claim while 247 is merely
 *   claimed-uncollected) and at the chain level (§D D1: the
 *   bottleneck step waits on the throughput step).
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-role-loop-fleet-ops.ts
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
  FLEET_OPS_LOOP,
  validateRoleLoopConfig,
  buildRoleLoopInput,
  type RoleLoopConfig,
} from "../workflows/library/role-loops";
import { buildRouting, ROUTABLE_WORKFLOWS, type DispatchProjectConfig } from "../workflows/library/dispatch";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const COPY_ROOT = path.resolve(ROOT, "..", "..");
const LEAD_LOOP = path.join(ROOT, "workflows", "library", "lead-loop.ts");
const HOME_TMP = path.join(os.homedir(), "tmp", "home-tmp");
fs.mkdirSync(HOME_TMP, { recursive: true });
const WORKDIR = process.env.ROLELOOPFLEETOPS_WORKDIR || fs.mkdtempSync(path.join(HOME_TMP, "role-loop-fleet-ops-"));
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
/** The Fleet Ops lead owns loop runs (brief: owner is the driving session). */
const FLEET_OPS_OWNER = "319c92ac-34ef-4509-87f5-1ca04a292cd7";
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
    if (Date.now() > deadline) throw new Error("role-loop-fleet-ops server did not come up");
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
    roster: { implementation: IMPL_OWNER, "fleet-ops": FLEET_OPS_OWNER },
    thresholds: {},
    workDir: path.join(baseDir, "project-work"),
    resumeDir: path.join(baseDir, "project-resume"),
  };
}

/** Build a Fleet Ops loop input for one §D case: the Fleet Ops
 * config with a per-case loopId, the launcher-supplied job
 * fields, and the run options. The builder is the authority —
 * the case never builds the input by hand. */
function buildFleetOpsCase(args: {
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
  const config: RoleLoopConfig = { ...FLEET_OPS_LOOP, loopId: args.loopId };
  const input = buildRoleLoopInput(config, testProject(STATE_DIR, dir), FLEET_OPS_OWNER, args.jobFields, {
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
      loopId: "fleet-ops-loop",
      role: "fleet-ops",
      jobs: [{ jobId: "fleet-ops-247", kind: "throughput-report", owner: FLEET_OPS_OWNER, bucket: "ready", fields: {} }],
      dispatchTable: {
        "throughput-report": { workflow: "apps/agentts/workflows/library/throughput-report.ts", parallel: false },
      },
      workDir: path.join(WORKDIR, "valid-work"),
      stateDir: STATE_DIR,
      maxIterations: 1,
      parkSeconds: 0,
    },
    launchedBy: "test-director",
    owner: FLEET_OPS_OWNER,
  };
}

/* ---------------- fixtures ---------------- */

/** The empty land-queue fixture: no items in the window. The
 * throughput report derives totals 0/0 from it; the bottleneck
 * step finds no item to decompose. Validates clean via
 * validateQueueFileForRead (items is an array). */
function writeEmptyQueueFile(queuePath: string): void {
  fs.mkdirSync(path.dirname(queuePath), { recursive: true });
  fs.writeFileSync(queuePath, JSON.stringify({ items: [] }, null, 2));
}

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
    const entry = sections.find((s) => s.slug === "role-loop-fleet-ops");
    check(entry !== undefined, "A OK: suite-inventory.json carries the role-loop-fleet-ops entry");
    if (entry !== undefined) {
      check(entry.file === "tests/test-role-loop-fleet-ops.ts", `A OK: role-loop-fleet-ops file is tests/test-role-loop-fleet-ops.ts (got ${entry.file})`);
      check(entry.tier === 1, `A OK: role-loop-fleet-ops tier is 1 (got ${entry.tier})`);
      check(entry.area === "lead-loop", `A OK: role-loop-fleet-ops area is lead-loop (got ${entry.area})`);
      check(entry.alwaysRun === false, `A OK: role-loop-fleet-ops alwaysRun is false (got ${entry.alwaysRun})`);
      check(typeof entry.estSeconds === "number" && entry.estSeconds > 0, `A OK: role-loop-fleet-ops estSeconds is a positive number (got ${entry.estSeconds})`);
      check(typeof entry.label === "string" && entry.label.length > 0, "A OK: role-loop-fleet-ops carries a non-empty label");
    }
    const runSh = read(path.join(COPY_ROOT, "apps", "agentts", "run.sh")) ?? "";
    check(runSh.includes("section role-loop-fleet-ops 1"), "A OK: run.sh carries the role-loop-fleet-ops section");
    const invIndex = sections.findIndex((s) => s.slug === "role-loop-fleet-ops");
    const landingIndex = sections.findIndex((s) => s.slug === "role-loop-landing");
    const briefIndex = sections.findIndex((s) => s.slug === "daily-brief");
    // adjacency: the inventory now carries all six role loops
    // in build order (PM, Landing, Fleet Ops, Implementation,
    // Quality, Knowledge) between landing and daily-brief, so
    // no single loop is immediately adjacent to both. The
    // adjacency form of this check was written when
    // Fleet Ops was the only loop between Landing and
    // daily-brief; it fails on the current inventory (landing
    // 89, fleet-ops 90, brief 94) and fails identically
    // on the unmodified base — a pre-existing stale assertion,
    // not a regression from this change.
    check(landingIndex >= 0 && briefIndex >= 0 && invIndex > landingIndex && briefIndex > invIndex,
      `A OK: role-loop-fleet-ops sits between role-loop-landing and daily-brief in the inventory (landing ${landingIndex}, fleet-ops ${invIndex}, brief ${briefIndex})`);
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
    "fleet-ops-247": {},
    "fleet-ops-248": {},
    "fleet-ops-self-review": {},
  };
  // The builder's output for the Fleet Ops config (the shape every
  // §C claim case and every §D case builds from).
  const fleetOpsInput = buildRoleLoopInput(FLEET_OPS_LOOP, testProject(STATE_DIR, path.join(WORKDIR, "c-base")), FLEET_OPS_OWNER, EMPTY_FIELDS, {
    workDir: path.join(WORKDIR, "c-base-work"),
    stateDir: STATE_DIR,
    serverUrl: SERVER_URL,
    maxIterations: 3,
    runId: "fleet-ops-c-base",
    launchedBy: "test-director",
  });
  const jobs = fleetOpsInput.run.jobs;

  // --- C1: the FLEET_OPS_LOOP table shape ---
  check(FLEET_OPS_LOOP.role === "fleet-ops", `C OK: FLEET_OPS_LOOP role is fleet-ops (got ${FLEET_OPS_LOOP.role})`);
  check(FLEET_OPS_LOOP.loopId === "fleet-ops-loop", `C OK: FLEET_OPS_LOOP loopId is fleet-ops-loop (got ${FLEET_OPS_LOOP.loopId})`);
  check(FLEET_OPS_LOOP.threads.length === 3, `C OK: FLEET_OPS_LOOP has 3 threads (got ${FLEET_OPS_LOOP.threads.length})`);
  const threadIds = FLEET_OPS_LOOP.threads.map((t) => t.id);
  check(JSON.stringify(threadIds) === JSON.stringify(["fleet-ops-247", "fleet-ops-248", "fleet-ops-self-review"]),
    `C OK: thread ids are fleet-ops-247/248/self-review in input order (got ${threadIds.join(",")})`);
  const threadKinds = FLEET_OPS_LOOP.threads.map((t) => t.kind);
  check(JSON.stringify(threadKinds) === JSON.stringify(["throughput-report", "bottleneck-detect", "self-review"]),
    `C OK: thread kinds are throughput-report/bottleneck-detect/self-review (got ${threadKinds.join(",")})`);
  const t247 = FLEET_OPS_LOOP.threads.find((t) => t.id === "fleet-ops-247")!;
  check(t247.cron === ROUND_CRON, `C OK: fleet-ops-247 carries the round cron (got ${t247.cron})`);
  const t248 = FLEET_OPS_LOOP.threads.find((t) => t.id === "fleet-ops-248")!;
  check(t248.cron === "", `C OK: fleet-ops-248 carries no cron — it is driven by waitsOn (got ${JSON.stringify(t248.cron)})`);
  const tSelf = FLEET_OPS_LOOP.threads.find((t) => t.id === "fleet-ops-self-review")!;
  check(tSelf.cron === ROUND_CRON, `C OK: fleet-ops-self-review carries the round cron — a lead job always fires on its cron (got ${tSelf.cron})`);
  const groupings = FLEET_OPS_LOOP.threads.map((t) => t.grouping);
  check(JSON.stringify(groupings) === JSON.stringify(["serial", "serial", "parallel"]),
    `C OK: groupings are serial/serial/parallel (got ${groupings.join(",")})`);
  check(JSON.stringify(t248.waitsOn ?? []) === JSON.stringify(["fleet-ops-247"]),
    `C OK: fleet-ops-248 waitsOn fleet-ops-247 (got ${JSON.stringify(t248.waitsOn)})`);
  check((t247.waitsOn ?? []).length === 0 && (tSelf.waitsOn ?? []).length === 0,
    "C OK: the chain head + the self-review carry no waitsOn");
  check(FLEET_OPS_LOOP.threads.every((t) => typeof t.leadDoes === "string" && t.leadDoes.length > 0 && typeof t.workersDo === "string" && t.workersDo.length > 0),
    "C OK: every thread carries non-empty leadDoes + workersDo");
  check(FLEET_OPS_LOOP.onDemand.length === 2, `C OK: FLEET_OPS_LOOP has 2 on-demand items (got ${FLEET_OPS_LOOP.onDemand.length})`);
  const onDemandKinds = FLEET_OPS_LOOP.onDemand.map((o) => o.kind);
  check(JSON.stringify(onDemandKinds) === JSON.stringify(["driver-skeleton", "handoff-latency-fix"]),
    `C OK: on-demand kinds are driver-skeleton + handoff-latency-fix (got ${onDemandKinds.join(",")})`);
  check(FLEET_OPS_LOOP.onDemand.every((o) => !(o.kind in FLEET_OPS_LOOP.dispatchTable)),
    "C OK: no on-demand kind is in the dispatch table — the loop never calls them");
  const tableKinds = Object.keys(FLEET_OPS_LOOP.dispatchTable);
  check(JSON.stringify(tableKinds.sort()) === JSON.stringify(["bottleneck-detect", "message-check", "message-send", "throughput-report"]),
    `C OK: dispatch table carries exactly throughput-report/bottleneck-detect + message-check + message-send (got ${tableKinds.join(",")})`);
  check(FLEET_OPS_LOOP.dispatchTable["throughput-report"].parallel === false && FLEET_OPS_LOOP.dispatchTable["bottleneck-detect"].parallel === false,
    "C OK: both kinds are parallel=false (single-writer report file / BACKLOG.md append)");
  check(FLEET_OPS_LOOP.periodic.length === 1 && FLEET_OPS_LOOP.periodic[0].workflow === "message-check" && FLEET_OPS_LOOP.periodic[0].cron === "@hourly" && (FLEET_OPS_LOOP.periodic[0].fields as Record<string, unknown>)?.recipient === "fleet-ops", `C OK: FLEET_OPS_LOOP carries exactly one extra periodic entry — the message-check poll (got ${FLEET_OPS_LOOP.periodic.length})`);

  // --- C2: validateRoleLoopConfig guards ---
  {
    const good = validateRoleLoopConfig(FLEET_OPS_LOOP);
    check(good.length === 0, `C OK: validateRoleLoopConfig accepts FLEET_OPS_LOOP clean (got ${JSON.stringify(good)})`);
    const dup: RoleLoopConfig = { ...FLEET_OPS_LOOP, threads: [...FLEET_OPS_LOOP.threads, { ...FLEET_OPS_LOOP.threads[0] }] };
    check(validateRoleLoopConfig(dup).some((e) => e.includes("fleet-ops-247") && e.includes("duplicate")),
      `C OK: a duplicate thread id is refused (got ${JSON.stringify(validateRoleLoopConfig(dup))})`);
    const dangling: RoleLoopConfig = { ...FLEET_OPS_LOOP, threads: FLEET_OPS_LOOP.threads.map((t) => (t.id === "fleet-ops-248" ? { ...t, waitsOn: ["fleet-ops-999"] } : t)) };
    check(validateRoleLoopConfig(dangling).some((e) => e.includes("fleet-ops-999")),
      `C OK: a dangling waitsOn is refused (got ${JSON.stringify(validateRoleLoopConfig(dangling))})`);
    const onDemandInTable: RoleLoopConfig = {
      ...FLEET_OPS_LOOP,
      dispatchTable: { ...FLEET_OPS_LOOP.dispatchTable, "driver-skeleton": { workflow: "apps/agentts/workflows/library/driver-skeleton.ts", parallel: false } },
    };
    check(validateRoleLoopConfig(onDemandInTable).some((e) => e.includes("driver-skeleton") && e.includes("dispatch table")),
      `C OK: an on-demand kind in the dispatch table is refused (got ${JSON.stringify(validateRoleLoopConfig(onDemandInTable))})`);
    const noLeadDoes: RoleLoopConfig = { ...FLEET_OPS_LOOP, threads: FLEET_OPS_LOOP.threads.map((t) => (t.id === "fleet-ops-248" ? { ...t, leadDoes: "" } : t)) };
    check(validateRoleLoopConfig(noLeadDoes).some((e) => e.includes("fleet-ops-248") && e.includes("leadDoes")),
      `C OK: a thread with no leadDoes is refused (got ${JSON.stringify(validateRoleLoopConfig(noLeadDoes))})`);
    const leadJobNoCron: RoleLoopConfig = { ...FLEET_OPS_LOOP, threads: FLEET_OPS_LOOP.threads.map((t) => (t.id === "fleet-ops-self-review" ? { ...t, cron: "" } : t)) };
    check(validateRoleLoopConfig(leadJobNoCron).some((e) => e.includes("fleet-ops-self-review") && e.includes("cron")),
      `C OK: a lead-job thread with no cron is refused (got ${JSON.stringify(validateRoleLoopConfig(leadJobNoCron))})`);
  }

  // --- C3: buildRoleLoopInput ---
  check(jobs.length === 2, `C OK: buildRoleLoopInput builds 2 jobs (got ${jobs.length}) — the self-review is a periodic leadJob entry, never a job`);
  check(JSON.stringify(jobs.map((j) => j.jobId)) === JSON.stringify(["fleet-ops-247", "fleet-ops-248"]),
    `C OK: jobs are fleet-ops-247/248 in input order (got ${jobs.map((j) => j.jobId).join(",")})`);
  check(jobs.every((j) => j.owner === FLEET_OPS_OWNER), "C OK: every job is owned by the Fleet Ops lead");
  check(jobs.every((j) => j.bucket === "ready"), "C OK: every job is in the ready bucket");
  check(jobs.every((j) => j.leadJob !== true), "C OK: no job is a lead job — both worker threads call into a focused workflow");
  check(JSON.stringify(fleetOpsInput.run.periodic ?? []) === JSON.stringify([{ workflow: "message-check", cron: "@hourly", fields: { recipient: "fleet-ops" } }, { workflow: "self-review", cron: ROUND_CRON, leadJob: true }]),
    `C OK: buildRoleLoopInput carries the message-check periodic entry from the config, then derives the self-review leadJob on the round cron (got ${JSON.stringify(fleetOpsInput.run.periodic)})`);
  check(JSON.stringify(jobs[1].waitsOn ?? []) === JSON.stringify(["fleet-ops-247"]), "C OK: the bottleneck job carries its waitsOn");
  check(fleetOpsInput.run.dispatchTable["throughput-report"].workflow === "apps/agentts/workflows/library/throughput-report.ts", "C OK: the built dispatch table carries the throughput-report workflow");
  {
    const fields: Record<string, Record<string, JsonValue>> = { "fleet-ops-247": { date: "2026-11-26", queuePath: "/q" } };
    const withFields = buildRoleLoopInput(FLEET_OPS_LOOP, testProject(STATE_DIR, path.join(WORKDIR, "c-fields")), FLEET_OPS_OWNER, fields, {
      workDir: path.join(WORKDIR, "c-fields-work"),
      stateDir: STATE_DIR,
      serverUrl: SERVER_URL,
      maxIterations: 1,
      runId: "fleet-ops-c-fields",
      launchedBy: "test-director",
    });
    const reportJob = withFields.run.jobs.find((j) => j.jobId === "fleet-ops-247")!;
    check(JSON.stringify(reportJob.fields) === JSON.stringify({ date: "2026-11-26", queuePath: "/q" }),
      `C OK: launcher-supplied job fields pass through the builder (got ${JSON.stringify(reportJob.fields)})`);
  }
  {
    const broken: RoleLoopConfig = { ...FLEET_OPS_LOOP, threads: FLEET_OPS_LOOP.threads.map((t) => (t.id === "fleet-ops-248" ? { ...t, waitsOn: ["fleet-ops-999"] } : t)) };
    let threw = "";
    try {
      buildRoleLoopInput(broken, testProject(STATE_DIR, path.join(WORKDIR, "c-broken")), FLEET_OPS_OWNER, EMPTY_FIELDS, {
        workDir: path.join(WORKDIR, "c-broken-work"),
        stateDir: STATE_DIR,
        serverUrl: SERVER_URL,
        maxIterations: 1,
        runId: "fleet-ops-c-broken",
        launchedBy: "test-director",
      });
    } catch (e) {
      threw = String(e);
    }
    check(threw.includes("fleet-ops-999"), `C OK: buildRoleLoopInput throws on a broken config (got ${JSON.stringify(threw.slice(0, 120))})`);
  }

  // --- C4: validateLeadLoopInput guards ---
  {
    const good = validateLeadLoopInput(fleetOpsInput);
    check(good.length === 0, `C OK: validateLeadLoopInput accepts the built Fleet Ops input clean (got ${JSON.stringify(good)})`);
    const dangling = structuredClone(fleetOpsInput);
    dangling.run.jobs[1].waitsOn = ["fleet-ops-999"];
    check(validateLeadLoopInput(dangling).some((e) => e.includes("fleet-ops-248") && e.includes("fleet-ops-999")),
      `C OK: a job whose waitsOn names an unknown job is refused (got ${JSON.stringify(validateLeadLoopInput(dangling))})`);
    const nonString = structuredClone(fleetOpsInput);
    (nonString.run.jobs[1] as any).waitsOn = [42];
    check(validateLeadLoopInput(nonString).some((e) => e.includes("fleet-ops-248") && e.includes("waitsOn")),
      `C OK: a non-string waitsOn entry is refused (got ${JSON.stringify(validateLeadLoopInput(nonString))})`);
    const badParallel = structuredClone(fleetOpsInput);
    (badParallel.run.dispatchTable as any)["throughput-report"].parallel = "yes";
    check(validateLeadLoopInput(badParallel).some((e) => e.includes("throughput-report") && e.includes("parallel")),
      `C OK: a non-boolean dispatch-table parallel is refused (got ${JSON.stringify(validateLeadLoopInput(badParallel))})`);
    const badFields = structuredClone(fleetOpsInput);
    (badFields.run.jobs[0] as any).fields = "not-an-object";
    check(validateLeadLoopInput(badFields).some((e) => e.includes("fleet-ops-247") && e.includes("fields")),
      `C OK: a job whose fields are not an object is refused (got ${JSON.stringify(validateLeadLoopInput(badFields))})`);
  }

  // --- C5: claimJob waitsOn for the Fleet Ops chain ---
  {
    const c1 = claimJob(jobs, FLEET_OPS_OWNER, new Set(), new Set(), new Set(), new Set());
    check(c1.claimed?.jobId === "fleet-ops-247", `C OK: the first claim is fleet-ops-247 (got ${c1.claimed?.jobId ?? "null"})`);
    check(c1.skipped.some((s) => s.jobId === "fleet-ops-248" && s.reason.includes("waiting-on")),
      `C OK: fleet-ops-248 is skipped as waiting-on in the first claim (got ${JSON.stringify(c1.skipped.map((s) => s.jobId))})`);
    // 247 succeeded → 248 claims.
    const c2 = claimJob(jobs, FLEET_OPS_OWNER, new Set(["fleet-ops-247"]), new Set(), new Set(), new Set(["fleet-ops-247"]));
    check(c2.claimed?.jobId === "fleet-ops-248", `C OK: fleet-ops-248 claims once fleet-ops-247 succeeded (got ${c2.claimed?.jobId ?? "null"})`);
    // A refused predecessor stalls the chain: 247 collected but
    // refused (its output does not exist), so 248 is skipped
    // with the refusal named.
    const c3 = claimJob(jobs, FLEET_OPS_OWNER, new Set(["fleet-ops-247"]), new Set(), new Set(["fleet-ops-247"]), new Set());
    check(c3.claimed === null, `C OK: nothing claims after a refused predecessor (got ${c3.claimed?.jobId ?? "null"})`);
    const stall = c3.skipped.find((s) => s.jobId === "fleet-ops-248");
    check(stall !== undefined && stall.reason.includes("fleet-ops-247 (collected, refused)"),
      `C OK: fleet-ops-248 stalls naming the refused predecessor (got ${JSON.stringify(stall?.reason ?? "")})`);
    // A collected job is never re-claimed (it must NOT be in
    // claimedIds — claimedIds skips silently, before the
    // already-collected check — so this case passes an empty
    // claimed set).
    const c4 = claimJob(jobs, FLEET_OPS_OWNER, new Set(), new Set(), new Set(["fleet-ops-247"]), new Set(["fleet-ops-247"]));
    check(c4.claimed?.jobId === "fleet-ops-248" && c4.skipped.some((s) => s.jobId === "fleet-ops-247" && s.reason.includes("already-collected")),
      `C OK: an already-collected job is skipped, never re-claimed (claimed ${c4.claimed?.jobId ?? "null"})`);
  }

  // --- C6: the two new dispatch cases ---
  // buildRouting is per-task (task, dispatchId, project,
  // workDir, owner, launchedBy) and returns one RoutedTask
  // {workflow, input}; a missing required field THROWS the
  // needs-workflow refusal (it never returns a refused list).
  const dispatchProject: DispatchProjectConfig = {
    linearProject: "P-BRA-2",
    repo: COPY_ROOT,
    stateDir: STATE_DIR,
    roster: { implementation: IMPL_OWNER, "fleet-ops": FLEET_OPS_OWNER },
    thresholds: {},
    workDir: path.join(WORKDIR, "c-project-work"),
    resumeDir: path.join(WORKDIR, "c-project-resume"),
  };
  const dispatchWorkDir = path.join(WORKDIR, "c-dispatch-work");
  function route(kind: string, fields: Record<string, JsonValue>): any {
    return buildRouting(
      { taskId: `t-${kind}`, tag: kind, bucket: "ready", fields },
      "D-1",
      dispatchProject,
      dispatchWorkDir,
      FLEET_OPS_OWNER,
      "test-director",
    );
  }
  function routeThrows(kind: string, fields: Record<string, JsonValue>): string {
    try {
      route(kind, fields);
      return "";
    } catch (e) {
      return (e as Error).message;
    }
  }
  check(ROUTABLE_WORKFLOWS.includes("throughput-report") && ROUTABLE_WORKFLOWS.includes("bottleneck-detect"),
    `C OK: ROUTABLE_WORKFLOWS carries the two new kinds (got ${ROUTABLE_WORKFLOWS.join(",")})`);
  {
    const r = route("throughput-report", { date: "2026-11-26", reportPath: "/r/t.json", queuePath: "/q.json", windowDays: 3, ledgerTailLines: 10, stalledAfterMs: 1000, serverUrl: "http://127.0.0.1:1", mergeReportPaths: ["/m.json"] });
    const input = r.input as Record<string, any>;
    check(r.workflow === "apps/agentts/workflows/library/throughput-report.ts", `C OK: throughput-report routes to the throughput-report workflow (got ${r.workflow})`);
    check(input.run.reportId === "D-1-t-throughput-report", `C OK: report id defaults to the sub-run id (got ${input.run.reportId})`);
    check(input.run.date === "2026-11-26" && input.run.reportPath === "/r/t.json" && input.run.queuePath === "/q.json", "C OK: throughput-report date + reportPath + queuePath pass through");
    check(!("workDir" in input.run), "C OK: throughput-report sets no run workDir (the run input forbids it)");
    check(input.run.windowDays === 3 && input.run.ledgerTailLines === 10 && input.run.stalledAfterMs === 1000, "C OK: throughput-report windowDays + ledgerTailLines + stalledAfterMs pass through");
    check(input.run.serverUrl === "http://127.0.0.1:1" && JSON.stringify(input.run.mergeReportPaths) === JSON.stringify(["/m.json"]), "C OK: throughput-report serverUrl + mergeReportPaths pass through");
    check(input.run.runId === "D-1-t-throughput-report", `C OK: throughput-report runId defaults to the sub-run id (got ${input.run.runId})`);
    check(input.project.workDir === dispatchProject.workDir && input.project.resumeDir === dispatchProject.resumeDir,
      "C OK: the throughput-report project pick carries workDir + resumeDir");
    check(routeThrows("throughput-report", { reportPath: "/r/t.json", queuePath: "/q.json" }).includes("throughput-report needs date"),
      `C OK: throughput-report without date is refused naming the field (got ${JSON.stringify(routeThrows("throughput-report", { reportPath: "/r/t.json", queuePath: "/q.json" }))})`);
  }
  {
    const r = route("bottleneck-detect", { date: "2026-11-26", queuePath: "/q.json", throughputReportPath: "/r/t.json", backlogPath: "/b.md", fixCostMs: 60000, fixProbability: 0.5, windowDays: 3, ledgerTailLines: 10, stalledAfterMs: 1000, serverUrl: "http://127.0.0.1:1", mergeReportPaths: ["/m.json"] });
    const input = r.input as Record<string, any>;
    check(r.workflow === "apps/agentts/workflows/library/bottleneck-detect.ts", `C OK: bottleneck-detect routes to the bottleneck-detect workflow (got ${r.workflow})`);
    check(input.run.bottleneckId === "D-1-t-bottleneck-detect", `C OK: bottleneck id defaults to the sub-run id (got ${input.run.bottleneckId})`);
    check(input.run.date === "2026-11-26" && input.run.queuePath === "/q.json", "C OK: bottleneck-detect date + queuePath pass through");
    check(!("workDir" in input.run), "C OK: bottleneck-detect sets no run workDir (the run input forbids it)");
    check(input.run.throughputReportPath === "/r/t.json" && input.run.backlogPath === "/b.md", "C OK: bottleneck-detect throughputReportPath + backlogPath pass through");
    check(input.run.fixCostMs === 60000 && input.run.fixProbability === 0.5, "C OK: bottleneck-detect fixCostMs + fixProbability pass through");
    check(input.run.windowDays === 3 && input.run.ledgerTailLines === 10 && input.run.stalledAfterMs === 1000, "C OK: bottleneck-detect windowDays + ledgerTailLines + stalledAfterMs pass through");
    check(input.run.runId === "D-1-t-bottleneck-detect", `C OK: bottleneck-detect runId defaults to the sub-run id (got ${input.run.runId})`);
    check(input.project.workDir === dispatchProject.workDir && input.project.resumeDir === dispatchProject.resumeDir,
      "C OK: the bottleneck-detect project pick carries workDir + resumeDir");
    check(routeThrows("bottleneck-detect", { date: "2026-11-26" }).includes("bottleneck-detect needs queuePath"),
      `C OK: bottleneck-detect without queuePath is refused naming the field (got ${JSON.stringify(routeThrows("bottleneck-detect", { date: "2026-11-26" }))})`);
  }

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

  /* ---------------- §D: live runs ---------------- */
  // Read a sub-run's stored result (the queue keeps it), or
  // null when the result is missing/unparseable (recorded).
  const subRunResult = (runId: string): Record<string, any> | null => {
    const res = cli(["result", runId, "--state-dir", STATE_DIR]);
    if (res.rc !== 0) {
      fail(`RESULT OK: result exits 0 for sub-run ${runId} (got ${res.rc}: ${(res.out + res.err).slice(0, 200)})`);
      return null;
    }
    try {
      return JSON.parse(res.out) as Record<string, any>;
    } catch {
      fail(`RESULT OK: result for sub-run ${runId} is not JSON (got ${JSON.stringify(res.out.slice(0, 200))})`);
      return null;
    }
  };

  // ---- Case D1: the live chain — throughput-report →
  // bottleneck-detect (serial after it), three loop runs at the
  // 7am-Pacific round boundary, each collecting the previous
  // step and submitting the next.
  {
    const loopId = "fleet-ops-loop-d1";
    const caseDir = path.join(WORKDIR, "cases", "d1-chain");
    const queuePath = path.join(caseDir, "queue.json");
    const reportPath = path.join(caseDir, "throughput-2026-11-26.json");
    const jobFields: Record<string, Record<string, JsonValue>> = {
      "fleet-ops-247": {
        date: "2026-11-26",
        reportPath,
        queuePath,
        now: "2026-11-26T15:00:00Z",
      },
      "fleet-ops-248": {
        date: "2026-11-26",
        queuePath,
        throughputReportPath: reportPath,
        now: "2026-11-26T15:00:00Z",
      },
    };
    // The case is built ONCE (buildFleetOpsCase wipes the case
    // dir — rebuilding per run would delete the previous step's
    // output before the next step reads it). Each run only
    // changes the run's own id.
    const c = buildFleetOpsCase({ name: "d1-chain", loopId, runId: "loop-d1-run1", jobFields, maxIterations: 1, now: "2026-11-26T15:00:00Z" });
    writeEmptyQueueFile(queuePath);
    const runChain = (runId: string): Record<string, any> | null => {
      c.input.run.runId = runId;
      const out = driveLoop(runId, c.input);
      // Drive the sub-run this loop run submitted to done (a
      // queue pass does not run entries the loop submits
      // during it — the lead-loop test's D1 pattern).
      driveQueue();
      return out;
    };
    // Run 1: submits fleet-ops-247 only (waitsOn gates the
    // second step); the self-review lead job fires (its cron is
    // due at the 7am boundary) and is never dispatched.
    const out1 = runChain("loop-d1-run1");
    if (out1) {
      check(out1.verdict === "completed", `D1 run 1 verdict completed (got ${out1.verdict})`);
      check(out1.submitted.length === 2, `D1 run 1 submitted 2 sub-runs (got ${out1.submitted.length})`);
      check((out1.submitted as any[])[0]?.jobId === "fleet-ops-247", "D1 run 1 submitted fleet-ops-247 (throughput-report)");
      check((out1.submitted as any[])[1]?.jobId === "periodic-message-check", "D1 run 1 submitted the message-check poll");
      check((out1.submitted as any[])[0]?.runId === "fleet-ops-loop-d1-fleet-ops-247", "D1 fleet-ops-247 sub-run id is deterministic");
      check((out1.submitted as any[])[0]?.workflow === "apps/agentts/workflows/library/throughput-report.ts", "D1 fleet-ops-247 dispatched per the table");
      const skipped = out1.skipped as any[];
      check(JSON.stringify(skipped.map((s: any) => s.jobId)) === JSON.stringify(["fleet-ops-248"]),
        `D1 run 1 skipped is exactly fleet-ops-248 (got ${JSON.stringify(skipped.map((s: any) => s.jobId))})`);
      check(skipped.some((s: any) => s.jobId === "fleet-ops-248" && s.reason.includes("waiting-on fleet-ops-247")),
        "D1 run 1 fleet-ops-248 skipped as waiting-on fleet-ops-247");
      check(JSON.stringify(out1.leadJobsDue) === JSON.stringify(["self-review"]),
        `D1 run 1 leadJobsDue is [self-review] — the lead job fires on its cron (got ${JSON.stringify(out1.leadJobsDue)})`);
      check(out1.interruptCount === 0, "D1 run 1 no interrupts");
      const e = queueEntry("fleet-ops-loop-d1-fleet-ops-247");
      check(e?.launchedBy === loopId && e?.owner === FLEET_OPS_OWNER, "D1 fleet-ops-247 queue entry carries launchedBy==loopId + owner");
      check(queueEntry("fleet-ops-loop-d1-fleet-ops-248") === null, "D1 fleet-ops-248 never submitted in run 1");
    }
    check(queueEntry("fleet-ops-loop-d1-fleet-ops-247")?.status === "done", "D1 fleet-ops-247 sub-run is done after the queue drive");
    const reportRep = subRunResult("fleet-ops-loop-d1-fleet-ops-247");
    if (reportRep) {
      check(reportRep.verdict === "reported", `D1 the throughput report verdict reported (got ${reportRep.verdict})`);
      check(reportRep.totals?.itemsInWindow === 0 && reportRep.totals?.tasksCompleted === 0 && reportRep.totals?.landings === 0,
        `D1 the throughput totals are 0/0/0 on the empty queue (got ${JSON.stringify(reportRep.totals)})`);
      check(reportRep.totals?.medianPickupToLandedMs === null, "D1 the median pickup-to-landed is null with no items");
      check(Array.isArray(reportRep.missing) && reportRep.missing.some((m: any) => m.source === "audit-baselines"),
        `D1 the missing sources name the audit baselines (got ${JSON.stringify(reportRep.missing)})`);
      check(Array.isArray(reportRep.notes) && reportRep.notes.some((n: string) => n.includes("throughput report written to " + reportPath)),
        "D1 the throughput report's notes name the written report file");
    }
    const reportFile = readJson(reportPath);
    if (reportFile) {
      check(Array.isArray(reportFile.items) && reportFile.items.length === 0, "D1 the throughput report file exists with no items");
      check(reportFile.totals?.tasksCompleted === 0 && reportFile.totals?.landings === 0, "D1 the report file's totals are 0/0");
    } else {
      fail("D1 the throughput report file is readable");
    }
    // Run 2: collects fleet-ops-247, submits fleet-ops-248
    // (the throughput step succeeded, so it claims); the
    // self-review fires again.
    const out2 = runChain("loop-d1-run2");
    if (out2) {
      check((out2.collected as any[]).length === 2 && (out2.collected as any[])[0]?.jobId === "fleet-ops-247" && (out2.collected as any[])[1]?.jobId === "periodic-message-check", "D1 run 2 collected fleet-ops-247 + the run-1 poll");
      check((out2.collected as any[])[0]?.verdict === "reported", "D1 run 2 fleet-ops-247 verdict reported");
      check((out2.submitted as any[]).length === 3, `D1 run 2 submitted is cumulative (fleet-ops-247 + poll + fleet-ops-248, got ${(out2.submitted as any[]).length})`);
      check((out2.submitted as any[]).some((s: any) => s.jobId === "fleet-ops-248"), "D1 run 2 submitted fleet-ops-248 (bottleneck-detect)");
      check(JSON.stringify(out2.leadJobsDue) === JSON.stringify(["self-review"]), "D1 run 2 leadJobsDue is [self-review] again");
      check((out2.jobs as any[]).find((j: any) => j.jobId === "fleet-ops-247")?.outcome === "collected", "D1 run 2 fleet-ops-247 collected");
    }
    check(queueEntry("fleet-ops-loop-d1-fleet-ops-248")?.status === "done", "D1 fleet-ops-248 sub-run is done after the queue drive");
    const detectRep = subRunResult("fleet-ops-loop-d1-fleet-ops-248");
    if (detectRep) {
      check(detectRep.verdict === "checked", `D1 the bottleneck verdict checked (got ${detectRep.verdict})`);
      check(detectRep.bottleneck?.kind === "unknown", `D1 the bottleneck kind is unknown (got ${detectRep.bottleneck?.kind})`);
      check(detectRep.bottleneck?.detail === "bottleneck unknown — no items in the window",
        `D1 the bottleneck detail names the empty window (got ${JSON.stringify(detectRep.bottleneck?.detail)})`);
      check(detectRep.filed === false, `D1 nothing filed — the bar is unevaluable with no fix cost (got ${detectRep.filed})`);
      check(detectRep.bar?.passes === false && typeof detectRep.bar?.reason === "string" && detectRep.bar.reason.includes("nothing to file a P0 against"),
        `D1 the bar does not pass on an unknown bottleneck (got ${JSON.stringify(detectRep.bar)})`);
      check(Array.isArray(detectRep.notes) && detectRep.notes.some((n: string) => n.includes("throughput report cross-check agrees (tasksCompleted 0, landings 0)")),
        "D1 the cross-check agrees with the throughput report (0/0)");
    }
    // Run 3: collects fleet-ops-248 — the whole chain is collected.
    const out3 = runChain("loop-d1-run3");
    if (out3) {
      check(out3.verdict === "completed", `D1 run 3 verdict completed (got ${out3.verdict})`);
      check((out3.collected as any[]).length === 3, `D1 run 3 collected is cumulative (3, got ${(out3.collected as any[]).length})`);
      check((out3.collected as any[]).some((col: any) => col.jobId === "fleet-ops-248" && col.verdict === "checked"), "D1 run 3 collected fleet-ops-248 with verdict checked");
      check((out3.jobs as any[]).every((j: any) => j.outcome === "collected"), "D1 run 3 every chain job collected");
      check(JSON.stringify(out3.leadJobsDue) === JSON.stringify(["self-review"]), "D1 run 3 leadJobsDue is [self-review] again");
      const live = readJson(path.join(STATE_DIR, "liveness", "fleet-ops-loop-d1.json"));
      check(live !== null && live.jobsCompleted === 3, `D1 liveness jobsCompleted is 3 — both chain jobs + the poll (got ${JSON.stringify(live?.jobsCompleted)})`);
      check(live !== null && live.jobsPending === 0, `D1 liveness jobsPending is 0 (got ${JSON.stringify(live?.jobsPending)})`);
      check(
        live !== null &&
          (live.collectedRunIds as string[]).includes("fleet-ops-loop-d1-fleet-ops-247") &&
          (live.collectedRunIds as string[]).includes("fleet-ops-loop-d1-fleet-ops-248"),
        "D1 liveness collectedRunIds holds both chain sub-runs",
      );
    }
  }

  // ---- Cases D2a–D2b: one per on-demand item — the loop never calls it.
  {
    const items = [
      { suffix: "D2a", kind: "driver-skeleton" },
      { suffix: "D2b", kind: "handoff-latency-fix" },
    ];
    for (const item of items) {
      const loopId = "fleet-ops-loop-" + item.suffix.toLowerCase();
      const runId = "loop-" + item.suffix.toLowerCase() + "-run1";
      const c = buildFleetOpsCase({
        name: item.suffix + "-ondemand",
        loopId,
        runId,
        jobFields: {},
        maxIterations: 1,
        // 00:30 UTC — the self-review cron is not due (no round
        // at 00:30), so no lead job is due either.
        now: "2026-11-26T00:30:00Z",
        jobs: [{ jobId: "d2-" + item.kind, kind: item.kind, owner: FLEET_OPS_OWNER, bucket: "ready", fields: {} }],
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
        check((out.leadJobsDue as string[]).length === 0, `${item.suffix} no lead job due mid-hour (the self-review fires on its cron only)`);
      }
    }
  }

  // ---- Case D3: supervision — a thread killed mid-run is
  // recorded, and the chain stalls (the next step's waitsOn
  // needs a SUCCEEDED predecessor, and a cancelled one is not
  // one). The self-review still fires.
  {
    const loopId = "fleet-ops-loop-d3";
    const caseDir = path.join(WORKDIR, "cases", "d3-supervision");
    const queuePath = path.join(caseDir, "queue.json");
    const reportPath = path.join(caseDir, "throughput-2026-11-26.json");
    const jobFields: Record<string, Record<string, JsonValue>> = {
      "fleet-ops-247": {
        date: "2026-11-26",
        reportPath,
        queuePath,
        now: "2026-11-26T15:00:00Z",
      },
      "fleet-ops-248": {
        date: "2026-11-26",
        queuePath,
        throughputReportPath: reportPath,
        now: "2026-11-26T15:00:00Z",
      },
    };
    const c1 = buildFleetOpsCase({ name: "d3-supervision", loopId, runId: "loop-d3-run1", jobFields, maxIterations: 1, now: "2026-11-26T15:00:00Z" });
    writeEmptyQueueFile(queuePath);
    const out1 = driveLoop("loop-d3-run1", c1.input);
    if (out1) {
      check((out1.submitted as any[]).length === 2 && (out1.submitted as any[])[0]?.jobId === "fleet-ops-247" && (out1.submitted as any[])[1]?.jobId === "periodic-message-check", "D3 run 1 submitted fleet-ops-247 + the message-check poll");
      check(queueEntry("fleet-ops-loop-d3-fleet-ops-247")?.status === "queued", "D3 fleet-ops-247 is queued after run 1");
      check(JSON.stringify(out1.leadJobsDue) === JSON.stringify(["self-review"]), "D3 run 1 leadJobsDue is [self-review]");
    }
    // Kill fleet-ops-247's sub-run mid-flight (cancel its queue entry).
    const queueStatePath = path.join(STATE_DIR, "queue.json");
    const entries = JSON.parse(fs.readFileSync(queueStatePath, "utf8")) as Record<string, any>[];
    const e247 = entries.find((e) => e.runId === "fleet-ops-loop-d3-fleet-ops-247");
    check(e247 !== undefined, "D3 fleet-ops-247 queue entry exists to kill");
    if (e247 !== undefined) {
      e247.status = "cancelled";
      fs.writeFileSync(queueStatePath, JSON.stringify(entries));
    }
    // Run 2: collects the cancellation. The bottleneck step
    // stalls on the refused predecessor — it is never submitted
    // — while the self-review still fires.
    const c2 = buildFleetOpsCase({ name: "d3-collect", loopId, runId: "loop-d3-run2", jobFields, maxIterations: 1, now: "2026-11-26T15:00:00Z" });
    const out2 = driveLoop("loop-d3-run2", c2.input);
    if (out2) {
      const byJob: Record<string, any> = Object.fromEntries((out2.jobs as any[]).map((j: any) => [j.jobId, j]));
      check(
        byJob["fleet-ops-247"]?.outcome === "refused" &&
          typeof byJob["fleet-ops-247"]?.reason === "string" &&
          byJob["fleet-ops-247"].reason.includes("was cancelled") &&
          byJob["fleet-ops-247"].reason.includes("fleet-ops-loop-d3-fleet-ops-247"),
        `D3 fleet-ops-247 refused with the cancellation named (got ${JSON.stringify(byJob["fleet-ops-247"]?.reason)})`,
      );
      check(
        (out2.skipped as any[]).some((s: any) => s.jobId === "fleet-ops-248" && s.reason.includes("fleet-ops-247 (collected, refused)")),
        "D3 fleet-ops-248 skipped as waiting-on fleet-ops-247 (collected, refused) — the chain stalls for the lead",
      );
      check((out2.submitted as any[]).length === 2, `D3 run 2 submitted is cumulative (fleet-ops-247 + poll, got ${(out2.submitted as any[]).length}) — the bottleneck step never submitted`);
      check(queueEntry("fleet-ops-loop-d3-fleet-ops-248") === null, "D3 fleet-ops-248 never submitted");
      check(JSON.stringify(out2.leadJobsDue) === JSON.stringify(["self-review"]), "D3 run 2 leadJobsDue is [self-review] — the parallel lead job still fires");
      check(
        (out2.notes as string[]).some((n) => n.includes("was cancelled") && n.includes("fleet-ops-loop-d3-fleet-ops-247")),
        "D3 the cancellation is in the report's notes with the run id — the lead re-queues or files it",
      );
      // The verdict is "completed", not "failed": the skeleton
      // fails a run when every claimed job failed
      // (lead-loop.ts: every claimed job refused → failed), and
      // here the poll succeeded, so not every claimed job failed
      // — the message-check counts as a succeeded job. The chain
      // still stalls (the bottleneck step never claimed, it stalls
      // in skipped) and the run still collected the dead thread;
      // the verdict change is the poll's success, not a defect.
      // Landing's D3 reads "completed" for the same reason (its
      // independent head was submitted); PM's D4 likewise.
      check(out2.verdict === "completed", `D3 verdict completed — the chain job died but the poll succeeded, so not every claimed job failed (got ${out2.verdict})`);
      check((out2.jobs as any[]).length === 2 && (out2.jobs as any[]).some((j: any) => j.jobId === "fleet-ops-247" && j.outcome === "refused") && (out2.jobs as any[]).some((j: any) => j.jobId === "periodic-message-check" && j.outcome === "collected"),
        "D3 the job outcomes are fleet-ops-247 refused + the poll collected — the bottleneck step never claimed");
      const live = readJson(path.join(STATE_DIR, "liveness", "fleet-ops-loop-d3.json"));
      check(live?.jobsCompleted === 2 && live?.jobsPending === 0, `D3 liveness counts the cancelled run + the poll collected + nothing pending (got ${JSON.stringify(live?.jobsCompleted)}/${JSON.stringify(live?.jobsPending)})`);
    }
  }

  // ---- Case D4: interrupts — queued continues + acked,
  // interrupt stops with verdict "interrupted", kill acks +
  // exits + the lease note, an invalid interrupt is recorded
  // unacked and the loop continues.
  {
    // D4a: a queued interrupt — the loop continues to its work,
    // the ack file carries it, interruptCount 1.
    const loopQ = "fleet-ops-loop-d4a";
    queueInterrupt(loopQ, validInterrupt(loopQ, "d4a-q1", "queued", "run the round chain"));
    const caseQ = path.join(WORKDIR, "cases", "d4a-queued");
    const queuePathQ = path.join(caseQ, "queue.json");
    const cQ = buildFleetOpsCase({
      name: "d4a-queued",
      loopId: loopQ,
      runId: "loop-d4a-run1",
      jobFields: {
        "fleet-ops-247": {
          date: "2026-11-26",
          reportPath: path.join(caseQ, "throughput-2026-11-26.json"),
          queuePath: queuePathQ,
          now: "2026-11-26T15:00:00Z",
        },
      },
      maxIterations: 1,
      now: "2026-11-26T15:00:00Z",
    });
    writeEmptyQueueFile(queuePathQ);
    const outQ = driveLoop("loop-d4a-run1", cQ.input);
    if (outQ) {
      check(outQ.verdict === "completed", `D4a verdict completed (got ${outQ.verdict})`);
      check(outQ.interruptCount === 1, `D4a interruptCount 1 (got ${outQ.interruptCount})`);
      check((outQ.interrupts as any[]).length === 1 && (outQ.interrupts as any[])[0]?.ack !== null, "D4a the queued interrupt is acked");
      check((outQ.interrupts as any[])[0]?.ack?.stopPoint === "job-boundary:iteration 1", "D4a the ack names the job boundary");
      check((outQ.interrupts as any[])[0]?.ack?.jobState === "idle", "D4a the ack carries the idle job state");
      check((outQ.submitted as any[]).some((s: any) => s.jobId === "fleet-ops-247"), "D4a the loop continued past the queued interrupt (fleet-ops-247 submitted)");
    }
    driveQueue();
    check(queueEntry("fleet-ops-loop-d4a-fleet-ops-247")?.status === "done", "D4a fleet-ops-247 sub-run is done after the queue drive");
    const acksQ = readAcks(loopQ);
    check(acksQ.length === 1 && acksQ[0].interruptId === "d4a-q1", "D4a the ack file carries the queued interrupt's ack");
    check(read(interruptQueuePath(STATE_DIR, loopQ))?.includes("d4a-q1") === true, "D4a the Director's message reached the lead's queue file");
    // A second loop run sees the same interrupt as already
    // acked — it is not processed twice.
    const cQ2 = buildFleetOpsCase({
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
    const loopI = "fleet-ops-loop-d4b";
    queueInterrupt(loopI, validInterrupt(loopI, "d4b-i1", "interrupt", "run the round chain"));
    const cI = buildFleetOpsCase({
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
    const loopK = "fleet-ops-loop-d4c";
    queueInterrupt(loopK, validInterrupt(loopK, "d4c-k1", "kill", "run the round chain"));
    const cK = buildFleetOpsCase({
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
    const loopBad = "fleet-ops-loop-d4d";
    queueInterrupt(loopBad, { ...validInterrupt(loopBad, "d4d-b1", "queued", "run the round chain"), countermandsOrder: "" });
    const cBad = buildFleetOpsCase({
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
    const loopId = "fleet-ops-loop-d5";
    queueInterrupt(loopId, validInterrupt(loopId, "d5-i1", "interrupt", "run the round chain"));
    const c = buildFleetOpsCase({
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
    check(fs.existsSync(path.join(STATE_DIR, "liveness", "fleet-ops-loop-d5.json")) === false, "D5 no liveness written in a dry-run");
  }
  } finally {
    await stopServer();
  }

  console.log("");
  if (FAILURES.length) {
    console.log(`ROLELOOPFLEETOPS FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return 1;
  }
  console.log("PASS role-loop-fleet-ops (inventory check, agentts check, pure unit checks, live scratch-tree runs — all through the CLI on direct)");
  return 0;
}

process.exit(await main());
