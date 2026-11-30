// Leg for the rotation-mechanism fix — land-queue rotation covers
// `throughput.landed` in the same pass as the queue's landed items
// (BACKLOG.md heading "the rotation mechanism does not cover
// `throughput.landed`", owner Landing, date OVERDUE).
//
// The failure: rotation 18 (judge-path landing) archived orders 40,
// 39, 38 and left the file at 37,335 bytes — still 471 over the
// 36,864 trigger — because the keep-5 landed entries alone exceed
// it. The bloat lives in `throughput.landed` (5 entries, ~7,420
// bytes) while the queue holds only 3 paused items, and the planner
// never looked at that pool. The fix (land-queue.ts only) extends
// the plan to two pools in one pass — the queue's landed `items`
// and the file's `throughput.landed` — and rotates to a target
// (the trigger minus one landing's growth, ~3,700 bytes: 33,164),
// not to the trigger, so the next landing does not re-cross it.
//
// This leg is a STANDALONE test (run directly with bun) — it is
// NOT a tier-1 section, so it is not in suite-inventory.json or
// run.sh, and the baseline stays 83/6,628, delta 0/0.
//
//   DQUICKTS=$HOME/workspace/dquickts-build-minimal bun tests/test-rotation-throughput-leg.ts
//
// §A: pure-unit checks on the new/changed helpers
// (LAND_QUEUE_ROTATION_TARGET_BYTES, planThroughputRotation,
// rotationRecordNote, planSizeAwareRotation).
// §B: CLI-driven end-to-end cases against synthetic queue files
// (a throwaway worker server + state dir, the test-bra261.ts
// pattern — never the real goal file):
//   B1 the acceptance: the bloat is in `throughput.landed`
//      (3 paused queue items, 5 throughput entries), over the
//      trigger — a real run rotates it below the target, the
//      archived throughput entries intact under their own
//      `throughputLanded` history key, the paused items untouched.
//   B2 dry-run + projection exactness: the dry-run names the
//      projected length and the rotation target, and the
//      projection equals B1's written file length byte-for-byte
//      (same fixture, same now).
//   B3 refuse loudly: the bloat is in a paused entry — the run
//      refuses, nothing is written, no history file.
//   B4 the real live file (a COPY — the live queue file is never
//      rotated): a dry-run then a real run; the projection is
//      exact, the file lands below the target, the oldest
//      throughput entries move and the most recent stay.
//   B5 fail-closed: `throughput.landed` present but not an
//      array — the run refuses, nothing is written.
// All §B fixtures use ASCII-only notes, so the file's character
// count (the read trap's `total`, Python len()) equals the
// UTF-16 length read back in this process. B4 is the exception:
// the live file carries non-ASCII (§, —) stored as \uXXXX
// escapes, so its on-disk length exceeds its JS re-serialization
// — the leg asserts the written length against the dry-run
// projection (both JS-serialized), never against the live file's
// on-disk length.
// One projection slack, pre-existing (defect 9 has it too):
// `orderQueueEntries` renumbers every kept queue entry's `order`
// to its 1-based position in the written order, which the
// planner does not model — so the written file is SHORTER than
// the projection by exactly the digit-count the renumbering
// saves (3 bytes when the kept items carry two-digit orders
// 21/27/31, 0 when they are already 1..N). The direction is
// conservative (the real file is smaller than projected), and
// the leg asserts the delta exactly, computed from the
// fixture's own orders — never a hardcoded 3.
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import {
  LAND_QUEUE_READ_MAX_BYTES,
  LAND_QUEUE_ROTATION_THRESHOLD_BYTES,
  LAND_QUEUE_ROTATION_TARGET_BYTES,
  LAND_QUEUE_ONE_LANDING_GROWTH_BYTES,
  codePointLength,
  rotationRecordNote,
  projectedQueueLength,
  planSizeAwareRotation,
  planThroughputRotation,
  buildRotationRecord,
  type LandQueueEntry,
  type ThroughputLandedEntry,
  type LandQueueInput,
  type LandQueueProjectConfig,
  type LandQueueRunInput,
  type JsonObject,
} from "../workflows/library/land-queue";

const ROOT = path.resolve(import.meta.dir, "..");
const LAND_QUEUE = path.join(ROOT, "workflows", "library", "land-queue.ts");
const WORKDIR = path.join(process.env.HOME ?? "/tmp", "tmp", "rotation-throughput-leg");
const STATE_DIR = path.join(WORKDIR, "engine-state");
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
const NOW = "2026-11-29T12:00:00Z";
const TRIGGER = LAND_QUEUE_ROTATION_THRESHOLD_BYTES;
const TARGET = LAND_QUEUE_ROTATION_TARGET_BYTES;
const HIST = "land-queue-rotated-20261129T120000Z.json";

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
    if (Date.now() > deadline) throw new Error("rotation-throughput server did not come up");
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

function driveQueue(): void {
  const drive = cli(["queue", "run", "--state-dir", STATE_DIR, "--clock", "real", "--gates", "hold"]);
  check(
    drive.rc === 0 || drive.rc === 1,
    `DRIVE OK: queue run exits ${drive.rc} (expected 0 or 1): ${(drive.out + drive.err).slice(0, 300)}`,
  );
}

function fetchResult(runId: string): Record<string, any> | null {
  const res = cli(["result", runId, "--state-dir", STATE_DIR]);
  if (res.rc !== 0) {
    fail(`RESULT OK: result exits 0 for ${runId} (got ${res.rc}: ${(res.out + res.err).slice(0, 300)})`);
    return null;
  }
  const out = res.out.slice(res.out.indexOf("{"));
  try {
    return JSON.parse(out) as Record<string, any>;
  } catch {
    fail(`RESULT OK: result is JSON for ${runId} (got ${JSON.stringify(res.out.slice(0, 200))})`);
    return null;
  }
}

function submitQueue(runId: string, input: LandQueueInput): boolean {
  track(runId);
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

function driveQueueRun(runId: string, input: LandQueueInput): Record<string, any> | null {
  if (!submitQueue(runId, input)) return null;
  driveQueue();
  return fetchResult(runId);
}

// ------------------------------------------------------------------
// Fixtures
// ------------------------------------------------------------------

/** One queue entry with a notes field of exactly `noteChars`
 * ASCII characters (the note is the bloat). A "ready" entry
 * carries a passing verification, or orderQueueEntries would
 * transition it to blocked and append the failure reason to its
 * notes (ensureFailureNamed mutates the entry) — the
 * test-bra261.ts fixture does the same. */
function entry(issue: string, order: number, landedDay: string | null, status: string, noteChars: number): LandQueueEntry {
  const e: LandQueueEntry = {
    issue,
    title: issue + " title",
    copy: "~/workspace/agentts-copy-" + issue.toLowerCase(),
    order,
    ready_at: "2026-11-01T00:00:00Z",
    landed_at: landedDay === null ? null : "2026-11-" + landedDay + "T01:00:00Z",
    status,
    notes: "n".repeat(noteChars),
  };
  if (status === "ready") e.verification = { passed: true, summary: "tier-1 60/3,910, Quality PASS" };
  return e;
}

/** One throughput.landed entry with a note of exactly `noteChars`
 * ASCII characters. The shape mirrors the live file's entries
 * (issue, order, title, ready_at, landed_at,
 * ready_to_landed_min, attempts, mergeId, sections, ok, note) —
 * no `status`, no `copy`. */
function tpEntry(issue: string, order: number, day: string | null, noteChars: number): ThroughputLandedEntry {
  return {
    issue,
    order,
    title: issue + " title",
    ready_at: "2026-11-01T00:00:00Z",
    landed_at: day === null ? null : "2026-11-" + day + "T01:00:00Z",
    ready_to_landed_min: 100,
    attempts: 1,
    mergeId: "X-" + issue,
    sections: 80,
    ok: 6000,
    note: "n".repeat(noteChars),
  };
}

/** A queue top-level object for the given items and throughput
 * entries (no rotations yet, no singular rotation — a fresh
 * file). */
function topFor(items: LandQueueEntry[], landed: ThroughputLandedEntry[]): Record<string, any> {
  return {
    items,
    owner: "landing",
    policy: { serial: "One landing at a time." },
    queue: "land",
    throughput: { landed, stalled_over_1h: [] },
    updated: "2026-11-01T00:00:00Z",
  };
}

function writeQueue(dir: string, fixture: Record<string, any>): string {
  fs.mkdirSync(dir, { recursive: true });
  const queuePath = path.join(dir, "land-queue.json");
  fs.writeFileSync(queuePath, JSON.stringify(fixture, null, 1) + "\n");
  return queuePath;
}

function testProject(stateDir: string, workDir: string): LandQueueProjectConfig {
  return {
    linearProject: "P-BRA-2",
    repo: path.resolve(ROOT, "..", ".."),
    stateDir,
    workDir,
    resumeDir: path.join(WORKDIR, "project-resume"),
  };
}

function caseInput(queuePath: string, workDir: string, extra: Partial<LandQueueRunInput> = {}): LandQueueInput {
  return {
    project: testProject(STATE_DIR, workDir),
    run: {
      queueId: "rotation-throughput",
      queuePath,
      now: NOW,
      ...extra,
    },
    owner: IMPL_OWNER,
    launchedBy: "test-director",
  };
}

/** The byte length of a file on disk (ASCII fixtures: characters
 * == UTF-16 units == the read trap's `total`). */
function fileLength(p: string): number {
  return fs.readFileSync(p, "utf8").length;
}

/** The bytes `orderQueueEntries` saves by renumbering the kept
 * queue entries' `order` to their 1-based position in the written
 * order: the digit-count difference between each kept entry's old
 * order and its new one. `keptInWrittenOrder` is the kept queue
 * entries in the order the workflow writes them (ready first,
 * then blocked, paused, pending_qa, landed — each group by
 * previous `order` ascending); the fixtures here keep only paused
 * entries, so that is previous-`order` order. Throughput entries
 * are never renumbered. */
function renumberSaving(keptInWrittenOrder: LandQueueEntry[]): number {
  return keptInWrittenOrder.reduce(
    (s, e, i) => s + (String(e.order).length - String(i + 1).length),
    0,
  );
}

async function main(): Promise<number> {
  await startServer();
  try {
    // --------------------------------------------- §A pure-unit checks
    console.log("\n=== §A pure-unit checks ===");
    {
      // A1 — the constants: the target is the trigger minus one
      // landing's growth, so a rotation leaves room for the next
      // landing instead of being re-crossed by it.
      check(LAND_QUEUE_ONE_LANDING_GROWTH_BYTES === 3700, `CHECK OK: one landing's growth is 3700 (got ${LAND_QUEUE_ONE_LANDING_GROWTH_BYTES})`);
      check(TARGET === 33164, `CHECK OK: the rotation target is 33164 (got ${TARGET})`);
      check(TARGET + LAND_QUEUE_ONE_LANDING_GROWTH_BYTES === TRIGGER, `CHECK OK: target + growth is the trigger (${TARGET} + ${LAND_QUEUE_ONE_LANDING_GROWTH_BYTES} = ${TRIGGER})`);

      // A2 — planThroughputRotation: the throughput pool splits by
      // the same recency rule as the queue pool (keep 5 most
      // recent, move the rest oldest first; a null landed_at
      // sorts as oldest).
      const tp8: ThroughputLandedEntry[] = [];
      for (let i = 0; i < 8; i++) tp8.push(tpEntry("T-9" + i, 90 + i, String(i + 1).padStart(2, "0"), 10));
      const split = planThroughputRotation(tp8);
      check(
        JSON.stringify(split.kept.map((e) => e.issue)) === JSON.stringify(["T-97", "T-96", "T-95", "T-94", "T-93"]),
        `ROTATE OK: the throughput pool keeps the 5 most recent (got ${JSON.stringify(split.kept.map((e) => e.issue))})`,
      );
      check(
        JSON.stringify(split.moved.map((e) => e.issue)) === JSON.stringify(["T-90", "T-91", "T-92"]),
        `ROTATE OK: the throughput pool moves the 3 oldest first (got ${JSON.stringify(split.moved.map((e) => e.issue))})`,
      );
      const tpNull = [...tp8.slice(0, 4), tpEntry("T-NULL", 99, null, 10), ...tp8.slice(4)];
      const splitNull = planThroughputRotation(tpNull);
      check(
        splitNull.moved[0].issue === "T-NULL",
        `ROTATE OK: a null landed_at sorts as oldest in the throughput pool (first moved ${JSON.stringify(splitNull.moved[0].issue)})`,
      );
      const splitEmpty = planThroughputRotation([]);
      check(splitEmpty.moved.length === 0 && splitEmpty.kept.length === 0, `ROTATE OK: an empty throughput pool moves nothing`);

      // A3 — the live-file shape: 3 paused queue items and 5
      // throughput entries with uneven notes (2,000 / 2,000 /
      // 12,000 / 12,000 / 12,000), over the trigger. The
      // count-based plan moves nothing (keep 5 of 5); the
      // size-aware step archives the 3 oldest throughput entries
      // — the count is not the target — and lands below it.
      const tpL = [
        tpEntry("T-41", 41, "10", 2000),
        tpEntry("T-42", 42, "11", 2000),
        tpEntry("T-43", 43, "12", 12000),
        tpEntry("T-44", 44, "13", 12000),
        tpEntry("T-45", 45, "14", 12000),
      ];
      const qL = [
        entry("P-21", 21, null, "paused", 100),
        entry("P-27", 27, null, "paused", 100),
        entry("P-31", 31, null, "paused", 100),
      ];
      const topL = topFor(qL, tpL) as unknown as JsonObject;
      const baseL = projectedQueueLength({ top: topL, items: qL, now: NOW, rotationRecord: null });
      check(baseL === 42572, `ROTATE OK: the live-shape fixture's base is 42572 (got ${baseL})`);
      check(baseL >= TRIGGER && baseL < LAND_QUEUE_READ_MAX_BYTES, `ROTATE OK: the live-shape fixture is over the trigger and under the bound (base ${baseL})`);
      const planL = planSizeAwareRotation({
        items: qL, top: topL, now: NOW, historyName: HIST, readTotal: baseL,
        throughputLanded: tpL, targetBytes: TARGET,
      });
      check(planL.cannotHelp === false, `ROTATE OK: the live-shape fixture can be helped (cannotHelp false)`);
      check(planL.moved.length === 0, `ROTATE OK: the live-shape fixture moves no queue entries (moved ${planL.moved.length})`);
      check(
        JSON.stringify(planL.movedThroughput.map((e) => e.issue)) === JSON.stringify(["T-41", "T-42", "T-43"]),
        `ROTATE OK: the live-shape fixture moves the 3 oldest throughput entries (got ${JSON.stringify(planL.movedThroughput.map((e) => e.issue))})`,
      );
      check(
        JSON.stringify(planL.keptThroughput.map((e) => e.issue)) === JSON.stringify(["T-45", "T-44"]),
        `ROTATE OK: the live-shape fixture keeps the 2 most recent throughput entries (got ${JSON.stringify(planL.keptThroughput.map((e) => e.issue))})`,
      );
      check(planL.sizeAwareExtra === 3, `ROTATE OK: the size-aware step moves 3 (extra ${planL.sizeAwareExtra}) — the keep-count is not the target`);
      check(planL.projectedLength === 26833, `ROTATE OK: the projection lands below the target at 26833 (got ${planL.projectedLength})`);
      check(planL.targetMet === true, `ROTATE OK: the target is met (targetMet true, projected ${planL.projectedLength} < target ${planL.targetBytes})`);
      // The projection is exact: re-serialize the plan's outcome.
      const manualL = (() => {
        const r = buildRotationRecord({
          now: NOW, rotatedBy: "land-queue workflow",
          archivedTo: HIST,
          archivedIssues: [...planL.moved.map((e) => e.issue), ...planL.movedThroughput.map((e) => e.issue)],
          note: rotationRecordNote({ movedCount: planL.moved.length, keptCount: planL.kept.length, historyName: HIST, readTotal: baseL, movedThroughputCount: planL.movedThroughput.length, keptThroughputCount: planL.keptThroughput.length }),
        });
        const topAfter = { ...topL, throughput: { landed: planL.keptThroughput, stalled_over_1h: [] } };
        return projectedQueueLength({ top: topAfter as unknown as JsonObject, items: qL, now: NOW, rotationRecord: r });
      })();
      check(
        planL.projectedLength === manualL,
        `ROTATE OK: the plan's projection equals a manual re-serialization (${planL.projectedLength} vs ${manualL})`,
      );

      // A4 — backward compatibility: the defect-9 small fixture
      // (3 landed queue entries, no throughput pool) plans
      // exactly as before when no target is passed — the default
      // target is the trigger, so the defect-9 leg's exact-number
      // assertions still hold (the defect-9 leg passes unchanged
      // against the new code; this fixture is the same shape with
      // this leg's top, whose policy string is 33 chars shorter).
      const smallItems: LandQueueEntry[] = [
        entry("BRA-920", 1, "10", "landed", 2000),
        entry("BRA-921", 2, "11", "landed", 3000),
        entry("BRA-922", 3, "12", "landed", 4000),
      ];
      const smallTop = topFor(smallItems, []) as unknown as JsonObject;
      const smallBase = projectedQueueLength({ top: smallTop, items: smallItems, now: NOW, rotationRecord: null });
      check(smallBase === 9928, `ROTATE OK: the small fixture's base is 9928 (got ${smallBase})`);
      const smallPlan = planSizeAwareRotation({
        items: smallItems, top: smallTop, now: NOW,
        historyName: HIST, readTotal: smallBase, triggerBytes: 6000,
      });
      check(smallPlan.targetBytes === 6000, `ROTATE OK: the default target is the trigger when none is passed (target ${smallPlan.targetBytes})`);
      check(smallPlan.sizeAwareExtra === 2, `ROTATE OK: the size-aware step moves 2 (extra ${smallPlan.sizeAwareExtra})`);
      check(smallPlan.projectedLength === 5396, `ROTATE OK: the projection lands below the trigger at 5396 (got ${smallPlan.projectedLength})`);
      check(
        JSON.stringify(smallPlan.moved.map((e) => e.issue)) === JSON.stringify(["BRA-920", "BRA-921"]) &&
        JSON.stringify(smallPlan.kept.map((e) => e.issue)) === JSON.stringify(["BRA-922"]),
        `ROTATE OK: the oldest kept move first and the kept set stays the most recent (moved ${JSON.stringify(smallPlan.moved.map((e) => e.issue))}, kept ${JSON.stringify(smallPlan.kept.map((e) => e.issue))})`,
      );

      // A5 — the target can be missed without failing: the bloat
      // is unmovable top-level content, so archiving everything
      // lands below the trigger but above the target — the run
      // still proceeds, and names the miss.
      const missTop = { ...topFor([], []), policy: { serial: "x".repeat(4600) } } as unknown as JsonObject;
      const missTp = [tpEntry("T-1", 1, "10", 500)];
      const missBase = projectedQueueLength({ top: missTop, items: [], now: NOW, rotationRecord: null });
      const missPlan = planSizeAwareRotation({
        items: [], top: missTop, now: NOW, historyName: HIST, readTotal: missBase,
        throughputLanded: missTp, triggerBytes: 6000, targetBytes: 2300,
      });
      check(missBase === 4785, `ROTATE OK: the target-missed fixture's base is 4785 (got ${missBase})`);
      check(missPlan.cannotHelp === false, `ROTATE OK: below the trigger after archiving everything is not cannotHelp`);
      check(missPlan.targetMet === false, `ROTATE OK: the target is missed (targetMet false, projected ${missPlan.projectedLength} >= target 2300)`);
      check(missPlan.projectedLength === 5848, `ROTATE OK: the missed-target projection is 5848 (got ${missPlan.projectedLength})`);
      check(missPlan.movedThroughput.length === 1, `ROTATE OK: the missed-target plan archives the only throughput entry`);

      // A6 — cannotHelp with a throughput pool present: the bloat
      // is in a paused entry, so archiving every landed entry in
      // both pools still leaves the file over the trigger.
      const bloatQ = [
        entry("BRA-940", 1, "10", "landed", 10),
        entry("BRA-941", 2, null, "paused", 2000),
      ];
      const bloatTp = [tpEntry("T-2", 2, "11", 10)];
      const bloatTop = topFor(bloatQ, bloatTp) as unknown as JsonObject;
      const bloatBase = projectedQueueLength({ top: bloatTop, items: bloatQ, now: NOW, rotationRecord: null });
      const bloatPlan = planSizeAwareRotation({
        items: bloatQ, top: bloatTop, now: NOW,
        historyName: HIST, readTotal: bloatBase,
        throughputLanded: bloatTp, triggerBytes: 1500,
      });
      check(bloatBase === 2972, `ROTATE OK: the cannotHelp fixture's base is 2972 (got ${bloatBase})`);
      check(bloatPlan.cannotHelp === true, `ROTATE OK: bloat in a paused entry cannot be helped (cannotHelp true, projected ${bloatPlan.projectedLength})`);
      check(
        JSON.stringify(bloatPlan.moved.map((e) => e.issue)) === JSON.stringify(["BRA-940"]) &&
        JSON.stringify(bloatPlan.movedThroughput.map((e) => e.issue)) === JSON.stringify(["T-2"]),
        `ROTATE OK: cannotHelp still archives every landed entry in both pools (queue ${JSON.stringify(bloatPlan.moved.map((e) => e.issue))}, throughput ${JSON.stringify(bloatPlan.movedThroughput.map((e) => e.issue))})`,
      );
      check(bloatPlan.projectedLength === 3522, `ROTATE OK: the cannotHelp projection is 3522 (got ${bloatPlan.projectedLength})`);

      // A7 — rotationRecordNote: byte-identical when no throughput
      // is involved (the defect-9 wording, unchanged), and the
      // combined wording when it is.
      const noteOld = rotationRecordNote({ movedCount: 3, keptCount: 5, historyName: "land-queue-rotated-20261126T120000Z.json", readTotal: 40000 });
      check(
        noteOld ===
          "Rotation: 3 landed entries archived in full to land-queue-rotated-20261126T120000Z.json (nothing deleted); live file keeps 5 most recent landed entries. Queue file at 40000 bytes approached the 49152-byte read bound.",
        `CHECK OK: rotationRecordNote without throughput matches the workflow's wording exactly (got ${JSON.stringify(noteOld)})`,
      );
      const noteTp = rotationRecordNote({ movedCount: 0, keptCount: 0, historyName: HIST, readTotal: 37335, movedThroughputCount: 3, keptThroughputCount: 2 });
      check(
        noteTp ===
          "Rotation: 0 landed entries and 3 throughput.landed entries archived in full to land-queue-rotated-20261129T120000Z.json (nothing deleted); live file keeps 0 most recent landed entries and 2 most recent throughput.landed entries. Queue file at 37335 bytes approached the 49152-byte read bound.",
        `CHECK OK: rotationRecordNote with throughput names both pools exactly (got ${JSON.stringify(noteTp)})`,
      );
    }

    // --------------------------------------------- §B CLI-driven cases
    console.log("\n=== §B CLI-driven cases ===");
    {
      // B1 — the acceptance: the bloat is in `throughput.landed`
      // (3 paused queue items, 5 throughput entries), over the
      // trigger — a real run rotates it below the target.
      const b1Dir = path.join(WORKDIR, "b1");
      const b1Tp = [
        tpEntry("T-41", 41, "10", 2000),
        tpEntry("T-42", 42, "11", 2000),
        tpEntry("T-43", 43, "12", 12000),
        tpEntry("T-44", 44, "13", 12000),
        tpEntry("T-45", 45, "14", 12000),
      ];
      const b1Q = [
        entry("P-21", 21, null, "paused", 100),
        entry("P-27", 27, null, "paused", 100),
        entry("P-31", 31, null, "paused", 100),
      ];
      const b1Path = writeQueue(b1Dir, topFor(b1Q, b1Tp));
      const b1Before = fileLength(b1Path);
      check(b1Before === 42572, `ROTATE OK: B1 starts at the §A fixture's base (42572, got ${b1Before})`);
      check(b1Before >= TRIGGER && b1Before < LAND_QUEUE_READ_MAX_BYTES, `ROTATE OK: B1 starts over the trigger and under the bound (${b1Before})`);
      const b1 = driveQueueRun("run-rotation-b1", caseInput(b1Path, path.join(WORKDIR, "b1-work")));
      check(b1 !== null, `ROTATE OK: B1 returns a report`);
      if (b1 !== null) {
        check(b1.verdict === "ordered", `ROTATE OK: B1 verdict is "ordered" (got ${JSON.stringify(b1.verdict)})`);
        const b1After = fileLength(b1Path);
        // The written file is the projection minus the
        // renumbering saving: the kept paused items carry orders
        // 21/27/31, rewritten as 1/2/3 (3 bytes saved).
        const b1Saving = renumberSaving(b1Q);
        check(b1Saving === 3, `ROTATE OK: B1 renumbering saves 3 bytes (got ${b1Saving})`);
        check(b1After === 26833 - b1Saving, `ROTATE OK: B1 lands at the §A projection minus the renumbering saving (${b1Before} → ${b1After}, projected 26833, saving ${b1Saving})`);
        check(b1After < TARGET, `ROTATE OK: B1 lands below the rotation target (${b1After} < ${TARGET})`);
        const b1AfterJson = JSON.parse(fs.readFileSync(b1Path, "utf8")) as Record<string, any>;
        // The paused queue items are untouched — same issues, same
        // notes, still paused.
        const b1Paused = (b1AfterJson.items as { issue: string; status: string; notes: string }[]);
        check(
          JSON.stringify(b1Paused.map((e) => e.issue)) === JSON.stringify(["P-21", "P-27", "P-31"]) &&
          b1Paused.every((e) => e.status === "paused" && e.notes.length === 100),
          `ROTATE OK: B1 leaves the 3 paused items untouched (got ${JSON.stringify(b1Paused.map((e) => e.issue))})`,
        );
        // The kept throughput entries are the 2 most recent, in
        // recency order (most recent first, as the planner keeps
        // them).
        const b1KeptTp = ((b1AfterJson.throughput as { landed: { issue: string; note: string }[] }).landed);
        check(
          JSON.stringify(b1KeptTp.map((e) => e.issue)) === JSON.stringify(["T-45", "T-44"]),
          `ROTATE OK: B1 keeps the 2 most recent throughput entries (got ${JSON.stringify(b1KeptTp.map((e) => e.issue))})`,
        );
        check(
          b1KeptTp.every((e) => e.note.length === 12000),
          `ROTATE OK: B1 kept throughput entries keep their notes in full`,
        );
        const b1History = path.join(b1Dir, HIST);
        check(fs.existsSync(b1History), `ROTATE OK: B1 writes the history file (${HIST})`);
        if (fs.existsSync(b1History)) {
          const hist = JSON.parse(fs.readFileSync(b1History, "utf8")) as Record<string, any>;
          // The two pools never mix: queue entries under `items`
          // (empty here — nothing moved from the queue pool),
          // throughput entries under `throughputLanded`.
          check(
            Array.isArray(hist.items) && hist.items.length === 0,
            `ROTATE OK: B1 archives no queue entries (history items ${JSON.stringify((hist.items as unknown[]).length)})`,
          );
          const histTp = (hist.throughputLanded as { issue: string; note: string }[]);
          check(
            JSON.stringify(histTp.map((e) => e.issue)) === JSON.stringify(["T-41", "T-42", "T-43"]),
            `ROTATE OK: B1 archives the 3 oldest throughput entries under throughputLanded (got ${JSON.stringify(histTp.map((e) => e.issue))})`,
          );
          check(
            JSON.stringify(histTp.map((e) => e.note.length)) === JSON.stringify([2000, 2000, 12000]),
            `ROTATE OK: the archived throughput entries are intact (notes ${JSON.stringify(histTp.map((e) => e.note.length))})`,
          );
          check(
            JSON.stringify(histTp) === JSON.stringify(b1Tp.slice(0, 3)),
            `ROTATE OK: the archived throughput entries are deep-equal to the originals`,
          );
          check(
            (hist.rotation as { archived_count: number }).archived_count === 3,
            `ROTATE OK: the history rotation record names 3 archived entries`,
          );
          check(
            JSON.stringify((hist.rotation as { archived_issues: string[] }).archived_issues) === JSON.stringify(["T-41", "T-42", "T-43"]),
            `ROTATE OK: the history rotation record names the moved issues (got ${JSON.stringify((hist.rotation as { archived_issues: string[] }).archived_issues)})`,
          );
          check(
            (hist.rotation as { note: string }).note.includes("3 throughput.landed entries"),
            `ROTATE OK: the history rotation note names the throughput pool (got ${JSON.stringify((hist.rotation as { note: string }).note)})`,
          );
        }
        const b1Notes = (b1.notes as string[]).join("\n");
        check(b1Notes.includes("3 throughput.landed entries"), `ROTATE OK: B1 names the throughput move (got ${JSON.stringify(b1.notes)})`);
        check(b1Notes.includes("[size-aware: 3 additional"), `ROTATE OK: B1 names the size-aware extra moves (got ${JSON.stringify(b1.notes)})`);
        check(Array.isArray(b1AfterJson.rotations) && (b1AfterJson.rotations as unknown[]).length === 1, `ROTATE OK: B1 records the rotation in the file`);
      }

      // B2 — dry-run + projection exactness: the dry-run names the
      // projected length and the rotation target, and the
      // projection equals B1's written file length (same fixture,
      // same now).
      const b2Dir = path.join(WORKDIR, "b2");
      const b2Tp = [
        tpEntry("T-41", 41, "10", 2000),
        tpEntry("T-42", 42, "11", 2000),
        tpEntry("T-43", 43, "12", 12000),
        tpEntry("T-44", 44, "13", 12000),
        tpEntry("T-45", 45, "14", 12000),
      ];
      const b2Q = [
        entry("P-21", 21, null, "paused", 100),
        entry("P-27", 27, null, "paused", 100),
        entry("P-31", 31, null, "paused", 100),
      ];
      const b2Path = writeQueue(b2Dir, topFor(b2Q, b2Tp));
      const b2BeforeText = fs.readFileSync(b2Path, "utf8");
      const b2 = driveQueueRun("run-rotation-b2", caseInput(b2Path, path.join(WORKDIR, "b2-work"), { dryRun: true }));
      check(b2 !== null, `ROTATE OK: B2 returns a report`);
      if (b2 !== null) {
        check(b2.verdict === "dry-run", `ROTATE OK: B2 verdict is "dry-run" (got ${JSON.stringify(b2.verdict)})`);
        check(fs.readFileSync(b2Path, "utf8") === b2BeforeText, `ROTATE OK: B2 writes nothing — the file is byte-identical`);
        const b2Notes = (b2.notes as string[]).join("\n");
        const m = /projected (\d+) bytes/.exec(b2Notes);
        check(m !== null, `ROTATE OK: B2 names the projected length (got ${JSON.stringify(b2.notes)})`);
        if (m !== null) {
          const projected = Number(m[1]);
          const b1After = fileLength(path.join(WORKDIR, "b1", "land-queue.json"));
          const b2Saving = renumberSaving(b2Q);
          check(
            projected - b2Saving === b1After,
            `ROTATE OK: the projection is exact up to the renumbering saving — dry-run projected ${projected}, saving ${b2Saving}, B1 wrote ${b1After}`,
          );
          check(projected === 26833, `ROTATE OK: the dry-run projection is 26833 (got ${projected})`);
        }
        check(b2Notes.includes("below the 33164-byte rotation target"), `ROTATE OK: B2 names the rotation target (got ${JSON.stringify(b2.notes)})`);
        check(b2Notes.includes("3 throughput.landed entries"), `ROTATE OK: B2 names the throughput move (got ${JSON.stringify(b2.notes)})`);
        check(b2Notes.includes("size-aware: 3 additional"), `ROTATE OK: B2 names the size-aware extra moves (got ${JSON.stringify(b2.notes)})`);
      }

      // B3 — refuse loudly: the bloat is in a paused entry — the
      // run refuses, nothing is written, no history file.
      const b3Dir = path.join(WORKDIR, "b3");
      const b3Items: LandQueueEntry[] = [
        entry("BRA-980", 1, "10", "landed", 10),
        entry("BRA-981", 2, null, "paused", 40000),
      ];
      const b3Tp = [tpEntry("T-2", 2, "11", 10)];
      const b3Path = writeQueue(b3Dir, topFor(b3Items, b3Tp));
      const b3BeforeText = fs.readFileSync(b3Path, "utf8");
      const b3Before = b3BeforeText.length;
      check(b3Before >= TRIGGER && b3Before < LAND_QUEUE_READ_MAX_BYTES, `ROTATE OK: B3 starts over the trigger and under the bound (${b3Before})`);
      const b3 = driveQueueRun("run-rotation-b3", caseInput(b3Path, path.join(WORKDIR, "b3-work")));
      check(b3 !== null, `ROTATE OK: B3 returns a report`);
      if (b3 !== null) {
        check(b3.verdict === "failed", `ROTATE OK: B3 verdict is "failed" (got ${JSON.stringify(b3.verdict)})`);
        const b3Notes = (b3.notes as string[]).join("\n");
        check(b3Notes.includes("cannot be rotated below"), `ROTATE OK: B3 names that the rotation cannot help (got ${JSON.stringify(b3.notes)})`);
        check(b3Notes.includes("throughput.landed"), `ROTATE OK: B3 names the throughput pool in the refusal (got ${JSON.stringify(b3.notes)})`);
        check(fs.readFileSync(b3Path, "utf8") === b3BeforeText, `ROTATE OK: B3 writes nothing — the file is byte-identical`);
        check(!fs.existsSync(path.join(b3Dir, HIST)), `ROTATE OK: B3 writes no history file`);
      }

      // B4 — the real live file (a COPY — the live queue file is
      // never rotated): a dry-run then a real run. The expected
      // outcome is computed at runtime from the copy's own
      // contents (the live file moves between leg runs), so the
      // assertions are structural: the oldest throughput entries
      // move, the most recent stay, the projection is exact, and
      // the written file lands below the target.
      const livePath = path.join(process.env.HOME ?? "/tmp", "workspace", "goals", "agentts-r2-milestone", "hidden_files", "land-queue.json");
      const liveText = fs.readFileSync(livePath, "utf8");
      const liveJson = JSON.parse(liveText) as Record<string, any>;
      const liveTp = (liveJson.throughput as { landed: ThroughputLandedEntry[] }).landed;
      const liveItems = liveJson.items as LandQueueEntry[];
      // The live file's on-disk length exceeds its JS
      // re-serialization (its \uXXXX escapes) — the planner's
      // projection is the JS-serialized length, which is what the
      // workflow will write. The rotation fires on the read
      // trap's total (the on-disk length), so the "starts over
      // the trigger" check uses the on-disk length, not the
      // projection.
      const liveBase = projectedQueueLength({ top: liveJson as unknown as JsonObject, items: liveItems, now: NOW, rotationRecord: null });
      check(liveText.length >= TRIGGER, `ROTATE OK: B4's live copy starts over the trigger on disk (${liveText.length} bytes)`);
      check(liveBase < liveText.length, `ROTATE OK: B4's live copy's JS re-serialization is shorter than its on-disk length (projected base ${liveBase} vs on-disk ${liveText.length} — the \\uXXXX escapes)`);
      check(liveBase >= TARGET, `ROTATE OK: B4's live copy's projected base is still over the target (${liveBase} >= ${TARGET})`);
      const livePlan = planSizeAwareRotation({
        items: liveItems, top: liveJson as unknown as JsonObject, now: NOW, historyName: HIST, readTotal: liveBase,
        throughputLanded: liveTp, targetBytes: TARGET,
      });
      check(livePlan.cannotHelp === false, `ROTATE OK: B4's live copy can be helped`);
      check(livePlan.movedThroughput.length > 0, `ROTATE OK: B4's live copy moves throughput entries (${livePlan.movedThroughput.length})`);
      check(livePlan.moved.length === 0, `ROTATE OK: B4's live copy moves no queue entries (the queue holds no landed items)`);
      const b4Dir = path.join(WORKDIR, "b4");
      fs.mkdirSync(b4Dir, { recursive: true });
      const b4Path = path.join(b4Dir, "land-queue.json");
      fs.writeFileSync(b4Path, liveText);
      const b4Dry = driveQueueRun("run-rotation-b4-dry", caseInput(b4Path, path.join(WORKDIR, "b4-dry-work"), { dryRun: true }));
      check(b4Dry !== null, `ROTATE OK: B4 dry-run returns a report`);
      let dryProjected: number | null = null;
      if (b4Dry !== null) {
        check(b4Dry.verdict === "dry-run", `ROTATE OK: B4 dry-run verdict is "dry-run" (got ${JSON.stringify(b4Dry.verdict)})`);
        check(fs.readFileSync(b4Path, "utf8") === liveText, `ROTATE OK: B4 dry-run writes nothing — the file is byte-identical`);
        const b4DryNotes = (b4Dry.notes as string[]).join("\n");
        const m = /projected (\d+) bytes/.exec(b4DryNotes);
        check(m !== null, `ROTATE OK: B4 dry-run names the projected length (got ${JSON.stringify(b4Dry.notes)})`);
        if (m !== null) {
          dryProjected = Number(m[1]);
          check(
            dryProjected === livePlan.projectedLength,
            `ROTATE OK: B4 dry-run projection matches the planner (${dryProjected} vs ${livePlan.projectedLength})`,
          );
        }
      }
      const b4 = driveQueueRun("run-rotation-b4", caseInput(b4Path, path.join(WORKDIR, "b4-work")));
      check(b4 !== null, `ROTATE OK: B4 returns a report`);
      if (b4 !== null) {
        check(b4.verdict === "ordered", `ROTATE OK: B4 verdict is "ordered" (got ${JSON.stringify(b4.verdict)})`);
        const b4After = fileLength(b4Path);
        check(b4After < TARGET, `ROTATE OK: B4 lands below the rotation target (${liveText.length} on-disk → ${b4After} written, target ${TARGET})`);
        if (dryProjected !== null) {
          // The kept queue items are the live file's paused
          // entries (orders 21/27/31), renumbered to 1/2/3.
          const b4Saving = renumberSaving([...liveItems].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)));
          check(b4Saving === 3, `ROTATE OK: B4 renumbering saves 3 bytes (got ${b4Saving})`);
          check(
            b4After === dryProjected - b4Saving,
            `ROTATE OK: the projection is exact up to the renumbering saving on the live shape — dry-run projected ${dryProjected}, saving ${b4Saving}, B4 wrote ${b4After}`,
          );
        }
        const b4AfterJson = JSON.parse(fs.readFileSync(b4Path, "utf8")) as Record<string, any>;
        const b4KeptTp = ((b4AfterJson.throughput as { landed: { issue: string }[] }).landed);
        check(
          JSON.stringify(b4KeptTp.map((e) => e.issue)) === JSON.stringify(livePlan.keptThroughput.map((e) => e.issue)),
          `ROTATE OK: B4 keeps exactly the planner's kept throughput entries (got ${JSON.stringify(b4KeptTp.map((e) => e.issue))})`,
        );
        const b4Paused = (b4AfterJson.items as { issue: string; status: string }[]);
        check(
          JSON.stringify(b4Paused.map((e) => e.issue)) === JSON.stringify(liveItems.map((e) => e.issue)) &&
          b4Paused.every((e) => e.status === "paused"),
          `ROTATE OK: B4 leaves the paused queue items untouched (got ${JSON.stringify(b4Paused.map((e) => e.issue))})`,
        );
        const b4History = path.join(b4Dir, HIST);
        check(fs.existsSync(b4History), `ROTATE OK: B4 writes the history file (${HIST})`);
        if (fs.existsSync(b4History)) {
          const hist = JSON.parse(fs.readFileSync(b4History, "utf8")) as Record<string, any>;
          const histTp = (hist.throughputLanded as { issue: string }[]);
          check(
            JSON.stringify(histTp.map((e) => e.issue)) === JSON.stringify(livePlan.movedThroughput.map((e) => e.issue)),
            `ROTATE OK: B4 archives exactly the planner's moved throughput entries (got ${JSON.stringify(histTp.map((e) => e.issue))})`,
          );
          check(
            JSON.stringify(histTp) === JSON.stringify(livePlan.movedThroughput),
            `ROTATE OK: the archived throughput entries are deep-equal to the live originals`,
          );
          check(
            (hist.rotation as { archived_count: number }).archived_count === livePlan.movedThroughput.length,
            `ROTATE OK: the history rotation record names ${livePlan.movedThroughput.length} archived entries`,
          );
        }
      }

      // B5 — fail-closed: `throughput.landed` present but not an
      // array — the run refuses, nothing is written.
      const b5Dir = path.join(WORKDIR, "b5");
      const b5Items: LandQueueEntry[] = [
        entry("BRA-990", 1, "10", "landed", 12500),
        entry("BRA-991", 2, "11", "landed", 12500),
        entry("BRA-992", 3, "12", "landed", 12500),
      ];
      const b5Top = topFor(b5Items, []);
      (b5Top.throughput as Record<string, unknown>).landed = "oops";
      const b5Path = writeQueue(b5Dir, b5Top);
      const b5BeforeText = fs.readFileSync(b5Path, "utf8");
      check(fileLength(b5Path) >= TRIGGER, `ROTATE OK: B5 starts over the trigger (${fileLength(b5Path)})`);
      const b5 = driveQueueRun("run-rotation-b5", caseInput(b5Path, path.join(WORKDIR, "b5-work")));
      check(b5 !== null, `ROTATE OK: B5 returns a report`);
      if (b5 !== null) {
        check(b5.verdict === "failed", `ROTATE OK: B5 verdict is "failed" (got ${JSON.stringify(b5.verdict)})`);
        const b5Notes = (b5.notes as string[]).join("\n");
        check(b5Notes.includes("throughput.landed that is not an array"), `ROTATE OK: B5 names the malformed pool (got ${JSON.stringify(b5.notes)})`);
        check(fs.readFileSync(b5Path, "utf8") === b5BeforeText, `ROTATE OK: B5 writes nothing — the file is byte-identical`);
        check(!fs.existsSync(path.join(b5Dir, HIST)), `ROTATE OK: B5 writes no history file`);
      }
    }
  } finally {
    await stopServer();
  }

  console.log(`\n${FAILURES.length === 0 ? "PASS" : "FAIL"} rotation-throughput (rotation covers throughput.landed; ${FAILURES.length} failures)`);
  if (FAILURES.length > 0) {
    for (const f of FAILURES) console.log(`FAIL: ${f}`);
  }
  return FAILURES.length === 0 ? 0 : 1;
}

main().then((rc) => {
  process.exit(rc);
}).catch((e) => {
  console.log("LEG FAILED:", e);
  process.exit(1);
});
