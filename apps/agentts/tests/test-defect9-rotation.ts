// Leg for defect 9 — land-queue rotation moves 0 entries when the
// file holds ≤5 landed entries (note bloat can still breach the read
// bound).
//
// The rotation only counted entries; it never measured bytes.
// planRotation keeps the 5 most recent landed entries and moves
// every older one — when the file holds ≤5 landed entries it moves
// 0, and the rotation step only noted it ("nothing moved") and
// wrote the file back unrotated. The file's size is driven by the
// entries' notes, not the entry count. The fix (defect 9, in
// land-queue.ts only) makes the plan size-aware: after the
// count-based plan, if the projected live-file size is still at or
// above the 36,864-byte trigger, further landed entries are
// archived — oldest first among the kept set, so the kept set
// stays the most recent — until the projection lands below the
// trigger. When even archiving all landed entries cannot get
// below the trigger (the bloat is in non-landed entries, the
// rotation record, or the file's top level), the run refuses
// loudly and writes nothing.
//
// This leg is a STANDALONE test (run directly with bun) — it is
// NOT a tier-1 section, so it is not in suite-inventory.json or
// run.sh, and the baseline stays 74/5,558, delta 0/0.
//
//   DQUICKTS=$HOME/workspace/dquickts-build-minimal bun tests/test-defect9-rotation.ts
//
// §A: pure-unit checks on the new helpers (codePointLength,
// rotationRecordNote, projectedQueueLength, planSizeAwareRotation).
// §B: CLI-driven end-to-end cases against synthetic queue files
// (a throwaway worker server + state dir, the test-bra261.ts
// pattern — never the real goal file):
//   B1 the acceptance: ≤5 landed entries with oversized notes,
//      over the trigger, rotated, lands below the trigger.
//   B2 count-based unchanged: >5 landed entries where the
//      count-based plan already gets below the trigger —
//      exactly the count-based moved/kept, no size-aware extra.
//   B3 refuse loudly: the bloat is in a non-landed entry —
//      the run refuses, nothing is written, no history file.
//   B4 dry-run + projection exactness: the dry-run names the
//      projected length, and it equals the real run's written
//      file length byte-for-byte (same fixture, same now).
// All §B fixtures use ASCII-only notes, so the file's character
// count (the read trap's `total`, Python len()) equals the
// UTF-16 length read back in this process.
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import {
  LAND_QUEUE_READ_MAX_BYTES,
  LAND_QUEUE_ROTATION_THRESHOLD_BYTES,
  LAND_QUEUE_KEEP_RECENT_LANDED,
  codePointLength,
  rotationRecordNote,
  projectedQueueLength,
  planSizeAwareRotation,
  planRotation,
  buildRotationRecord,
  type LandQueueEntry,
  type LandQueueInput,
  type LandQueueProjectConfig,
  type LandQueueRunInput,
  type JsonObject,
} from "../workflows/library/land-queue";

const ROOT = path.resolve(import.meta.dir, "..");
const LAND_QUEUE = path.join(ROOT, "workflows", "library", "land-queue.ts");
const WORKDIR = path.join(process.env.HOME ?? "/tmp", "tmp", "defect9-leg");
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
const NOW = "2026-11-26T12:00:00Z";
const TRIGGER = LAND_QUEUE_ROTATION_THRESHOLD_BYTES;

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
    if (Date.now() > deadline) throw new Error("defect9 server did not come up");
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

/** A queue top-level object for the given items (no rotations
 * yet, no singular rotation — a fresh file). */
function topFor(items: LandQueueEntry[]): Record<string, any> {
  return {
    items,
    owner: "landing",
    policy: { serial: "One landing at a time, never two merges in flight." },
    queue: "land",
    throughput: { landed: [] },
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
      queueId: "defect9",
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

async function main(): Promise<number> {
  await startServer();
  try {
    // --------------------------------------------- §A pure-unit checks
    console.log("\n=== §A pure-unit checks ===");
    {
      // codePointLength: the read trap's unit (Python len()).
      check(codePointLength("") === 0, `CHECK OK: codePointLength("") is 0`);
      check(codePointLength("abc") === 3, `CHECK OK: codePointLength("abc") is 3`);
      check(codePointLength("—") === 1, `CHECK OK: codePointLength("—") is 1 (an em-dash is one code point)`);
      check(codePointLength("😀") === 1, `CHECK OK: codePointLength("😀") is 1 (an emoji is one code point, 2 UTF-16 units)`);
      check("😀".length === 2, `CHECK OK: "😀".length is 2 (the UTF-16 count codePointLength corrects)`);
      check(codePointLength("a—😀b") === 4, `CHECK OK: codePointLength("a—😀b") is 4`);

      // rotationRecordNote: the extraction must not change the text.
      const note = rotationRecordNote({ movedCount: 3, keptCount: 5, historyName: "land-queue-rotated-20261126T120000Z.json", readTotal: 40000 });
      check(
        note ===
          "Rotation: 3 landed entries archived in full to land-queue-rotated-20261126T120000Z.json (nothing deleted); live file keeps 5 most recent landed entries. Queue file at 40000 bytes approached the 49152-byte read bound.",
        `CHECK OK: rotationRecordNote matches the workflow's wording exactly (got ${JSON.stringify(note)})`,
      );

      // projectedQueueLength: matches a manual serialization.
      const projItems: LandQueueEntry[] = [
        entry("BRA-910", 1, "10", "landed", 100),
        entry("BRA-911", 2, "11", "landed", 200),
        entry("BRA-912", 3, null, "ready", 0),
      ];
      const projTop = topFor(projItems) as unknown as JsonObject;
      const rec = buildRotationRecord({
        now: NOW, rotatedBy: "land-queue workflow",
        archivedTo: "land-queue-rotated-20261126T120000Z.json",
        archivedIssues: ["BRA-910"], note: "test",
      });
      const manual = codePointLength(
        JSON.stringify({ ...projTop, items: [projItems[1], projItems[2]], updated: NOW, rotations: [rec], rotation: rec }, null, 1) + "\n",
      );
      // Note: applyRotationRecord seeds `rotations` from the
      // existing singular `rotation` only when the array is empty
      // — this top has neither, so the array is just [rec].
      check(
        projectedQueueLength({ top: projTop, items: [projItems[1], projItems[2]], now: NOW, rotationRecord: rec }) === manual,
        `CHECK OK: projectedQueueLength matches a manual serialization (${projectedQueueLength({ top: projTop, items: [projItems[1], projItems[2]], now: NOW, rotationRecord: rec })} vs ${manual})`,
      );
      check(
        projectedQueueLength({ top: projTop, items: projItems, now: NOW, rotationRecord: null }) ===
          codePointLength(JSON.stringify({ ...projTop, items: projItems, updated: NOW }, null, 1) + "\n"),
        `CHECK OK: projectedQueueLength with no record matches the plain serialization`,
      );

      // planSizeAwareRotation, small trigger (exact arithmetic):
      // 3 landed entries, notes 2000/3000/4000 chars, trigger 6000.
      // (The notes must be large relative to the file's fixed
      // overhead — the top level + the rotation record are ~1,200
      // chars, so a trigger below that forces every landed entry
      // to move and cannotHelp; 6000 leaves a real subset move.)
      const smallItems: LandQueueEntry[] = [
        entry("BRA-920", 1, "10", "landed", 2000),
        entry("BRA-921", 2, "11", "landed", 3000),
        entry("BRA-922", 3, "12", "landed", 4000),
      ];
      const smallTop = topFor(smallItems) as unknown as JsonObject;
      const smallBase = projectedQueueLength({ top: smallTop, items: smallItems, now: NOW, rotationRecord: null });
      check(smallBase === 9931, `ROTATE OK: the small fixture's base is 9931 (got ${smallBase})`);
      check(smallBase > 6000, `ROTATE OK: the small fixture is over its 6000 trigger (base ${smallBase})`);
      const smallPlan = planSizeAwareRotation({
        items: smallItems, top: smallTop, now: NOW,
        historyName: "land-queue-rotated-20261126T120000Z.json", readTotal: smallBase, triggerBytes: 6000,
      });
      check(smallPlan.cannotHelp === false, `ROTATE OK: the small fixture can be helped (cannotHelp false)`);
      check(smallPlan.sizeAwareExtra === 2, `ROTATE OK: the size-aware step moves 2 (extra ${smallPlan.sizeAwareExtra})`);
      check(smallPlan.projectedLength === 5399, `ROTATE OK: the projection lands below the trigger at 5399 (got ${smallPlan.projectedLength})`);
      check(
        JSON.stringify(smallPlan.moved.map((e) => e.issue)) === JSON.stringify(["BRA-920", "BRA-921"]) && smallPlan.kept.length === 1,
        `ROTATE OK: the oldest kept move first (moved ${JSON.stringify(smallPlan.moved.map((e) => e.issue))}, kept ${JSON.stringify(smallPlan.kept.map((e) => e.issue))})`,
      );
      check(
        JSON.stringify(smallPlan.kept.map((e) => e.issue)) === JSON.stringify(["BRA-922"]),
        `ROTATE OK: the kept set stays the most recent (got ${JSON.stringify(smallPlan.kept.map((e) => e.issue))})`,
      );
      // The projection is exact: re-serialize the plan's outcome.
      const smallManual = (() => {
        const r = buildRotationRecord({
          now: NOW, rotatedBy: "land-queue workflow",
          archivedTo: "land-queue-rotated-20261126T120000Z.json",
          archivedIssues: smallPlan.moved.map((e) => e.issue),
          note: rotationRecordNote({ movedCount: smallPlan.moved.length, keptCount: smallPlan.kept.length, historyName: "land-queue-rotated-20261126T120000Z.json", readTotal: smallBase }),
        });
        return projectedQueueLength({ top: smallTop, items: smallItems.filter((e) => !smallPlan.moved.includes(e)), now: NOW, rotationRecord: r });
      })();
      check(
        smallPlan.projectedLength === smallManual,
        `ROTATE OK: the plan's projection equals a manual re-serialization (${smallPlan.projectedLength} vs ${smallManual})`,
      );

      // Count-based path unchanged: 8 landed entries, 1,000-char
      // notes, a trigger the count-based plan already satisfies.
      // (The notes must be large enough that the count-based plan
      // removes far more than the rotation record adds back — with
      // 100-char notes the record eats most of the saving and the
      // size-aware step correctly fires, which is not this case.)
      const manyItems: LandQueueEntry[] = [];
      for (let i = 0; i < 8; i++) {
        manyItems.push(entry("BRA-93" + i, 10 + i, String(i + 1).padStart(2, "0"), "landed", 1000));
      }
      const manyTop = topFor(manyItems) as unknown as JsonObject;
      const manyBase = projectedQueueLength({ top: manyTop, items: manyItems, now: NOW, rotationRecord: null });
      check(manyBase === 10139, `ROTATE OK: the many-entries fixture's base is 10139 (got ${manyBase})`);
      const countPlan = planRotation(manyItems);
      const manyPlan = planSizeAwareRotation({
        items: manyItems, top: manyTop, now: NOW,
        historyName: "land-queue-rotated-20261126T120000Z.json", readTotal: manyBase, triggerBytes: 8000,
      });
      check(
        manyPlan.sizeAwareExtra === 0 && JSON.stringify(manyPlan.moved.map((e) => e.issue)) === JSON.stringify(countPlan.moved.map((e) => e.issue)),
        `ROTATE OK: the count-based path is unchanged when it already moves enough (extra ${manyPlan.sizeAwareExtra}, moved ${JSON.stringify(manyPlan.moved.map((e) => e.issue))})`,
      );
      check(manyPlan.projectedLength === 7395, `ROTATE OK: the count-based projection lands below its trigger at 7395 (got ${manyPlan.projectedLength})`);

      // cannotHelp: the bloat is in a non-landed entry — moving
      // every landed entry still leaves the file over the trigger.
      const bloatItems: LandQueueEntry[] = [
        entry("BRA-940", 1, "10", "landed", 10),
        entry("BRA-941", 2, null, "paused", 2000),
      ];
      const bloatTop = topFor(bloatItems) as unknown as JsonObject;
      const bloatBase = projectedQueueLength({ top: bloatTop, items: bloatItems, now: NOW, rotationRecord: null });
      const bloatPlan = planSizeAwareRotation({
        items: bloatItems, top: bloatTop, now: NOW,
        historyName: "land-queue-rotated-20261126T120000Z.json", readTotal: bloatBase, triggerBytes: 1500,
      });
      check(bloatPlan.cannotHelp === true, `ROTATE OK: bloat in a non-landed entry cannot be helped (cannotHelp true, projected ${bloatPlan.projectedLength})`);
      check(
        bloatPlan.moved.length === 1 && bloatPlan.moved[0].issue === "BRA-940" && bloatPlan.kept.length === 0,
        `ROTATE OK: cannotHelp still archives every landed entry (moved ${JSON.stringify(bloatPlan.moved.map((e) => e.issue))})`,
      );

      // No landed entries: nothing to archive, cannot help.
      // (The ready entry's note is large enough that the file is
      // actually over the trigger — a 10-char note leaves the file
      // under it, and the planner correctly reports no help needed.)
      const noLandedItems: LandQueueEntry[] = [entry("BRA-950", 1, null, "ready", 2000)];
      const noLandedTop = topFor(noLandedItems) as unknown as JsonObject;
      const noLandedBase = projectedQueueLength({ top: noLandedTop, items: noLandedItems, now: NOW, rotationRecord: null });
      check(noLandedBase === 2526, `ROTATE OK: the no-landed fixture's base is 2526 (got ${noLandedBase})`);
      const noLandedPlan = planSizeAwareRotation({
        items: noLandedItems, top: noLandedTop, now: NOW,
        historyName: "land-queue-rotated-20261126T120000Z.json", readTotal: noLandedBase, triggerBytes: 1500,
      });
      check(
        noLandedPlan.cannotHelp === true && noLandedPlan.moved.length === 0 && noLandedPlan.kept.length === 0,
        `ROTATE OK: no landed entries cannot be helped (moved 0, kept 0, projected ${noLandedPlan.projectedLength})`,
      );

      // Real trigger: 3 landed entries with 12,500-char notes
      // (the §B B1 fixture shape) — the size-aware step fires.
      const realItems: LandQueueEntry[] = [
        entry("BRA-960", 1, "10", "landed", 12500),
        entry("BRA-961", 2, "11", "landed", 12500),
        entry("BRA-962", 3, "12", "landed", 12500),
        entry("BRA-963", 4, null, "ready", 0),
      ];
      const realTop = topFor(realItems) as unknown as JsonObject;
      const realBase = projectedQueueLength({ top: realTop, items: realItems, now: NOW, rotationRecord: null });
      check(realBase === 38746, `ROTATE OK: the real-trigger fixture's base is 38746 (got ${realBase})`);
      check(realBase >= TRIGGER && realBase < LAND_QUEUE_READ_MAX_BYTES, `ROTATE OK: the real-trigger fixture is over the trigger and under the bound (base ${realBase})`);
      const realPlan = planSizeAwareRotation({
        items: realItems, top: realTop, now: NOW,
        historyName: "land-queue-rotated-20261126T120000Z.json", readTotal: realBase,
      });
      check(realPlan.cannotHelp === false, `ROTATE OK: the real-trigger fixture can be helped`);
      check(realPlan.projectedLength === 26927, `ROTATE OK: the real-trigger projection lands below the trigger at 26927 (got ${realPlan.projectedLength})`);
      check(
        realPlan.moved.length === 1 && realPlan.moved[0].issue === "BRA-960" && realPlan.sizeAwareExtra === 1,
        `ROTATE OK: one oldest-kept entry suffices (moved ${JSON.stringify(realPlan.moved.map((e) => e.issue))}, extra ${realPlan.sizeAwareExtra})`,
      );
    }

    // --------------------------------------------- §B CLI-driven cases
    console.log("\n=== §B CLI-driven cases ===");
    {
      // B1 — the acceptance: ≤5 landed entries with oversized
      // notes, over the trigger, rotated, lands below it.
      const b1Dir = path.join(WORKDIR, "b1");
      const b1Items: LandQueueEntry[] = [
        entry("BRA-960", 1, "10", "landed", 12500),
        entry("BRA-961", 2, "11", "landed", 12500),
        entry("BRA-962", 3, "12", "landed", 12500),
        entry("BRA-963", 4, null, "ready", 0),
      ];
      const b1Path = writeQueue(b1Dir, topFor(b1Items));
      const b1Before = fileLength(b1Path);
      check(b1Before >= TRIGGER && b1Before < LAND_QUEUE_READ_MAX_BYTES, `ROTATE OK: B1 starts over the trigger and under the bound (${b1Before})`);
      const b1 = driveQueueRun("run-defect9-b1", caseInput(b1Path, path.join(WORKDIR, "b1-work")));
      check(b1 !== null, `ROTATE OK: B1 returns a report`);
      if (b1 !== null) {
        check(b1.verdict === "ordered", `ROTATE OK: B1 verdict is "ordered" (got ${JSON.stringify(b1.verdict)})`);
        const b1After = fileLength(b1Path);
        check(b1After < TRIGGER, `ROTATE OK: B1 lands below the trigger (${b1Before} → ${b1After})`);
        const b1AfterJson = JSON.parse(fs.readFileSync(b1Path, "utf8")) as Record<string, any>;
        const b1Issues = (b1AfterJson.items as { issue: string }[]).map((e) => e.issue);
        // orderQueueEntries writes ready first, then landed by
        // `order` ascending — the kept landed are orders 2 and 3.
        check(
          JSON.stringify(b1Issues) === JSON.stringify(["BRA-963", "BRA-961", "BRA-962"]),
          `ROTATE OK: B1 keeps the ready entry + the 2 most recent landed (got ${JSON.stringify(b1Issues)})`,
        );
        const b1Kept = (b1AfterJson.items as { issue: string; notes: string }[]).find((e) => e.issue === "BRA-961");
        check(b1Kept !== undefined && b1Kept.notes.length === 12500, `ROTATE OK: B1 kept entries keep their notes in full (BRA-961 notes ${b1Kept?.notes.length})`);
        const b1History = path.join(b1Dir, "land-queue-rotated-20261126T120000Z.json");
        check(fs.existsSync(b1History), `ROTATE OK: B1 writes the history file (${path.basename(b1History)})`);
        if (fs.existsSync(b1History)) {
          const hist = JSON.parse(fs.readFileSync(b1History, "utf8")) as Record<string, any>;
          const histIssues = (hist.items as { issue: string }[]).map((e) => e.issue);
          check(JSON.stringify(histIssues) === JSON.stringify(["BRA-960"]), `ROTATE OK: B1 archives the moved entry in full (got ${JSON.stringify(histIssues)})`);
          const histEntry = (hist.items as { issue: string; notes: string }[])[0];
          check(histEntry.notes.length === 12500, `ROTATE OK: the archived entry's notes are intact (${histEntry.notes.length})`);
          check(
            (hist.rotation as { archived_count: number }).archived_count === 1,
            `ROTATE OK: the history rotation record names 1 archived entry`,
          );
        }
        const b1Notes = (b1.notes as string[]).join("\n");
        check(b1Notes.includes("[size-aware: 1 additional"), `ROTATE OK: B1 names the size-aware extra move (got ${JSON.stringify(b1.notes)})`);
        check(Array.isArray(b1AfterJson.rotations) && (b1AfterJson.rotations as unknown[]).length === 1, `ROTATE OK: B1 records the rotation in the file`);
      }

      // B2 — count-based unchanged: >5 landed entries where the
      // count-based plan already gets below the trigger.
      const b2Dir = path.join(WORKDIR, "b2");
      const b2Items: LandQueueEntry[] = [];
      for (let i = 0; i < 8; i++) {
        b2Items.push(entry("BRA-97" + i, 10 + i, String(i + 1).padStart(2, "0"), "landed", 5000));
      }
      const b2Path = writeQueue(b2Dir, topFor(b2Items));
      const b2Before = fileLength(b2Path);
      check(b2Before >= TRIGGER && b2Before < LAND_QUEUE_READ_MAX_BYTES, `ROTATE OK: B2 starts over the trigger and under the bound (${b2Before})`);
      const b2 = driveQueueRun("run-defect9-b2", caseInput(b2Path, path.join(WORKDIR, "b2-work")));
      check(b2 !== null, `ROTATE OK: B2 returns a report`);
      if (b2 !== null) {
        check(b2.verdict === "ordered", `ROTATE OK: B2 verdict is "ordered" (got ${JSON.stringify(b2.verdict)})`);
        const b2After = fileLength(b2Path);
        check(b2After < TRIGGER, `ROTATE OK: B2 lands below the trigger (${b2Before} → ${b2After})`);
        const b2AfterJson = JSON.parse(fs.readFileSync(b2Path, "utf8")) as Record<string, any>;
        const b2Issues = (b2AfterJson.items as { issue: string }[]).map((e) => e.issue);
        // orderQueueEntries writes landed by `order` ascending —
        // the kept 5 are orders 13–17.
        check(
          JSON.stringify(b2Issues) === JSON.stringify(["BRA-973", "BRA-974", "BRA-975", "BRA-976", "BRA-977"]),
          `ROTATE OK: B2 keeps exactly the 5 most recent landed (got ${JSON.stringify(b2Issues)})`,
        );
        const b2Notes = (b2.notes as string[]).join("\n");
        check(!b2Notes.includes("[size-aware"), `ROTATE OK: B2 has no size-aware extra move (got ${JSON.stringify(b2.notes)})`);
      }

      // B3 — refuse loudly: the bloat is in a non-landed entry.
      const b3Dir = path.join(WORKDIR, "b3");
      const b3Items: LandQueueEntry[] = [
        entry("BRA-980", 1, "10", "landed", 10),
        entry("BRA-981", 2, null, "paused", 40000),
      ];
      const b3Path = writeQueue(b3Dir, topFor(b3Items));
      const b3BeforeText = fs.readFileSync(b3Path, "utf8");
      const b3Before = b3BeforeText.length;
      check(b3Before >= TRIGGER && b3Before < LAND_QUEUE_READ_MAX_BYTES, `ROTATE OK: B3 starts over the trigger and under the bound (${b3Before})`);
      const b3 = driveQueueRun("run-defect9-b3", caseInput(b3Path, path.join(WORKDIR, "b3-work")));
      check(b3 !== null, `ROTATE OK: B3 returns a report`);
      if (b3 !== null) {
        check(b3.verdict === "failed", `ROTATE OK: B3 verdict is "failed" (got ${JSON.stringify(b3.verdict)})`);
        const b3Notes = (b3.notes as string[]).join("\n");
        check(b3Notes.includes("cannot be rotated below"), `ROTATE OK: B3 names that the rotation cannot help (got ${JSON.stringify(b3.notes)})`);
        check(fs.readFileSync(b3Path, "utf8") === b3BeforeText, `ROTATE OK: B3 writes nothing — the file is byte-identical`);
        check(!fs.existsSync(path.join(b3Dir, "land-queue-rotated-20261126T120000Z.json")), `ROTATE OK: B3 writes no history file`);
      }

      // B4 — dry-run + projection exactness: the dry-run names
      // the projected length, and it equals B1's written file
      // length (same fixture, same now).
      const b4Dir = path.join(WORKDIR, "b4");
      const b4Items: LandQueueEntry[] = [
        entry("BRA-960", 1, "10", "landed", 12500),
        entry("BRA-961", 2, "11", "landed", 12500),
        entry("BRA-962", 3, "12", "landed", 12500),
        entry("BRA-963", 4, null, "ready", 0),
      ];
      const b4Path = writeQueue(b4Dir, topFor(b4Items));
      const b4BeforeText = fs.readFileSync(b4Path, "utf8");
      const b4 = driveQueueRun("run-defect9-b4", caseInput(b4Path, path.join(WORKDIR, "b4-work"), { dryRun: true }));
      check(b4 !== null, `ROTATE OK: B4 returns a report`);
      if (b4 !== null) {
        check(b4.verdict === "dry-run", `ROTATE OK: B4 verdict is "dry-run" (got ${JSON.stringify(b4.verdict)})`);
        check(fs.readFileSync(b4Path, "utf8") === b4BeforeText, `ROTATE OK: B4 writes nothing — the file is byte-identical`);
        const b4Notes = (b4.notes as string[]).join("\n");
        const m = /projected (\d+) bytes/.exec(b4Notes);
        check(m !== null, `ROTATE OK: B4 names the projected length (got ${JSON.stringify(b4.notes)})`);
        if (m !== null) {
          const projected = Number(m[1]);
          const b1After = fileLength(path.join(WORKDIR, "b1", "land-queue.json"));
          check(
            projected === b1After,
            `ROTATE OK: the projection is exact — dry-run projected ${projected}, B1 wrote ${b1After}`,
          );
        }
        check(b4Notes.includes("[size-aware: 1 additional") || b4Notes.includes("size-aware: 1 additional"), `ROTATE OK: B4 names the size-aware extra move (got ${JSON.stringify(b4.notes)})`);
      }
    }
  } finally {
    await stopServer();
  }

  console.log(`\n${FAILURES.length === 0 ? "PASS" : "FAIL"} defect9 rotation (defect 9 — size-aware land-queue rotation; ${FAILURES.length} failures)`);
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
