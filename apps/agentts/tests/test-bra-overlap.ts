/**
 * test-bra-overlap.ts — the overlap build (r3 speed batch, item 1,
 * FULL form).
 *
 *   A. The inventory check passes (suite-inventory.json agrees with
 *      run.sh — the overlap section is wired after land-queue).
 *   B. `agentts check` passes on land-queue.ts (first-run gate).
 *   C. Pure unit checks: isInQualityMerge (pending_qa + ready are
 *      the Quality/merge phase; blocked, paused, landed, unknown
 *      are not), claimedFilesOf (the entry's files win; the run
 *      input's claimedFiles record is the fallback for an item
 *      not yet in the queue; missing on both sides is undefined),
 *      checkDisjoint (disjoint; overlapping with the shared files
 *      named, sorted, deduped; undeterminable when either list is
 *      missing — refuse-then-wait; an empty present list is a
 *      determined empty change, disjoint), computeOverlapAssignment
 *      (H1: a pending_qa entry assigns the next unstarted
 *      disjoint item — build only, full form, copy fresh as of
 *      now; a ready entry triggers too; an entry still in build
 *      never triggers; H2b: overlapping files refuse with the
 *      shared files named; undeterminable refuses with the reason
 *      named; a current item not in the settled order refuses
 *      with no next item; a drained order refuses with no next
 *      item; a next item already in the queue is skipped to the
 *      following unstarted one; an interrupted Quality/merge
 *      item yields no assignment on the next pass; the items are
 *      never mutated — order and status unchanged; the entry's
 *      files win over the claimedFiles record), classifyMergeFile
 *      (merge.ts, H2a safety mechanism — the merge's conflict
 *      check: both sides changed differently refuses; the other
 *      four actions classify exactly), validateLandQueueInput
 *      (settledOrder + claimedFiles guards), validateQueueFile
 *      (files must be a string array when present),
 *      applyQueueUpdates (a files update records the claimed
 *      list on the entry), buildLandQueueReport (the overlap
 *      result is carried when supplied).
 *   D. Live runs through the CLI on direct against scratch queue
 *      files (fixture queue files under the test WORKDIR — never
 *      the real goal file):
 *      D-OVL-a dry-run assignment (a pending_qa entry + a
 *        disjoint next item → the report carries the assignment
 *        — build only, full form, copy fresh as of now — the
 *        notes name it, the file is byte-identical after);
 *      D-OVL-b overlapping refusal (the same shape with a
 *        shared file → the report carries the refusal with the
 *        shared file named);
 *      D-OVL-c no settled order (no run.settledOrder → the
 *        report carries settledOrderSupplied false and the note
 *        says the trigger has nothing to read — nothing guessed);
 *      D-OVL-d files recorded by update (a pending_qa entry
 *        with no files gains them via run.updates, and the
 *        assignment then uses the entry's files — the file on
 *        disk carries them);
 *      D-OVL-e trigger on the status transition + the
 *        interrupt withdrawal (an update moving an entry into
 *        pending_qa makes the next assignable; the same entry
 *        moved to blocked — interrupted — yields no assignment
 *        on that pass).
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-bra-overlap.ts
 *   (run.sh sets DQUICKTS when it runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 *
 * Every passing check prints a line containing " OK:" — run.sh
 * counts those lines for the tier-1 OK total, so every check
 * (not just §A/§B/submit) is phrased with the marker.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import landQueue, {
  isInQualityMerge,
  claimedFilesOf,
  checkDisjoint,
  computeOverlapAssignment,
  validateLandQueueInput,
  validateQueueFile,
  applyQueueUpdates,
  buildLandQueueReport,
  OVERLAP_FULL_FORM_BASIS,
  type LandQueueInput,
  type LandQueueProjectConfig,
  type LandQueueRunInput,
  type LandQueueEntry,
} from "../workflows/library/land-queue";
import { classifyMergeFile } from "../workflows/library/merge";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const COPY_ROOT = path.resolve(ROOT, "..", "..");
const LAND_QUEUE = path.join(ROOT, "workflows", "library", "land-queue.ts");
const HOME_TMP = path.join(os.homedir(), "tmp", "home-tmp");
fs.mkdirSync(HOME_TMP, { recursive: true });
const WORKDIR = process.env.BRAOVERLAP_WORKDIR || fs.mkdtempSync(path.join(HOME_TMP, "overlap-"));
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
/** The Implementation lead owns brief runs (brief: owner is the driving session). */
const IMPL_OWNER = "3e85493f-f748-4bcd-bec6-94be9c25b282";
const NOW = "2026-11-29T02:10:00Z";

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
    if (Date.now() > deadline) throw new Error("overlap test server did not come up");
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

/** Drive one queue pass and return its rc (0 = clean, 1 = some
 * entry failed — the per-run signal is the run's own result,
 * not the exit code). */
function driveQueue(): number {
  const drive = cli(["queue", "run", "--state-dir", STATE_DIR, "--clock", "real", "--gates", "hold"]);
  if (drive.rc !== 0 && drive.rc !== 1) {
    fail(`DRIVE OK: queue run exits ${drive.rc} (expected 0 or 1): ${(drive.out + drive.err).slice(0, 300)}`);
  }
  return drive.rc;
}

/** Submit one land-queue run (no drive yet). */
function submitQueue(runId: string, input: LandQueueInput): boolean {
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const sub = cli([
    "run", LAND_QUEUE,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", STATE_DIR,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
  ]);
  check(sub.rc === 0, `SUBMIT OK: CLI run exits 0 for ${runId} (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT OK: submit prints RUN ${runId} (got ${JSON.stringify(sub.out.slice(0, 120))})`);
  return sub.rc === 0;
}

/** Fetch one run's result (after a drive) and return the parsed
 * report, or null on a CLI failure (already recorded). */
function fetchResult(runId: string): Record<string, any> | null {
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

/** Drive one land-queue input through the CLI (submit + queue
 * run + result) and return the parsed report, or null on a CLI
 * failure (the failure is already recorded as a check). */
function driveQueueRun(runId: string, input: LandQueueInput): Record<string, any> | null {
  if (!submitQueue(runId, input)) return null;
  driveQueue();
  return fetchResult(runId);
}

// ------------------------------------------------------------------
// Fixtures: scratch queue files under the test WORKDIR — never the
// real goal file. The current item (BRA-901) is in Quality/merge
// (pending_qa) with its claimed files on the entry; the next item
// (BRA-905) is not in the queue — its list comes from the run
// input's claimedFiles record, sourced from its brief.
// ------------------------------------------------------------------

const PASS_VERIFICATION = {
  passed: true,
  summary: "tier-1 83/6,628, Quality PASS",
  evidencePath: "/tmp/overlap/evidence/report.json",
};

function queueFixture(): Record<string, any> {
  return {
    items: [
      {
        issue: "BRA-900", title: "Old landed one", copies: ["~/workspace/agentts-copy-x"],
        order: 1, ready_at: "2026-11-28T00:00:00Z", landed_at: "2026-11-28T01:00:00Z",
        status: "landed", parts: ["a.ts"], notes: "Landed.",
      },
      {
        issue: "BRA-901", title: "Current one (in Quality/merge)", copy: "~/workspace/agentts-copy-y",
        order: 2, ready_at: null, landed_at: null,
        status: "pending_qa", notes: "",
        files: ["apps/agentts/workflows/library/land-queue.ts"],
      },
      {
        issue: "BRA-902", title: "Blocked one", copy: "~/workspace/agentts-copy-z",
        order: 3, ready_at: null, landed_at: null, status: "blocked",
        notes: "Quality FAIL: tier-1 59/60 sections.",
        verification: { passed: false, summary: "tier-1 failed", failedReason: "Quality FAIL: tier-1 59/60 sections." },
      },
    ],
    owner: "landing",
    policy: { serial: "One landing at a time, never two merges in flight." },
    queue: "land",
    throughput: { landed: [] },
    updated: "2026-11-28T00:00:00Z",
  };
}

/** Write a fixture queue file under a case dir and return its path. */
function writeQueueFixture(dir: string, fixture: Record<string, any> = queueFixture()): string {
  fs.mkdirSync(dir, { recursive: true });
  const queuePath = path.join(dir, "land-queue.json");
  fs.writeFileSync(queuePath, JSON.stringify(fixture, null, 1) + "\n");
  return queuePath;
}

/** The shared project config for §D cases. */
function testProject(stateDir: string, workDir: string): LandQueueProjectConfig {
  return {
    linearProject: "P-BRA-2",
    repo: COPY_ROOT,
    stateDir,
    workDir,
    resumeDir: path.join(WORKDIR, "project-resume"),
  };
}

/** Build a land-queue input for one case. */
function caseInput(queuePath: string, workDir: string, extra: Partial<LandQueueRunInput> = {}): LandQueueInput {
  return {
    project: testProject(STATE_DIR, workDir),
    run: {
      queueId: "BRA-OVERLAP",
      queuePath,
      now: NOW,
      ...extra,
    },
    owner: IMPL_OWNER,
    launchedBy: "test-director",
  };
}

/** Minimal valid input (the §C base; cases mutate it). */
function validInput(): LandQueueInput {
  return {
    project: testProject(STATE_DIR, path.join(WORKDIR, "valid-work")),
    run: {
      queueId: "BRA-OVERLAP",
      queuePath: path.join(WORKDIR, "valid-queue.json"),
      now: NOW,
    },
    owner: IMPL_OWNER,
    launchedBy: "test-director",
  };
}

/** The settled order + claimed files for the §D cases: BRA-901
 * (current, in Quality/merge) -> BRA-905 (next, disjoint) ->
 * BRA-906. */
const SETTLED_ORDER = ["BRA-900", "BRA-901", "BRA-905", "BRA-906"];
const CLAIMED_DISJOINT: Record<string, string[]> = {
  "BRA-905": ["apps/agentts/workflows/library/rebase.ts"],
};
const CLAIMED_OVERLAPPING: Record<string, string[]> = {
  "BRA-905": ["apps/agentts/workflows/library/land-queue.ts", "apps/agentts/workflows/library/rebase.ts"],
};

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
    }

    // --------------------------------------------- §B agentts check
    console.log("\n=== §B agentts check ===");
    {
      const r = cli(["check", LAND_QUEUE, "--state-dir", STATE_DIR]);
      check(r.rc === 0, `CHECK OK: agentts check exits 0 on land-queue.ts (got ${r.rc}: ${(r.out + r.err).slice(0, 200)})`);
      check(r.out.includes("CHECK OK"), `CHECK OK: check prints CHECK OK (got ${JSON.stringify(r.out.slice(0, 160))})`);
      check(r.out.includes("landQueue(LandQueueInput)"), `CHECK OK: entry is landQueue(LandQueueInput) (got ${JSON.stringify(r.out.slice(0, 160))})`);
    }

    // --------------------------------------------- §C pure units
    console.log("\n=== §C pure units ===");
    {
      // isInQualityMerge: pending_qa + ready are the phase.
      check(isInQualityMerge("pending_qa") === true, `TRIGGER OK: pending_qa is in Quality/merge`);
      check(isInQualityMerge("ready") === true, `TRIGGER OK: ready is in Quality/merge`);
      check(isInQualityMerge("blocked") === false, `TRIGGER OK: blocked is outside Quality/merge`);
      check(isInQualityMerge("paused") === false, `TRIGGER OK: paused is outside Quality/merge`);
      check(isInQualityMerge("landed") === false, `TRIGGER OK: landed is outside Quality/merge`);
      check(isInQualityMerge("flying") === false, `TRIGGER OK: an unknown status is outside Quality/merge`);

      // claimedFilesOf: the entry's files win; the input record
      // is the fallback; missing on both sides is undefined.
      const entryWithFiles: LandQueueEntry = {
        issue: "BRA-901", title: "t", status: "pending_qa",
        files: ["a.ts"],
      };
      const entryBare: LandQueueEntry = { issue: "BRA-905", title: "t", status: "paused" };
      check(
        JSON.stringify(claimedFilesOf(entryWithFiles, { "BRA-901": ["b.ts"] })) === JSON.stringify(["a.ts"]),
        `FILES OK: the entry's files win over the claimedFiles record`,
      );
      check(
        JSON.stringify(claimedFilesOf(entryBare, { "BRA-905": ["b.ts"] })) === JSON.stringify(["b.ts"]),
        `FILES OK: the claimedFiles record is the fallback for an item without entry files`,
      );
      check(
        claimedFilesOf(entryBare, { "BRA-999": ["b.ts"] }) === undefined,
        `FILES OK: missing on both sides is undefined — undeterminable, never an empty change`,
      );
      check(
        claimedFilesOf(entryBare, undefined) === undefined,
        `FILES OK: no record at all is undefined`,
      );
      const returned = claimedFilesOf(entryWithFiles, undefined);
      if (returned !== undefined) returned.push("zzz.ts");
      check(
        JSON.stringify(entryWithFiles.files) === JSON.stringify(["a.ts"]),
        `FILES OK: the returned list is a copy — mutating it does not touch the entry`,
      );

      // checkDisjoint: disjoint; overlapping (shared named,
      // sorted, deduped); undeterminable; empty present is disjoint.
      const d1 = checkDisjoint(["a.ts"], ["b.ts"]);
      check(
        d1.verdict === "disjoint" && d1.overlappingFiles.length === 0 && /disjoint/.test(d1.reason),
        `DISJOINT OK: disjoint lists are disjoint (got ${JSON.stringify(d1)})`,
      );
      const d2 = checkDisjoint(["a.ts", "c.ts", "a.ts"], ["b.ts", "c.ts", "d.ts", "c.ts"]);
      check(
        d2.verdict === "overlapping" && JSON.stringify(d2.overlappingFiles) === JSON.stringify(["c.ts"]) && /overlapping files: c\.ts/.test(d2.reason),
        `DISJOINT OK: the shared file is named once, sorted (got ${JSON.stringify(d2)})`,
      );
      const d3 = checkDisjoint(["z.ts", "a.ts"], ["m.ts", "a.ts", "z.ts"]);
      check(
        JSON.stringify(d3.overlappingFiles) === JSON.stringify(["a.ts", "z.ts"]),
        `DISJOINT OK: several shared files are sorted (got ${JSON.stringify(d3.overlappingFiles)})`,
      );
      const d4 = checkDisjoint(undefined, undefined);
      check(
        d4.verdict === "undeterminable" && /neither item's claimed file list is present/.test(d4.reason),
        `DISJOINT OK: both lists missing is undeterminable (got ${JSON.stringify(d4.reason)})`,
      );
      const d5 = checkDisjoint(undefined, ["b.ts"]);
      check(
        d5.verdict === "undeterminable" && /current item's claimed file list is missing/.test(d5.reason),
        `DISJOINT OK: a missing current list is undeterminable`,
      );
      const d6 = checkDisjoint(["a.ts"], undefined);
      check(
        d6.verdict === "undeterminable" && /next item's claimed file list is missing/.test(d6.reason),
        `DISJOINT OK: a missing next list is undeterminable`,
      );
      const d7 = checkDisjoint([], ["b.ts"]);
      check(
        d7.verdict === "disjoint",
        `DISJOINT OK: an empty present list is a determined empty change — disjoint, not undeterminable`,
      );

      // computeOverlapAssignment: H1 happy path — a pending_qa
      // entry assigns the next unstarted disjoint item.
      const items = validateQueueFile(queueFixture()).items;
      const h1 = computeOverlapAssignment({
        items,
        settledOrder: SETTLED_ORDER,
        claimedFiles: CLAIMED_DISJOINT,
        now: NOW,
      });
      check(
        h1.assignable.length === 1 && h1.refused.length === 0,
        `ASSIGN OK: one assignable, no refusals (got ${JSON.stringify(h1)})`,
      );
      const a = h1.assignable[0];
      check(
        a.currentIssue === "BRA-901" && a.nextIssue === "BRA-905",
        `ASSIGN OK: the assignment names the current + next issues (got ${a.currentIssue} -> ${a.nextIssue})`,
      );
      check(
        a.assignableFor === "build",
        `ASSIGN OK: the assignment is build-only, never a landing (got ${JSON.stringify(a.assignableFor)})`,
      );
      check(
        a.tier1DuringOverlap === true,
        `ASSIGN OK: the full form — the tier-1 runs during the overlap (got ${a.tier1DuringOverlap})`,
      );
      check(
        a.copyFreshAsOf === NOW,
        `ASSIGN OK: the copy must be fresh as of the run's now (got ${JSON.stringify(a.copyFreshAsOf)})`,
      );
      check(
        a.basis === OVERLAP_FULL_FORM_BASIS && /BRA-155 fix round 2, order 32/.test(a.basis),
        `ASSIGN OK: the basis names the re-tiering in live (got ${JSON.stringify(a.basis)})`,
      );

      // A ready entry triggers too.
      const readyItems = validateQueueFile(queueFixture()).items;
      const readyEntry = readyItems.find((e) => e.issue === "BRA-901")!;
      readyEntry.status = "ready";
      readyEntry.verification = PASS_VERIFICATION;
      readyEntry.ready_at = "2026-11-28T10:00:00Z";
      const readyAssign = computeOverlapAssignment({
        items: readyItems,
        settledOrder: SETTLED_ORDER,
        claimedFiles: CLAIMED_DISJOINT,
        now: NOW,
      });
      check(
        readyAssign.assignable.length === 1 && readyAssign.assignable[0].nextIssue === "BRA-905",
        `ASSIGN OK: a ready entry triggers the same assignment (got ${JSON.stringify(readyAssign.assignable)})`,
      );

      // An entry still in build never triggers: blocked, paused,
      // landed currents yield no assignment and no refusal.
      for (const status of ["blocked", "paused", "landed"] as const) {
        const stalledItems = validateQueueFile(queueFixture()).items;
        const stalled = stalledItems.find((e) => e.issue === "BRA-901")!;
        stalled.status = status;
        if (status === "blocked") stalled.verification = { passed: false, summary: "tier-1 failed", failedReason: "x" };
        const stalledAssign = computeOverlapAssignment({
          items: stalledItems,
          settledOrder: SETTLED_ORDER,
          claimedFiles: CLAIMED_DISJOINT,
          now: NOW,
        });
        check(
          stalledAssign.assignable.length === 0 && stalledAssign.refused.length === 0,
          `ASSIGN OK: a ${status} current item is never considered (got ${JSON.stringify(stalledAssign)})`,
        );
      }

      // H2b: overlapping files refuse with the shared files named.
      const h2b = computeOverlapAssignment({
        items: validateQueueFile(queueFixture()).items,
        settledOrder: SETTLED_ORDER,
        claimedFiles: CLAIMED_OVERLAPPING,
        now: NOW,
      });
      check(
        h2b.assignable.length === 0 && h2b.refused.length === 1,
        `REFUSE OK: overlapping files refuse (got ${JSON.stringify(h2b)})`,
      );
      check(
        h2b.refused[0].currentIssue === "BRA-901" && h2b.refused[0].nextIssue === "BRA-905" &&
          /overlapping files: apps\/agentts\/workflows\/library\/land-queue\.ts/.test(h2b.refused[0].reason),
        `REFUSE OK: the refusal names the shared file (got ${JSON.stringify(h2b.refused[0].reason)})`,
      );

      // Undeterminable: no lists anywhere refuses, reason named.
      const undetItems = validateQueueFile(queueFixture()).items;
      const undetEntry = undetItems.find((e) => e.issue === "BRA-901")!;
      delete undetEntry.files;
      const undet = computeOverlapAssignment({
        items: undetItems,
        settledOrder: SETTLED_ORDER,
        claimedFiles: undefined,
        now: NOW,
      });
      check(
        undet.assignable.length === 0 && undet.refused.length === 1 && /undeterminable/.test(undet.refused[0].reason) && /refuse-then-wait/.test(undet.refused[0].reason),
        `REFUSE OK: undeterminable disjointness refuses with refuse-then-wait (got ${JSON.stringify(undet.refused[0])})`,
      );

      // A current item not in the settled order refuses with no
      // next item.
      const notInOrder = computeOverlapAssignment({
        items: validateQueueFile(queueFixture()).items,
        settledOrder: ["BRA-900", "BRA-905", "BRA-906"],
        claimedFiles: CLAIMED_DISJOINT,
        now: NOW,
      });
      check(
        notInOrder.assignable.length === 0 && notInOrder.refused.length === 1 &&
          notInOrder.refused[0].nextIssue === null && /not in the settled order/.test(notInOrder.refused[0].reason),
        `REFUSE OK: a current item outside the settled order refuses with no next item (got ${JSON.stringify(notInOrder.refused[0])})`,
      );

      // A drained order refuses with no next item.
      const drained = computeOverlapAssignment({
        items: validateQueueFile(queueFixture()).items,
        settledOrder: ["BRA-900", "BRA-901", "BRA-902"],
        claimedFiles: CLAIMED_DISJOINT,
        now: NOW,
      });
      check(
        drained.assignable.length === 0 && drained.refused.length === 1 &&
          drained.refused[0].nextIssue === null && /no next unstarted item/.test(drained.refused[0].reason),
        `REFUSE OK: a drained order refuses with no next item (got ${JSON.stringify(drained.refused[0])})`,
      );

      // A next item already in the queue is skipped to the
      // following unstarted one (BRA-905 is paused in the queue
      // — already named — so the next is BRA-906).
      const skipItems = validateQueueFile(queueFixture()).items;
      skipItems.push({
        issue: "BRA-905", title: "Paused next", copy: "~/workspace/agentts-copy-p",
        order: 4, ready_at: null, landed_at: null, status: "paused", notes: "",
      });
      const skipped = computeOverlapAssignment({
        items: skipItems,
        settledOrder: SETTLED_ORDER,
        claimedFiles: { "BRA-906": ["apps/agentts/workflows/library/rebase.ts"] },
        now: NOW,
      });
      check(
        skipped.assignable.length === 1 && skipped.assignable[0].nextIssue === "BRA-906",
        `ASSIGN OK: a next item already in the queue is skipped to the following unstarted one (got ${JSON.stringify(skipped.assignable)})`,
      );

      // Two current entries, one unstarted item: the first
      // current entry assigns it, the second gets no assignment
      // (it must not build the same next item twice).
      const twoCurrent = validateQueueFile(queueFixture()).items;
      twoCurrent.push({
        issue: "BRA-903", title: "Second current one (in Quality/merge)", copy: "~/workspace/agentts-copy-w",
        order: 4, ready_at: null, landed_at: null, status: "pending_qa", notes: "",
        files: ["apps/agentts/src/cli.ts"],
      });
      const twoOne = computeOverlapAssignment({
        items: twoCurrent,
        settledOrder: ["BRA-900", "BRA-901", "BRA-903", "BRA-905"],
        claimedFiles: { "BRA-905": ["apps/agentts/workflows/library/rebase.ts"] },
        now: NOW,
      });
      check(
        twoOne.assignable.length === 1 && twoOne.assignable[0].currentIssue === "BRA-901" &&
          twoOne.assignable[0].nextIssue === "BRA-905" &&
          twoOne.refused.length === 1 && twoOne.refused[0].currentIssue === "BRA-903" &&
          twoOne.refused[0].nextIssue === null &&
          /already assigned to an earlier current entry/.test(twoOne.refused[0].reason),
        `ASSIGN OK: two current entries, one unstarted item — the first assigns it, the second gets no assignment (got assignable=${JSON.stringify(twoOne.assignable)} refused=${JSON.stringify(twoOne.refused)})`,
      );

      // Two current entries, two unstarted items: the first takes
      // the first unstarted item, the second takes the following
      // one — never the same next item twice.
      const twoTwo = computeOverlapAssignment({
        items: validateQueueFile(queueFixture()).items.concat([{
          issue: "BRA-903", title: "Second current one (in Quality/merge)", copy: "~/workspace/agentts-copy-w",
          order: 4, ready_at: null, landed_at: null, status: "pending_qa", notes: "",
          files: ["apps/agentts/src/cli.ts"],
        }]),
        settledOrder: ["BRA-900", "BRA-901", "BRA-903", "BRA-905", "BRA-906"],
        claimedFiles: {
          "BRA-905": ["apps/agentts/workflows/library/rebase.ts"],
          "BRA-906": ["apps/agentts/workflows/library/merge.ts"],
        },
        now: NOW,
      });
      check(
        twoTwo.assignable.length === 2 &&
          twoTwo.assignable[0].currentIssue === "BRA-901" && twoTwo.assignable[0].nextIssue === "BRA-905" &&
          twoTwo.assignable[1].currentIssue === "BRA-903" && twoTwo.assignable[1].nextIssue === "BRA-906" &&
          twoTwo.refused.length === 0,
        `ASSIGN OK: two current entries, two unstarted items — the first takes the first, the second takes the following one (got ${JSON.stringify(twoTwo.assignable)})`,
      );

      // Single-current behavior is unchanged by the
      // already-assigned tracking: with the second entry blocked
      // (not current), the one current entry still assigns the
      // next unstarted item exactly as the H1 check above.
      const oneCurrentItems = validateQueueFile(queueFixture()).items;
      oneCurrentItems.push({
        issue: "BRA-903", title: "Blocked one, not current", copy: "~/workspace/agentts-copy-w",
        order: 4, ready_at: null, landed_at: null, status: "blocked", notes: "",
        files: ["apps/agentts/src/cli.ts"],
      });
      const oneCurrent = computeOverlapAssignment({
        items: oneCurrentItems,
        settledOrder: ["BRA-900", "BRA-901", "BRA-903", "BRA-905", "BRA-906"],
        claimedFiles: {
          "BRA-905": ["apps/agentts/workflows/library/rebase.ts"],
          "BRA-906": ["apps/agentts/workflows/library/merge.ts"],
        },
        now: NOW,
      });
      check(
        oneCurrent.assignable.length === 1 && oneCurrent.assignable[0].currentIssue === "BRA-901" &&
          oneCurrent.assignable[0].nextIssue === "BRA-905" && oneCurrent.refused.length === 0,
        `ASSIGN OK: single-current behavior unchanged — one current entry still assigns the next unstarted item (got ${JSON.stringify(oneCurrent.assignable)})`,
      );

      // The interrupt interaction: pass 1 assigns while the
      // entry is in Quality/merge; pass 2 — the same entry now
      // blocked (interrupted) — yields no assignment.
      const pass1 = computeOverlapAssignment({
        items: validateQueueFile(queueFixture()).items,
        settledOrder: SETTLED_ORDER,
        claimedFiles: CLAIMED_DISJOINT,
        now: NOW,
      });
      const pass2Items = validateQueueFile(queueFixture()).items;
      const interrupted = pass2Items.find((e) => e.issue === "BRA-901")!;
      interrupted.status = "blocked";
      interrupted.verification = { passed: false, summary: "tier-1 failed", failedReason: "interrupted" };
      const pass2 = computeOverlapAssignment({
        items: pass2Items,
        settledOrder: SETTLED_ORDER,
        claimedFiles: CLAIMED_DISJOINT,
        now: NOW,
      });
      check(
        pass1.assignable.length === 1 && pass2.assignable.length === 0 && pass2.refused.length === 0,
        `ASSIGN OK: an interrupted Quality/merge item withdraws the assignment on the next pass (pass 1: ${pass1.assignable.length}, pass 2: ${pass2.assignable.length})`,
      );

      // No mutation: the items are unchanged in order + status.
      const frozenItems = validateQueueFile(queueFixture()).items;
      const before = JSON.stringify(frozenItems.map((e) => [e.issue, e.status, e.order]));
      computeOverlapAssignment({
        items: frozenItems,
        settledOrder: SETTLED_ORDER,
        claimedFiles: CLAIMED_DISJOINT,
        now: NOW,
      });
      check(
        JSON.stringify(frozenItems.map((e) => [e.issue, e.status, e.order])) === before,
        `ASSIGN OK: the computation never mutates the items — order and status unchanged`,
      );

      // The entry's files win over the claimedFiles record for
      // the current item too.
      const winsItems = validateQueueFile(queueFixture()).items;
      const wins = computeOverlapAssignment({
        items: winsItems,
        settledOrder: SETTLED_ORDER,
        claimedFiles: {
          "BRA-901": ["apps/agentts/workflows/library/rebase.ts"],
          "BRA-905": ["apps/agentts/workflows/library/land-queue.ts"],
        },
        now: NOW,
      });
      check(
        wins.assignable.length === 0 && wins.refused.length === 1 &&
          /overlapping files: apps\/agentts\/workflows\/library\/land-queue\.ts/.test(wins.refused[0].reason),
        `ASSIGN OK: the entry's files win for the current item — the record's disjoint list is not used (got ${JSON.stringify(wins.refused[0])})`,
      );

      // classifyMergeFile (merge.ts — the H2a safety mechanism
      // the overlap relies on): both sides changed differently
      // refuses as a conflict; the other actions classify exactly.
      const conflict = classifyMergeFile({ file: "x.ts", base: "b", copy: "c1", live: "c2" });
      check(
        conflict.action === "conflict" && /both the copy and live changed this file differently/.test(conflict.reason),
        `CONFLICT OK: both sides changed differently refuses as a conflict (got ${JSON.stringify(conflict)})`,
      );
      const alreadyApplied = classifyMergeFile({ file: "x.ts", base: "b", copy: "c", live: "c" });
      check(
        alreadyApplied.action === "already-applied",
        `CONFLICT OK: copy == live is already-applied (got ${JSON.stringify(alreadyApplied.action)})`,
      );
      const apply = classifyMergeFile({ file: "x.ts", base: "b", copy: "c", live: "b" });
      check(
        apply.action === "apply",
        `CONFLICT OK: live == base with a changed copy applies (got ${JSON.stringify(apply.action)})`,
      );
      const liveOnly = classifyMergeFile({ file: "x.ts", base: "b", copy: "b", live: "c" });
      check(
        liveOnly.action === "live-only",
        `CONFLICT OK: copy == base with a changed live is live-only (got ${JSON.stringify(liveOnly.action)})`,
      );
      const deleted = classifyMergeFile({ file: "x.ts", base: "b", copy: undefined, live: "b" });
      check(
        deleted.action === "delete",
        `CONFLICT OK: the copy deleting a file live did not touch deletes it (got ${JSON.stringify(deleted.action)})`,
      );

      // validateLandQueueInput: settledOrder + claimedFiles guards.
      const badOrderType = validInput();
      (badOrderType.run as Record<string, unknown>).settledOrder = "BRA-901";
      check(
        validateLandQueueInput(badOrderType).some((e) => /settledOrder must be an array/.test(e)),
        `VALIDATE OK: a non-array settledOrder is refused`,
      );
      const badOrderEmpty = validInput();
      badOrderEmpty.run.settledOrder = ["BRA-901", ""];
      check(
        validateLandQueueInput(badOrderEmpty).some((e) => /settledOrder\[1\] is not a non-empty issue string/.test(e)),
        `VALIDATE OK: an empty issue in the settledOrder is refused`,
      );
      const badOrderDup = validInput();
      badOrderDup.run.settledOrder = ["BRA-901", "BRA-901"];
      check(
        validateLandQueueInput(badOrderDup).some((e) => /names issue BRA-901 twice/.test(e)),
        `VALIDATE OK: a duplicate issue in the settledOrder is refused`,
      );
      const goodOrder = validInput();
      goodOrder.run.settledOrder = ["BRA-901", "BRA-905"];
      goodOrder.run.claimedFiles = { "BRA-905": ["a.ts"] };
      check(
        validateLandQueueInput(goodOrder).length === 0,
        `VALIDATE OK: a valid settledOrder + claimedFiles validates (got ${JSON.stringify(validateLandQueueInput(goodOrder))})`,
      );
      const badClaimedType = validInput();
      (badClaimedType.run as Record<string, unknown>).claimedFiles = ["a.ts"];
      check(
        validateLandQueueInput(badClaimedType).some((e) => /claimedFiles must be an object/.test(e)),
        `VALIDATE OK: a non-object claimedFiles is refused`,
      );
      const badClaimedValue = validInput();
      badClaimedValue.run.claimedFiles = { "BRA-905": "a.ts" as unknown as string[] };
      check(
        validateLandQueueInput(badClaimedValue).some((e) => /claimedFiles\[BRA-905\] is not a string array/.test(e)),
        `VALIDATE OK: a non-array claimedFiles value is refused`,
      );

      // validateQueueFile: files must be a string array when present.
      const badFiles = queueFixture();
      badFiles.items[1].files = "a.ts";
      check(
        validateQueueFile(badFiles).errors.some((e) => /BRA-901\.files is not a string array/.test(e)),
        `QUEUE OK: a non-array files list on an entry is refused`,
      );
      const goodFiles = validateQueueFile(queueFixture());
      check(
        goodFiles.errors.length === 0 && JSON.stringify(goodFiles.items[1].files) === JSON.stringify(["apps/agentts/workflows/library/land-queue.ts"]),
        `QUEUE OK: a string-array files list validates and is carried on the entry`,
      );

      // applyQueueUpdates: a files update records the claimed
      // list on the entry and names it in the applied list.
      const updItems = validateQueueFile(queueFixture()).items;
      const updEntry = updItems.find((e) => e.issue === "BRA-901")!;
      delete updEntry.files;
      const upd = applyQueueUpdates(updItems, [
        { issue: "BRA-901", files: ["apps/agentts/workflows/library/land-queue.ts"] },
      ]);
      check(
        upd.errors.length === 0,
        `UPDATES OK: a files update applies clean (got ${JSON.stringify(upd.errors)})`,
      );
      check(
        JSON.stringify(updEntry.files) === JSON.stringify(["apps/agentts/workflows/library/land-queue.ts"]),
        `UPDATES OK: the update sets the claimed files on the entry`,
      );
      check(
        upd.applied.some((x) => /BRA-901: claimed files recorded \(1 files\)/.test(x)),
        `UPDATES OK: the applied list names the files update (got ${JSON.stringify(upd.applied)})`,
      );

      // buildLandQueueReport: the overlap result is carried when
      // supplied, absent when not.
      const withOverlap = buildLandQueueReport({
        queueId: "BRA-OVERLAP", verdict: "ordered", dryRun: false, owner: IMPL_OWNER,
        cancelChecked: true, cancelled: false, queuePath: "/tmp/q.json",
        ready: [], blocked: [], paused: [], pendingQa: ["BRA-901"], landed: ["BRA-900"],
        items: 2, updated: true, transitions: [],
        overlap: { settledOrderSupplied: true, assignable: [h1.assignable[0]], refused: [] },
      });
      check(
        withOverlap.overlap !== undefined && withOverlap.overlap.assignable.length === 1 &&
          withOverlap.overlap.assignable[0].nextIssue === "BRA-905",
        `REPORT OK: the report carries the overlap result when supplied`,
      );
      const withoutOverlap = buildLandQueueReport({
        queueId: "BRA-OVERLAP", verdict: "ordered", dryRun: false, owner: IMPL_OWNER,
        cancelChecked: true, cancelled: false, queuePath: "/tmp/q.json",
        ready: [], blocked: [], paused: [], pendingQa: [], landed: [],
        items: 0, updated: false, transitions: [],
      });
      check(
        withoutOverlap.overlap === undefined,
        `REPORT OK: the overlap is absent when not supplied (a refused report carries none)`,
      );
    }

    // --------------------------------------------- §D live CLI runs
    console.log("\n=== §D live CLI runs ===");
    {
      // D-OVL-a: dry-run assignment. A pending_qa entry + a
      // disjoint next item → the report carries the assignment
      // (build only, full form, copy fresh as of now), the notes
      // name it, and the file is byte-identical after.
      const dirA = path.join(WORKDIR, "case-a");
      const queueA = writeQueueFixture(dirA);
      const beforeA = read(queueA);
      const reportA = driveQueueRun("ovl-a", caseInput(queueA, dirA, {
        dryRun: true, settledOrder: SETTLED_ORDER, claimedFiles: CLAIMED_DISJOINT,
      }));
      check(reportA !== null, `LIVE OK: D-OVL-a drove (the report exists)`);
      if (reportA !== null) {
        check(
          reportA.verdict === "dry-run",
          `LIVE OK: D-OVL-a verdict is dry-run (got ${JSON.stringify(reportA.verdict)})`,
        );
        check(
          reportA.overlap !== undefined && reportA.overlap.settledOrderSupplied === true,
          `LIVE OK: D-OVL-a carries the overlap result with the settled order supplied`,
        );
        check(
          Array.isArray(reportA.overlap.assignable) && reportA.overlap.assignable.length === 1 &&
            reportA.overlap.assignable[0].currentIssue === "BRA-901" &&
            reportA.overlap.assignable[0].nextIssue === "BRA-905" &&
            reportA.overlap.assignable[0].assignableFor === "build" &&
            reportA.overlap.assignable[0].tier1DuringOverlap === true &&
            reportA.overlap.assignable[0].copyFreshAsOf === NOW,
          `LIVE OK: D-OVL-a assigns BRA-905 for build, full form, copy fresh as of now (got ${JSON.stringify(reportA.overlap.assignable)})`,
        );
        check(
          Array.isArray(reportA.notes) && reportA.notes.some((n: string) => /overlap: BRA-905 assignable for build while BRA-901 is in Quality\/merge/.test(n)),
          `LIVE OK: D-OVL-a notes name the assignment (got ${JSON.stringify(reportA.notes)})`,
        );
        check(
          reportA.updated === false,
          `LIVE OK: D-OVL-a writes nothing (got updated=${JSON.stringify(reportA.updated)})`,
        );
      }
      check(
        read(queueA) === beforeA,
        `LIVE OK: D-OVL-a leaves the file byte-identical after the dry-run`,
      );

      // D-OVL-b: overlapping refusal. The same shape with a
      // shared file → the report carries the refusal with the
      // shared file named.
      const dirB = path.join(WORKDIR, "case-b");
      const queueB = writeQueueFixture(dirB);
      const reportB = driveQueueRun("ovl-b", caseInput(queueB, dirB, {
        settledOrder: SETTLED_ORDER, claimedFiles: CLAIMED_OVERLAPPING,
      }));
      check(reportB !== null, `LIVE OK: D-OVL-b drove (the report exists)`);
      if (reportB !== null) {
        check(
          reportB.verdict === "ordered",
          `LIVE OK: D-OVL-b verdict is ordered (got ${JSON.stringify(reportB.verdict)})`,
        );
        check(
          Array.isArray(reportB.overlap.assignable) && reportB.overlap.assignable.length === 0 &&
            Array.isArray(reportB.overlap.refused) && reportB.overlap.refused.length === 1 &&
            reportB.overlap.refused[0].nextIssue === "BRA-905" &&
            /overlapping files: apps\/agentts\/workflows\/library\/land-queue\.ts/.test(reportB.overlap.refused[0].reason),
          `LIVE OK: D-OVL-b refuses with the shared file named (got ${JSON.stringify(reportB.overlap.refused)})`,
        );
        check(
          Array.isArray(reportB.notes) && reportB.notes.some((n: string) => /overlap refused: BRA-901 -> BRA-905/.test(n)),
          `LIVE OK: D-OVL-b notes name the refusal (got ${JSON.stringify(reportB.notes)})`,
        );
      }

      // D-OVL-c: no settled order. No run.settledOrder → the
      // report carries settledOrderSupplied false and the note
      // says the trigger has nothing to read — nothing guessed.
      const dirC = path.join(WORKDIR, "case-c");
      const queueC = writeQueueFixture(dirC);
      const reportC = driveQueueRun("ovl-c", caseInput(queueC, dirC, {}));
      check(reportC !== null, `LIVE OK: D-OVL-c drove (the report exists)`);
      if (reportC !== null) {
        check(
          reportC.overlap !== undefined && reportC.overlap.settledOrderSupplied === false &&
            reportC.overlap.assignable.length === 0 && reportC.overlap.refused.length === 0,
          `LIVE OK: D-OVL-c carries an empty overlap result with the settled order not supplied (got ${JSON.stringify(reportC.overlap)})`,
        );
        check(
          Array.isArray(reportC.notes) && reportC.notes.some((n: string) => /overlap: no settled order supplied/.test(n)),
          `LIVE OK: D-OVL-c notes say the trigger has nothing to read (got ${JSON.stringify(reportC.notes)})`,
        );
      }

      // D-OVL-d: files recorded by update. A pending_qa entry
      // with no files gains them via run.updates, and the
      // assignment then uses the entry's files — the file on
      // disk carries them.
      const dirD = path.join(WORKDIR, "case-d");
      const fixtureD = queueFixture();
      delete fixtureD.items[1].files;
      const queueD = writeQueueFixture(dirD, fixtureD);
      const reportD = driveQueueRun("ovl-d", caseInput(queueD, dirD, {
        settledOrder: SETTLED_ORDER, claimedFiles: CLAIMED_DISJOINT,
        updates: [{ issue: "BRA-901", files: ["apps/agentts/workflows/library/land-queue.ts"] }],
      }));
      check(reportD !== null, `LIVE OK: D-OVL-d drove (the report exists)`);
      if (reportD !== null) {
        check(
          Array.isArray(reportD.overlap.assignable) && reportD.overlap.assignable.length === 1 &&
            reportD.overlap.assignable[0].nextIssue === "BRA-905",
          `LIVE OK: D-OVL-d assigns after the files update (got ${JSON.stringify(reportD.overlap.assignable)})`,
        );
        check(
          Array.isArray(reportD.notes) && reportD.notes.some((n: string) => /BRA-901: claimed files recorded/.test(n)),
          `LIVE OK: D-OVL-d notes name the files update (got ${JSON.stringify(reportD.notes)})`,
        );
      }
      const onDiskD = (() => {
        try {
          return JSON.parse(read(queueD) ?? "{}") as Record<string, any>;
        } catch {
          return null;
        }
      })();
      check(
        onDiskD !== null &&
          JSON.stringify((onDiskD.items as any[]).find((e) => e.issue === "BRA-901")?.files) ===
            JSON.stringify(["apps/agentts/workflows/library/land-queue.ts"]),
        `LIVE OK: D-OVL-d file on disk carries the recorded files on BRA-901`,
      );

      // D-OVL-e: trigger on the status transition + the interrupt
      // withdrawal. First an update moves BRA-901 from blocked
      // into pending_qa → the next item is assignable; then the
      // same entry moved to blocked (interrupted) yields no
      // assignment on that pass.
      const dirE1 = path.join(WORKDIR, "case-e1");
      const fixtureE1 = queueFixture();
      fixtureE1.items[1].status = "blocked";
      delete fixtureE1.items[1].files;
      fixtureE1.items[1].verification = { passed: false, summary: "tier-1 failed", failedReason: "x" };
      const queueE1 = writeQueueFixture(dirE1, fixtureE1);
      const reportE1 = driveQueueRun("ovl-e1", caseInput(queueE1, dirE1, {
        settledOrder: SETTLED_ORDER,
        claimedFiles: {
          "BRA-901": ["apps/agentts/workflows/library/land-queue.ts"],
          "BRA-905": ["apps/agentts/workflows/library/rebase.ts"],
        },
        updates: [{ issue: "BRA-901", status: "pending_qa" }],
      }));
      check(reportE1 !== null, `LIVE OK: D-OVL-e1 drove (the report exists)`);
      if (reportE1 !== null) {
        check(
          Array.isArray(reportE1.overlap.assignable) && reportE1.overlap.assignable.length === 1 &&
            reportE1.overlap.assignable[0].nextIssue === "BRA-905",
          `LIVE OK: D-OVL-e1 assigns when the entry enters pending_qa (got ${JSON.stringify(reportE1.overlap.assignable)})`,
        );
      }
      const dirE2 = path.join(WORKDIR, "case-e2");
      const queueE2 = writeQueueFixture(dirE2);
      const reportE2 = driveQueueRun("ovl-e2", caseInput(queueE2, dirE2, {
        settledOrder: SETTLED_ORDER, claimedFiles: CLAIMED_DISJOINT,
        updates: [{ issue: "BRA-901", status: "blocked", verification: { passed: false, summary: "tier-1 failed", failedReason: "interrupted" } }],
      }));
      check(reportE2 !== null, `LIVE OK: D-OVL-e2 drove (the report exists)`);
      if (reportE2 !== null) {
        check(
          Array.isArray(reportE2.overlap.assignable) && reportE2.overlap.assignable.length === 0 &&
            Array.isArray(reportE2.overlap.refused) && reportE2.overlap.refused.length === 0,
          `LIVE OK: D-OVL-e2 yields no assignment when the entry is interrupted to blocked (got ${JSON.stringify(reportE2.overlap)})`,
        );
        check(
          Array.isArray(reportE2.blocked) && reportE2.blocked.includes("BRA-901"),
          `LIVE OK: D-OVL-e2 orders the interrupted entry as blocked (got ${JSON.stringify(reportE2.blocked)})`,
        );
      }
    }
  } finally {
    await stopServer();
  }

  if (FAILURES.length > 0) {
    console.log(`\nFAIL: ${FAILURES.length} check(s) failed`);
    return 1;
  }
  console.log("\nPASS: overlap suite green");
  return 0;
}

process.exitCode = await main();
