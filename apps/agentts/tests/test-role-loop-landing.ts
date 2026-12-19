#!/usr/bin/env bun
/**
 * Tests for the Landing role process loop (the second of the six
 * role loops) + the Landing skill's loop wiring. The interrupt
 * protocol is shared machinery (built once with the PM loop) —
 * this file wires it in for Landing's threads, it does not
 * rebuild it.
 *
 * The Landing loop is a named configuration of the generic
 * role-loop skeleton (leadLoop): its thread table lives in
 * workflows/library/role-loops.ts (LANDING_LOOP), its boot skill
 * in docs/skills/landing.md. The loop calls into the focused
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
 *   C. Pure unit checks: LANDING_LOOP config shape (4 threads,
 *      the parallel heads + the serial chain; waitsOn; on-demand
 *      items out of the loop), validateRoleLoopConfig (every
 *      guard), buildRoleLoopInput (4 jobs, no lead jobs, the
 *      message-check periodic entry from the config; a broken
 *      config throws),
 *      validateLeadLoopInput (waitsOn + leadJob guards),
 *      claimJob waitsOn for the Landing chain (the two heads
 *      claim independently; the land-queue step waits on both;
 *      the push step waits on the land queue; a refused
 *      predecessor stalls the chain), the four new dispatch cases
 *      via buildRouting (rebase, test-batching, land-queue, push
 *      — each routes to its workflow file, the required fields
 *      pass through, the ids default to the sub-run id, the
 *      project pick carries workDir + resumeDir; a missing
 *      required field refuses), isCronDue for the daily chain
 *      heads.
 *   D. Live runs through the CLI on direct against scratch
 *      trees, asserting verdicts AND on-disk results: D1 the
 *      live chain — rebase + test batching (parallel heads) →
 *      land queue (serial after both) → push (serial after the
 *      landing), five loop runs, each collecting the previous
 *      step and submitting the next (waitsOn gates every step;
 *      the rebased copy, the batch report, the ordered queue,
 *      and the pushed dev tip all exist on disk); D2a–D2b one
 *      case per on-demand item (BRA-264, BRA-265) — a job of
 *      that kind is refused, the loop never calls it; D3
 *      supervision — a thread killed mid-run is recorded
 *      (refused, the cancellation named) and the chain stalls
 *      (the next step's waitsOn needs a SUCCEEDED predecessor),
 *      the report names the dead thread for the lead to re-queue
 *      or file; D4 interrupts — queued continues + acked (the
 *      ack file carries it, interruptCount 1), interrupt stops
 *      with verdict "interrupted" + an ack carrying stopPoint +
 *      jobState, kill acks + exits + the report note names the
 *      lease re-queue, a Director message reaches the lead's
 *      queue (asserted on the queue file, not the chat), an
 *      invalid interrupt is recorded unacked and the loop
 *      continues; D5 a dry-run with an interrupt-level interrupt
 *      plans the stop but appends no ack.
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
 *   ROLELOOPLANDING_WORKDIR to the scratch dir.
 * - The batching thread runs a real tier-1 section ("layering",
 *   ok 1 — the cheapest real section) against this copy, through
 *   run.sh --only, so the batching sub-run takes the run.sh
 *   startup + host-cache time, not just the section's own time.
 * - The push thread pushes to a local bare repo as the "origin"
 *   fixture (verifyViaRefs), never a real remote, never the dev
 *   branch of a real repo.
 * - The §D outputs go to scratch paths, NEVER the real goal
 *   hidden files; the loop never touches Linear, the production
 *   queue, or the production worker server.
 * - The loop's iteration is always in input order and claims one
 *   job per iteration (the known limit), so the parallel heads
 *   submit one per iteration, in input order — "parallel" here is
 *   independence (neither waits on the other), not simultaneity.
 *   The grouping is proven at the claim level (§C: the second
 *   head claims while the first is merely claimed-uncollected)
 *   and at the chain level (§D D1: the land-queue step waits on
 *   both heads).
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-role-loop-landing.ts
 *   (run.sh sets DQUICKTS when it runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { createHash } from "node:crypto";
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
  LANDING_LOOP,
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
const WORKDIR = process.env.ROLELOOPLANDING_WORKDIR || fs.mkdtempSync(path.join(HOME_TMP, "role-loop-landing-"));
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
/** The Landing lead owns loop runs (brief: owner is the driving session). */
const LANDING_OWNER = "a25045a8-6678-417c-bcae-d1248594384a";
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
    if (Date.now() > deadline) throw new Error("role-loop-landing server did not come up");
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
    roster: { implementation: IMPL_OWNER, landing: LANDING_OWNER },
    thresholds: {},
    workDir: path.join(baseDir, "project-work"),
    resumeDir: path.join(baseDir, "project-resume"),
  };
}

/** Build a Landing loop input for one §D case: the Landing config
 * with a per-case loopId, the launcher-supplied job fields, and
 * the run options. The builder is the authority — the case never
 * builds the input by hand. */
function buildLandingCase(args: {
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
  const config: RoleLoopConfig = { ...LANDING_LOOP, loopId: args.loopId };
  const input = buildRoleLoopInput(config, testProject(STATE_DIR, dir), LANDING_OWNER, args.jobFields, {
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
      loopId: "landing-loop",
      role: "landing",
      jobs: [{ jobId: "landing-262", kind: "rebase", owner: LANDING_OWNER, bucket: "ready", fields: {} }],
      dispatchTable: {
        rebase: { workflow: "apps/agentts/workflows/library/rebase.ts", parallel: true },
      },
      workDir: path.join(WORKDIR, "valid-work"),
      stateDir: STATE_DIR,
      maxIterations: 1,
      parkSeconds: 0,
    },
    launchedBy: "test-director",
    owner: LANDING_OWNER,
  };
}

/* ---------------- fixtures ---------------- */

function writeTree(root: string, files: Record<string, string>): void {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const f = path.join(root, name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content);
  }
}
function writeFiles(root: string, files: Record<string, string>): void {
  // Like writeTree but without the wipe — for writing into an
  // existing dir (a git checkout) whose other contents must stay.
  fs.mkdirSync(root, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const f = path.join(root, name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content);
  }
}
/** sha256 of every file under a root, keyed by relative path. */
function hashTree(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else files[path.relative(root, p).split(path.sep).join("/")] = createHash("sha256").update(fs.readFileSync(p)).digest("hex");
    }
  };
  walk(root);
  // Canonical key order: the rebase manifest is written with
  // sort_keys=True, so a JSON.stringify comparison against it must
  // see the same order. readdirSync order varies across runs (the
  // D1 failure was key order only — ["b.txt","a.txt"] vs the
  // manifest's ["a.txt","b.txt"] — content identical).
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(files).sort()) sorted[key] = files[key];
  return sorted;
}
/** The rebase fixture (the bra262 three-tree shape): the base
 * {a.txt v1, b.txt v1} is recorded in the manifest, live moves
 * b.txt to v2, the copy changes a.txt. The manifest lives INSIDE
 * the copy root as `.agentts-copy-manifest.json`, with root = the
 * copy root and files = the base hashes (the rebase reads it from
 * the copy root — a manifest elsewhere is "manifest missing").
 * After the rebase the copy's a.txt change is intact, the manifest
 * is re-recorded against current live (its files hash live), and
 * live is untouched — the rebase never writes live's files into
 * the copy (the bra262 A-clean shape). */
function makeRebaseFixture(dir: string): { copyRoot: string; liveRoot: string; manifestPath: string } {
  const copyRoot = path.join(dir, "copy");
  const liveRoot = path.join(dir, "live");
  writeTree(copyRoot, { "a.txt": "a v1 copy\n", "b.txt": "b v1\n" });
  writeTree(liveRoot, { "a.txt": "a v1\n", "b.txt": "b v2\n" });
  const files: Record<string, string> = {};
  for (const [rel, content] of Object.entries({ "a.txt": "a v1\n", "b.txt": "b v1\n" })) {
    files[rel] = createHash("sha256").update(content).digest("hex");
  }
  const manifestPath = path.join(copyRoot, ".agentts-copy-manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify({ copiedAt: "2026-11-26T00:00:00.000Z", root: copyRoot, files }, null, 2));
  return { copyRoot, liveRoot, manifestPath };
}

/** The land-queue fixture: one ready entry (a passing verification
 * + the authorization — the fixture's own, recorded here) the
 * land-queue step orders first and the push step pushes, plus one
 * paused entry the loop never touches. */
function writeQueueFile(queuePath: string): void {
  fs.writeFileSync(
    queuePath,
    JSON.stringify(
      {
        items: [
          {
            issue: "BRA-260-LANDING",
            title: "landing chain fixture push",
            copies: ["fixture-copy"],
            order: 2,
            status: "ready",
            verification: { passed: true, summary: "fixture: tier-1 passed" },
            authorization: {
              authorizer: "Landing",
              authorizedAt: "2026-11-26T00:00:00Z",
              channel: "test fixture",
              verificationSummary: "fixture: tier-1 passed",
              expectedNewBaseline: "74 sections / 5,558 OK",
            },
          },
          {
            issue: "BRA-999-FIXTURE",
            title: "paused fixture entry",
            copies: ["fixture-copy-2"],
            order: 1,
            status: "paused",
          },
        ],
      },
      null,
      2,
    ),
  );
}

/** The push fixture (the bra260 makeFixture shape): a local bare
 * repo as the origin, a checkout with a dev branch, a live tree
 * the merge report claims is landed, and the merge report. After
 * the push, the dev tip has moved to the pushed commit and
 * dev:a.txt exists. */
function sh(cwd: string, command: string): string {
  const r = spawnSync("/bin/sh", ["-c", command], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`sh failed (${r.status}) in ${cwd}: ${command}\n${r.stdout ?? ""}${r.stderr ?? ""}`);
  return r.stdout ?? "";
}
function makePushFixture(dir: string): { bare: string; checkout: string; liveRoot: string; mergeReportPath: string } {
  const bare = path.join(dir, "origin.git");
  const checkout = path.join(dir, "checkout");
  const liveRoot = path.join(dir, "live");
  fs.mkdirSync(bare, { recursive: true });
  fs.mkdirSync(checkout, { recursive: true });
  fs.mkdirSync(liveRoot, { recursive: true });
  sh(dir, `git init --bare ${bare}`);
  sh(dir, `git init ${checkout} && git -C ${checkout} checkout -b main && git -C ${checkout} config user.name t && git -C ${checkout} config user.email t@t`);
  writeFiles(checkout, { "a.txt": "a v0\n" });
  sh(checkout, `git add -A && git commit -qm seed && git remote add origin ${bare} && git push -q origin main && git checkout -q -b dev && git push -q origin dev`);
  // The work branch carries the change the merge landed.
  sh(checkout, "git checkout -q main && git checkout -q -b work");
  writeFiles(checkout, { "a.txt": "a v1\n" });
  sh(checkout, "git add -A && git commit -qm 'work: a v1'");
  // Live already has the change applied (the merge landed it).
  writeTree(liveRoot, { "a.txt": "a v1\n", "b.txt": "b v1\n" });
  const mergeReportPath = path.join(dir, "merge-report.json");
  fs.writeFileSync(
    mergeReportPath,
    JSON.stringify({ runId: "landing-chain-fixture", verdict: "merged", applied: ["a.txt"], alreadyApplied: ["b.txt"] }, null, 2),
  );
  return { bare, checkout, liveRoot, mergeReportPath };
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
    const entry = sections.find((s) => s.slug === "role-loop-landing");
    check(entry !== undefined, "A OK: suite-inventory.json carries the role-loop-landing entry");
    if (entry !== undefined) {
      check(entry.file === "tests/test-role-loop-landing.ts", `A OK: role-loop-landing file is tests/test-role-loop-landing.ts (got ${entry.file})`);
      check(entry.tier === 1, `A OK: role-loop-landing tier is 1 (got ${entry.tier})`);
      check(entry.area === "lead-loop", `A OK: role-loop-landing area is lead-loop (got ${entry.area})`);
      check(entry.alwaysRun === false, `A OK: role-loop-landing alwaysRun is false (got ${entry.alwaysRun})`);
      check(typeof entry.estSeconds === "number" && entry.estSeconds > 0, `A OK: role-loop-landing estSeconds is a positive number (got ${entry.estSeconds})`);
      check(typeof entry.label === "string" && entry.label.length > 0, "A OK: role-loop-landing carries a non-empty label");
    }
    const runSh = read(path.join(COPY_ROOT, "apps", "agentts", "run.sh")) ?? "";
    check(runSh.includes("section role-loop-landing 1"), "A OK: run.sh carries the role-loop-landing section");
    const invIndex = sections.findIndex((s) => s.slug === "role-loop-landing");
    const pmIndex = sections.findIndex((s) => s.slug === "role-loop-pm");
    const briefIndex = sections.findIndex((s) => s.slug === "daily-brief");
    // adjacency: the inventory now carries all six role loops
    // in build order (PM, Landing, Fleet Ops, Implementation,
    // Quality, Knowledge) between PM and daily-brief, so
    // no single loop is immediately adjacent to both. The
    // adjacency form of this check was written when
    // Landing was the only loop between PM and
    // daily-brief; it fails on the current inventory (pm
    // 88, landing 89, brief 94) and fails identically
    // on the unmodified base — a pre-existing stale assertion,
    // not a regression from this change.
    check(pmIndex >= 0 && briefIndex >= 0 && invIndex > pmIndex && briefIndex > invIndex,
      `A OK: role-loop-landing sits between role-loop-pm and daily-brief in the inventory (pm ${pmIndex}, landing ${invIndex}, brief ${briefIndex})`);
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
    "landing-262": {},
    "landing-263": {},
    "landing-261": {},
    "landing-260": {},
  };
  // The builder's output for the Landing config (the shape every
  // §C claim case and every §D case builds from).
  const landingInput = buildRoleLoopInput(LANDING_LOOP, testProject(STATE_DIR, path.join(WORKDIR, "c-base")), LANDING_OWNER, EMPTY_FIELDS, {
    workDir: path.join(WORKDIR, "c-base-work"),
    stateDir: STATE_DIR,
    serverUrl: SERVER_URL,
    maxIterations: 5,
    runId: "landing-c-base",
    launchedBy: "test-director",
  });
  const jobs = landingInput.run.jobs;

  // --- C1: the LANDING_LOOP table shape ---
  check(LANDING_LOOP.role === "landing", `C OK: LANDING_LOOP role is landing (got ${LANDING_LOOP.role})`);
  check(LANDING_LOOP.loopId === "landing-loop", `C OK: LANDING_LOOP loopId is landing-loop (got ${LANDING_LOOP.loopId})`);
  check(LANDING_LOOP.threads.length === 4, `C OK: LANDING_LOOP has 4 threads (got ${LANDING_LOOP.threads.length})`);
  const threadIds = LANDING_LOOP.threads.map((t) => t.id);
  check(JSON.stringify(threadIds) === JSON.stringify(["landing-262", "landing-263", "landing-261", "landing-260"]),
    `C OK: thread ids are landing-262/263/261/260 in input order (got ${threadIds.join(",")})`);
  const threadKinds = LANDING_LOOP.threads.map((t) => t.kind);
  check(JSON.stringify(threadKinds) === JSON.stringify(["rebase", "test-batching", "land-queue", "push"]),
    `C OK: thread kinds are rebase/test-batching/land-queue/push (got ${threadKinds.join(",")})`);
  const headCrons = LANDING_LOOP.threads.filter((t) => t.id === "landing-262" || t.id === "landing-263").map((t) => t.cron);
  check(headCrons.every((c) => c === "@daily"), `C OK: both chain heads carry the @daily cadence cron (got ${headCrons.join(",")})`);
  const stepCrons = LANDING_LOOP.threads.filter((t) => t.id === "landing-261" || t.id === "landing-260").map((t) => t.cron);
  check(stepCrons.every((c) => c === ""), `C OK: the chain steps carry no cron (got ${JSON.stringify(stepCrons)})`);
  const groupings = LANDING_LOOP.threads.map((t) => t.grouping);
  check(JSON.stringify(groupings) === JSON.stringify(["parallel", "parallel", "serial", "serial"]),
    `C OK: groupings are parallel/parallel/serial/serial (got ${groupings.join(",")})`);
  const t261 = LANDING_LOOP.threads.find((t) => t.id === "landing-261")!;
  check(JSON.stringify(t261.waitsOn ?? []) === JSON.stringify(["landing-262", "landing-263"]),
    `C OK: landing-261 waitsOn landing-262 + landing-263 (got ${JSON.stringify(t261.waitsOn)})`);
  const t260 = LANDING_LOOP.threads.find((t) => t.id === "landing-260")!;
  check(JSON.stringify(t260.waitsOn ?? []) === JSON.stringify(["landing-261"]),
    `C OK: landing-260 waitsOn landing-261 (got ${JSON.stringify(t260.waitsOn)})`);
  check(LANDING_LOOP.threads.every((t) => typeof t.leadDoes === "string" && t.leadDoes.length > 0 && typeof t.workersDo === "string" && t.workersDo.length > 0),
    "C OK: every thread carries non-empty leadDoes + workersDo");
  check(LANDING_LOOP.onDemand.length === 2, `C OK: LANDING_LOOP has 2 on-demand items (got ${LANDING_LOOP.onDemand.length})`);
  const onDemandKinds = LANDING_LOOP.onDemand.map((o) => o.kind);
  check(JSON.stringify(onDemandKinds) === JSON.stringify(["release", "branch-coordination"]),
    `C OK: on-demand kinds are release + branch-coordination (got ${onDemandKinds.join(",")})`);
  check(LANDING_LOOP.onDemand.every((o) => !(o.kind in LANDING_LOOP.dispatchTable)),
    "C OK: no on-demand kind is in the dispatch table — the loop never calls them");
  const tableKinds = Object.keys(LANDING_LOOP.dispatchTable);
  check(JSON.stringify(tableKinds.sort()) === JSON.stringify(["land-queue", "message-check", "message-send", "push", "rebase", "test-batching"]),
    `C OK: dispatch table carries exactly rebase/test-batching/land-queue/push + message-check + message-send (got ${tableKinds.join(",")})`);
  check(LANDING_LOOP.dispatchTable.rebase.parallel === true && LANDING_LOOP.dispatchTable["test-batching"].parallel === true,
    "C OK: rebase + test-batching are parallel=true (different copies, no shared state)");
  check(LANDING_LOOP.dispatchTable["land-queue"].parallel === false && LANDING_LOOP.dispatchTable.push.parallel === false,
    "C OK: land-queue + push are parallel=false (single-writer queue file / dev branch)");
  check(LANDING_LOOP.periodic.length === 1 && LANDING_LOOP.periodic[0].workflow === "message-check" && LANDING_LOOP.periodic[0].cron === "@hourly" && (LANDING_LOOP.periodic[0].fields as Record<string, unknown>)?.recipient === "landing", `C OK: LANDING_LOOP carries exactly one extra periodic entry — the message-check poll (got ${LANDING_LOOP.periodic.length})`);

  // --- C2: validateRoleLoopConfig guards ---
  {
    const good = validateRoleLoopConfig(LANDING_LOOP);
    check(good.length === 0, `C OK: validateRoleLoopConfig accepts LANDING_LOOP clean (got ${JSON.stringify(good)})`);
    const dup: RoleLoopConfig = { ...LANDING_LOOP, threads: [...LANDING_LOOP.threads, { ...LANDING_LOOP.threads[0] }] };
    check(validateRoleLoopConfig(dup).some((e) => e.includes("landing-262") && e.includes("duplicate")),
      `C OK: a duplicate thread id is refused (got ${JSON.stringify(validateRoleLoopConfig(dup))})`);
    const dangling: RoleLoopConfig = { ...LANDING_LOOP, threads: LANDING_LOOP.threads.map((t) => (t.id === "landing-261" ? { ...t, waitsOn: ["landing-999"] } : t)) };
    check(validateRoleLoopConfig(dangling).some((e) => e.includes("landing-999")),
      `C OK: a dangling waitsOn is refused (got ${JSON.stringify(validateRoleLoopConfig(dangling))})`);
    const onDemandInTable: RoleLoopConfig = {
      ...LANDING_LOOP,
      dispatchTable: { ...LANDING_LOOP.dispatchTable, release: { workflow: "apps/agentts/workflows/library/release.ts", parallel: false } },
    };
    check(validateRoleLoopConfig(onDemandInTable).some((e) => e.includes("release") && e.includes("on-demand")),
      `C OK: an on-demand kind in the dispatch table is refused (got ${JSON.stringify(validateRoleLoopConfig(onDemandInTable))})`);
    const noLeadDoes: RoleLoopConfig = { ...LANDING_LOOP, threads: LANDING_LOOP.threads.map((t) => (t.id === "landing-260" ? { ...t, leadDoes: "" } : t)) };
    check(validateRoleLoopConfig(noLeadDoes).some((e) => e.includes("landing-260") && e.includes("leadDoes")),
      `C OK: a thread with no leadDoes is refused (got ${JSON.stringify(validateRoleLoopConfig(noLeadDoes))})`);
    const leadJobNoCron: RoleLoopConfig = {
      ...LANDING_LOOP,
      threads: [...LANDING_LOOP.threads, { id: "landing-250", kind: "self-review", cadence: "hourly", cron: "", grouping: "parallel", leadDoes: "reviews", workersDo: "n/a" }],
    };
    check(validateRoleLoopConfig(leadJobNoCron).some((e) => e.includes("landing-250") && e.includes("cron")),
      `C OK: a lead-job thread with no cron is refused (got ${JSON.stringify(validateRoleLoopConfig(leadJobNoCron))})`);
  }

  // --- C3: buildRoleLoopInput ---
  check(jobs.length === 4, `C OK: buildRoleLoopInput builds 4 jobs (got ${jobs.length})`);
  check(JSON.stringify(jobs.map((j) => j.jobId)) === JSON.stringify(["landing-262", "landing-263", "landing-261", "landing-260"]),
    `C OK: jobs are landing-262/263/261/260 in input order (got ${jobs.map((j) => j.jobId).join(",")})`);
  check(jobs.every((j) => j.owner === LANDING_OWNER), "C OK: every job is owned by the Landing lead");
  check(jobs.every((j) => j.bucket === "ready"), "C OK: every job is in the ready bucket");
  check(jobs.every((j) => j.leadJob !== true), "C OK: Landing has no lead jobs — every thread calls into a focused workflow");
  check(JSON.stringify(landingInput.run.periodic ?? []) === JSON.stringify([{ workflow: "message-check", cron: "@hourly", fields: { recipient: "landing" } }]), `C OK: buildRoleLoopInput carries the message-check periodic entry from the config (got ${JSON.stringify(landingInput.run.periodic)})`);
  check(JSON.stringify(jobs[2].waitsOn ?? []) === JSON.stringify(["landing-262", "landing-263"]), "C OK: the land-queue job carries its waitsOn");
  check(JSON.stringify(jobs[3].waitsOn ?? []) === JSON.stringify(["landing-261"]), "C OK: the push job carries its waitsOn");
  check(landingInput.run.dispatchTable.rebase.workflow === "apps/agentts/workflows/library/rebase.ts", "C OK: the built dispatch table carries the rebase workflow");
  {
    const fields: Record<string, Record<string, JsonValue>> = { "landing-262": { copyRoot: "/c", liveRoot: "/l" } };
    const withFields = buildRoleLoopInput(LANDING_LOOP, testProject(STATE_DIR, path.join(WORKDIR, "c-fields")), LANDING_OWNER, fields, {
      workDir: path.join(WORKDIR, "c-fields-work"),
      stateDir: STATE_DIR,
      serverUrl: SERVER_URL,
      maxIterations: 1,
      runId: "landing-c-fields",
      launchedBy: "test-director",
    });
    const rebaseJob = withFields.run.jobs.find((j) => j.jobId === "landing-262")!;
    check(JSON.stringify(rebaseJob.fields) === JSON.stringify({ copyRoot: "/c", liveRoot: "/l" }),
      `C OK: launcher-supplied job fields pass through the builder (got ${JSON.stringify(rebaseJob.fields)})`);
  }
  {
    const broken: RoleLoopConfig = { ...LANDING_LOOP, threads: LANDING_LOOP.threads.map((t) => (t.id === "landing-261" ? { ...t, waitsOn: ["landing-999"] } : t)) };
    let threw = "";
    try {
      buildRoleLoopInput(broken, testProject(STATE_DIR, path.join(WORKDIR, "c-broken")), LANDING_OWNER, EMPTY_FIELDS, {
        workDir: path.join(WORKDIR, "c-broken-work"),
        stateDir: STATE_DIR,
        serverUrl: SERVER_URL,
        maxIterations: 1,
        runId: "landing-c-broken",
        launchedBy: "test-director",
      });
    } catch (e) {
      threw = String(e);
    }
    check(threw.includes("landing-999"), `C OK: buildRoleLoopInput throws on a broken config (got ${JSON.stringify(threw.slice(0, 120))})`);
  }

  // --- C4: validateLeadLoopInput guards ---
  {
    const good = validateLeadLoopInput(landingInput);
    check(good.length === 0, `C OK: validateLeadLoopInput accepts the built Landing input clean (got ${JSON.stringify(good)})`);
    const dangling = structuredClone(landingInput);
    dangling.run.jobs[2].waitsOn = ["landing-999"];
    check(validateLeadLoopInput(dangling).some((e) => e.includes("landing-261") && e.includes("landing-999")),
      `C OK: a job whose waitsOn names an unknown job is refused (got ${JSON.stringify(validateLeadLoopInput(dangling))})`);
    const nonString = structuredClone(landingInput);
    (nonString.run.jobs[2] as any).waitsOn = [42];
    check(validateLeadLoopInput(nonString).some((e) => e.includes("landing-261") && e.includes("waitsOn")),
      `C OK: a non-string waitsOn entry is refused (got ${JSON.stringify(validateLeadLoopInput(nonString))})`);
    const badParallel = structuredClone(landingInput);
    (badParallel.run.dispatchTable as any).rebase.parallel = "yes";
    check(validateLeadLoopInput(badParallel).some((e) => e.includes("rebase") && e.includes("parallel")),
      `C OK: a non-boolean dispatch-table parallel is refused (got ${JSON.stringify(validateLeadLoopInput(badParallel))})`);
    const badFields = structuredClone(landingInput);
    (badFields.run.jobs[0] as any).fields = "not-an-object";
    check(validateLeadLoopInput(badFields).some((e) => e.includes("landing-262") && e.includes("fields")),
      `C OK: a job whose fields are not an object is refused (got ${JSON.stringify(validateLeadLoopInput(badFields))})`);
  }

  // --- C5: claimJob waitsOn for the Landing chain ---
  {
    const c1 = claimJob(jobs, LANDING_OWNER, new Set(), new Set(), new Set(), new Set());
    check(c1.claimed?.jobId === "landing-262", `C OK: the first claim is landing-262 (got ${c1.claimed?.jobId ?? "null"})`);
    check(c1.skipped.some((s) => s.jobId === "landing-261" && s.reason.includes("waiting-on")),
      `C OK: landing-261 is skipped as waiting-on in the first claim (got ${JSON.stringify(c1.skipped.map((s) => s.jobId))})`);
    // The second head claims independently: 262 merely claimed
    // (not collected, not succeeded) does not block 263.
    const c2 = claimJob(jobs, LANDING_OWNER, new Set(["landing-262"]), new Set(), new Set(), new Set());
    check(c2.claimed?.jobId === "landing-263", `C OK: the second head claims while the first is merely claimed (got ${c2.claimed?.jobId ?? "null"})`);
    // Both heads succeeded → the land-queue step claims.
    const c3 = claimJob(jobs, LANDING_OWNER, new Set(["landing-262", "landing-263"]), new Set(), new Set(), new Set(["landing-262", "landing-263"]));
    check(c3.claimed?.jobId === "landing-261", `C OK: landing-261 claims once both heads succeeded (got ${c3.claimed?.jobId ?? "null"})`);
    // The land-queue step succeeded → the push step claims.
    const c4 = claimJob(jobs, LANDING_OWNER, new Set(["landing-262", "landing-263", "landing-261"]), new Set(), new Set(), new Set(["landing-262", "landing-263", "landing-261"]));
    check(c4.claimed?.jobId === "landing-260", `C OK: landing-260 claims once landing-261 succeeded (got ${c4.claimed?.jobId ?? "null"})`);
    // A refused predecessor stalls the chain: 262 collected but
    // refused (its output does not exist), so 261 is skipped
    // with the refusal named, while the other head still claims.
    const c5 = claimJob(jobs, LANDING_OWNER, new Set(["landing-262"]), new Set(), new Set(["landing-262"]), new Set());
    check(c5.claimed?.jobId === "landing-263", `C OK: the other head still claims after a refused predecessor (got ${c5.claimed?.jobId ?? "null"})`);
    const stall = c5.skipped.find((s) => s.jobId === "landing-261");
    check(stall !== undefined && stall.reason.includes("landing-262 (collected, refused)"),
      `C OK: landing-261 stalls naming the refused predecessor (got ${JSON.stringify(stall?.reason ?? "")})`);
    // A collected job is never re-claimed (it must NOT be in
    // claimedIds — claimedIds skips silently, before the
    // already-collected check — so this case passes an empty
    // claimed set).
    const c6 = claimJob(jobs, LANDING_OWNER, new Set(), new Set(), new Set(["landing-262"]), new Set(["landing-262"]));
    check(c6.claimed?.jobId === "landing-263" && c6.skipped.some((s) => s.jobId === "landing-262" && s.reason.includes("already-collected")),
      `C OK: an already-collected job is skipped, never re-claimed (claimed ${c6.claimed?.jobId ?? "null"})`);
  }

  // --- C6: the four new dispatch cases ---
  // buildRouting is per-task (task, dispatchId, project,
  // workDir, owner, launchedBy) and returns one RoutedTask
  // {workflow, input}; a missing required field THROWS the
  // needs-workflow refusal (it never returns a refused list).
  const dispatchProject: DispatchProjectConfig = {
    linearProject: "P-BRA-2",
    repo: COPY_ROOT,
    stateDir: STATE_DIR,
    roster: { implementation: IMPL_OWNER, landing: LANDING_OWNER },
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
      LANDING_OWNER,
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
  check(ROUTABLE_WORKFLOWS.includes("rebase") && ROUTABLE_WORKFLOWS.includes("test-batching") && ROUTABLE_WORKFLOWS.includes("land-queue") && ROUTABLE_WORKFLOWS.includes("push"),
    `C OK: ROUTABLE_WORKFLOWS carries the four new kinds (got ${ROUTABLE_WORKFLOWS.join(",")})`);
  {
    const r = route("rebase", { copyRoot: "/c", liveRoot: "/l", workDir: "/w", resumeDir: "/r", dryRun: true, bunPath: "/bin/bun" });
    const input = r.input as Record<string, any>;
    check(r.workflow === "apps/agentts/workflows/library/rebase.ts", `C OK: rebase routes to the rebase workflow (got ${r.workflow})`);
    check(input.run.rebaseId === "D-1-t-rebase", `C OK: rebase id defaults to the sub-run id (got ${input.run.rebaseId})`);
    check(input.run.copyRoot === "/c" && input.run.liveRoot === "/l", "C OK: rebase copyRoot + liveRoot pass through");
    check(input.run.workDir === "/w" && input.run.resumeDir === "/r", "C OK: rebase workDir + resumeDir pass through when supplied");
    check(input.run.runId === "D-1-t-rebase", `C OK: rebase runId defaults to the sub-run id (got ${input.run.runId})`);
    check(input.run.dryRun === true, "C OK: rebase dryRun passes through");
    check(input.project.workDir === dispatchProject.workDir && input.project.resumeDir === dispatchProject.resumeDir,
      "C OK: the rebase project pick carries workDir + resumeDir");
    check(routeThrows("rebase", { liveRoot: "/l" }).includes("rebase needs copyRoot"),
      `C OK: rebase without copyRoot is refused naming the field (got ${JSON.stringify(routeThrows("rebase", { liveRoot: "/l" }))})`);
    const defaults = route("rebase", { copyRoot: "/c", liveRoot: "/l" });
    check((defaults.input as Record<string, any>).run.workDir === path.join(dispatchWorkDir, "t-rebase"),
      `C OK: rebase workDir defaults to the task work dir (got ${(defaults.input as Record<string, any>).run.workDir})`);
    check((defaults.input as Record<string, any>).run.resumeDir === dispatchProject.resumeDir,
      `C OK: rebase resumeDir defaults to the project's resumeDir (got ${(defaults.input as Record<string, any>).run.resumeDir})`);
  }
  {
    const changes = [{ changeId: "c1", copyRoot: "/c", suites: ["layering"] }];
    const r = route("test-batching", { changes, workDir: "/w", resumeDir: "/r", dquicktsPath: "/d" });
    const input = r.input as Record<string, any>;
    check(r.workflow === "apps/agentts/workflows/library/test-batching.ts", `C OK: test-batching routes to the test-batching workflow (got ${r.workflow})`);
    check(input.run.batchId === "D-1-t-test-batching", `C OK: batch id defaults to the sub-run id (got ${input.run.batchId})`);
    check(JSON.stringify(input.run.changes) === JSON.stringify(changes), "C OK: test-batching changes pass through as-is");
    check(input.run.dquicktsPath === "/d", "C OK: test-batching dquicktsPath passes through");
    check(routeThrows("test-batching", {}).includes("test-batching needs changes"),
      `C OK: test-batching without changes is refused naming the field (got ${JSON.stringify(routeThrows("test-batching", {}))})`);
  }
  {
    const r = route("land-queue", { queuePath: "/g/q.json", dryRun: true, updates: [{ issue: "BRA-1", fields: { status: "paused" } }] });
    const input = r.input as Record<string, any>;
    check(r.workflow === "apps/agentts/workflows/library/land-queue.ts", `C OK: land-queue routes to the land-queue workflow (got ${r.workflow})`);
    check(input.run.queueId === "D-1-t-land-queue", `C OK: queue id defaults to the sub-run id (got ${input.run.queueId})`);
    check(input.run.queuePath === "/g/q.json", "C OK: land-queue queuePath passes through");
    check(!("workDir" in input.run), "C OK: land-queue sets no run workDir (the run input forbids it)");
    check(Array.isArray(input.run.updates) && input.run.updates.length === 1, "C OK: land-queue updates pass through when an array");
    check(routeThrows("land-queue", {}).includes("land-queue needs queuePath"),
      `C OK: land-queue without queuePath is refused naming the field (got ${JSON.stringify(routeThrows("land-queue", {}))})`);
    const noUpdates = route("land-queue", { queuePath: "/g/q.json" });
    check(!("updates" in (noUpdates.input as Record<string, any>).run),
      "C OK: land-queue without updates sets no updates field");
  }
  {
    const auth = { authorizer: "Landing", authorizedAt: "2026-11-26T00:00:00Z", channel: "test", verificationSummary: "ok", expectedNewBaseline: "74 sections / 5,558 OK" };
    const r = route("push", {
      queuePath: "/g/q.json", queueIssue: "BRA-1", mergeReportPath: "/g/report.json", liveRoot: "/l", checkoutPath: "/c/checkout",
      branch: "dev", verifyViaRefs: true, remoteUrl: "file:///g/origin.git", authorization: auth, holdPush: false,
    });
    const input = r.input as Record<string, any>;
    check(r.workflow === "apps/agentts/workflows/library/push.ts", `C OK: push routes to the push workflow (got ${r.workflow})`);
    check(input.run.pushId === "D-1-t-push", `C OK: push id defaults to the sub-run id (got ${input.run.pushId})`);
    check(input.run.queueIssue === "BRA-1" && input.run.mergeReportPath === "/g/report.json" && input.run.checkoutPath === "/c/checkout",
      "C OK: push queueIssue + mergeReportPath + checkoutPath pass through");
    check(input.run.branch === "dev" && input.run.verifyViaRefs === true && input.run.remoteUrl === "file:///g/origin.git",
      "C OK: push branch + verifyViaRefs + remoteUrl pass through");
    check(JSON.stringify(input.run.authorization) === JSON.stringify(auth), "C OK: push authorization passes through when an object");
    check(input.run.workDir === path.join(dispatchWorkDir, "t-push"), `C OK: push workDir defaults to the task work dir (got ${input.run.workDir})`);
    check(routeThrows("push", { queuePath: "/g/q.json" }).includes("push needs queueIssue"),
      `C OK: push without queueIssue is refused naming the field (got ${JSON.stringify(routeThrows("push", { queuePath: "/g/q.json" }))})`);
    const badAuth = route("push", {
      queuePath: "/g/q.json", queueIssue: "BRA-1", mergeReportPath: "/g/report.json", liveRoot: "/l", checkoutPath: "/c/checkout",
      authorization: "not-an-object",
    });
    check(!("authorization" in (badAuth.input as Record<string, any>).run),
      "C OK: push with a non-object authorization drops the field (the workflow validates its shape)");
  }

  // --- C7: isCronDue for the daily chain heads ---
  check(isCronDue("@daily", "2026-11-26T00:00:00.000Z"), "C OK: @daily is due at 00:00 UTC");
  check(!isCronDue("@daily", "2026-11-26T10:00:00.000Z"), "C OK: @daily is not due at 10:00 UTC");
  check(!isCronDue("@daily", "not-a-date"), "C OK: @daily is never due on an invalid date");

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

  // ---- Case D1: the live chain — rebase + test batching
  // (parallel heads) → land queue (serial after both) → push
  // (serial after the landing), five loop runs, each collecting
  // the previous step and submitting the next.
  {
    const loopId = "landing-loop-d1";
    const caseDir = path.join(WORKDIR, "cases", "d1-chain");
    const queuePath = path.join(caseDir, "queue.json");
    const jobFields: Record<string, Record<string, JsonValue>> = {
      "landing-262": {
        copyRoot: path.join(caseDir, "rebase", "copy"),
        liveRoot: path.join(caseDir, "rebase", "live"),
        workDir: path.join(caseDir, "262-work"),
        resumeDir: path.join(caseDir, "262-resume"),
      },
      "landing-263": {
        changes: [{ changeId: "landing-change-1", copyRoot: COPY_ROOT, suites: ["layering"] }],
        workDir: path.join(caseDir, "263-work"),
        resumeDir: path.join(caseDir, "263-resume"),
      },
      "landing-261": { queuePath },
      "landing-260": {
        queuePath,
        queueIssue: "BRA-260-LANDING",
        mergeReportPath: path.join(caseDir, "push", "merge-report.json"),
        liveRoot: path.join(caseDir, "push", "live"),
        checkoutPath: path.join(caseDir, "push", "checkout"),
        branch: "dev",
        verifyViaRefs: true,
        remoteUrl: path.join(caseDir, "push", "origin.git"),
        workDir: path.join(caseDir, "260-work"),
        resumeDir: path.join(caseDir, "260-resume"),
      },
    };
    // The case is built ONCE (buildLandingCase wipes the case
    // dir — rebuilding per run would delete the previous step's
    // output before the next step reads it). Each run only
    // changes the run's own id.
    const c = buildLandingCase({ name: "d1-chain", loopId, runId: "loop-d1-run1", jobFields, maxIterations: 1, now: "2026-11-26T00:00:00Z" });
    makeRebaseFixture(path.join(caseDir, "rebase"));
    writeQueueFile(queuePath);
    makePushFixture(path.join(caseDir, "push"));
    const devTipBefore = sh(caseDir, `git --git-dir=${path.join(caseDir, "push", "origin.git")} rev-parse dev`).trim();
    const runChain = (runId: string): Record<string, any> | null => {
      c.input.run.runId = runId;
      const out = driveLoop(runId, c.input);
      // Drive the sub-run this loop run submitted to done (a
      // queue pass does not run entries the loop submits
      // during it — the lead-loop test's D1 pattern).
      driveQueue();
      return out;
    };
    // Run 1: submits landing-262 only (waitsOn gates the rest;
    // the second head is claimable but the loop claims one job
    // per iteration, so it is neither submitted nor skipped).
    const out1 = runChain("loop-d1-run1");
    if (out1) {
      check(out1.verdict === "completed", `D1 run 1 verdict completed (got ${out1.verdict})`);
      check(out1.submitted.length === 2, `D1 run 1 submitted 2 sub-runs (got ${out1.submitted.length})`);
      check((out1.submitted as any[])[0]?.jobId === "landing-262", "D1 run 1 submitted landing-262 (rebase)");
      check((out1.submitted as any[])[1]?.jobId === "periodic-message-check", "D1 run 1 submitted the message-check poll");
      check((out1.submitted as any[])[0]?.runId === "landing-loop-d1-landing-262", "D1 landing-262 sub-run id is deterministic");
      check((out1.submitted as any[])[0]?.workflow === "apps/agentts/workflows/library/rebase.ts", "D1 landing-262 dispatched per the table");
      const skipped = out1.skipped as any[];
      check(JSON.stringify(skipped.map((s: any) => s.jobId)) === JSON.stringify(["landing-261", "landing-260"]),
        `D1 run 1 skipped is exactly landing-261 + landing-260 (got ${JSON.stringify(skipped.map((s: any) => s.jobId))}) — landing-263 is claimable, not skipped`);
      check(skipped.some((s: any) => s.jobId === "landing-261" && s.reason.includes("waiting-on landing-262") && s.reason.includes("landing-263")),
        "D1 run 1 landing-261 skipped as waiting-on both heads");
      check(skipped.some((s: any) => s.jobId === "landing-260" && s.reason.includes("waiting-on landing-261")),
        "D1 run 1 landing-260 skipped as waiting-on landing-261");
      check(out1.interruptCount === 0, "D1 run 1 no interrupts");
      const e = queueEntry("landing-loop-d1-landing-262");
      check(e?.launchedBy === loopId && e?.owner === LANDING_OWNER, "D1 landing-262 queue entry carries launchedBy==loopId + owner");
    }
    check(queueEntry("landing-loop-d1-landing-262")?.status === "done", "D1 landing-262 sub-run is done after the queue drive");
    check(read(path.join(caseDir, "rebase", "copy", "a.txt")) === "a v1 copy\n", "D1 the rebased copy kept its own a.txt change");
    check(read(path.join(caseDir, "rebase", "copy", "b.txt")) === "b v1\n", "D1 the rebased copy's untouched file is still its own (the rebase never writes live's files into the copy)");
    check(read(path.join(caseDir, "rebase", "live", "b.txt")) === "b v2\n" && read(path.join(caseDir, "rebase", "live", "a.txt")) === "a v1\n",
      "D1 live is untouched by the rebase");
    const rebaseRep = subRunResult("landing-loop-d1-landing-262");
    if (rebaseRep) {
      check(JSON.stringify(rebaseRep.rebasedFiles) === JSON.stringify(["a.txt"]), `D1 the rebase reports rebasedFiles [a.txt] (got ${JSON.stringify(rebaseRep.rebasedFiles)})`);
      check(rebaseRep.manifestCopiedAt !== "" && rebaseRep.manifestCopiedAt !== rebaseRep.previousManifestCopiedAt, "D1 the manifest time moved");
    }
    const afterManifest = readJson(path.join(caseDir, "rebase", "copy", ".agentts-copy-manifest.json"));
    if (afterManifest) {
      check(afterManifest.root === path.join(caseDir, "rebase", "copy"), "D1 the manifest root is still the copy root");
      check(JSON.stringify(afterManifest.files) === JSON.stringify(hashTree(path.join(caseDir, "rebase", "live"))),
        "D1 the new manifest hashes current live");
    } else {
      fail("D1 the re-recorded manifest is readable");
    }
    // Run 2: collects landing-262, submits landing-263 (the
    // second head — it claims while the first is collected).
    const out2 = runChain("loop-d1-run2");
    if (out2) {
      check((out2.collected as any[]).length === 2 && (out2.collected as any[])[0]?.jobId === "landing-262" && (out2.collected as any[])[1]?.jobId === "periodic-message-check", "D1 run 2 collected landing-262 + the run-1 poll");
      check((out2.collected as any[])[0]?.verdict === "rebased", "D1 run 2 landing-262 verdict rebased");
      check((out2.submitted as any[]).length === 3, `D1 run 2 submitted is cumulative (landing-262 + poll + landing-263, got ${(out2.submitted as any[]).length})`);
      check((out2.submitted as any[]).some((s: any) => s.jobId === "landing-263"), "D1 run 2 submitted landing-263 (test-batching)");
      check((out2.jobs as any[]).find((j: any) => j.jobId === "landing-262")?.outcome === "collected", "D1 run 2 landing-262 collected");
    }
    check(queueEntry("landing-loop-d1-landing-263")?.status === "done", "D1 landing-263 sub-run is done after the queue drive");
    const batchRep = subRunResult("landing-loop-d1-landing-263");
    if (batchRep) {
      check(batchRep.verdict === "passed", `D1 the batch report verdict passed (got ${batchRep.verdict})`);
      const change = (batchRep.changes as any[] | undefined)?.find((r: any) => r.changeId === "landing-change-1");
      check(change !== undefined && (change.suites as any[])[0]?.ok > 0, `D1 the batch ran the layering suite with ok > 0 (got ${JSON.stringify(change?.suites?.[0])})`);
    }
    // Run 3: collects landing-263, submits landing-261 (the
    // land-queue step — both heads succeeded, so it claims).
    const out3 = runChain("loop-d1-run3");
    if (out3) {
      check((out3.collected as any[]).some((col: any) => col.jobId === "landing-263" && col.verdict === "passed"), "D1 run 3 collected landing-263 with verdict passed");
      check((out3.submitted as any[]).some((s: any) => s.jobId === "landing-261"), "D1 run 3 submitted landing-261 (land-queue)");
    }
    check(queueEntry("landing-loop-d1-landing-261")?.status === "done", "D1 landing-261 sub-run is done after the queue drive");
    const queueAfter = readJson(queuePath);
    if (queueAfter) {
      const items = queueAfter.items as any[];
      check(items.length === 2, `D1 the queue still has 2 entries after ordering (got ${items.length})`);
      check(items[0]?.issue === "BRA-260-LANDING" && items[0]?.order === 1, `D1 the ready entry is ordered first (got ${items[0]?.issue} order ${items[0]?.order})`);
      check(items[1]?.issue === "BRA-999-FIXTURE" && items[1]?.order === 2, `D1 the paused entry is ordered second (got ${items[1]?.issue} order ${items[1]?.order})`);
    } else {
      fail("D1 the queue file still parses after the land-queue step");
    }
    // Run 4: collects landing-261, submits landing-260 (the
    // push — the land-queue step succeeded, so it claims).
    const out4 = runChain("loop-d1-run4");
    if (out4) {
      check((out4.collected as any[]).some((col: any) => col.jobId === "landing-261" && col.verdict === "ordered"), "D1 run 4 collected landing-261 with verdict ordered");
      check((out4.submitted as any[]).some((s: any) => s.jobId === "landing-260"), "D1 run 4 submitted landing-260 (push)");
    }
    check(queueEntry("landing-loop-d1-landing-260")?.status === "done", "D1 landing-260 sub-run is done after the queue drive");
    const devTipAfter = sh(caseDir, `git --git-dir=${path.join(caseDir, "push", "origin.git")} rev-parse dev`).trim();
    check(devTipAfter !== devTipBefore, `D1 the dev tip moved after the push (${devTipBefore.slice(0, 7)} → ${devTipAfter.slice(0, 7)})`);
    check(sh(caseDir, `git --git-dir=${path.join(caseDir, "push", "origin.git")} show dev:a.txt`).trim() === "a v1",
      "D1 dev:a.txt exists at the pushed commit");
    const pushRep = subRunResult("landing-loop-d1-landing-260");
    if (pushRep) check(pushRep.verdict === "pushed", `D1 the push report verdict pushed (got ${pushRep.verdict})`);
    // Run 5: collects landing-260 — the whole chain is collected.
    const out5 = runChain("loop-d1-run5");
    if (out5) {
      check(out5.verdict === "completed", `D1 run 5 verdict completed (got ${out5.verdict})`);
      check((out5.collected as any[]).length === 5, `D1 run 5 collected is cumulative (5 — 4 chain jobs + the poll, got ${(out5.collected as any[]).length})`);
      check((out5.jobs as any[]).every((j: any) => j.outcome === "collected"), "D1 run 5 every job collected (chain + poll)");
      const live = readJson(path.join(STATE_DIR, "liveness", "landing-loop-d1.json"));
      check(live !== null && live.jobsCompleted === 5, `D1 liveness jobsCompleted is 5 — 4 chain jobs + the poll (got ${JSON.stringify(live?.jobsCompleted)})`);
      check(
        live !== null &&
          (live.collectedRunIds as string[]).includes("landing-loop-d1-landing-262") &&
          (live.collectedRunIds as string[]).includes("landing-loop-d1-landing-260"),
        "D1 liveness collectedRunIds holds the chain's first + last sub-runs",
      );
    }
  }

  // ---- Cases D2a–D2b: one per on-demand item — the loop never calls it.
  {
    const items = [
      { suffix: "D2a", name: "BRA-264", kind: "release" },
      { suffix: "D2b", name: "BRA-265", kind: "branch-coordination" },
    ];
    for (const item of items) {
      const loopId = "landing-loop-" + item.suffix.toLowerCase();
      const runId = "loop-" + item.suffix.toLowerCase() + "-run1";
      const c = buildLandingCase({
        name: item.suffix + "-ondemand",
        loopId,
        runId,
        jobFields: {},
        maxIterations: 1,
        now: "2026-11-26T00:30:00Z",
        jobs: [{ jobId: "d2-" + item.kind, kind: item.kind, owner: LANDING_OWNER, bucket: "ready", fields: {} }],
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
        check((out.leadJobsDue as string[]).length === 0, `${item.suffix} no lead job due mid-hour (Landing has none)`);
      }
    }
  }

  // ---- Case D3: supervision — a thread killed mid-run is
  // recorded, the independent head still proceeds, and the
  // chain stalls (the next step's waitsOn needs a SUCCEEDED
  // predecessor, and a cancelled one is not one).
  {
    const loopId = "landing-loop-d3";
    const caseDir = path.join(WORKDIR, "cases", "d3-supervision");
    const jobFields: Record<string, Record<string, JsonValue>> = {
      "landing-262": {
        copyRoot: path.join(caseDir, "rebase", "copy"),
        liveRoot: path.join(caseDir, "rebase", "live"),
        workDir: path.join(caseDir, "262-work"),
        resumeDir: path.join(caseDir, "262-resume"),
      },
      "landing-263": {
        changes: [{ changeId: "landing-change-1", copyRoot: COPY_ROOT, suites: ["layering"] }],
        workDir: path.join(caseDir, "263-work"),
        resumeDir: path.join(caseDir, "263-resume"),
      },
      "landing-261": { queuePath: path.join(caseDir, "queue.json") },
      "landing-260": {},
    };
    const c1 = buildLandingCase({ name: "d3-supervision", loopId, runId: "loop-d3-run1", jobFields, maxIterations: 1, now: "2026-11-26T00:00:00Z" });
    makeRebaseFixture(path.join(caseDir, "rebase"));
    writeQueueFile(path.join(caseDir, "queue.json"));
    const out1 = driveLoop("loop-d3-run1", c1.input);
    if (out1) {
      check((out1.submitted as any[]).length === 2 && (out1.submitted as any[])[0]?.jobId === "landing-262" && (out1.submitted as any[])[1]?.jobId === "periodic-message-check", "D3 run 1 submitted landing-262 + the message-check poll");
      check(queueEntry("landing-loop-d3-landing-262")?.status === "queued", "D3 landing-262 is queued after run 1");
    }
    // Kill landing-262's sub-run mid-flight (cancel its queue entry).
    const queuePath = path.join(STATE_DIR, "queue.json");
    const entries = JSON.parse(fs.readFileSync(queuePath, "utf8")) as Record<string, any>[];
    const e262 = entries.find((e) => e.runId === "landing-loop-d3-landing-262");
    check(e262 !== undefined, "D3 landing-262 queue entry exists to kill");
    if (e262 !== undefined) {
      e262.status = "cancelled";
      fs.writeFileSync(queuePath, JSON.stringify(entries));
    }
    // Run 2: collects the cancellation. The independent head
    // (landing-263) still claims — a dead rebase does not block
    // it — while the land-queue step stalls on the refused
    // predecessor. The batching sub-run is left queued (not
    // driven): the point is the stall + the independence, and
    // driving it would pay a second full batching run.
    const c2 = buildLandingCase({ name: "d3-collect", loopId, runId: "loop-d3-run2", jobFields, maxIterations: 1, now: "2026-11-26T00:00:00Z" });
    const out2 = driveLoop("loop-d3-run2", c2.input);
    if (out2) {
      const byJob: Record<string, any> = Object.fromEntries((out2.jobs as any[]).map((j: any) => [j.jobId, j]));
      check(
        byJob["landing-262"]?.outcome === "refused" &&
          typeof byJob["landing-262"]?.reason === "string" &&
          byJob["landing-262"].reason.includes("was cancelled") &&
          byJob["landing-262"].reason.includes("landing-loop-d3-landing-262"),
        `D3 landing-262 refused with the cancellation named (got ${JSON.stringify(byJob["landing-262"]?.reason)})`,
      );
      check(
        (out2.skipped as any[]).some((s: any) => s.jobId === "landing-261" && s.reason.includes("landing-262 (collected, refused)")),
        "D3 landing-261 skipped as waiting-on landing-262 (collected, refused) — the chain stalls for the lead",
      );
      check(
        (out2.skipped as any[]).some((s: any) => s.jobId === "landing-260" && s.reason.includes("waiting-on landing-261")),
        "D3 landing-260 skipped as waiting-on landing-261",
      );
      check((out2.submitted as any[]).some((s: any) => s.jobId === "landing-263"),
        "D3 the independent head landing-263 still submitted — a dead rebase does not block it");
      check(queueEntry("landing-loop-d3-landing-263")?.status === "queued", "D3 landing-263 is queued (submitted, not driven)");
      check(queueEntry("landing-loop-d3-landing-261") === null, "D3 landing-261 never submitted");
      check(
        (out2.notes as string[]).some((n) => n.includes("was cancelled") && n.includes("landing-loop-d3-landing-262")),
        "D3 the cancellation is in the report's notes with the run id — the lead re-queues or files it",
      );
      check(out2.verdict === "completed", `D3 verdict completed — the run collected the dead thread and submitted the independent head (got ${out2.verdict})`);
      const live = readJson(path.join(STATE_DIR, "liveness", "landing-loop-d3.json"));
      check(live?.jobsCompleted === 2 && live?.jobsPending === 1, `D3 liveness counts the cancelled run + the poll collected + the head pending (got ${JSON.stringify(live?.jobsCompleted)}/${JSON.stringify(live?.jobsPending)})`);
    }
  }

  // ---- Case D4: interrupts — queued continues + acked,
  // interrupt stops with verdict "interrupted", kill acks +
  // exits + the lease note, an invalid interrupt is recorded
  // unacked and the loop continues.
  {
    // D4a: a queued interrupt — the loop continues to its work,
    // the ack file carries it, interruptCount 1.
    const loopQ = "landing-loop-d4a";
    queueInterrupt(loopQ, validInterrupt(loopQ, "d4a-q1", "queued", "run the daily chain"));
    const caseQ = path.join(WORKDIR, "cases", "d4a-queued");
    const cQ = buildLandingCase({
      name: "d4a-queued",
      loopId: loopQ,
      runId: "loop-d4a-run1",
      jobFields: {
        "landing-262": {
          copyRoot: path.join(caseQ, "rebase", "copy"),
          liveRoot: path.join(caseQ, "rebase", "live"),
          workDir: path.join(caseQ, "262-work"),
          resumeDir: path.join(caseQ, "262-resume"),
        },
      },
      maxIterations: 1,
      now: "2026-11-26T00:00:00Z",
    });
    makeRebaseFixture(path.join(caseQ, "rebase"));
    const outQ = driveLoop("loop-d4a-run1", cQ.input);
    if (outQ) {
      check(outQ.verdict === "completed", `D4a verdict completed (got ${outQ.verdict})`);
      check(outQ.interruptCount === 1, `D4a interruptCount 1 (got ${outQ.interruptCount})`);
      check((outQ.interrupts as any[]).length === 1 && (outQ.interrupts as any[])[0]?.ack !== null, "D4a the queued interrupt is acked");
      check((outQ.interrupts as any[])[0]?.ack?.stopPoint === "job-boundary:iteration 1", "D4a the ack names the job boundary");
      check((outQ.interrupts as any[])[0]?.ack?.jobState === "idle", "D4a the ack carries the idle job state");
      check((outQ.submitted as any[]).some((s: any) => s.jobId === "landing-262"), "D4a the loop continued past the queued interrupt (landing-262 submitted)");
    }
    driveQueue();
    check(queueEntry("landing-loop-d4a-landing-262")?.status === "done", "D4a landing-262 sub-run is done after the queue drive");
    const acksQ = readAcks(loopQ);
    check(acksQ.length === 1 && acksQ[0].interruptId === "d4a-q1", "D4a the ack file carries the queued interrupt's ack");
    check(read(interruptQueuePath(STATE_DIR, loopQ))?.includes("d4a-q1") === true, "D4a the Director's message reached the lead's queue file");
    // A second loop run sees the same interrupt as already
    // acked — it is not processed twice.
    const cQ2 = buildLandingCase({
      name: "d4a-rerun",
      loopId: loopQ,
      runId: "loop-d4a-run2",
      jobFields: {},
      maxIterations: 1,
      now: "2026-11-26T00:00:00Z",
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
    const loopI = "landing-loop-d4b";
    queueInterrupt(loopI, validInterrupt(loopI, "d4b-i1", "interrupt", "run the daily chain"));
    const cI = buildLandingCase({
      name: "d4b-interrupt",
      loopId: loopI,
      runId: "loop-d4b-run1",
      jobFields: {},
      maxIterations: 3,
      now: "2026-11-26T00:00:00Z",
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
    const loopK = "landing-loop-d4c";
    queueInterrupt(loopK, validInterrupt(loopK, "d4c-k1", "kill", "run the daily chain"));
    const cK = buildLandingCase({
      name: "d4c-kill",
      loopId: loopK,
      runId: "loop-d4c-run1",
      jobFields: {},
      maxIterations: 3,
      now: "2026-11-26T00:00:00Z",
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
    const loopBad = "landing-loop-d4d";
    queueInterrupt(loopBad, { ...validInterrupt(loopBad, "d4d-b1", "queued", "run the daily chain"), countermandsOrder: "" });
    const cBad = buildLandingCase({
      name: "d4d-invalid",
      loopId: loopBad,
      runId: "loop-d4d-run1",
      jobFields: {},
      maxIterations: 2,
      now: "2026-11-26T00:00:00Z",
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
    const loopId = "landing-loop-d5";
    queueInterrupt(loopId, validInterrupt(loopId, "d5-i1", "interrupt", "run the daily chain"));
    const c = buildLandingCase({
      name: "d5-dryrun",
      loopId,
      runId: "loop-d5-run1",
      jobFields: {},
      maxIterations: 3,
      now: "2026-11-26T00:00:00Z",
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
    check(fs.existsSync(path.join(STATE_DIR, "liveness", "landing-loop-d5.json")) === false, "D5 no liveness written in a dry-run");
  }
  } finally {
    await stopServer();
  }

  console.log("");
  if (FAILURES.length) {
    console.log(`ROLELOOPLANDING FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return 1;
  }
  console.log("PASS role-loop-landing (inventory check, agentts check, pure unit checks, live scratch-tree runs — all through the CLI on direct)");
  return 0;
}

process.exit(await main());
