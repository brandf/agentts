#!/usr/bin/env bun
/**
 * Tests for the PM role process loop (the first of the six role
 * loops) + the interrupt protocol (shared, built once here) + the
 * PM skill's loop wiring.
 *
 * The PM loop is a named configuration of the generic role-loop
 * skeleton (leadLoop): its thread table lives in
 * workflows/library/role-loops.ts (PM_LOOP), its boot skill in
 * docs/skills/program-management.md. The loop calls into the
 * focused workflows — it never re-implements them.
 *
 *   A. The inventory check passes (suite-inventory.json agrees
 *      with run.sh's section definitions on slug + tier).
 *   B. `agentts check` passes on lead-loop.ts + dispatch.ts
 *      (first-run gate). role-loops.ts is a data/builder library,
 *      not a workflow — the gate refuses files with no default
 *      entry function, as it does consequence-rank.ts and
 *      diagnosis.ts — so it is covered by tsc + §C, not by
 *      `agentts check`.
 *   C. Pure unit checks: PM_LOOP config shape (5 threads, the
 *      daily serial chain + the hourly self-review lead job;
 *      waitsOn chain; on-demand items out of the loop),
 *      validateRoleLoopConfig (every guard), buildRoleLoopInput
 *      (4 jobs + the message-check periodic entry from the config
 *      + the derived self-review periodic entry; a
 *      broken config throws), validateLeadLoopInput (waitsOn +
 *      leadJob guards), claimJob waitsOn, validateInterrupt /
 *      validateInterruptAck (every guard), the interrupt
 *      scripts + parsers (queue read, ack read, ack append;
 *      malformed lines throw), processInterrupts (queued /
 *      interrupt / kill / invalid / a stop-level interrupt
 *      leaves later ones pending), the daily-brief dispatch
 *      case via buildRouting (full two-layer input, project
 *      workDir+resumeDir picked; a bad phase refuses), the
 *      triage + daily-feed dispatch cases (triageId/feedId
 *      default to the sub-run id; linearBin passes through),
 *      isCronDue for the hourly self-review boundary,
 *      buildLeadLoopReport (the "interrupted" verdict + the
 *      interrupt notes).
 *   D. Live runs through the CLI on direct against scratch
 *      trees, asserting verdicts AND on-disk results: D1 the
 *      live chain — triage → dependency mapping → daily queue
 *      feed → daily brief, five loop runs, each collecting the
 *      previous step and submitting the next (waitsOn gates
 *      every step; the ranked queue, the graph, the feed, the
 *      brief HTML, and the aggregation all exist on disk; the
 *      self-review fires from the loop on the hour boundary);
 *      D2a–D2d one case per on-demand item (BRA-249, BRA-250,
 *      the scoping-doc procedure, the close-check procedure) —
 *      a job of that kind is refused, the loop never calls it;
 *      D3 the self-review fires on the hour boundary from the
 *      loop and not mid-hour; D4 supervision — a thread killed
 *      mid-run is recorded (refused, the cancellation named),
 *      the parallel self-review still fires, and the report
 *      names the dead thread for the lead to re-queue or file;
 *      D5 interrupts — queued continues + acked (the ack file
 *      carries it, interruptCount 1), interrupt stops with
 *      verdict "interrupted" + an ack carrying stopPoint +
 *      jobState, kill acks + exits + the report note names the
 *      lease re-queue, a Director message reaches the lead's
 *      queue (asserted on the queue file, not the chat), an
 *      invalid interrupt is recorded unacked and the loop
 *      continues; D6 a dry-run with an interrupt-level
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
 *   ROLELOOPPM_WORKDIR to the scratch dir.
 * - The triage step runs against a stub `linear` CLI (canned
 *   list_issues envelopes) — the real Linear CLI is never
 *   called. The stub is passed through the job's fields as
 *   linearBin, which the triage dispatch case passes through.
 * - The §D outputs go to scratch paths, NEVER the real goal
 *   hidden files; the loop never touches Linear, the production
 *   queue, or the production worker server.
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-role-loop-pm.ts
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
  validateInterrupt,
  validateInterruptAck,
  interruptQueuePath,
  interruptAckPath,
  interruptQueueReadScript,
  parseInterrupts,
  interruptAckReadScript,
  parseInterruptAcks,
  interruptAckAppendScript,
  processInterrupts,
  buildLeadLoopReport,
  LEAD_LOOP_KNOWN_LIMIT,
  type LeadLoopInput,
  type LeadLoopProjectConfig,
  type LoopJob,
  type DispatchTableEntry,
  type JsonValue,
  type Interrupt,
} from "../workflows/library/lead-loop";
import {
  PM_LOOP,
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
const WORKDIR = process.env.ROLELOOPPM_WORKDIR || fs.mkdtempSync(path.join(HOME_TMP, "role-loop-pm-"));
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
/** The PM lead owns loop runs (brief: owner is the driving session). */
const PM_OWNER = "eea685c3-230e-4c26-a286-b7ea60687c70";
const IMPL_OWNER = "3e85493f-f748-4bcd-bec6-94be9c25b282";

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
    if (Date.now() > deadline) throw new Error("role-loop-pm server did not come up");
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

/** The shared project config for §D cases. */
function testProject(stateDir: string): LeadLoopProjectConfig {
  return {
    linearProject: "P-BRA-2",
    repo: COPY_ROOT,
    stateDir,
    roster: { implementation: IMPL_OWNER, pm: PM_OWNER },
    thresholds: {},
    workDir: path.join(WORKDIR, "project-work"),
    resumeDir: path.join(WORKDIR, "project-resume"),
  };
}

/** Build a PM loop input for one §D case: the PM config with a
 * per-case loopId, the launcher-supplied job fields, and the run
 * options. The builder is the authority — the case never builds
 * the input by hand. */
function buildPmCase(args: {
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
  const config: RoleLoopConfig = { ...PM_LOOP, loopId: args.loopId };
  const input = buildRoleLoopInput(config, testProject(STATE_DIR), PM_OWNER, args.jobFields, {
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
    project: testProject(STATE_DIR),
    run: {
      loopId: "pm-loop",
      role: "program-management",
      jobs: [{ jobId: "pm-210", kind: "triage", owner: PM_OWNER, bucket: "ready", fields: {} }],
      dispatchTable: {
        triage: { workflow: "apps/agentts/workflows/library/triage.ts", parallel: false },
      },
      workDir: path.join(WORKDIR, "valid-work"),
      stateDir: STATE_DIR,
      maxIterations: 1,
      parkSeconds: 0,
    },
    launchedBy: "test-director",
    owner: PM_OWNER,
  };
}

// --------------------------------------------- fixtures

/** Fixture GOAL.md for the chain's goal dir (same markers and
 * constructs as the triage/feed tests — the chain parses the
 * same GOAL.md triage does). */
const FIXTURE_GOAL = `# Goal

- **r2 priority order (Nov 20, re-prioritized with the three-tier model):**
  1. BRA-156 close-out (done Nov 20) → 2. BRA-212 Quality-lead pilot (completes on the BRA-159 acceptance run) → 3. BRA-159 merge workflow (acceptance run in flight)
  → 4. BRA-211 attribution + \`owner\` → 5. BRA-216 lead workflows + BRA-210 triage → 6. BRA-160 dynamic scheduler + BRA-213 long-lived workers → 7. BRA-176 dispatch + BRA-178 GC
  → 8. BRA-157 speculative prediction (ongoing) → 9. BRA-167 doc workflow → 10. BRA-168 demo scenario (last, the showcase). Supporting fixes
  (BRA-154, BRA-134/135/136, BRA-163, BRA-177, BRA-148–153) fold in as
  they block or between big items. BRA-155 closes when the Quality lead
  verifies real items end to end. Parallel track: BRA-111 cutover +
  BRA-124 (lands on its own gate, not r2). Out of r2: BRA-50 (Phase 3,
  r3), BRA-161/169/170 (r3), BRA-51 (parked).
- **Standard library of workflows, greatly expanded** — more reusable workflows in the library.

## Parallel-work map (added Nov 19)

Disjoint areas that can run in parallel (one worker each):
- **Engine** — BRA-129 (\`packages/durablets/src/durablets.c\` + extractor).
- **Workflows/library** — BRA-211, BRA-210 (\`library/triage.ts\`), BRA-122, BRA-138 (\`plan-driven-work.ts\`).
- **Driver/server** — BRA-133 (\`src/agentts-worker.ts\` ingestEvent).

## Other section
`;

// The D1 goal dir's BACKLOG.md (review-push first-batch item 2
// follow-up, heading 7462): post-item-2 the triage reads the open
// list from <goalDir>/BACKLOG.md, and the D1 fixture wrote only
// GOAL.md there — the triage refused with "BACKLOG.md not found".
// The 14 filings below are the D1 chain's open list, in the
// asserted queue order: the 10 ready filings first (file order),
// then BRA-167 (decision-gated), BRA-160 (blocked on open
// BRA-211), then BRA-50 (out of r2) and BRA-124 (parallel track)
// parked last. The rank sorts (bucket, file position, priority,
// key), so this file order IS the asserted queue order. The
// bodies carry only the bucket markers — no closure words, no
// extra dependencies — so every filing is open and the buckets
// are exactly as the old Linear-stub rank produced them.
const FIXTURE_BACKLOG = `# Backlog

## Unfiled: BRA-212 Quality-lead pilot

Quality-lead pilot for the r2 program.

## Unfiled: BRA-211 attribution + owner

Attribution and owner fields for the fleet.

## Unfiled: BRA-210 triage workflow

Triage workflow for the PM loop.

## Unfiled: BRA-216 lead workflows library

Lead workflows library.

## Unfiled: BRA-213 long-lived workers

Long-lived workers for the fleet.

## Unfiled: BRA-176 dispatch

Dispatch for the fleet.

## Unfiled: BRA-178 GC

Garbage collection for the fleet.

## Unfiled: BRA-157 speculative prediction

Speculative prediction for the fleet.

## Unfiled: BRA-168 demo scenario

Demo scenario, the showcase.

## Unfiled: BRA-155 parallel verification

Parallel verification for the fleet.

## Unfiled: BRA-167 doc workflow

Decision-gated: awaiting Brandon's decision on the doc format.

## Unfiled: BRA-160 dynamic scheduler

Depends on BRA-211 for the owner field.

## Unfiled: BRA-50 named routing

Out of r2: Phase 3, r3.

## Unfiled: BRA-124 briefing cutover

Parallel track: its own gate, not r2.

## PM triage step

The standing PM triage step: this section anchors the re-triage record the untriaged check appends each pass.
`;

interface LinearIssue {
  id: string;
  title: string;
  description: string;
  status: string;
  statusType: string;
  priority: { value: number; name: string };
  url: string;
}
function iss(
  id: string,
  title: string,
  statusType: string,
  priorityValue: number,
  priorityName: string,
  description = "",
): LinearIssue {
  return {
    id,
    title,
    description,
    status: statusType === "completed" ? "Done" : "Backlog",
    statusType,
    priority: { value: priorityValue, name: priorityName },
    url: "https://linear.app/brandf/issue/" + id,
  };
}
function envelope(issues: LinearIssue[]): string {
  return JSON.stringify({
    ok: true,
    result: { content: [{ text: JSON.stringify({ issues }), type: "text" }] },
  });
}
/** The chain's stub issue set: 14 open + 3 Done (the triage
 * test's case A — the queue order is the GOAL.md order within
 * buckets). */
function chainIssues(): LinearIssue[] {
  return [
    iss("BRA-212", "Quality-lead pilot", "backlog", 2, "High"),
    iss("BRA-211", "attribution + owner", "backlog", 1, "Urgent"),
    iss("BRA-210", "triage workflow", "backlog", 2, "High"),
    iss("BRA-216", "lead workflows library", "backlog", 2, "High"),
    iss("BRA-213", "long-lived workers", "backlog", 3, "Medium"),
    iss("BRA-176", "dispatch", "backlog", 2, "High"),
    iss("BRA-178", "GC", "backlog", 2, "High"),
    iss("BRA-157", "speculative prediction", "backlog", 1, "Urgent"),
    iss("BRA-168", "demo scenario", "backlog", 4, "Low"),
    iss("BRA-155", "parallel verification", "backlog", 1, "Urgent"),
    iss("BRA-167", "doc workflow", "backlog", 3, "Medium", "Decision-gated: awaiting Brandon's decision on the doc format."),
    iss("BRA-160", "dynamic scheduler", "backlog", 2, "High", "Depends on BRA-211 for the owner field."),
    iss("BRA-50", "named routing", "backlog", 3, "Medium"),
    iss("BRA-124", "briefing cutover", "backlog", 4, "Low"),
    iss("BRA-159", "merge workflow", "completed", 2, "High"),
    iss("BRA-156", "worker-per-copy", "completed", 2, "High"),
    iss("BRA-129", "engine", "completed", 2, "High"),
  ];
}

/** Install the stub `linear` CLI (cats TRIAGE_STUB_FILE) and
 * return its path. The leaf execs inherit this process's env,
 * so the stub file is set per case. */
function installStubLinear(): string {
  const stubDir = path.join(WORKDIR, "stub-linear");
  fs.mkdirSync(stubDir, { recursive: true });
  const stubPath = path.join(stubDir, "linear");
  fs.writeFileSync(
    stubPath,
    ["#!/bin/sh", 'cat "$TRIAGE_STUB_FILE"', ""].join("\n"),
  );
  fs.chmodSync(stubPath, 0o755);
  return stubPath;
}
function setStub(file: string): void {
  process.env.TRIAGE_STUB_FILE = file;
}
function writeStubIssues(name: string, issues: LinearIssue[]): string {
  const p = path.join(WORKDIR, "stub-issues-" + name + ".json");
  fs.writeFileSync(p, envelope(issues));
  return p;
}

// --------------------------------------------- daily-brief fixtures
// (the shapes the daily-brief test uses, trimmed to one report
// per lead per day — the aggregate phase reads them.)

const BRIEF_DATE = "2026-11-26";
const BRIEF_YESTERDAY = "2026-11-25";
const BRIEF_ROSTER = [
  { lead: "quality", chat_id: "0bc9a8c5-18fa-430c-b6c4-85a54c92b209" },
  { lead: "fleet-ops", chat_id: "319c92ac-34ef-4509-87f5-1ca04a292cd7" },
  { lead: "program-management", chat_id: "eea685c3-230e-4c26-a286-b7ea60687c70" },
  { lead: "implementation", chat_id: "3e85493f-f748-4bcd-bec6-94be9c25b282" },
  { lead: "landing", chat_id: "a25045a8-6678-417c-bcae-d1248594384a" },
  { lead: "knowledge", chat_id: "cdf16d22-d693-4133-be0a-1b87700db377" },
];
function briefReportFixture(lead: string, date: string): Record<string, unknown> {
  return {
    lead,
    date,
    status: `${lead} status for ${date}.`,
    reflections: [`${lead} reflection — never pasted into the brief.`],
    predictions: [{ claim: `${lead} will finish its queue this week.`, confidence: "high", horizon: "this week" }],
    solutions: [{ problem: `${lead} problem: a slow step in the loop.`, proposal: `${lead} proposal: measure it first.` }],
    needs_pm: [],
    numbers: { tasksDone: 1 },
  };
}
function buildBriefFixture(dir: string): {
  reportsDir: string;
  rosterPath: string;
  goalNotesPath: string;
  ledgerPath: string;
  predictorRecordPath: string;
  backlogPath: string;
  briefPath: string;
  aggregationPath: string;
  logPath: string;
} {
  const reportsDir = path.join(dir, "reports");
  fs.mkdirSync(reportsDir, { recursive: true });
  const rosterPath = path.join(dir, "roster.json");
  fs.writeFileSync(rosterPath, JSON.stringify(BRIEF_ROSTER, null, 2) + "\n");
  for (const entry of BRIEF_ROSTER) {
    fs.writeFileSync(
      path.join(reportsDir, `${entry.lead}-${BRIEF_DATE}.json`),
      JSON.stringify(briefReportFixture(entry.lead, BRIEF_DATE), null, 2) + "\n",
    );
    fs.writeFileSync(
      path.join(reportsDir, `${entry.lead}-${BRIEF_YESTERDAY}.json`),
      JSON.stringify(briefReportFixture(entry.lead, BRIEF_YESTERDAY), null, 2) + "\n",
    );
  }
  const goalNotesPath = path.join(dir, "GOAL.md");
  fs.writeFileSync(
    goalNotesPath,
    ["# AgentTS release 2", "", "The CPU-first program is mid-flight: the daily brief is next.", "", "## Objectives", "", "- Land the daily brief workflow.", ""].join("\n"),
  );
  const ledgerPath = path.join(dir, "run-ledger.jsonl");
  fs.writeFileSync(
    ledgerPath,
    [
      JSON.stringify({ version: 1, runId: "loop-fix-1", workflow: "lead-loop", status: "done", adapter: "direct", startedAt: "2026-11-26T01:00:00Z", finishedAt: "2026-11-26T01:05:00Z", wallMs: 300000 }),
      "",
    ].join("\n"),
  );
  const predictorRecordPath = path.join(dir, "predictor-record.md");
  fs.writeFileSync(
    predictorRecordPath,
    ["# Predictor record", "", "## 2026-11-25", "", "- implementation predicted the loop would land this week (high, this week).", ""].join("\n"),
  );
  const backlogPath = path.join(dir, "BACKLOG.md");
  fs.writeFileSync(
    backlogPath,
    ["# Backlog", "", "## BRA-300 Scheduler follow-up", "", "Land the scheduler next.", ""].join("\n"),
  );
  return {
    reportsDir,
    rosterPath,
    goalNotesPath,
    ledgerPath,
    predictorRecordPath,
    backlogPath,
    briefPath: path.join(dir, "files", `${BRIEF_DATE}-exec-brief.html`),
    aggregationPath: path.join(dir, "aggregation.json"),
    logPath: path.join(dir, "aggregation.log"),
  };
}

/** Append one interrupt line to a loop's interrupt queue file
 * (the Director's message arriving — the queue file IS the
 * queue; the chat message is the human-readable copy). */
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
    // --------------------------------------------- §A inventory check
    console.log("\n=== §A inventory check ===");
    {
      const r = spawnSync(BUN, [path.join(ROOT, "scripts", "suite-inventory.ts"), "check"], {
        encoding: "utf8",
        cwd: ROOT,
        env: { ...process.env },
      });
      check(r.status === 0, `INVENTORY OK: suite-inventory check exits 0 (got ${r.status}: ${(r.stdout + r.stderr).slice(0, 200)})`);
      check(
        /inventory check passed: \d+ sections, run\.sh agrees/.test(r.stdout ?? ""),
        `INVENTORY OK: check prints the agreement line (got ${JSON.stringify((r.stdout ?? "").slice(0, 120))})`,
      );
      const inv = readJson(path.join(ROOT, "suite-inventory.json")) as Record<string, any> | null;
      const entry = (inv?.sections as any[] | undefined)?.find((s: any) => s.slug === "role-loop-pm");
      check(entry !== undefined, "INVENTORY OK: suite-inventory.json carries the role-loop-pm entry");
      check(entry?.file === "tests/test-role-loop-pm.ts", `INVENTORY OK: role-loop-pm file is tests/test-role-loop-pm.ts (got ${entry?.file})`);
      check(entry?.tier === 1, `INVENTORY OK: role-loop-pm tier is 1 (got ${entry?.tier})`);
      check(entry?.area === "lead-loop", `INVENTORY OK: role-loop-pm area is lead-loop (got ${entry?.area})`);
      check(entry?.alwaysRun === false, `INVENTORY OK: role-loop-pm alwaysRun is false (got ${entry?.alwaysRun})`);
      check(typeof entry?.estSeconds === "number" && entry.estSeconds > 0, `INVENTORY OK: role-loop-pm estSeconds is a positive number (got ${entry?.estSeconds})`);
      const runSh = read(path.join(ROOT, "run.sh")) ?? "";
      check(runSh.includes("section role-loop-pm 1"), "INVENTORY OK: run.sh carries the role-loop-pm section");
    }

    // --------------------------------------------- §B agentts check
    console.log("\n=== §B agentts check ===");
    for (const f of ["workflows/library/lead-loop.ts", "workflows/library/dispatch.ts"]) {
      const r = cli(["check", f]);
      check(r.rc === 0, `CHECK OK: agentts check exits 0 on ${f} (got ${r.rc}: ${(r.out + r.err).slice(0, 200)})`);
      check(r.out.includes("CHECK OK"), `CHECK OK: ${f} prints CHECK OK`);
    }

    // --------------------------------------------- §C pure unit checks
    console.log("\n=== §C pure unit checks ===");

    // ---- PM_LOOP config shape.
    {
      check(validateRoleLoopConfig(PM_LOOP).length === 0, `C PM_LOOP validates clean (got ${JSON.stringify(validateRoleLoopConfig(PM_LOOP))})`);
      check(PM_LOOP.role === "program-management" && PM_LOOP.loopId === "pm-loop", "C PM_LOOP role + loopId");
      check(PM_LOOP.threads.length === 5, `C PM_LOOP has 5 threads (got ${PM_LOOP.threads.length})`);
      const ids = PM_LOOP.threads.map((t) => t.id);
      check(
        JSON.stringify(ids) === JSON.stringify(["pm-210", "pm-251", "pm-252", "pm-274", "pm-self-review"]),
        `C PM_LOOP thread ids in order (got ${JSON.stringify(ids)})`,
      );
      const chain = PM_LOOP.threads.slice(0, 4);
      check(chain.every((t) => t.grouping === "serial" && t.cadence === "daily"), "C the daily chain is serial + daily");
      check(chain[0].waitsOn === undefined, "C pm-210 has no waitsOn (the chain's first step)");
      check(JSON.stringify(chain[1].waitsOn) === JSON.stringify(["pm-210"]), "C pm-251 waitsOn pm-210");
      check(JSON.stringify(chain[2].waitsOn) === JSON.stringify(["pm-251"]), "C pm-252 waitsOn pm-251");
      check(JSON.stringify(chain[3].waitsOn) === JSON.stringify(["pm-252"]), "C pm-274 waitsOn pm-252");
      check(chain[0].cron === "@daily" && chain.slice(1).every((t) => t.cron === ""), "C only the chain's first step carries the cron");
      const self = PM_LOOP.threads[4];
      check(self.kind === "self-review" && self.grouping === "parallel" && self.cadence === "hourly" && self.cron === "@hourly", "C the self-review is parallel + hourly + @hourly");
      check(self.workersDo.includes("no worker"), "C the self-review names no worker");
      check(PM_LOOP.dispatchTable["self-review"] === undefined, "C self-review has no dispatch-table entry (a lead job needs none)");
      check(JSON.stringify(Object.keys(PM_LOOP.dispatchTable)) === JSON.stringify(["triage", "dependency-mapping", "daily-feed", "daily-brief", "message-check", "message-send"]), `C the dispatch table has exactly the 4 chain kinds + message-check + message-send (got ${JSON.stringify(Object.keys(PM_LOOP.dispatchTable))})`);
      check(PM_LOOP.dispatchTable["daily-brief"]?.workflow === "apps/agentts/workflows/library/daily-brief.ts", "C daily-brief maps to its workflow file");
      const onDemand = PM_LOOP.onDemand.map((o) => o.name);
      check(
        JSON.stringify(onDemand) === JSON.stringify(["BRA-249", "BRA-250", "the scoping-doc procedure", "the close-check procedure"]),
        `C on-demand items in order (got ${JSON.stringify(onDemand)})`,
      );
      check(PM_LOOP.onDemand.every((o) => PM_LOOP.dispatchTable[o.kind] === undefined), "C no on-demand kind is in the dispatch table");
      check(PM_LOOP.onDemand.every((o) => o.reason !== ""), "C every on-demand item names why it is out of the loop");
      check(PM_LOOP.periodic.length === 1 && PM_LOOP.periodic[0].workflow === "message-check" && PM_LOOP.periodic[0].cron === "@hourly" && (PM_LOOP.periodic[0].fields as Record<string, unknown>)?.recipient === "program-management", "C PM_LOOP carries exactly one extra periodic entry — the message-check poll (the self-review entry is derived by the builder)");
    }

    // ---- validateRoleLoopConfig guards.
    {
      const dup: RoleLoopConfig = { ...PM_LOOP, threads: [...PM_LOOP.threads, { ...PM_LOOP.threads[0] }] };
      check(validateRoleLoopConfig(dup).some((e) => e.includes("duplicate thread id pm-210")), "C duplicate thread id named");
      const dangling: RoleLoopConfig = {
        ...PM_LOOP,
        threads: PM_LOOP.threads.map((t) => (t.id === "pm-252" ? { ...t, waitsOn: ["pm-999"] } : t)),
      };
      check(validateRoleLoopConfig(dangling).some((e) => e.includes("waitsOn pm-999")), "C dangling waitsOn named");
      const noCron: RoleLoopConfig = {
        ...PM_LOOP,
        threads: PM_LOOP.threads.map((t) => (t.id === "pm-self-review" ? { ...t, cron: "" } : t)),
      };
      check(validateRoleLoopConfig(noCron).some((e) => e.includes("lead job") && e.includes("no cron")), "C a lead job with no cron named");
      const onDemandInTable: RoleLoopConfig = {
        ...PM_LOOP,
        dispatchTable: { ...PM_LOOP.dispatchTable, "release-planning": { workflow: "apps/agentts/workflows/library/hello.ts", parallel: true } },
      };
      check(validateRoleLoopConfig(onDemandInTable).some((e) => e.includes("BRA-249") && e.includes("dispatch table")), "C an on-demand kind in the dispatch table named");
      const noLeadDoes: RoleLoopConfig = {
        ...PM_LOOP,
        threads: PM_LOOP.threads.map((t) => (t.id === "pm-210" ? { ...t, leadDoes: "" } : t)),
      };
      check(validateRoleLoopConfig(noLeadDoes).some((e) => e.includes("leadDoes")), "C a thread with no leadDoes named");
    }

    // ---- buildRoleLoopInput.
    {
      const input = buildRoleLoopInput(PM_LOOP, testProject(STATE_DIR), PM_OWNER, {}, {
        workDir: path.join(WORKDIR, "builder-work"),
        stateDir: STATE_DIR,
        maxIterations: 1,
      });
      check(input.run.loopId === "pm-loop" && input.run.role === "program-management", "C builder carries loopId + role");
      check(input.owner === PM_OWNER, "C builder carries the owner");
      check(input.run.jobs.length === 4, `C builder builds 4 jobs (got ${input.run.jobs.length})`);
      check(input.run.jobs.every((j) => j.owner === PM_OWNER && j.bucket === "ready"), "C builder jobs are owned + ready");
      check(JSON.stringify(input.run.jobs.map((j) => j.jobId)) === JSON.stringify(["pm-210", "pm-251", "pm-252", "pm-274"]), "C builder job ids are the chain threads");
      check(JSON.stringify(input.run.jobs[3].waitsOn) === JSON.stringify(["pm-252"]), "C builder carries waitsOn onto the job");
      check(input.run.jobs.every((j) => j.kind !== "self-review"), "C the self-review is never a job");
      check(
        input.run.periodic !== undefined && input.run.periodic.length === 2 &&
          input.run.periodic[0].workflow === "message-check" && input.run.periodic[0].cron === "@hourly" && (input.run.periodic[0].fields as Record<string, unknown>)?.recipient === "program-management" &&
          input.run.periodic[1].workflow === "self-review" && input.run.periodic[1].cron === "@hourly" && input.run.periodic[1].leadJob === true,
        "C builder carries the message-check periodic entry from the config, then derives the self-review periodic leadJob entry from its thread",
      );
      const withFields = buildRoleLoopInput(PM_LOOP, testProject(STATE_DIR), PM_OWNER, { "pm-210": { goalDir: "/g" } }, {
        workDir: path.join(WORKDIR, "builder-work2"),
        stateDir: STATE_DIR,
      });
      check((withFields.run.jobs[0].fields as Record<string, unknown>).goalDir === "/g", "C builder carries the launcher-supplied job fields");
      let threw = false;
      try {
        buildRoleLoopInput({ ...PM_LOOP, threads: [...PM_LOOP.threads, { ...PM_LOOP.threads[0] }] }, testProject(STATE_DIR), PM_OWNER, {}, {
          workDir: path.join(WORKDIR, "builder-work3"),
          stateDir: STATE_DIR,
        });
      } catch (e) {
        threw = (e as Error).message.includes("duplicate thread id");
      }
      check(threw, "C builder throws on a broken config (duplicate thread id)");
    }

    // ---- validateLeadLoopInput: waitsOn + leadJob guards.
    {
      const badWaits = validInput();
      (badWaits.run.jobs[0] as LoopJob).waitsOn = ["pm-999"];
      check(
        validateLeadLoopInput(badWaits).some((e) => e.includes("waitsOn pm-999") && e.includes("not a job in the list")),
        "C dangling waitsOn refused by validateLeadLoopInput",
      );
      const badWaitsType = validInput();
      (badWaitsType.run.jobs[0] as unknown as Record<string, unknown>).waitsOn = ["pm-210", 7];
      check(
        validateLeadLoopInput(badWaitsType).some((e) => e.includes("non-string waitsOn")),
        "C non-string waitsOn refused",
      );
      const badLeadJob = validInput();
      badLeadJob.run.periodic = [{ workflow: "self-review", cron: "@hourly", leadJob: "yes" as unknown as boolean }];
      check(
        validateLeadLoopInput(badLeadJob).some((e) => e.includes("non-boolean leadJob")),
        "C non-boolean leadJob refused",
      );
      const good = buildRoleLoopInput(PM_LOOP, testProject(STATE_DIR), PM_OWNER, {}, {
        workDir: path.join(WORKDIR, "builder-work4"),
        stateDir: STATE_DIR,
        maxIterations: 1,
      });
      check(validateLeadLoopInput(good).length === 0, `C the built PM input validates clean (got ${JSON.stringify(validateLeadLoopInput(good))})`);
    }

    // ---- claimJob waitsOn (a predecessor must have SUCCEEDED,
    // not merely terminated).
    {
      const jobs: LoopJob[] = [
        { jobId: "pm-210", kind: "triage", owner: PM_OWNER, bucket: "ready", fields: {} },
        { jobId: "pm-251", kind: "dependency-mapping", owner: PM_OWNER, bucket: "ready", fields: {}, waitsOn: ["pm-210"] },
        { jobId: "pm-252", kind: "daily-feed", owner: PM_OWNER, bucket: "ready", fields: {}, waitsOn: ["pm-251"] },
      ];
      const claimed = new Set<string>();
      const collected = new Set<string>();
      const succeeded = new Set<string>();
      const first = claimJob(jobs, PM_OWNER, claimed, new Set(), collected, succeeded);
      check(first.claimed?.jobId === "pm-210", "C claimJob claims pm-210 first (the chain's head)");
      check(first.skipped.some((s) => s.jobId === "pm-251" && s.reason.includes("waiting-on pm-210") && s.reason.includes("not collected")), "C pm-251 skipped as waiting-on pm-210 (not collected)");
      check(first.skipped.some((s) => s.jobId === "pm-252" && s.reason.includes("waiting-on pm-251")), "C pm-252 skipped as waiting-on pm-251");
      claimed.add("pm-210");
      collected.add("pm-210");
      succeeded.add("pm-210");
      const second = claimJob(jobs, PM_OWNER, claimed, new Set(), collected, succeeded);
      check(second.claimed?.jobId === "pm-251", "C pm-251 claims once pm-210 has succeeded");
      check(second.skipped.some((s) => s.jobId === "pm-252" && s.reason.includes("waiting-on pm-251")), "C pm-252 still waits on pm-251");
      const across = claimJob(jobs, PM_OWNER, new Set(), new Set(), new Set(["pm-210", "pm-251"]), new Set(["pm-210", "pm-251"]));
      check(across.claimed?.jobId === "pm-252", "C waitsOn is satisfied by succeeded predecessors across loop runs");
      // A collected-but-refused predecessor does NOT satisfy
      // waitsOn: the chain stalls for the lead, and the reason
      // names the state.
      const refused = claimJob(jobs, PM_OWNER, new Set(), new Set(), new Set(["pm-210"]), new Set());
      check(refused.claimed === null, "C a refused predecessor satisfies nothing — nothing claims");
      check(
        refused.skipped.some((s) => s.jobId === "pm-251" && s.reason.includes("pm-210 (collected, refused)") && s.reason.includes("not succeeded")),
        "C pm-251 skipped as waiting-on pm-210 (collected, refused)",
      );
    }

    // ---- validateInterrupt / validateInterruptAck.
    {
      const good: Interrupt = {
        interruptId: "i1",
        level: "queued",
        countermandsOrder: "run the daily chain",
        message: "hold the chain",
        from: "director",
        createdAt: "2026-11-26T00:00:00Z",
      };
      check(validateInterrupt(good).length === 0, "C a valid interrupt validates clean");
      check(validateInterrupt(null).some((e) => e.includes("not an object")), "C a non-object interrupt refused");
      check(validateInterrupt({ ...good, interruptId: "" }).some((e) => e.includes("interruptId")), "C an empty interruptId refused");
      check(validateInterrupt({ ...good, level: "shout" }).some((e) => e.includes("level must be")), "C a bad level refused");
      check(
        validateInterrupt({ ...good, countermandsOrder: "" }).some((e) => e.includes("countermandsOrder") && e.includes("names the order")),
        "C an interrupt that names no order refused",
      );
      check(validateInterrupt({ ...good, message: "" }).some((e) => e.includes("message")), "C an empty message refused");
      check(validateInterrupt({ ...good, from: "" }).some((e) => e.includes("from")), "C an empty from refused");
      check(validateInterrupt({ ...good, createdAt: "" }).some((e) => e.includes("createdAt")), "C an empty createdAt refused");
      check(validateInterrupt({ ...good, targetLoopId: "" }).some((e) => e.includes("targetLoopId")), "C an empty targetLoopId refused");
      const goodAck = {
        interruptId: "i1",
        level: "interrupt" as const,
        countermandsOrder: "run the daily chain",
        stopPoint: "trap-boundary:iteration 1",
        jobState: "idle",
        ackedAt: "2026-11-26T00:00:00Z",
      };
      check(validateInterruptAck(goodAck).length === 0, "C a valid ack validates clean");
      check(validateInterruptAck({ ...goodAck, stopPoint: "" }).some((e) => e.includes("stopPoint")), "C an ack with no stopPoint refused");
      check(validateInterruptAck({ ...goodAck, jobState: "" }).some((e) => e.includes("jobState")), "C an ack with no jobState refused");
      check(validateInterruptAck({ ...goodAck, ackedAt: "" }).some((e) => e.includes("ackedAt")), "C an ack with no ackedAt refused");
    }

    // ---- Interrupt scripts + parsers.
    {
      const q = interruptQueuePath(STATE_DIR, "pm-loop");
      check(q === STATE_DIR + "/interrupts/pm-loop.jsonl", "C interruptQueuePath is <stateDir>/interrupts/<loopId>.jsonl");
      const a = interruptAckPath(STATE_DIR, "pm-loop");
      check(a === STATE_DIR + "/interrupts/pm-loop.acks.jsonl", "C interruptAckPath is <stateDir>/interrupts/<loopId>.acks.jsonl");
      const readScript = interruptQueueReadScript(STATE_DIR, "pm-loop");
      check(readScript.includes("NO-INTERRUPTS") && readScript.includes(q), "C the queue read script prints NO-INTERRUPTS when the file is missing");
      check(parseInterrupts("NO-INTERRUPTS\n").length === 0, "C NO-INTERRUPTS parses to no interrupts");
      check(parseInterrupts("").length === 0, "C an empty queue parses to no interrupts");
      const line = JSON.stringify({
        interruptId: "i1",
        level: "queued",
        countermandsOrder: "run the daily chain",
        message: "hold",
        from: "director",
        createdAt: "2026-11-26T00:00:00Z",
      });
      const parsed = parseInterrupts(line + "\n");
      check(parsed.length === 1 && parsed[0].interruptId === "i1" && parsed[0].level === "queued", "C a queue line parses to its interrupt");
      let threw = false;
      try {
        parseInterrupts("not json\n");
      } catch (e) {
        threw = (e as Error).message.includes("not valid JSON");
      }
      check(threw, "C a malformed queue line throws");
      threw = false;
      try {
        parseInterrupts(JSON.stringify({ interruptId: "i2", level: "queued" }) + "\n");
      } catch (e) {
        threw = true;
      }
      check(!threw, "C a queue line that fails validation parses (processInterrupts records it unacked — it is a refusal, not corruption)");
      threw = false;
      try {
        parseInterrupts("42\n");
      } catch (e) {
        threw = (e as Error).message.includes("not an object");
      }
      check(threw, "C a queue line that is not an object throws");
      const ackScript = interruptAckReadScript(STATE_DIR, "pm-loop");
      check(ackScript.includes("NO-ACKS"), "C the ack read script prints NO-ACKS when the file is missing");
      check(parseInterruptAcks("NO-ACKS\n").length === 0, "C NO-ACKS parses to no acks");
      const ackLine = JSON.stringify({
        interruptId: "i1",
        level: "queued",
        countermandsOrder: "run the daily chain",
        stopPoint: "job-boundary:iteration 1",
        jobState: "idle",
        ackedAt: "2026-11-26T00:00:00Z",
      });
      const acks = parseInterruptAcks(ackLine + "\n");
      check(acks.length === 1 && acks[0].stopPoint === "job-boundary:iteration 1", "C an ack line parses to its ack");
      threw = false;
      try {
        parseInterruptAcks("garbage\n");
      } catch (e) {
        threw = (e as Error).message.includes("not valid JSON");
      }
      check(threw, "C a malformed ack line throws");
      const appendScript = interruptAckAppendScript(STATE_DIR, "pm-loop", ackLine);
      check(appendScript.includes("mkdir -p") && appendScript.includes(">>") && appendScript.includes("ACKED"), "C the ack append script creates the dir, appends, and echoes ACKED");
    }

    // ---- processInterrupts.
    {
      const now = "2026-11-26T00:00:00Z";
      const mk = (id: string, level: "queued" | "interrupt" | "kill"): Interrupt => ({
        interruptId: id,
        level,
        countermandsOrder: "run the daily chain",
        message: "m",
        from: "director",
        createdAt: now,
      });
      const queued = processInterrupts({ interrupts: [mk("q1", "queued")], iteration: 3, jobState: "idle", now });
      check(queued.action === "continue" && queued.stopLevel === null, "C a queued interrupt continues the loop");
      check(queued.records.length === 1 && queued.records[0].ack?.stopPoint === "job-boundary:iteration 3", "C a queued interrupt acks at the job boundary");
      check(queued.records[0].ack?.jobState === "idle", "C the ack carries the job state");
      check(queued.invalid.length === 0, "C no invalid interrupts for a valid queued one");
      const stopped = processInterrupts({ interrupts: [mk("s1", "interrupt")], iteration: 2, jobState: "job pm-210 (triage) submitted", now });
      check(stopped.action === "stop" && stopped.stopLevel === "interrupt", "C an interrupt-level interrupt stops the loop");
      check(stopped.records[0].ack?.stopPoint === "trap-boundary:iteration 2", "C an interrupt-level ack names the trap boundary");
      check(stopped.records[0].ack?.jobState === "job pm-210 (triage) submitted", "C the ack carries the in-flight job's state");
      const killed = processInterrupts({ interrupts: [mk("k1", "kill")], iteration: 1, jobState: "idle", now });
      check(killed.action === "stop" && killed.stopLevel === "kill", "C a kill-level interrupt stops the loop");
      check(killed.records[0].ack?.stopPoint === "kill:iteration 1", "C a kill ack names the kill boundary");
      const bad = processInterrupts({
        interrupts: [{ ...mk("b1", "queued"), countermandsOrder: "" }, mk("q2", "queued")],
        iteration: 1,
        jobState: "idle",
        now,
      });
      check(bad.action === "continue", "C an invalid interrupt does not stop the loop");
      check(bad.records.length === 2 && bad.records[0].ack === null, "C an invalid interrupt is recorded unacked");
      check(bad.records[1].ack !== null, "C the loop continues past an invalid interrupt to the next one");
      check(bad.invalid.length === 1 && bad.invalid[0].includes("b1") && bad.invalid[0].includes("countermandsOrder"), "C the invalid interrupt's error is named");
      const laterPending = processInterrupts({ interrupts: [mk("s1", "interrupt"), mk("q3", "queued")], iteration: 1, jobState: "idle", now });
      check(laterPending.records.length === 1, "C a stop-level interrupt leaves later interrupts pending for the next loop run");
      check(laterPending.records[0].interrupt.interruptId === "s1", "C only the stop-level interrupt is processed");
    }

    // ---- Dispatch: daily-brief + triage + daily-feed cases via buildRouting.
    {
      check(ROUTABLE_WORKFLOWS.includes("daily-brief" as never), "C ROUTABLE_WORKFLOWS carries daily-brief");
      const project: DispatchProjectConfig = {
        linearProject: "P-BRA-2",
        repo: COPY_ROOT,
        stateDir: STATE_DIR,
        roster: { pm: PM_OWNER },
        workDir: path.join(WORKDIR, "dispatch-work"),
        resumeDir: path.join(WORKDIR, "dispatch-resume"),
      };
      const brief = buildRouting(
        {
          taskId: "pm-274",
          tag: "daily-brief",
          bucket: "ready",
          fields: {
            phase: "aggregate",
            date: BRIEF_DATE,
            reportsDir: "/r/reports",
            rosterPath: "/r/roster.json",
            goalNotesPath: "/r/GOAL.md",
            ledgerPath: "/r/ledger.jsonl",
            predictorRecordPath: "/r/predictor.md",
            backlogPath: "/r/BACKLOG.md",
            briefPath: "/r/brief.html",
            aggregationPath: "/r/aggregation.json",
            logPath: "/r/aggregation.log",
            deadlines: { implementation: "06:00" },
          },
        },
        "pm-loop",
        project,
        path.join(WORKDIR, "dispatch-work"),
        PM_OWNER,
        "test-director",
      );
      check(brief.workflow === "apps/agentts/workflows/library/daily-brief.ts", "C daily-brief routes to its workflow file");
      check((brief.input as Record<string, any>).run.phase === "aggregate", "C daily-brief carries the phase");
      check((brief.input as Record<string, any>).run.date === BRIEF_DATE, "C daily-brief carries the date");
      check(
        (brief.input as Record<string, any>).project.workDir === path.join(WORKDIR, "dispatch-work") &&
          (brief.input as Record<string, any>).project.resumeDir === path.join(WORKDIR, "dispatch-resume"),
        "C daily-brief picks workDir + resumeDir into the project (its ProjectConfig requires them)",
      );
      let threw = false;
      try {
        buildRouting(
          { taskId: "pm-274", tag: "daily-brief", bucket: "ready", fields: { phase: "summarize", date: BRIEF_DATE } },
          "pm-loop",
          project,
          path.join(WORKDIR, "dispatch-work"),
          PM_OWNER,
        );
      } catch (e) {
        threw = (e as Error).message.includes("phase prompt|aggregate|brief");
      }
      check(threw, "C a bad daily-brief phase refuses");
      threw = false;
      try {
        buildRouting(
          { taskId: "pm-274", tag: "daily-brief", bucket: "ready", fields: { phase: "aggregate" } },
          "pm-loop",
          project,
          path.join(WORKDIR, "dispatch-work"),
          PM_OWNER,
        );
      } catch (e) {
        threw = (e as Error).message.includes("daily-brief needs date");
      }
      check(threw, "C a daily-brief run missing a required field refuses");
      const triage = buildRouting(
        {
          taskId: "pm-210",
          tag: "triage",
          bucket: "ready",
          fields: { goalDir: "/g", queuePath: "/q.json", driftNotePath: "/d.md", stableQueuePath: "/s.json", linearBin: "/stub/linear" },
        },
        "pm-loop",
        project,
        path.join(WORKDIR, "dispatch-work"),
        PM_OWNER,
      );
      check((triage.input as Record<string, any>).run.triageId === "pm-loop-pm-210", "C triageId defaults to the sub-run id");
      check((triage.input as Record<string, any>).run.linearBin === "/stub/linear", "C linearBin passes through the triage case");
      const triageNoBin = buildRouting(
        {
          taskId: "pm-210",
          tag: "triage",
          bucket: "ready",
          fields: { goalDir: "/g", queuePath: "/q.json", driftNotePath: "/d.md", stableQueuePath: "/s.json" },
        },
        "pm-loop",
        project,
        path.join(WORKDIR, "dispatch-work"),
        PM_OWNER,
      );
      check((triageNoBin.input as Record<string, any>).run.linearBin === undefined, "C triage without linearBin leaves it unset (the workflow default applies)");
      const feed = buildRouting(
        {
          taskId: "pm-252",
          tag: "daily-feed",
          bucket: "ready",
          fields: { queuePath: "/q.json", graphPath: "/g.json", goalPath: "/GOAL.md", feedPath: "/f.json", datedFeedPath: "/f-2026-11-26.json" },
        },
        "pm-loop",
        project,
        path.join(WORKDIR, "dispatch-work"),
        PM_OWNER,
      );
      check((feed.input as Record<string, any>).run.feedId === "pm-loop-pm-252", "C feedId defaults to the sub-run id");
      check(feed.workflow === "apps/agentts/workflows/library/daily-feed.ts", "C daily-feed routes to its workflow file");
    }

    // ---- isCronDue: the hourly self-review boundary.
    {
      check(isCronDue("@hourly", "2026-11-26T00:00:00Z") === true, "C @hourly is due at the hour boundary");
      check(isCronDue("@hourly", "2026-11-26T00:30:00Z") === false, "C @hourly is not due mid-hour");
      check(isCronDue("@hourly", "2026-11-26T01:00:00Z") === true, "C @hourly is due at the next hour boundary");
      check(isCronDue("@daily", "2026-11-26T00:00:00Z") === true, "C @daily is due at midnight");
      check(isCronDue("@daily", "2026-11-26T12:00:00Z") === false, "C @daily is not due at noon");
    }

    // ---- buildLeadLoopReport: the "interrupted" verdict + interrupt notes.
    {
      const base = {
        loopId: "pm-loop",
        role: "program-management",
        dryRun: false,
        owner: PM_OWNER,
        cancelChecked: true,
        cancelled: false,
        iterations: 1,
        jobs: [],
        submitted: [],
        collected: [],
        filed: [],
        skipped: [],
        pendingDecides: [],
        periodicRunsDone: [],
        leadJobsDue: ["self-review"],
        parked: null,
        livenessPath: "/s/liveness/pm-loop.json",
        queueDepth: 0,
      };
      const rInterrupted = buildLeadLoopReport({
        ...base,
        verdict: "interrupted",
        interrupts: [
          {
            interrupt: {
              interruptId: "i1",
              level: "kill" as const,
              countermandsOrder: "run the daily chain",
              message: "stop now",
              from: "director",
              createdAt: "2026-11-26T00:00:00Z",
            },
            ack: {
              interruptId: "i1",
              level: "kill" as const,
              countermandsOrder: "run the daily chain",
              stopPoint: "kill:iteration 1",
              jobState: "idle",
              ackedAt: "2026-11-26T00:00:00Z",
            },
          },
        ],
        interruptCount: 1,
      });
      check(rInterrupted.verdict === "interrupted", "C the report carries the interrupted verdict");
      check(rInterrupted.interruptCount === 1, "C the report carries the interrupt count");
      check(rInterrupted.leadJobsDue.includes("self-review"), "C the report carries the lead jobs due");
      check(rInterrupted.knownLimit === LEAD_LOOP_KNOWN_LIMIT, "C the report carries the known limit verbatim");
      check(
        rInterrupted.notes.some((n) => n.includes("kill interrupt i1") && n.includes("re-queues on its lease")),
        "C a kill interrupt's note names the lease re-queue",
      );
      const rInvalid = buildLeadLoopReport({
        ...base,
        verdict: "completed",
        interrupts: [
          {
            interrupt: {
              interruptId: "i2",
              level: "queued" as const,
              countermandsOrder: "",
              message: "m",
              from: "director",
              createdAt: "2026-11-26T00:00:00Z",
            },
            ack: null,
          },
        ],
        interruptCount: 1,
      });
      check(
        rInvalid.notes.some((n) => n.includes("interrupt i2") && n.includes("unacked")),
        "C an invalid interrupt's note names it as unacked",
      );
    }

    // --------------------------------------------- §D live runs
    console.log("\n=== §D live runs ===");

    // The stub linear CLI (canned list_issues envelopes) — the
    // real Linear CLI is never called.
    const stubLinear = installStubLinear();

    // ---- Case D1: the live chain — triage → dependency mapping
    // → daily queue feed → daily brief, five loop runs, each
    // collecting the previous step and submitting the next.
    {
      const loopId = "pm-loop-d1";
      const caseDir = path.join(WORKDIR, "cases", "D1-chain");
      const goalDir = path.join(caseDir, "goal");
      const briefDir = path.join(caseDir, "brief");
      const jobFields: Record<string, Record<string, JsonValue>> = {
        "pm-210": {
          goalDir,
          queuePath: path.join(caseDir, "ranked-queue-2026-11-26.json"),
          driftNotePath: path.join(caseDir, "drift-note-2026-11-26.md"),
          stableQueuePath: path.join(caseDir, "ranked-queue.json"),
          linearBin: stubLinear,
        },
        "pm-251": {
          queuePath: path.join(caseDir, "ranked-queue.json"),
          goalPath: path.join(goalDir, "GOAL.md"),
          graphPath: path.join(caseDir, "dependency-graph.json"),
          datedGraphPath: path.join(caseDir, "dependency-graph-2026-11-26.json"),
        },
        "pm-252": {
          queuePath: path.join(caseDir, "ranked-queue.json"),
          graphPath: path.join(caseDir, "dependency-graph.json"),
          goalPath: path.join(goalDir, "GOAL.md"),
          feedPath: path.join(caseDir, "daily-feed.json"),
          datedFeedPath: path.join(caseDir, "daily-feed-2026-11-26.json"),
        },
        "pm-274": {
          phase: "aggregate",
          date: BRIEF_DATE,
          reportsDir: path.join(briefDir, "reports"),
          rosterPath: path.join(briefDir, "roster.json"),
          goalNotesPath: path.join(briefDir, "GOAL.md"),
          ledgerPath: path.join(briefDir, "run-ledger.jsonl"),
          predictorRecordPath: path.join(briefDir, "predictor-record.md"),
          backlogPath: path.join(briefDir, "BACKLOG.md"),
          briefPath: path.join(briefDir, "files", `${BRIEF_DATE}-exec-brief.html`),
          aggregationPath: path.join(briefDir, "aggregation.json"),
          logPath: path.join(briefDir, "aggregation.log"),
          deadlines: Object.fromEntries(BRIEF_ROSTER.map((e) => [e.lead, "06:00"])),
        },
      };
      // The case is built ONCE (buildPmCase wipes the case dir —
      // rebuilding per run would delete the previous step's
      // output before the next step reads it). Each run only
      // changes the run's own id.
      const c = buildPmCase({ name: "D1-chain", loopId, runId: "loop-d1-run1", jobFields, maxIterations: 1, now: "2026-11-26T00:00:00Z" });
      fs.mkdirSync(goalDir, { recursive: true });
      fs.writeFileSync(path.join(goalDir, "GOAL.md"), FIXTURE_GOAL);
      fs.writeFileSync(path.join(goalDir, "BACKLOG.md"), FIXTURE_BACKLOG);
      fs.mkdirSync(briefDir, { recursive: true });
      buildBriefFixture(briefDir);
      const runChain = (runId: string): Record<string, any> | null => {
        c.input.run.runId = runId;
        const out = driveLoop(runId, c.input);
        // Drive the sub-run this loop run submitted to done (a
        // queue pass does not run entries the loop submits
        // during it — the lead-loop test's D1 pattern).
        driveQueue();
        return out;
      };
      setStub(writeStubIssues("D1", chainIssues()));
      // Run 1: submits pm-210 (waitsOn gates the rest) + the
      // message-check poll (@hourly is due at 00:00; the claim
      // step 1f runs before the periodic step 1g, so pm-210 is
      // first in the cumulative submitted list).
      const out1 = runChain("loop-d1-run1");
      if (out1) {
        check(out1.verdict === "completed", `D1 run 1 verdict completed (got ${out1.verdict})`);
        check(out1.submitted.length === 2, `D1 run 1 submitted 2 sub-runs (got ${out1.submitted.length})`);
        check((out1.submitted as any[])[0]?.jobId === "pm-210", "D1 run 1 submitted pm-210 (triage)");
        check((out1.submitted as any[])[1]?.jobId === "periodic-message-check", "D1 run 1 submitted the message-check poll");
        check((out1.submitted as any[])[0]?.runId === "pm-loop-d1-pm-210", "D1 pm-210 sub-run id is deterministic");
        check((out1.submitted as any[])[0]?.workflow === "apps/agentts/workflows/library/triage.ts", "D1 pm-210 dispatched per the table");
        const skipped = out1.skipped as any[];
        check(skipped.some((s: any) => s.jobId === "pm-251" && s.reason.includes("waiting-on pm-210")), "D1 run 1 pm-251 skipped as waiting-on pm-210");
        check(skipped.some((s: any) => s.jobId === "pm-252" && s.reason.includes("waiting-on pm-251")), "D1 run 1 pm-252 skipped as waiting-on pm-251");
        check(skipped.some((s: any) => s.jobId === "pm-274" && s.reason.includes("waiting-on pm-252")), "D1 run 1 pm-274 skipped as waiting-on pm-252");
        check(JSON.stringify(out1.leadJobsDue) === JSON.stringify(["self-review"]), `D1 run 1 self-review fired from the loop (got ${JSON.stringify(out1.leadJobsDue)})`);
        check(queueEntry("pm-loop-d1-pm-self-review") === null, "D1 run 1 no sub-run submitted for the self-review (a lead job is never dispatched)");
        check(out1.interruptCount === 0, "D1 run 1 no interrupts");
        const e = queueEntry("pm-loop-d1-pm-210");
        check(e?.launchedBy === loopId && e?.owner === PM_OWNER, "D1 pm-210 queue entry carries launchedBy==loopId + owner");
      }
      check(queueEntry("pm-loop-d1-pm-210")?.status === "done", "D1 pm-210 sub-run is done after the queue drive");
      const queue = readJson(path.join(caseDir, "ranked-queue.json"));
      check(queue !== null, "D1 triage wrote the stable ranked queue");
      if (queue) {
        // Post-item-2 the queue carries backlog keys as issueId
        // ("backlog:" + the filing slug), not BRA ids — the BRA id
        // is the filing title's first token. The order asserted
        // here is the same settled order within buckets.
        check(
          JSON.stringify((queue.items as any[]).map((i: any) => (i.title as string).split(" ")[0])) ===
            JSON.stringify(["BRA-212", "BRA-211", "BRA-210", "BRA-216", "BRA-213", "BRA-176", "BRA-178", "BRA-157", "BRA-168", "BRA-155", "BRA-167", "BRA-160", "BRA-50", "BRA-124"]),
          "D1 the queue order is the GOAL.md order within buckets",
        );
      }
      // Run 2: collects pm-210, submits pm-251.
      const out2 = runChain("loop-d1-run2");
      if (out2) {
        check((out2.collected as any[]).length === 2 && (out2.collected as any[])[0]?.jobId === "pm-210" && (out2.collected as any[])[1]?.jobId === "periodic-message-check", "D1 run 2 collected pm-210 + the run-1 poll");
        check((out2.collected as any[])[0]?.verdict === "triaged", "D1 run 2 pm-210 verdict triaged");
        check((out2.submitted as any[]).length === 3, `D1 run 2 submitted is cumulative (pm-210 + poll + pm-251, got ${(out2.submitted as any[]).length})`);
        check((out2.submitted as any[]).some((s: any) => s.jobId === "pm-251"), "D1 run 2 submitted pm-251 (dependency-mapping)");
        check((out2.jobs as any[]).find((j: any) => j.jobId === "pm-210")?.outcome === "collected", "D1 run 2 pm-210 collected");
      }
      check(queueEntry("pm-loop-d1-pm-251")?.status === "done", "D1 pm-251 sub-run is done after the queue drive");
      check(fs.existsSync(path.join(caseDir, "dependency-graph.json")), "D1 mapping wrote the graph");
      // Run 3: collects pm-251, submits pm-252.
      const out3 = runChain("loop-d1-run3");
      if (out3) {
        check((out3.collected as any[]).some((c: any) => c.jobId === "pm-251" && c.verdict === "mapped"), "D1 run 3 collected pm-251 with verdict mapped");
        check((out3.submitted as any[]).some((s: any) => s.jobId === "pm-252"), "D1 run 3 submitted pm-252 (daily-feed)");
      }
      check(queueEntry("pm-loop-d1-pm-252")?.status === "done", "D1 pm-252 sub-run is done after the queue drive");
      check(fs.existsSync(path.join(caseDir, "daily-feed.json")), "D1 feed wrote the daily feed");
      // Run 4: collects pm-252, submits pm-274.
      const out4 = runChain("loop-d1-run4");
      if (out4) {
        check((out4.collected as any[]).some((c: any) => c.jobId === "pm-252"), "D1 run 4 collected pm-252");
        check((out4.submitted as any[]).some((s: any) => s.jobId === "pm-274"), "D1 run 4 submitted pm-274 (daily-brief)");
      }
      check(queueEntry("pm-loop-d1-pm-274")?.status === "done", "D1 pm-274 sub-run is done after the queue drive");
      check(fs.existsSync(path.join(briefDir, "aggregation.json")), "D1 brief wrote the aggregation");
      // Run 5: collects pm-274 — the whole chain is collected.
      const out5 = runChain("loop-d1-run5");
      if (out5) {
        check(out5.verdict === "completed", `D1 run 5 verdict completed (got ${out5.verdict})`);
        check((out5.collected as any[]).length === 5, `D1 run 5 collected is cumulative (5 — 4 chain jobs + the poll, got ${(out5.collected as any[]).length})`);
        check((out5.jobs as any[]).every((j: any) => j.outcome === "collected"), "D1 run 5 every job collected (chain + poll)");
        check((out5.leadJobsDue as string[]).includes("self-review"), "D1 run 5 self-review fired again on the hour boundary");
        const live = readJson(path.join(STATE_DIR, "liveness", "pm-loop-d1.json"));
        check(live !== null && live.jobsCompleted === 5, `D1 liveness jobsCompleted is 5 — 4 chain jobs + the poll (got ${JSON.stringify(live?.jobsCompleted)})`);
        check(
          live !== null &&
            (live.collectedRunIds as string[]).includes("pm-loop-d1-pm-210") &&
            (live.collectedRunIds as string[]).includes("pm-loop-d1-pm-274"),
          "D1 liveness collectedRunIds holds the chain's first + last sub-runs",
        );
      }
      // Run 6 (after the chain completes): the brief phase
      // renders the HTML from the aggregation the chain
      // produced. The aggregate phase derives the aggregation;
      // the brief phase is a separate 07:00 run — it reads the
      // aggregation, it does not derive it.
      const c6 = buildPmCase({
        name: "D1-brief-phase",
        loopId,
        runId: "loop-d1-run6",
        jobFields,
        maxIterations: 1,
        now: "2026-11-26T00:00:00Z",
        jobs: [{ jobId: "pm-274-brief", kind: "daily-brief", owner: PM_OWNER, bucket: "ready", fields: { ...jobFields["pm-274"], phase: "brief" } }],
      });
      const out6 = driveLoop("loop-d1-run6", c6.input);
      if (out6) {
        check((out6.submitted as any[]).some((s: any) => s.jobId === "pm-274-brief"), "D1 run 6 submitted the brief-phase job");
      }
      driveQueue();
      check(queueEntry("pm-loop-d1-pm-274-brief")?.status === "done", "D1 brief-phase sub-run is done after the queue drive");
      check(fs.existsSync(path.join(briefDir, "files", `${BRIEF_DATE}-exec-brief.html`)), "D1 brief phase wrote the brief HTML");
    }

    // ---- Cases D2a–D2d: one per on-demand item — the loop never calls it.
    {
      const items = [
        { suffix: "D2a", name: "BRA-249", kind: "release-planning" },
        { suffix: "D2b", name: "BRA-250", kind: "backlog-grooming" },
        { suffix: "D2c", name: "the scoping-doc procedure", kind: "scoping-doc" },
        { suffix: "D2d", name: "the close-check procedure", kind: "close-check" },
      ];
      for (const item of items) {
        const loopId = "pm-loop-" + item.suffix.toLowerCase();
        const runId = "loop-" + item.suffix.toLowerCase() + "-run1";
        const c = buildPmCase({
          name: item.suffix + "-ondemand",
          loopId,
          runId,
          jobFields: {},
          maxIterations: 1,
          now: "2026-11-26T00:30:00Z",
          jobs: [{ jobId: "d2-" + item.kind, kind: item.kind, owner: PM_OWNER, bucket: "ready", fields: {} }],
        });
        const out = driveLoop(runId, c.input);
        if (out) {
          const job = (out.jobs as any[])[0];
          check(job?.outcome === "refused", `${item.suffix} ${item.name} refused (got ${job?.outcome})`);
          check(
            typeof job?.reason === "string" && job.reason === "no dispatch-table entry for kind " + item.kind,
            `${item.suffix} refusal names the missing dispatch-table entry for kind ${item.kind} (got ${JSON.stringify(job?.reason)})`,
          );
          check(out.submitted.length === 0, `${item.suffix} nothing submitted for ${item.name}`);
          check(queueEntry(loopId + "-d2-" + item.kind) === null, `${item.suffix} no queue entry for ${item.name}`);
          check((out.leadJobsDue as string[]).length === 0, `${item.suffix} no lead job due mid-hour`);
        }
      }
    }

    // ---- Case D3: the self-review fires on the hour boundary from
    // the loop, and not mid-hour.
    {
      const due = buildPmCase({
        name: "D3-due",
        loopId: "pm-loop-d3-due",
        runId: "loop-d3-due",
        jobFields: {},
        maxIterations: 1,
        now: "2026-11-26T00:00:00Z",
        jobs: [],
      });
      const outDue = driveLoop("loop-d3-due", due.input);
      if (outDue) {
        check(JSON.stringify(outDue.leadJobsDue) === JSON.stringify(["self-review"]), `D3 due leadJobsDue is [self-review] (got ${JSON.stringify(outDue.leadJobsDue)})`);
        check(outDue.submitted.length === 1 && (outDue.submitted as any[])[0]?.jobId === "periodic-message-check", "D3 due submitted exactly the message-check poll (a lead job is never dispatched)");
        check(JSON.stringify(outDue.periodicRunsDone) === JSON.stringify(["message-check"]), "D3 due periodicRunsDone is [message-check] (the poll ran)");
      }
      const notDue = buildPmCase({
        name: "D3-notdue",
        loopId: "pm-loop-d3-notdue",
        runId: "loop-d3-notdue",
        jobFields: {},
        maxIterations: 1,
        now: "2026-11-26T00:30:00Z",
        jobs: [],
      });
      const outNotDue = driveLoop("loop-d3-notdue", notDue.input);
      if (outNotDue) {
        check((outNotDue.leadJobsDue as string[]).length === 0, "D3 not-due leadJobsDue is empty");
        check(outNotDue.submitted.length === 0, "D3 not-due submitted nothing");
      }
    }

    // ---- Case D4: supervision — a thread killed mid-run is
    // recorded, the parallel self-review still fires, and the
    // report names the dead thread for the lead to re-queue or
    // file (the chain stalls: the next step's waitsOn needs a
    // SUCCEEDED predecessor, and a cancelled one is not one).
    {
      const loopId = "pm-loop-d4";
      const caseDir = path.join(WORKDIR, "cases", "D4-supervision");
      const goalDir = path.join(caseDir, "goal");
      const jobFields: Record<string, Record<string, JsonValue>> = {
        "pm-210": {
          goalDir,
          queuePath: path.join(caseDir, "ranked-queue-2026-11-26.json"),
          driftNotePath: path.join(caseDir, "drift-note-2026-11-26.md"),
          stableQueuePath: path.join(caseDir, "ranked-queue.json"),
          linearBin: stubLinear,
        },
        "pm-251": {
          queuePath: path.join(caseDir, "ranked-queue.json"),
          goalPath: path.join(goalDir, "GOAL.md"),
          graphPath: path.join(caseDir, "dependency-graph.json"),
          datedGraphPath: path.join(caseDir, "dependency-graph-2026-11-26.json"),
        },
        "pm-252": {
          queuePath: path.join(caseDir, "ranked-queue.json"),
          graphPath: path.join(caseDir, "dependency-graph.json"),
          goalPath: path.join(goalDir, "GOAL.md"),
          feedPath: path.join(caseDir, "daily-feed.json"),
          datedFeedPath: path.join(caseDir, "daily-feed-2026-11-26.json"),
        },
        "pm-274": {
          phase: "aggregate",
          date: BRIEF_DATE,
          reportsDir: path.join(caseDir, "brief", "reports"),
          rosterPath: path.join(caseDir, "brief", "roster.json"),
          goalNotesPath: path.join(caseDir, "brief", "GOAL.md"),
          ledgerPath: path.join(caseDir, "brief", "run-ledger.jsonl"),
          predictorRecordPath: path.join(caseDir, "brief", "predictor-record.md"),
          backlogPath: path.join(caseDir, "brief", "BACKLOG.md"),
          briefPath: path.join(caseDir, "brief", "files", `${BRIEF_DATE}-exec-brief.html`),
          aggregationPath: path.join(caseDir, "brief", "aggregation.json"),
          logPath: path.join(caseDir, "brief", "aggregation.log"),
          deadlines: Object.fromEntries(BRIEF_ROSTER.map((e) => [e.lead, "06:00"])),
        },
      };
      const c1 = buildPmCase({ name: "D4-supervision", loopId, runId: "loop-d4-run1", jobFields, maxIterations: 1, now: "2026-11-26T00:00:00Z" });
      fs.mkdirSync(goalDir, { recursive: true });
      fs.writeFileSync(path.join(goalDir, "GOAL.md"), FIXTURE_GOAL);
      buildBriefFixture(path.join(caseDir, "brief"));
      setStub(writeStubIssues("D4", chainIssues()));
      const out1 = driveLoop("loop-d4-run1", c1.input);
      if (out1) {
        check((out1.submitted as any[]).length === 2 && (out1.submitted as any[])[0]?.jobId === "pm-210" && (out1.submitted as any[])[1]?.jobId === "periodic-message-check", "D4 run 1 submitted pm-210 + the message-check poll");
        check(queueEntry("pm-loop-d4-pm-210")?.status === "queued", "D4 pm-210 is queued after run 1");
      }
      // Kill pm-210's sub-run mid-flight (cancel its queue entry).
      const queuePath = path.join(STATE_DIR, "queue.json");
      const entries = JSON.parse(fs.readFileSync(queuePath, "utf8")) as Record<string, any>[];
      const e210 = entries.find((e) => e.runId === "pm-loop-d4-pm-210");
      check(e210 !== undefined, "D4 pm-210 queue entry exists to kill");
      if (e210 !== undefined) {
        e210.status = "cancelled";
        fs.writeFileSync(queuePath, JSON.stringify(entries));
      }
      // Run 2: collects the cancellation, the chain stalls, the
      // self-review still fires.
      const c2 = buildPmCase({ name: "D4-collect", loopId, runId: "loop-d4-run2", jobFields, maxIterations: 1, now: "2026-11-26T00:00:00Z" });
      const out2 = driveLoop("loop-d4-run2", c2.input);
      if (out2) {
        const byJob: Record<string, any> = Object.fromEntries((out2.jobs as any[]).map((j: any) => [j.jobId, j]));
        check(
          byJob["pm-210"]?.outcome === "refused" &&
            typeof byJob["pm-210"]?.reason === "string" &&
            byJob["pm-210"].reason.includes("was cancelled") &&
            byJob["pm-210"].reason.includes("pm-loop-d4-pm-210"),
          `D4 pm-210 refused with the cancellation named (got ${JSON.stringify(byJob["pm-210"]?.reason)})`,
        );
        check(
          (out2.skipped as any[]).some((s: any) => s.jobId === "pm-251" && s.reason.includes("pm-210 (collected, refused)")),
          "D4 pm-251 skipped as waiting-on pm-210 (collected, refused) — the chain stalls for the lead",
        );
        check(out2.submitted.length === 2, `D4 submitted is cumulative (pm-210 + poll, got ${out2.submitted.length}) — no step ran on missing input`);
        check(queueEntry("pm-loop-d4-pm-251") === null, "D4 pm-251 never submitted");
        check((out2.leadJobsDue as string[]).includes("self-review"), "D4 the parallel self-review still fired");
        check(
          (out2.notes as string[]).some((n) => n.includes("was cancelled") && n.includes("pm-loop-d4-pm-210")),
          "D4 the cancellation is in the report's notes with the run id — the lead re-queues or files it",
        );
        check(out2.verdict === "completed", `D4 verdict completed — the chain job died but the poll succeeded, so not every claimed job failed (got ${out2.verdict})`);
        const live = readJson(path.join(STATE_DIR, "liveness", "pm-loop-d4.json"));
        check(live?.jobsCompleted === 2 && live?.jobsPending === 0, "D4 liveness counts the cancelled run + the poll as collected (2 completed / 0 pending)");
      }
    }

    // ---- Case D5: interrupts — queued continues + acked,
    // interrupt stops with verdict "interrupted", kill acks +
    // exits + the lease note, an invalid interrupt is recorded
    // unacked and the loop continues.
    {
      // D5a: a queued interrupt — the loop continues, the ack
      // file carries it, interruptCount 1.
      const loopQ = "pm-loop-d5a";
      queueInterrupt(loopQ, validInterrupt(loopQ, "d5a-q1", "queued", "run the daily chain"));
      const cQ = buildPmCase({
        name: "D5a-queued",
        loopId: loopQ,
        runId: "loop-d5a-run1",
        jobFields: {},
        maxIterations: 1,
        now: "2026-11-26T00:00:00Z",
        jobs: [],
      });
      const outQ = driveLoop("loop-d5a-run1", cQ.input);
      if (outQ) {
        check(outQ.verdict === "completed", `D5a verdict completed (got ${outQ.verdict})`);
        check(outQ.interruptCount === 1, `D5a interruptCount 1 (got ${outQ.interruptCount})`);
        check((outQ.interrupts as any[]).length === 1 && (outQ.interrupts as any[])[0]?.ack !== null, "D5a the queued interrupt is acked");
        check((outQ.interrupts as any[])[0]?.ack?.stopPoint === "job-boundary:iteration 1", "D5a the ack names the job boundary");
        check((outQ.interrupts as any[])[0]?.ack?.jobState === "idle", "D5a the ack carries the idle job state");
        check((outQ.leadJobsDue as string[]).includes("self-review"), "D5a the loop continued past the queued interrupt (self-review fired)");
      }
      const acksQ = readAcks(loopQ);
      check(acksQ.length === 1 && acksQ[0].interruptId === "d5a-q1", "D5a the ack file carries the queued interrupt's ack");
      check(read(interruptQueuePath(STATE_DIR, loopQ))?.includes("d5a-q1") === true, "D5a the Director's message reached the lead's queue file");
      // A second loop run sees the same interrupt as already
      // acked — it is not processed twice.
      const cQ2 = buildPmCase({
        name: "D5a-rerun",
        loopId: loopQ,
        runId: "loop-d5a-run2",
        jobFields: {},
        maxIterations: 1,
        now: "2026-11-26T00:00:00Z",
        jobs: [],
      });
      const outQ2 = driveLoop("loop-d5a-run2", cQ2.input);
      if (outQ2) {
        check(outQ2.interruptCount === 0, `D5a rerun interruptCount 0 — the acked interrupt is not re-processed (got ${outQ2.interruptCount})`);
      }
      check(readAcks(loopQ).length === 1, "D5a rerun appended no second ack");

      // D5b: an interrupt-level interrupt — the loop stops with
      // verdict "interrupted", the ack carries stopPoint +
      // jobState.
      const loopI = "pm-loop-d5b";
      queueInterrupt(loopI, validInterrupt(loopI, "d5b-i1", "interrupt", "run the daily chain"));
      const cI = buildPmCase({
        name: "D5b-interrupt",
        loopId: loopI,
        runId: "loop-d5b-run1",
        jobFields: {},
        maxIterations: 3,
        now: "2026-11-26T00:00:00Z",
        jobs: [],
      });
      const outI = driveLoop("loop-d5b-run1", cI.input);
      if (outI) {
        check(outI.verdict === "interrupted", `D5b verdict interrupted (got ${outI.verdict})`);
        check(outI.interruptCount === 1, "D5b interruptCount 1");
        check((outI.interrupts as any[])[0]?.ack?.stopPoint === "trap-boundary:iteration 1", "D5b the ack names the trap boundary");
        check((outI.notes as string[]).some((n) => n.includes("interrupt d5b-i1") && n.includes("trap-boundary:iteration 1")), "D5b the note names the interrupt + the stop point");
        check(outI.iterations === 0, `D5b the loop stopped before any iteration's work (got ${outI.iterations})`);
      }
      const acksI = readAcks(loopI);
      check(acksI.length === 1 && acksI[0].interruptId === "d5b-i1" && acksI[0].level === "interrupt", "D5b the ack file carries the interrupt's ack");

      // D5c: a kill-level interrupt — ack + exit + the report
      // note names the lease re-queue.
      const loopK = "pm-loop-d5c";
      queueInterrupt(loopK, validInterrupt(loopK, "d5c-k1", "kill", "run the daily chain"));
      const cK = buildPmCase({
        name: "D5c-kill",
        loopId: loopK,
        runId: "loop-d5c-run1",
        jobFields: {},
        maxIterations: 3,
        now: "2026-11-26T00:00:00Z",
        jobs: [],
      });
      const outK = driveLoop("loop-d5c-run1", cK.input);
      if (outK) {
        check(outK.verdict === "interrupted", `D5c verdict interrupted (got ${outK.verdict})`);
        check((outK.interrupts as any[])[0]?.ack?.stopPoint === "kill:iteration 1", "D5c the ack names the kill boundary");
        check(
          (outK.notes as string[]).some((n) => n.includes("kill interrupt d5c-k1") && n.includes("re-queues on its lease")),
          "D5c the note names the kill + the lease re-queue",
        );
      }
      const acksK = readAcks(loopK);
      check(acksK.length === 1 && acksK[0].level === "kill", "D5c the ack file carries the kill's ack");

      // D5d: an invalid interrupt (no countermanded order) — the
      // loop records it unacked and continues.
      const loopBad = "pm-loop-d5d";
      queueInterrupt(loopBad, { ...validInterrupt(loopBad, "d5d-b1", "queued", "run the daily chain"), countermandsOrder: "" });
      const cBad = buildPmCase({
        name: "D5d-invalid",
        loopId: loopBad,
        runId: "loop-d5d-run1",
        jobFields: {},
        maxIterations: 2,
        now: "2026-11-26T00:00:00Z",
        jobs: [],
      });
      const outBad = driveLoop("loop-d5d-run1", cBad.input);
      if (outBad) {
        check(outBad.verdict === "completed", `D5d verdict completed — the invalid interrupt did not stop the loop (got ${outBad.verdict})`);
        check(outBad.interruptCount === 1, "D5d interruptCount 1 (the invalid interrupt is recorded once, not once per iteration)");
        check((outBad.interrupts as any[])[0]?.ack === null, "D5d the invalid interrupt is recorded unacked");
        check(
          (outBad.notes as string[]).some((n) => n.includes("d5d-b1") && n.includes("countermandsOrder")),
          "D5d the note names the invalid interrupt + its error",
        );
      }
      check(readAcks(loopBad).length === 0, "D5d no ack appended for the invalid interrupt");
    }

    // ---- Case D6: a dry-run with an interrupt-level interrupt
    // plans the stop but appends no ack.
    {
      const loopId = "pm-loop-d6";
      queueInterrupt(loopId, validInterrupt(loopId, "d6-i1", "interrupt", "run the daily chain"));
      const c = buildPmCase({
        name: "D6-dryrun",
        loopId,
        runId: "loop-d6-run1",
        jobFields: {},
        maxIterations: 3,
        now: "2026-11-26T00:00:00Z",
        dryRun: true,
        jobs: [],
      });
      const out = driveLoop("loop-d6-run1", c.input);
      if (out) {
        check(out.verdict === "interrupted", `D6 verdict interrupted — the plan shows the stop (got ${out.verdict})`);
        check(out.dryRun === true, "D6 the run is a dry-run");
        check(out.interruptCount === 1, "D6 interruptCount 1 (the plan shows the interrupt)");
        check((out.interrupts as any[])[0]?.ack !== null, "D6 the plan carries the would-be ack");
      }
      check(readAcks(loopId).length === 0, "D6 no ack appended in a dry-run");
      check(fs.existsSync(path.join(STATE_DIR, "liveness", "pm-loop-d6.json")) === false, "D6 no liveness written in a dry-run");
    }
  } finally {
    await stopServer();
  }

  console.log("");
  if (FAILURES.length) {
    console.log(`ROLELOOPPM FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return 1;
  }
  console.log("PASS role-loop-pm (inventory check, agentts check, pure unit checks, live scratch-tree runs — all through the CLI on direct)");
  return 0;
}

process.exit(await main());
