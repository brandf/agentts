#!/usr/bin/env bun
/**
 * Tests for the triage workflow (Linear BRA-210).
 *
 * The backlog is ranked from BACKLOG.md (workflows/library/
 * triage.ts): the workflow reads the open list from the goal
 * dir's BACKLOG.md (headings + status — no Linear call anywhere
 * on the path), ranks it against BACKLOG.md's own file order in a
 * bun rank script (scripts/triage-rank.ts), and writes a dated
 * ranked queue JSON + a stable ranked-queue.json + a drift note
 * for the PM. GOAL.md's r2 order is dropped as an input to the
 * rank (step 3b still reads GOAL.md's parallel-work map as its
 * code-area vocabulary). It proposes order; it never changes
 * order, never files, never closes, never merges, never decides
 * acceptance.
 *
 *   A. The inventory check passes (suite-inventory.json agrees with
 *      run.sh's section definitions on slug + tier).
 *   B. `agentts check` passes on triage.ts (first-run gate).
 *   C. Pure unit checks: shellQuote, expandIssueRefs (ranges,
 *      slash lists, dedupe/order), parseLinearIssues (valid +
 *      malformed envelope/inner — LEGACY, the workflow no longer
 *      fetches from Linear), parseGoalOrder (the real GOAL.md
 *      shape — chain, supporting, parallel track, out of r2 — plus
 *      every missing part throws; still read by the daily feed),
 *      parseParallelWorkMap (valid + missing section),
 *      classifyDependency (dependency / blocks /
 *      decision-gated sentences), prioritySortValue,
 *      rankIssues (bucket precedence, sort order, duplicates, all
 *      four drift kinds, won't-fix — LEGACY, the workflow no
 *      longer ranks from Linear), renderDriftNote,
 *      parseFetchSummary, parseRankSummary (valid + malformed,
 *      drift/driftCount mismatch, driftTruncated),
 *      rankErrorMessage, parseRunStatus,
 *      linearListScript / triageRankScript / cancelCheckScript
 *      (shape), buildTriageReport (triaged / failed / dry-run,
 *      every failure named), the BACKLOG.md open list
 *      (backlogFilingStatus — every closure marker + fail-open,
 *      backlogFilingKey — no 48-char truncation collision,
 *      backlogPriorityValue, backlogDependencyOpen,
 *      rankBacklogIssues — bucket precedence, sort order,
 *      duplicates, unknown-code-area + uncertain-status drift,
 *      won't-fix), and the untriaged step (checkUntriaged):
 *      parseBacklogFilings, the "untriaged" definition
 *      (untriagedMissing — all three present = triaged, each of the
 *      three missing, one case each), marker idempotency (a marked
 *      filing is skipped on a second pass), the ripple rule (a new
 *      P0 bumps another P0 to P1, and the bumped item's rank changes
 *      in the record; no existing P0 → no bump; a non-P0 → no bump),
 *      the record shape (renderRetriageRecord — a verdict per item +
 *      whether the settled order changes), applyUntriagedResults
 *      (markers + record entry, anchor missing throws loudly,
 *      a second check finds nothing new), parseUntriagedSummary
 *      (valid + malformed), triageUntriagedScript (shape), the
 *      null-run guard (triageBacklog with run null/absent yields a
 *      failed report, never a throw), and buildTriageReport's
 *      untriaged fields (defaults + populated).
 *   D. Live runs through the CLI on direct against scratch trees
 *      (a fixture BACKLOG.md in a scratch goalDir; a fixture
 *      GOAL.md for step 3b; outputs to scratch paths, NEVER the
 *      real goal hidden files), asserting verdicts AND on-disk
 *      results: A happy path (verdict triaged, dated + stable
 *      queue JSON and drift note on disk matching the expected
 *      ranking — including a BACKLOG-only filing visible to
 *      triage — report counts match), B dry-run (verdict
 *      dry-run, output paths absent, BACKLOG.md unchanged),
 *      C BACKLOG.md missing (verdict failed, note names it,
 *      nothing written), D zero open filings (verdict failed),
 *      E GOAL.md missing (verdict failed — step 3b still needs
 *      its parallel-work map), F size regression (~1,200 open
 *      filings → verdict triaged, the rank summary's drift list
 *      truncated to the cap, the full list in the drift note),
 *      G owner missing (verdict failed), H cancelled run (verdict
 *      failed, nothing written), I duplicates (same title twice →
 *      queued once, report duplicates lists it), J wont-fix (run
 *      input wontFix parks the item with the reason recorded),
 *      K refusal after the cancel check ran reports
 *      cancelChecked true. The full acceptance run (a triage run
 *      on the LIVE BACKLOG.md reproducing the file order +
 *      flagging the known drift) is a separate script, not this
 *      test. The untriaged step's live cases (a fixture BACKLOG.md
 *      in the scratch goalDir): L happy path (a new filing
 *      triaged, marker + record entry on disk, verdicts in the
 *      record), M dry-run (counts computed, BACKLOG.md
 *      unchanged), N no BACKLOG.md (the rank refuses before the
 *      step runs — the step's skip is unreachable via the
 *      workflow), O two-pass (X1a/X1b: pass 2 picks up only the
 *      new filing, skips marked ones; a third pass with nothing
 *      new writes nothing), P order dispute (H2c: an untriaged
 *      dispute filing triggers a full re-triage — every filing
 *      gets a verdict, the record says why), Q cancelled run
 *      (verdict failed, BACKLOG.md unchanged — check-then-act).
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
 *   it runs this test; TMPDIR is set here when absent). There is
 *   no stub Linear CLI anymore — the workflow makes no Linear
 *   call, so no case needs one.
 * - Trap-stdout budget: exec-trap stdout caps at ~60KB (Quality probe:
 *   59,561 B passes, 64,111 B crashes). The rank trap returns only
 *   a one-line JSON summary (counts + top 5 + the first 50 drift
 *   entries + the truncated total). The full drift list lives in
 *   the drift-note file: measured on the real BACKLOG.md (Nov 29,
 *   2026) it is 266 entries / ~52KB — already close to the cap,
 *   and it grows with the file. Case F proves the cap holds at
 *   1,200 open filings: the summary stays ~8KB and the drift note
 *   carries the full list.
 * - The §D outputs go to scratch paths, NEVER the real goal hidden
 *   files; nothing in this test touches Linear or the live tree.
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-bra210a.ts
 *   (run.sh sets DQUICKTS when it runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import triageBacklog, {
  shellQuote,
  expandIssueRefs,
  parseLinearIssues,
  parseGoalOrder,
  parseParallelWorkMap,
  classifyDependency,
  prioritySortValue,
  rankIssues,
  renderDriftNote,
  parseFetchSummary,
  parseRankSummary,
  rankErrorMessage,
  parseRunStatus,
  linearListScript,
  triageRankScript,
  cancelCheckScript,
  buildTriageReport,
  parseBacklogFilings,
  backlogFilingStatus,
  backlogFilingStatusUncertain,
  backlogFilingKey,
  backlogPriorityValue,
  backlogDependencyOpen,
  rankBacklogIssues,
  TRIAGE_BACKLOG_DRIFT_MAX,
  untriagedMissing,
  disputesSettledOrder,
  checkUntriaged,
  triageUntriagedFilings,
  renderRetriageRecord,
  applyUntriagedResults,
  parseUntriagedSummary,
  triageUntriagedScript,
  filingSlug,
  assignCodeArea,
  TRIAGE_KNOWN_LIMIT,
  type LinearIssue,
  type GoalOrder,
  type CodeAreaEntry,
  type RankedQueue,
  type TriageInput,
} from "../workflows/library/triage";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const COPY_ROOT = path.resolve(ROOT, "..", "..");
const TRIAGE = path.join(ROOT, "workflows", "library", "triage.ts");
const WORKDIR = process.env.BRA210A_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bra210a-"));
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
/** The PM lead owns triage runs (brief: owner is the PM lead). */
const PM_OWNER = "eea685c3-230e-4c26-a286-b7ea60687c70";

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

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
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
    if (Date.now() > deadline) throw new Error("bra210a server did not come up");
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

/** Drive one triage input through the CLI (submit + queue run +
 * result) and return the parsed result JSON, or null on a CLI failure
 * (the failure is already recorded as a check). */
function driveRun(runId: string, input: unknown): Record<string, any> | null {
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const sub = cli([
    "run", TRIAGE,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", STATE_DIR,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
  ]);
  check(sub.rc === 0, `SUBMIT OK: CLI run exits 0 for ${runId} (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT OK: submit prints RUN ${runId} (got ${JSON.stringify(sub.out.slice(0, 120))})`);
  if (sub.rc !== 0) return null;
  const drive = cli(["queue", "run", "--state-dir", STATE_DIR, "--gates", "hold"]);
  check(drive.rc === 0, `DRIVE OK: queue run exits 0 for ${runId} (got ${drive.rc}: ${(drive.out + drive.err).slice(0, 300)})`);
  if (drive.rc !== 0) return null;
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

/** Fixture GOAL.md, shaped like the real one (same markers, same
 * constructs: en-dash range, slash lists, multi-id chain items, a
 * done-marked item, trailing supporting / parallel-track / out-of-r2
 * sentences, a parallel-work map with multi-group bullets). */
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

/** Fixture BACKLOG.md for the untriaged step (the PM triage step):
 * the anchor filing (the PM triage step itself), a triaged-as-filed
 * filing, an untriaged filing missing code area + rank (its
 * dependencies come from a sentence, its code area from a
 * backticked path, its rank from nowhere — unknown-with-reason),
 * and an already-marked filing, plus a non-filing "## Re-triage"
 * section the parser must ignore. */
const FIXTURE_BACKLOG = `## Unfiled: PM triage step — a standing check for incoming untriaged tasks (High)

- **Recorded:** Nov 22, ~09:28 PST, by the Director.
- **Parent:** BRA-216.
- **Code area:** workflows/library (PM loop / BRA-210 triage workflow).
- **Priority:** High, Work Tier 3, with the PM loop work.

## Unfiled: worker restart — the server restarts on a replacement (High)

- **Recorded:** Nov 22, ~08:20 PST, by the Program Management lead.
- **Parent:** BRA-245.
- **Code area:** workflows/library (the restart workflow).
- **Priority:** High, Work Tier 2 (a machine defect).

## Unfiled: new filing needs triage

- **Recorded:** Nov 29, ~00:00 PST, by the Director.
- **Source:** the new filing touches \`library/triage.ts\` and depends on BRA-245 for the restart mechanism. Priority: High, Work Tier 2.

## Unfiled: already marked filing (Medium)

- **Recorded:** Nov 28, ~10:00 PST, by the Program Management lead.
- **Parent:** BRA-210.
- **Code area:** workflows/library.
- **Priority:** Medium, Work Tier 4.
- **Marker:** pm-triage: already-marked-filing/2026-11-28.

## Re-triage (Nov 22, ~14:10 PST — the r2/r3 split)

- **Recorded:** Nov 22, ~14:10 PST, by the Program Management lead.
- The batch adds 13 Highs + 3 Mediums, no P0s — so no P0 is bumped to P1 (no P0 ripple).
`;

/** Fixture BACKLOG.md for the rank path: 15 open filings + 3
 * closed, mirroring the old case-A Linear open set (same buckets,
 * same order — open 15 / ready 10 / gated 1 / blocked 2 /
 * parked 2 — plus the PM triage step anchor filing the untriaged
 * step needs, which is blocked by its Parent BRA-216). The
 * BACKLOG-only filing is "parallel verification (BRA-155)": it
 * names no Linear issue and exists only here — case A proves
 * triage sees it. Only two filings carry a Code area bullet, so
 * the drift is 12 unknown-code-area entries. The three closed
 * filings prove the status rule excludes them — one per closure
 * shape: a **CLOSED bullet, a Status line naming FIXED and
 * LANDED, and "CLOSED as Done in Linear". */
const FIXTURE_BACKLOG_RANK = `## Unfiled: PM triage step — a standing check for incoming untriaged tasks (High)

- **Recorded:** Nov 22, ~09:28 PST, by the Director.
- **Parent:** BRA-216.
- **Code area:** workflows/library (PM loop / BRA-210 triage workflow).
- **Priority:** High, Work Tier 3, with the PM loop work.

## Unfiled: Quality-lead pilot (BRA-212)

- **Priority:** High, Work Tier 4.

## Unfiled: attribution + owner (BRA-211)

- **Priority:** Urgent, Work Tier 4.
- **Code area:** Workflows/library.

## Unfiled: triage workflow (BRA-210)

- **Priority:** High, Work Tier 4.
- **Code area:** Workflows/library.

## Unfiled: lead workflows library (BRA-216)

- **Priority:** High, Work Tier 4.

## Unfiled: long-lived workers (BRA-213)

- **Priority:** Medium, Work Tier 4.

## Unfiled: dispatch (BRA-176)

- **Priority:** High, Work Tier 4.

## Unfiled: GC (BRA-178)

- **Priority:** High, Work Tier 4.

## Unfiled: speculative prediction (BRA-157)

- **Priority:** Urgent, Work Tier 4.

## Unfiled: demo scenario (BRA-168)

- **Priority:** Low, Work Tier 4.

## Unfiled: parallel verification (BRA-155)

- **Priority:** Urgent, Work Tier 4.

## Unfiled: doc workflow (BRA-167)

- **Priority:** Medium, Work Tier 4.
- Decision-gated: awaiting Brandon's decision on the doc format.

## Unfiled: dynamic scheduler (BRA-160)

- **Priority:** High, Work Tier 4.
- Depends on BRA-211 for the owner field.

## Unfiled: named routing (BRA-50)

- **Priority:** Medium, Work Tier 4.
- Out of r2: Phase 3, r3.

## Unfiled: briefing cutover (BRA-124)

- **Priority:** Low, Work Tier 4.
- Parallel track: lands on its own gate, not r2.

## Unfiled: merge workflow (BRA-159)

- **Priority:** High, Work Tier 4.
- **CLOSED** Nov 19 (Meroki-verified): the merge workflow landed.

## Unfiled: worker-per-copy (BRA-156)

- **Priority:** High, Work Tier 4.
- **Status:** FIXED and LANDED with the BRA-210 merge (Nov 21).

## Unfiled: engine trap fix (BRA-129)

- **Priority:** High, Work Tier 4.
- **CLOSED as Done in Linear (Nov 19):** the trap fix landed.
`;

/** One canned Linear issue. */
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
/** The MCP envelope the linear CLI returns for list_issues. */
function envelope(issues: LinearIssue[]): string {
  return JSON.stringify({
    ok: true,
    result: { content: [{ text: JSON.stringify({ issues }), type: "text" }] },
  });
}

/** The case-A expected queue order (BACKLOG.md keys): the same
 * buckets and order as the old Linear open set — ready in file
 * order, then gated, then blocked, then parked — with counts open
 * 15 / ready 10 / gated 1 / blocked 2 / parked 2 and 12 drift
 * entries (all unknown-code-area). The anchor filing is blocked
 * (its Parent BRA-216 is open), first in the blocked bucket by
 * file position. */
const CASE_A_ORDER = [
  "backlog:quality-lead-pilot-bra-212",
  "backlog:attribution-owner-bra-211",
  "backlog:triage-workflow-bra-210",
  "backlog:lead-workflows-library-bra-216",
  "backlog:long-lived-workers-bra-213",
  "backlog:dispatch-bra-176",
  "backlog:gc-bra-178",
  "backlog:speculative-prediction-bra-157",
  "backlog:demo-scenario-bra-168",
  "backlog:parallel-verification-bra-155",
  "backlog:doc-workflow-bra-167",
  "backlog:pm-triage-step-a-standing-check-for-incoming-untriaged-tasks-high",
  "backlog:dynamic-scheduler-bra-160",
  "backlog:named-routing-bra-50",
  "backlog:briefing-cutover-bra-124",
];

/** Build a §D case dir: fixture GOAL.md (step 3b's map) + fixture
 * BACKLOG.md (the rank path's open list) + output paths + a triage
 * run input. No stub Linear CLI: the workflow makes no Linear
 * call, so the input carries no linearBin / limit — the run must
 * succeed without them. */
function buildCase(name: string): {
  dir: string;
  goalDir: string;
  queuePath: string;
  driftNotePath: string;
  stableQueuePath: string;
  workDir: string;
  input: Record<string, any>;
} {
  const dir = path.join(WORKDIR, "cases", name);
  fs.rmSync(dir, { recursive: true, force: true });
  const goalDir = path.join(dir, "goal");
  fs.mkdirSync(goalDir, { recursive: true });
  fs.writeFileSync(path.join(goalDir, "GOAL.md"), FIXTURE_GOAL);
  fs.writeFileSync(path.join(goalDir, "BACKLOG.md"), FIXTURE_BACKLOG_RANK);
  const queuePath = path.join(dir, "ranked-queue-2026-11-21.json");
  const driftNotePath = path.join(dir, "drift-note-2026-11-21.md");
  const stableQueuePath = path.join(dir, "ranked-queue.json");
  const workDir = path.join(dir, "work");
  const input: Record<string, any> = {
    project: { linearProject: "P-BRA-2", repo: COPY_ROOT, stateDir: STATE_DIR, roster: { pm: PM_OWNER, implementation: "3e85493f-f748-4bcd-bec6-94be9c25b282" }, thresholds: {} },
    run: {
      triageId: "BRA-210a-" + name,
      goalDir,
      queuePath,
      driftNotePath,
      stableQueuePath,
      workDir,
      bunPath: BUN,
    },
    launchedBy: "test-director",
    owner: PM_OWNER,
  };
  return { dir, goalDir, queuePath, driftNotePath, stableQueuePath, workDir, input };
}

/** Build a §D untriaged case dir: buildCase + a fixture BACKLOG.md
 * in the scratch goalDir. */
function buildUntriagedCase(name: string, backlogText: string): ReturnType<typeof buildCase> & { backlogPath: string } {
  const c = buildCase(name);
  const backlogPath = path.join(c.goalDir, "BACKLOG.md");
  fs.writeFileSync(backlogPath, backlogText);
  return { ...c, backlogPath };
}

/** Count occurrences of a literal substring (for marker/record
 * idempotency assertions). */
function countOccurrences(text: string, needle: string): number {
  let n = 0;
  let i = 0;
  for (;;) {
    const j = text.indexOf(needle, i);
    if (j < 0) return n;
    n++;
    i = j + needle.length;
  }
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
    }

    // --------------------------------------------- §B agentts check
    console.log("\n=== §B agentts check ===");
    {
      const r = cli(["check", TRIAGE, "--state-dir", STATE_DIR]);
      check(r.rc === 0, `CHECK OK: agentts check exits 0 on triage.ts (got ${r.rc}: ${(r.out + r.err).slice(0, 200)})`);
      check(r.out.includes("CHECK OK"), `CHECK OK: check prints CHECK OK (got ${JSON.stringify(r.out.slice(0, 160))})`);
      check(r.out.includes("triageBacklog(TriageInput)"), `CHECK OK: entry is triageBacklog(TriageInput) (got ${JSON.stringify(r.out.slice(0, 160))})`);
    }

    // --------------------------------------------- §C pure unit checks
    console.log("\n=== §C pure unit checks ===");
    {
      // shellQuote: plain, and a single quote closes + reopens.
      check(shellQuote("abc") === "'abc'", `QUOTE OK: plain string quoted (got ${shellQuote("abc")})`);
      check(shellQuote("a'b") === "'a'\\''b'", `QUOTE OK: single quote escaped (got ${shellQuote("a'b")})`);
      check(shellQuote("") === "''", `QUOTE OK: empty string quoted`);

      // expandIssueRefs: en-dash + hyphen ranges, slash lists,
      // plain ids, first-appearance order, deduped.
      check(
        JSON.stringify(expandIssueRefs("BRA-148–153")) === JSON.stringify(["BRA-148", "BRA-149", "BRA-150", "BRA-151", "BRA-152", "BRA-153"]),
        `REFS OK: en-dash range expands (got ${JSON.stringify(expandIssueRefs("BRA-148–153"))})`,
      );
      check(
        JSON.stringify(expandIssueRefs("BRA-148-153")) === JSON.stringify(["BRA-148", "BRA-149", "BRA-150", "BRA-151", "BRA-152", "BRA-153"]),
        `REFS OK: hyphen range expands`,
      );
      check(
        JSON.stringify(expandIssueRefs("BRA-134/135/136")) === JSON.stringify(["BRA-134", "BRA-135", "BRA-136"]),
        `REFS OK: slash list expands (got ${JSON.stringify(expandIssueRefs("BRA-134/135/136"))})`,
      );
      check(
        JSON.stringify(expandIssueRefs("see BRA-211 and BRA-210, then BRA-211 again")) === JSON.stringify(["BRA-211", "BRA-210"]),
        `REFS OK: plain ids deduped in first-appearance order`,
      );
      check(expandIssueRefs("no refs here").length === 0, `REFS OK: no refs is empty`);
      check(
        JSON.stringify(expandIssueRefs("BRA-161/169/170")) === JSON.stringify(["BRA-161", "BRA-169", "BRA-170"]),
        `REFS OK: out-of-r2 slash list expands`,
      );

      // parseLinearIssues: valid, then every malformation throws loudly.
      const goodIssues = [iss("BRA-211", "attribution", "backlog", 1, "Urgent", "desc")];
      const parsed = parseLinearIssues(envelope(goodIssues));
      check(parsed.length === 1 && parsed[0].id === "BRA-211", `PARSE OK: one issue parses (got ${parsed.length})`);
      check(parsed[0].priority?.value === 1 && parsed[0].priority?.name === "Urgent", `PARSE OK: priority parses`);
      check(parsed[0].description === "desc", `PARSE OK: description parses`);
      check(parseLinearIssues(envelope([])).length === 0, `PARSE OK: empty issues list parses`);
      const nullPrio = parseLinearIssues(
        JSON.stringify({ ok: true, result: { content: [{ text: JSON.stringify({ issues: [{ id: "BRA-1", title: "t", statusType: "backlog", priority: null }] }), type: "text" }] } }),
      );
      check(nullPrio[0].priority === null, `PARSE OK: null priority parses as null`);
      let threw = false;
      try {
        parseLinearIssues("{not json");
      } catch (e) {
        threw = /not valid JSON/.test((e as Error).message);
      }
      check(threw, `PARSE OK: non-JSON envelope throws loudly`);
      threw = false;
      try {
        parseLinearIssues(JSON.stringify(["an", "array"]));
      } catch (e) {
        threw = /not a JSON object/.test((e as Error).message);
      }
      check(threw, `PARSE OK: array envelope throws loudly`);
      threw = false;
      try {
        parseLinearIssues(JSON.stringify({ ok: true }));
      } catch (e) {
        threw = /no result object/.test((e as Error).message);
      }
      check(threw, `PARSE OK: envelope without result throws loudly`);
      threw = false;
      try {
        parseLinearIssues(JSON.stringify({ ok: true, result: { content: [] } }));
      } catch (e) {
        threw = /no content block/.test((e as Error).message);
      }
      check(threw, `PARSE OK: envelope without content throws loudly`);
      threw = false;
      try {
        parseLinearIssues(JSON.stringify({ ok: true, result: { content: [{ text: "{not json", type: "text" }] } }));
      } catch (e) {
        threw = /issues JSON is not valid JSON/.test((e as Error).message);
      }
      check(threw, `PARSE OK: unparsable inner JSON throws loudly`);
      threw = false;
      try {
        parseLinearIssues(JSON.stringify({ ok: true, result: { content: [{ text: JSON.stringify({ noIssues: [] }), type: "text" }] } }));
      } catch (e) {
        threw = /no issues array/.test((e as Error).message);
      }
      check(threw, `PARSE OK: inner JSON without issues throws loudly`);
      threw = false;
      try {
        parseLinearIssues(JSON.stringify({ ok: true, result: { content: [{ text: JSON.stringify({ issues: [{ title: "t", statusType: "backlog" }] }), type: "text" }] } }));
      } catch (e) {
        threw = /has no id string/.test((e as Error).message);
      }
      check(threw, `PARSE OK: issue without id throws loudly`);

      // parseGoalOrder: the fixture (real GOAL.md shape).
      const goal = parseGoalOrder(FIXTURE_GOAL);
      check(goal.ordered.length === 10, `GOAL OK: ten chain items (got ${goal.ordered.length})`);
      check(JSON.stringify(goal.ordered[0].ids) === JSON.stringify(["BRA-156"]) && goal.ordered[0].done === true, `GOAL OK: item 1 is [BRA-156] done`);
      check(JSON.stringify(goal.ordered[1].ids) === JSON.stringify(["BRA-212"]), `GOAL OK: item 2 is [BRA-212] only — the "(completes on the BRA-159 acceptance run)" parenthetical is a note, not a listing (got ${JSON.stringify(goal.ordered[1].ids)})`);
      check(JSON.stringify(goal.ordered[2].ids) === JSON.stringify(["BRA-159"]), `GOAL OK: item 3 is [BRA-159]`);
      check(JSON.stringify(goal.ordered[4].ids) === JSON.stringify(["BRA-216", "BRA-210"]), `GOAL OK: item 5 is [BRA-216, BRA-210] (got ${JSON.stringify(goal.ordered[4].ids)})`);
      check(JSON.stringify(goal.ordered[5].ids) === JSON.stringify(["BRA-160", "BRA-213"]), `GOAL OK: item 6 is [BRA-160, BRA-213]`);
      check(JSON.stringify(goal.ordered[6].ids) === JSON.stringify(["BRA-176", "BRA-178"]), `GOAL OK: item 7 is [BRA-176, BRA-178]`);
      check(goal.ordered[1].done === false && goal.ordered[2].done === false, `GOAL OK: items 2-3 are not done-marked`);
      check(
        JSON.stringify(goal.supporting) === JSON.stringify(["BRA-154", "BRA-134", "BRA-135", "BRA-136", "BRA-163", "BRA-177", "BRA-148", "BRA-149", "BRA-150", "BRA-151", "BRA-152", "BRA-153"]),
        `GOAL OK: supporting expands slash + range (got ${JSON.stringify(goal.supporting)})`,
      );
      check(JSON.stringify(goal.parallelTrack) === JSON.stringify(["BRA-111", "BRA-124"]), `GOAL OK: parallel track is [BRA-111, BRA-124]`);
      check(JSON.stringify(goal.outOfR2) === JSON.stringify(["BRA-50", "BRA-161", "BRA-169", "BRA-170", "BRA-51"]), `GOAL OK: out of r2 expands the slash list (got ${JSON.stringify(goal.outOfR2)})`);
      threw = false;
      try {
        parseGoalOrder("# Goal\n\nNo order here.\n");
      } catch (e) {
        threw = /no r2 priority order section/.test((e as Error).message);
      }
      check(threw, `GOAL OK: missing order section throws loudly`);
      threw = false;
      try {
        parseGoalOrder("- **r2 priority order:**\n  1. BRA-156 done.\n");
      } catch (e) {
        threw = /missing its supporting \/ parallel-track \/ out-of-r2 parts/.test((e as Error).message);
      }
      check(threw, `GOAL OK: missing trailing parts throws loudly`);
      threw = false;
      try {
        parseGoalOrder("- **r2 priority order:**\n  1. BRA-156 done. Supporting fixes BRA-154 fold in. Parallel track: BRA-111. Out of r2: BRA-50.\n");
      } catch (e) {
        threw = /no parenthesized issue list/.test((e as Error).message);
      }
      check(threw, `GOAL OK: supporting fixes without a parenthesized list throws loudly`);
      check(!goal.supporting.includes("BRA-155"), `GOAL OK: the BRA-155 closure sentence is not a supporting listing (BRA-155 stays unslotted)`);

      // parseParallelWorkMap: valid + missing section.
      const codeMap = parseParallelWorkMap(FIXTURE_GOAL);
      check(codeMap["BRA-211"]?.area === "Workflows/library", `MAP OK: BRA-211 area (got ${codeMap["BRA-211"]?.area})`);
      check(JSON.stringify(codeMap["BRA-211"]?.files) === JSON.stringify(["library/triage.ts"]), `MAP OK: BRA-211 files`);
      check(codeMap["BRA-210"]?.area === "Workflows/library", `MAP OK: BRA-210 shares the group area`);
      check(codeMap["BRA-138"]?.files?.includes("plan-driven-work.ts") === true, `MAP OK: BRA-138 files from its group parenthetical`);
      check(codeMap["BRA-129"]?.area === "Engine", `MAP OK: BRA-129 area Engine`);
      check(codeMap["BRA-133"]?.files?.includes("src/agentts-worker.ts") === true, `MAP OK: BRA-133 files`);
      check(codeMap["BRA-999"] === undefined, `MAP OK: unmapped issue is absent`);
      threw = false;
      try {
        parseParallelWorkMap("# Goal\n\nNo map here.\n");
      } catch (e) {
        threw = /no parallel-work map section/.test((e as Error).message);
      }
      check(threw, `MAP OK: missing map section throws loudly`);

      // classifyDependency: sentence-level rules.
      const c1 = classifyDependency("Depends on BRA-211 for the owner field.");
      check(JSON.stringify(c1.dependencies) === JSON.stringify(["BRA-211"]) && c1.blocks.length === 0 && !c1.decisionGated, `CLASSIFY OK: depends-on names a dependency`);
      const c2 = classifyDependency("This unblocks BRA-160 and gates BRA-157.");
      check(JSON.stringify(c2.blocks) === JSON.stringify(["BRA-160", "BRA-157"]) && c2.dependencies.length === 0, `CLASSIFY OK: unblocks/gates name blocked items (got ${JSON.stringify(c2.blocks)})`);
      const c3 = classifyDependency("Decision-gated: awaiting Brandon's decision on the doc format.");
      check(c3.decisionGated === true && c3.dependencies.length === 0, `CLASSIFY OK: decision-gated flagged`);
      const c4 = classifyDependency("Blocked by BRA-213. Needs BRA-210.");
      check(JSON.stringify(c4.dependencies) === JSON.stringify(["BRA-213", "BRA-210"]), `CLASSIFY OK: two sentences, two dependencies (got ${JSON.stringify(c4.dependencies)})`);
      const c5 = classifyDependency("Plain description, no references.");
      check(c5.dependencies.length === 0 && c5.blocks.length === 0 && !c5.decisionGated, `CLASSIFY OK: no refs is empty`);

      // prioritySortValue: None/0 sorts last.
      check(prioritySortValue(null) === 5, `PRIO OK: null sorts as 5`);
      check(prioritySortValue({ value: 0, name: "None" }) === 5, `PRIO OK: None sorts as 5`);
      check(prioritySortValue({ value: 1, name: "Urgent" }) === 1, `PRIO OK: Urgent sorts as 1`);

      // rankIssues: bucket precedence + sort + drift + duplicates +
      // won't-fix, on a small set.
      const small = rankIssues({
        issues: [
          iss("BRA-211", "attribution", "backlog", 1, "Urgent"),
          iss("BRA-160", "scheduler", "backlog", 2, "High", "Depends on BRA-211."),
          iss("BRA-167", "docs", "backlog", 3, "Medium", "Decision-gated: awaiting Brandon's call."),
          iss("BRA-50", "routing", "backlog", 3, "Medium"),
          iss("BRA-155", "verify", "backlog", 1, "Urgent"),
          iss("BRA-211", "attribution dup", "backlog", 1, "Urgent"),
        ],
        goal,
        codeMap,
      });
      check(small.open === 6, `RANK OK: open counts the duplicate (got ${small.open})`);
      check(JSON.stringify(small.duplicates) === JSON.stringify(["BRA-211"]), `RANK OK: duplicate recorded (got ${JSON.stringify(small.duplicates)})`);
      check(
        JSON.stringify(small.items.map((i) => i.issueId)) === JSON.stringify(["BRA-211", "BRA-155", "BRA-167", "BRA-160", "BRA-50"]),
        `RANK OK: queue order is ready/gated/blocked/parked (got ${JSON.stringify(small.items.map((i) => i.issueId))})`,
      );
      check(small.items[0].bucket === "ready" && small.items[2].bucket === "gated-but-speculable" && small.items[3].bucket === "blocked" && small.items[4].bucket === "parked", `RANK OK: buckets are ready/gated/blocked/parked`);
      check(small.items[3].dependencies.includes("BRA-211"), `RANK OK: blocked item carries its dependency`);
      check(small.items[2].decisionGated === true, `RANK OK: gated item is decision-gated`);
      check(small.drift.some((d) => d.kind === "unslotted" && d.issueId === "BRA-155"), `RANK OK: unslotted drift for BRA-155`);
      check(small.drift.some((d) => d.kind === "unknown-code-area" && d.issueId === "BRA-160"), `RANK OK: unknown-code-area drift for BRA-160`);
      check(!small.drift.some((d) => d.kind === "unknown-code-area" && d.issueId === "BRA-211"), `RANK OK: BRA-211 has a known code area, no drift`);
      const wf = rankIssues({
        issues: [iss("BRA-155", "verify", "backlog", 1, "Urgent")],
        goal,
        codeMap,
        wontFix: [{ issueId: "BRA-155", reason: "superseded by BRA-213" }],
      });
      check(wf.items[0].bucket === "parked" && wf.items[0].notes.some((n) => n.includes("won't-fix: superseded by BRA-213")), `RANK OK: wont-fix parks with its reason (got ${JSON.stringify(wf.items[0].notes)})`);
      check(wf.items[0].notes.includes("not in the GOAL.md r2 order"), `RANK OK: wont-fix item still notes it is unslotted`);

      // renderDriftNote: proposes, never decides.
      const note = renderDriftNote({
        triageId: "BRA-210a-test",
        generatedAt: "2026-11-21T00:00:00.000Z",
        drift: [
          { kind: "unslotted", issueId: "BRA-155", detail: "not in the GOAL.md r2 order" },
          { kind: "stale-state", issueId: "BRA-159", detail: "GOAL.md lists it in flight, Linear shows it closed" },
        ],
        counts: { open: 14, ready: 10, gatedButSpeculable: 1, blocked: 1, parked: 2, duplicates: 0, wontFix: 0 },
      });
      check(note.includes("# Triage drift note — BRA-210a-test"), `NOTE OK: note carries the triage id`);
      check(note.includes("Triage proposes order changes; it never makes them. The PM decides."), `NOTE OK: note states it proposes, never decides`);
      check(note.includes("**BRA-155**") && note.includes("**BRA-159**"), `NOTE OK: note lists both drift issues`);
      check(note.includes("## Unslotted") && note.includes("## Stale state"), `NOTE OK: note has both sections`);
      const emptyNote = renderDriftNote({
        triageId: "BRA-210a-test",
        generatedAt: "2026-11-21T00:00:00.000Z",
        drift: [],
        counts: { open: 0, ready: 0, gatedButSpeculable: 0, blocked: 0, parked: 0, duplicates: 0, wontFix: 0 },
      });
      check(emptyNote.includes("No drift vs the GOAL.md order."), `NOTE OK: empty drift says so`);

      // parseFetchSummary: valid + malformed.
      check(JSON.stringify(parseFetchSummary("FETCHED 61 123456\n")) === JSON.stringify({ count: 61, bytes: 123456 }), `FETCH OK: FETCHED line parses`);
      threw = false;
      try {
        parseFetchSummary("garbage\n");
      } catch (e) {
        threw = /not a FETCHED line/.test((e as Error).message);
      }
      check(threw, `FETCH OK: non-FETCHED line throws loudly`);

      // parseRankSummary: valid + malformed + drift mismatch.
      const goodSummary = JSON.stringify({
        ok: true,
        open: 14,
        counts: { open: 14, ready: 10, gatedButSpeculable: 1, blocked: 1, parked: 2, duplicates: 0, wontFix: 0 },
        driftCount: 1,
        drift: [{ kind: "unslotted", issueId: "BRA-155", detail: "not in the GOAL.md r2 order" }],
        duplicates: [],
        queuePath: "/q.json",
        driftNotePath: "/d.md",
        stableQueuePath: "/s.json",
        bytesWritten: 1234,
        top: ["BRA-212", "BRA-211"],
      });
      const rs = parseRankSummary(goodSummary + "\n");
      check(rs.open === 14 && rs.drift.length === 1 && rs.drift[0].issueId === "BRA-155" && rs.top[0] === "BRA-212", `RANK-SUMMARY OK: valid summary parses with drift + top`);
      threw = false;
      try {
        parseRankSummary("{not json");
      } catch (e) {
        threw = /not valid JSON/.test((e as Error).message);
      }
      check(threw, `RANK-SUMMARY OK: non-JSON summary throws loudly`);
      threw = false;
      try {
        parseRankSummary(JSON.stringify({ ok: false }));
      } catch (e) {
        threw = /not ok/.test((e as Error).message);
      }
      check(threw, `RANK-SUMMARY OK: not-ok summary throws loudly`);
      threw = false;
      try {
        parseRankSummary(JSON.stringify({ ok: true, open: 1, counts: { open: 1, ready: 1, gatedButSpeculable: 0, blocked: 0, parked: 0, duplicates: 0, wontFix: 0 }, driftCount: 2, drift: [{ kind: "unslotted", issueId: "BRA-1", detail: "d" }], duplicates: [], queuePath: "q", driftNotePath: "d", stableQueuePath: "s", bytesWritten: 1, top: [] }));
      } catch (e) {
        threw = /does not match drift length/.test((e as Error).message);
      }
      check(threw, `RANK-SUMMARY OK: driftCount mismatch throws loudly`);
      threw = false;
      try {
        parseRankSummary(JSON.stringify({ ok: true, open: 1, counts: { open: 1, ready: 1, gatedButSpeculable: 0, blocked: 0, parked: 0, duplicates: 0, wontFix: 0 }, driftCount: 1, drift: [{ kind: "bogus", issueId: "BRA-1", detail: "d" }], duplicates: [], queuePath: "q", driftNotePath: "d", stableQueuePath: "s", bytesWritten: 1, top: [] }));
      } catch (e) {
        threw = /drift entry is malformed/.test((e as Error).message);
      }
      check(threw, `RANK-SUMMARY OK: malformed drift entry throws loudly`);

      // parseRankSummary: driftTruncated (absent defaults 0;
      // present carries through; drift + truncated must equal
      // driftCount).
      const truncSummary = JSON.parse(goodSummary) as Record<string, unknown>;
      truncSummary.driftTruncated = 5;
      truncSummary.driftCount = 6;
      const rsTrunc = parseRankSummary(JSON.stringify(truncSummary) + "\n");
      check(rsTrunc.driftTruncated === 5 && rsTrunc.drift.length === 1, `RANK-SUMMARY OK: driftTruncated carries through (drift 1 of 6)`);
      const rsNoTrunc = parseRankSummary(goodSummary + "\n");
      check(rsNoTrunc.driftTruncated === 0, `RANK-SUMMARY OK: absent driftTruncated defaults to 0`);
      threw = false;
      try {
        const badTrunc = JSON.parse(goodSummary) as Record<string, unknown>;
        badTrunc.driftTruncated = 5;
        badTrunc.driftCount = 2;
        parseRankSummary(JSON.stringify(badTrunc));
      } catch (e) {
        threw = /does not match drift length/.test((e as Error).message);
      }
      check(threw, `RANK-SUMMARY OK: drift + truncated not matching driftCount throws loudly`);

      // rankErrorMessage: error JSON yields its message, else raw text.
      check(rankErrorMessage(JSON.stringify({ error: "goal-missing", message: "GOAL.md not found: /x" })) === "GOAL.md not found: /x", `RANK-ERR OK: error JSON yields its message`);
      check(rankErrorMessage("  raw text  \n") === "raw text", `RANK-ERR OK: non-JSON falls back to raw text`);

      // parseRunStatus: valid + malformed.
      check(parseRunStatus("STATUS cancelled\n") === "cancelled", `STATUS OK: STATUS line parses`);
      threw = false;
      try {
        parseRunStatus("garbage\n");
      } catch (e) {
        threw = /not a STATUS line/.test((e as Error).message);
      }
      check(threw, `STATUS OK: non-STATUS line throws loudly`);

      // Script builders: shape only (the §D cases drive them).
      const listScript = linearListScript({ linearBin: "/opt/hatch/bin/linear", project: "P-BRA-2", limit: 200, outFile: "/w/issues.json", errFile: "/w/issues.err" });
      check(listScript.includes("call-tool --name list_issues --arguments-json"), `SCRIPT OK: fetch script calls list_issues with --arguments-json`);
      check(listScript.includes("\"project\":\"P-BRA-2\"") && listScript.includes("\"limit\":200"), `SCRIPT OK: fetch script passes project + limit`);
      check(listScript.includes("FETCHED %d %d"), `SCRIPT OK: fetch script prints a FETCHED line`);
      check(listScript.includes("PARSE-ERROR"), `SCRIPT OK: fetch script reports unparsable output as exit 2`);
      const rankScript = triageRankScript({
        bunPath: BUN, scriptPath: "/r/scripts/triage-rank.ts", backlogFile: "/g/BACKLOG.md",
        queuePath: "/o/q.json", driftNotePath: "/o/d.md", stableQueuePath: "/o/s.json",
        triageId: "T-1", source: "backlog", wontFixJson: "[]", dryRun: false,
      });
      check(rankScript.includes("scripts/triage-rank.ts") && rankScript.includes("--backlog") && rankScript.includes("--wont-fix"), `SCRIPT OK: rank script invokes triage-rank.ts with its flags`);
      check(!rankScript.includes("--issues") && !rankScript.includes("--goal"), `SCRIPT OK: rank script takes no --issues / --goal — no Linear call, no GOAL.md order on the rank path`);
      check(!rankScript.includes("--dry-run"), `SCRIPT OK: rank script omits --dry-run when false`);
      check(triageRankScript({ bunPath: BUN, scriptPath: "/r/scripts/triage-rank.ts", backlogFile: "/g/B", queuePath: "/q", driftNotePath: "/d", stableQueuePath: "/s", triageId: "T", source: "s", wontFixJson: "[]", dryRun: true }).includes("--dry-run"), `SCRIPT OK: rank script adds --dry-run when true`);
      const cancelScript = cancelCheckScript("/state", "run-1");
      check(cancelScript.includes("queue.json") && cancelScript.includes("STATUS ") && cancelScript.includes("run-1"), `SCRIPT OK: cancel script reads queue.json and prints STATUS`);
      check(cancelScript.includes("SystemExit(2)") && cancelScript.includes("SystemExit(3)"), `SCRIPT OK: cancel script has the no-entry (2) + missing-file (3) exits`);

      // buildTriageReport: verdicts + known limit + failures named.
      const baseReport = {
        triageId: "T-1", owner: PM_OWNER, launchedBy: "d", cancelChecked: true, cancelled: false, open: 14,
        counts: { open: 14, ready: 10, gatedButSpeculable: 1, blocked: 1, parked: 2, duplicates: 0, wontFix: 0 } as RankedQueue["counts"],
        queuePath: "/q", driftNotePath: "/d", stableQueuePath: "/s", drift: [], duplicates: [], wontFix: [],
      };
      const rTriaged = buildTriageReport({ ...baseReport, verdict: "triaged", dryRun: false });
      check(rTriaged.verdict === "triaged" && rTriaged.knownLimit === TRIAGE_KNOWN_LIMIT, `REPORT OK: triaged report carries the known limit verbatim`);
      const rDry = buildTriageReport({ ...baseReport, verdict: "dry-run", dryRun: true });
      check(rDry.verdict === "dry-run" && rDry.dryRun === true, `REPORT OK: dry-run report`);
      const rFailed = buildTriageReport({ ...baseReport, verdict: "failed", dryRun: false, extraNotes: ["linear CLI failed: boom"] });
      check(rFailed.verdict === "failed" && rFailed.notes[0] === "linear CLI failed: boom", `REPORT OK: failed report names the failure first`);
      const rCancelled = buildTriageReport({ ...baseReport, verdict: "failed", dryRun: false, cancelled: true });
      check(rCancelled.cancelled === true && rCancelled.notes.some((n) => /run cancelled/.test(n)), `REPORT OK: cancelled report says the run was cancelled`);

      // The BACKLOG.md open list (rankBacklogIssues): status,
      // keys, priority, dependencies, buckets, sort, drift.
      const rankFilings = parseBacklogFilings(FIXTURE_BACKLOG_RANK);
      check(rankFilings.length === 18, `BACKLOG-RANK OK: eighteen filings parse (got ${rankFilings.length})`);
      check(backlogFilingStatus(rankFilings[0]) === "open", `BACKLOG-RANK OK: an unmarked filing is open`);
      check(backlogFilingStatus(rankFilings[15]) === "closed", `BACKLOG-RANK OK: a **CLOSED bullet closes`);
      check(backlogFilingStatus(rankFilings[16]) === "closed", `BACKLOG-RANK OK: a Status line naming FIXED and LANDED closes`);
      check(backlogFilingStatus(rankFilings[17]) === "closed", `BACKLOG-RANK OK: CLOSED as Done in Linear closes`);
      // A closure note about ANOTHER filing does not close this one
      // — the real BACKLOG.md has three filings that cite "(defect
      // 3, closed as accepted)" and all three are still open, and
      // twelve that mention a lowercase "landed Nov" about another
      // item's landing. Both stay open (fail-open) and neither
      // flags uncertain-status: the closure vocabulary is
      // case-sensitive on purpose.
      const defect3RefFiling = parseBacklogFilings(`## Unfiled: worker-server restart does not resume (Medium)\n\n- **Recorded:** Nov 25, by the Director.\n- **Code area:** Workflows/library.\n- **Distinction from defect 3 (closed as accepted, Brandon Nov 26):** defect 3 accepted the self-restarts; this filing is a different defect.\n`)[0];
      check(backlogFilingStatus(defect3RefFiling) === "open", `BACKLOG-RANK OK: a "(defect 3, closed as accepted)" citation does not close the citing filing`);
      check(backlogFilingStatusUncertain(defect3RefFiling) === false, `BACKLOG-RANK OK: the lowercase citation does not flag uncertain-status either`);
      const landedProseFiling = parseBacklogFilings(`## Unfiled: role-loop follow-ups (Medium)\n\n- **Recorded:** Nov 22, by the Director.\n- **Code area:** Workflows/library.\n- The generic role-loop skeleton already landed Nov 21; this filing lists the follow-ups that are still open.\n`)[0];
      check(backlogFilingStatus(landedProseFiling) === "open", `BACKLOG-RANK OK: lowercase "landed Nov" prose about another item does not close`);
      check(backlogFilingStatusUncertain(landedProseFiling) === false, `BACKLOG-RANK OK: the lowercase prose does not flag uncertain-status either`);
      check(backlogFilingStatusUncertain(rankFilings[0]) === false, `BACKLOG-RANK OK: a filing with no closure words is not uncertain`);
      // Fail-open: a filing that mentions LANDED about the close
      // check stays open and is flagged uncertain, not closed.
      const proseFiling = parseBacklogFilings(
        "## Unfiled: close-check procedure\n\n- **Source:** update GOAL.md with the LANDED entry and the new baseline.\n- **Priority:** High.\n",
      )[0];
      check(backlogFilingStatus(proseFiling) === "open", `BACKLOG-RANK OK: a passing LANDED mention does not close`);
      check(backlogFilingStatusUncertain(proseFiling) === true, `BACKLOG-RANK OK: the passing mention flags uncertain-status`);
      // Keys: full slugs, no 48-char truncation — the four real
      // filings sharing that prefix get distinct keys.
      check(
        backlogFilingKey("return a failed report instead of throwing on a non-object input in `recoverDirector`") !==
          backlogFilingKey("return a failed report instead of throwing on a non-object input in `escalateVerificationDispute`"),
        `BACKLOG-RANK OK: long titles with a shared prefix get distinct keys`,
      );
      check(backlogFilingKey("Quality-lead pilot (BRA-212)") === "backlog:quality-lead-pilot-bra-212", `BACKLOG-RANK OK: key shape (got ${backlogFilingKey("Quality-lead pilot (BRA-212)")})`);
      check(backlogPriorityValue("P0") === 0 && backlogPriorityValue("Urgent") === 1 && backlogPriorityValue(null) === 5, `BACKLOG-RANK OK: priority values`);
      // Dependencies resolve by subject (heading / Parent bullet),
      // not by passing mention.
      const openRankFilings = rankFilings.filter((f) => backlogFilingStatus(f) === "open");
      check(backlogDependencyOpen("BRA-211", openRankFilings, rankFilings[12]) === true, `BACKLOG-RANK OK: BRA-211 is open — the attribution filing carries it as its subject`);
      check(backlogDependencyOpen("BRA-999", openRankFilings, rankFilings[12]) === false, `BACKLOG-RANK OK: an id no filing carries as subject is not open`);
      const rankedBacklog = rankBacklogIssues({ filings: rankFilings });
      check(rankedBacklog.open === 15 && rankedBacklog.closed === 3, `BACKLOG-RANK OK: open 15 / closed 3 (got ${rankedBacklog.open}/${rankedBacklog.closed})`);
      check(JSON.stringify(rankedBacklog.items.map((i) => i.issueId)) === JSON.stringify(CASE_A_ORDER), `BACKLOG-RANK OK: queue order is the file order within buckets`);
      check(
        JSON.stringify([
          rankedBacklog.items.filter((i) => i.bucket === "ready").length,
          rankedBacklog.items.filter((i) => i.bucket === "gated-but-speculable").length,
          rankedBacklog.items.filter((i) => i.bucket === "blocked").length,
          rankedBacklog.items.filter((i) => i.bucket === "parked").length,
        ]) === JSON.stringify([10, 1, 2, 2]),
        `BACKLOG-RANK OK: buckets 10/1/2/2`,
      );
      check(rankedBacklog.drift.length === 12 && rankedBacklog.drift.every((d) => d.kind === "unknown-code-area"), `BACKLOG-RANK OK: drift is 12 unknown-code-area (got ${rankedBacklog.drift.length})`);
      const byKey: Record<string, any> = {};
      for (const item of rankedBacklog.items) byKey[item.issueId] = item;
      check(byKey["backlog:attribution-owner-bra-211"].codeArea === "Workflows/library" && JSON.stringify(byKey["backlog:attribution-owner-bra-211"].files) === JSON.stringify([]), `BACKLOG-RANK OK: code area from the filing's own bullet, files empty — never invented`);
      check(byKey["backlog:pm-triage-step-a-standing-check-for-incoming-untriaged-tasks-high"].bucket === "blocked" && JSON.stringify(byKey["backlog:pm-triage-step-a-standing-check-for-incoming-untriaged-tasks-high"].dependencies) === JSON.stringify(["BRA-216"]), `BACKLOG-RANK OK: the anchor filing is blocked by its Parent BRA-216`);
      check(byKey["backlog:dynamic-scheduler-bra-160"].bucket === "blocked" && JSON.stringify(byKey["backlog:dynamic-scheduler-bra-160"].dependencies) === JSON.stringify(["BRA-211"]), `BACKLOG-RANK OK: BRA-160 is blocked by BRA-211`);
      check(byKey["backlog:doc-workflow-bra-167"].bucket === "gated-but-speculable" && byKey["backlog:doc-workflow-bra-167"].decisionGated === true, `BACKLOG-RANK OK: BRA-167 is gated-but-speculable`);
      check(byKey["backlog:named-routing-bra-50"].bucket === "parked" && byKey["backlog:named-routing-bra-50"].notes.includes("out of r2"), `BACKLOG-RANK OK: BRA-50 is parked as out of r2`);
      check(byKey["backlog:parallel-verification-bra-155"].notes.includes("unknown code area"), `BACKLOG-RANK OK: the BACKLOG-only filing notes its unknown code area`);
      // Duplicates: same title twice → queued once.
      const dupRanked = rankBacklogIssues({ filings: [...rankFilings, rankFilings[2]] });
      check(dupRanked.open === 16 && dupRanked.duplicates.length === 1 && dupRanked.items.length === 15, `BACKLOG-RANK OK: a duplicate title counts open once in the queue (got open ${dupRanked.open}, dups ${JSON.stringify(dupRanked.duplicates)})`);
      // Won't-fix parks with the reason.
      const wfRanked = rankBacklogIssues({ filings: rankFilings, wontFix: [{ issueId: "backlog:parallel-verification-bra-155", reason: "superseded by BRA-213" }] });
      const wf155 = wfRanked.items.find((i) => i.issueId === "backlog:parallel-verification-bra-155");
      check(wf155 !== undefined && wf155.bucket === "parked" && wf155.notes.some((n) => n.includes("won't-fix: superseded by BRA-213")), `BACKLOG-RANK OK: wont-fix parks with the reason`);
      // Uncertain status: a filing mentioning CLOSED about
      // another filing is open, flagged in drift, and notes it.
      const uncRanked = rankBacklogIssues({
        filings: parseBacklogFilings(
          "## Unfiled: cases backlog\n\n- **Source:** the cron-guard item is CLOSED as not-a-gap (see the closure note on that filing).\n- **Priority:** High.\n",
        ),
      });
      check(uncRanked.open === 1 && uncRanked.drift.length === 2, `BACKLOG-RANK OK: uncertain-status filing is open with 2 drift entries (got ${uncRanked.drift.length})`);
      check(uncRanked.drift.some((d) => d.kind === "uncertain-status"), `BACKLOG-RANK OK: drift flags uncertain-status`);
      check(uncRanked.items[0].notes.some((n) => n.includes("status uncertain")), `BACKLOG-RANK OK: the item notes its uncertain status`);

      // The untriaged step (checkUntriaged, step 3b): the
      // "untriaged" definition, marker idempotency, the ripple
      // rule, the record shape, the apply, the summary, the script
      // builder, the null-run guard, and the report fields.
      // (codeMap is the MAP check's parseParallelWorkMap(FIXTURE_GOAL),
      // declared above in this same block — reused, not redeclared.)
      const filings = parseBacklogFilings(FIXTURE_BACKLOG);
      check(filings.length === 4, `UNTRIAGED OK: four filings parse (got ${filings.length})`);
      check(filings[0].title.startsWith("PM triage step") && filings[0].rank === "High" && filings[0].codeArea === "workflows/library", `UNTRIAGED OK: anchor filing carries code area + rank`);
      check(JSON.stringify(filings[0].dependencies) === JSON.stringify(["BRA-216"]), `UNTRIAGED OK: anchor dependencies from the Parent bullet (got ${JSON.stringify(filings[0].dependencies)})`);
      check(JSON.stringify(filings[2].dependencies) === JSON.stringify(["BRA-245"]), `UNTRIAGED OK: new filing dependencies from a sentence (got ${JSON.stringify(filings[2].dependencies)})`);
      check(filings[2].codeArea === null && filings[2].rank === null, `UNTRIAGED OK: new filing has no code area and no rank`);
      check(filings[3].marker === "pm-triage: already-marked-filing/2026-11-28", `UNTRIAGED OK: marked filing carries its marker (got ${filings[3].marker})`);
      check(parseBacklogFilings("no headings here").length === 0, `UNTRIAGED OK: a file with no filings parses to zero`);
      check(filingSlug("PM triage step — a standing check!") === "pm-triage-step-a-standing-check", `UNTRIAGED OK: slug (got ${filingSlug("PM triage step — a standing check!")})`);
      // The definition: all three present = triaged; each of the
      // three missing, one case each.
      check(untriagedMissing(filings[0]).length === 0, `UNTRIAGED OK: all three present is triaged`);
      check(JSON.stringify(untriagedMissing(filings[2])) === JSON.stringify(["codeArea", "rank"]), `UNTRIAGED OK: new filing misses code area + rank (got ${JSON.stringify(untriagedMissing(filings[2]))})`);
      check(JSON.stringify(untriagedMissing({ ...filings[0], dependencies: [] })) === JSON.stringify(["dependencies"]), `UNTRIAGED OK: missing dependencies only`);
      check(JSON.stringify(untriagedMissing({ ...filings[0], codeArea: null })) === JSON.stringify(["codeArea"]), `UNTRIAGED OK: missing code area only`);
      check(JSON.stringify(untriagedMissing({ ...filings[0], rank: null })) === JSON.stringify(["rank"]), `UNTRIAGED OK: missing rank only`);
      // The check: one untriaged, one marked skipped, two skipped
      // as triaged-as-filed; no full re-triage.
      const chk = checkUntriaged(FIXTURE_BACKLOG);
      check(chk.untriaged.length === 1 && chk.untriaged[0].title === "new filing needs triage", `UNTRIAGED OK: one untriaged filing (got ${chk.untriaged.length})`);
      check(chk.skippedMarked.length === 1 && chk.skippedTriaged.length === 2, `UNTRIAGED OK: one marked + two triaged-as-filed skipped (got ${chk.skippedMarked.length}/${chk.skippedTriaged.length})`);
      check(chk.fullRetriage === false && chk.disputeFiling === null, `UNTRIAGED OK: no full re-triage without a dispute`);
      // The triage: the new filing gets its code area from the
      // backticked path, its rank is unknown-with-reason (the step
      // never invents a priority), its dependency resolves; the
      // skipped-as-filed filings are recorded, not re-triaged.
      const pass = triageUntriagedFilings({ check: chk, codeMap });
      const newVerdict = pass.verdicts.find((v) => v.title === "new filing needs triage");
      check(newVerdict !== undefined && newVerdict.verdict === "triaged" && newVerdict.codeArea === "Workflows/library", `UNTRIAGED OK: new filing triaged with its code area assigned (got ${newVerdict?.codeArea})`);
      check(newVerdict !== undefined && JSON.stringify(newVerdict.dependencies) === JSON.stringify(["BRA-245"]) && newVerdict.unknownDependencies.length === 0, `UNTRIAGED OK: new filing dependency resolves`);
      check(newVerdict !== undefined && newVerdict.rank === null && newVerdict.rankUnknownReason === "no priority signal in the record", `UNTRIAGED OK: new filing rank is unknown-with-reason, never invented`);
      check(pass.verdicts.filter((v) => v.verdict === "skipped-triaged").length === 2, `UNTRIAGED OK: two skipped-as-filed verdicts recorded`);
      check(pass.verdicts.every((v) => v.writeMarker), `UNTRIAGED OK: every verdict filing gets a marker (triaged + skipped-as-filed)`);
      check(pass.orderChanged === false && pass.bumps.length === 0, `UNTRIAGED OK: no order change, no ripple without a new P0`);
      check(assignCodeArea("touches `library/triage.ts`", codeMap) === "Workflows/library", `UNTRIAGED OK: code area from a backticked path`);
      check(assignCodeArea("no known path or area here", codeMap) === null, `UNTRIAGED OK: no code area when the record names none`);
      // The ripple rule: a new P0 bumps the most recently filed
      // existing P0 to P1, recorded as a proposed re-rank.
      const rippleBacklog = `## Unfiled: existing P0 work (P0)

- **Parent:** BRA-210.
- **Code area:** workflows/library.
- **Priority:** P0, Work Tier 1.

## Unfiled: new P0 work (P0)

- **Parent:** BRA-210.
- **Source:** touches \`library/triage.ts\`.
`;
      const rippleCheck = checkUntriaged(rippleBacklog);
      const ripplePass = triageUntriagedFilings({ check: rippleCheck, codeMap });
      check(ripplePass.bumps.length === 1 && ripplePass.bumps[0] === "existing P0 work (P0) P0 → P1 (bumped by new P0 work (P0))", `UNTRIAGED OK: new P0 bumps the existing P0 to P1 (got ${JSON.stringify(ripplePass.bumps)})`);
      check(ripplePass.orderChanged === true, `UNTRIAGED OK: the ripple changes the settled order`);
      const newP0 = ripplePass.verdicts.find((v) => v.title === "new P0 work (P0)");
      check(newP0 !== undefined && newP0.rank === "P0" && newP0.codeArea === "Workflows/library", `UNTRIAGED OK: new P0 keeps its rank and gets its code area`);
      const soloP0Backlog = `## Unfiled: lone P0 work (P0)

- **Parent:** BRA-210.
- **Source:** touches \`library/triage.ts\`.
`;
      const soloPass = triageUntriagedFilings({ check: checkUntriaged(soloP0Backlog), codeMap });
      check(soloPass.bumps.length === 0 && soloPass.orderChanged === true, `UNTRIAGED OK: no existing P0 → no bump, but the new P0 is still placed`);
      const highBacklog = `## Unfiled: new High work (High)

- **Parent:** BRA-210.
- **Source:** touches \`library/triage.ts\`.
`;
      const highPass = triageUntriagedFilings({ check: checkUntriaged(highBacklog), codeMap });
      check(highPass.bumps.length === 0 && highPass.orderChanged === true, `UNTRIAGED OK: a non-P0 filing causes no ripple, but is still placed in the order`);
      // An unknown dependency is unknown-with-reason, never
      // invented; the rest of the filing is still triaged (H2b).
      const unknownDepBacklog = `## Unfiled: depends on nothing known

- **Parent:** BRA-999.
- **Source:** touches \`library/triage.ts\`.
- **Priority:** Medium, Work Tier 4.
`;
      const unknownPass = triageUntriagedFilings({ check: checkUntriaged(unknownDepBacklog), codeMap });
      const unknownVerdict = unknownPass.verdicts[0];
      check(unknownVerdict !== undefined && unknownVerdict.dependencies.length === 0 && unknownVerdict.unknownDependencies.length === 1 && unknownVerdict.unknownDependencies[0].id === "BRA-999", `UNTRIAGED OK: unresolvable dependency is unknown-with-reason (got ${JSON.stringify(unknownVerdict?.unknownDependencies)})`);
      check(unknownVerdict !== undefined && unknownVerdict.codeArea === "Workflows/library" && unknownVerdict.rank === "Medium", `UNTRIAGED OK: the rest of the filing is still triaged`);
      // The order dispute (H2c): an untriaged filing that disputes
      // the settled order triggers a full re-triage; a marked
      // dispute filing does not.
      const disputeBacklog = FIXTURE_BACKLOG + `
## Unfiled: dispute the settled order

- **Recorded:** Nov 29, ~01:00 PST, by the Director.
- **Source:** this filing disputes the settled order — please re-triage the whole backlog.
`;
      const disputeCheck = checkUntriaged(disputeBacklog);
      check(disputeCheck.fullRetriage === true && disputeCheck.untriaged.length === 5 && disputeCheck.skippedMarked.length === 0, `UNTRIAGED OK: an untriaged dispute triggers a full re-triage (got ${disputeCheck.untriaged.length} filings)`);
      const disputeFiling = disputeCheck.untriaged.find((f) => f.title === "dispute the settled order");
      check(disputeFiling !== undefined && disputesSettledOrder(disputeFiling) === true, `UNTRIAGED OK: the dispute filing is detected`);
      const disputePass = triageUntriagedFilings({ check: disputeCheck, codeMap });
      check(disputePass.verdicts.filter((v) => v.verdict === "kept-as-filed").length === 3, `UNTRIAGED OK: the full re-triage verifies the three already-triaged filings as kept-as-filed`);
      const markedDisputeBacklog = disputeBacklog + `
- **Marker:** pm-triage: dispute-the-settled-order/2026-11-29.
`;
      // (The marker above lands inside the dispute filing's section
      // only when appended at the end — it is: the dispute filing
      // is the last section.)
      const markedDisputeCheck = checkUntriaged(markedDisputeBacklog);
      check(markedDisputeCheck.fullRetriage === false && markedDisputeCheck.skippedMarked.length === 2, `UNTRIAGED OK: a marked dispute filing does not trigger a full re-triage`);
      // The record shape: a verdict per item + whether the settled
      // order changes + the ripple line.
      const record = renderRetriageRecord({ triageId: "BRA-210a-test", generatedAt: "2026-11-29T08:47:04Z", pass, skippedMarkedCount: chk.skippedMarked.length });
      check(record.includes("Re-triage pass (2026-11-29T08:47:04Z — checkUntriaged, BRA-210a-test)"), `UNTRIAGED OK: record carries the pass id + timestamp`);
      check(record.includes("**new filing needs triage:** triaged"), `UNTRIAGED OK: record carries a verdict per item`);
      check(record.includes("settled order unchanged"), `UNTRIAGED OK: record says the settled order is unchanged`);
      check(record.includes("**Ripple:** none."), `UNTRIAGED OK: record carries the ripple line`);
      const rippleRecord = renderRetriageRecord({ triageId: "BRA-210a-test", generatedAt: "2026-11-29T08:47:04Z", pass: ripplePass, skippedMarkedCount: 0 });
      check(rippleRecord.includes("existing P0 work (P0) P0 → P1 (bumped by new P0 work (P0))") && rippleRecord.includes("settled order changed"), `UNTRIAGED OK: the ripple record names the bump and the order change`);
      const disputeRecord = renderRetriageRecord({ triageId: "BRA-210a-test", generatedAt: "2026-11-29T08:47:04Z", pass: disputePass, skippedMarkedCount: 0 });
      check(disputeRecord.includes("full re-triage — order disputed by"), `UNTRIAGED OK: the full re-triage record says why`);
      // The apply: markers on every verdict filing + the record
      // entry at the end of the anchor section; a second check
      // finds nothing new (marker idempotency); an absent anchor
      // throws loudly.
      const applied = applyUntriagedResults(FIXTURE_BACKLOG, { pass, recordEntry: record, generatedAt: "2026-11-29T08:47:04Z" });
      check(applied.includes("- **Marker:** pm-triage: new-filing-needs-triage/2026-11-29."), `UNTRIAGED OK: marker written on the triaged filing`);
      check(applied.includes("- **Marker:** pm-triage: pm-triage-step-a-standing-check-for-incoming-unt/2026-11-29."), `UNTRIAGED OK: marker written on the skipped-as-filed anchor filing`);
      check(applied.includes("Re-triage pass (2026-11-29T08:47:04Z — checkUntriaged, BRA-210a-test)."), `UNTRIAGED OK: record entry written`);
      check(countOccurrences(applied, "- **Marker:** pm-triage: already-marked-filing/2026-11-28.") === 1, `UNTRIAGED OK: the already-marked filing is not re-marked`);
      const recheck = checkUntriaged(applied);
      check(recheck.untriaged.length === 0 && recheck.skippedMarked.length === 4, `UNTRIAGED OK: a second check finds nothing new — marker idempotency (got ${recheck.untriaged.length} untriaged)`);
      let anchorThrew = false;
      try {
        applyUntriagedResults("## Unfiled: no anchor here\n\n- **Parent:** BRA-210.\n", { pass, recordEntry: record, generatedAt: "2026-11-29T08:47:04Z" });
      } catch {
        anchorThrew = true;
      }
      check(anchorThrew, `UNTRIAGED OK: an absent anchor throws loudly`);
      // The summary: valid + malformed.
      const unSummary = parseUntriagedSummary(JSON.stringify({ ok: true, checked: true, found: 1, triaged: 1, skippedMarked: 1, skippedTriaged: 2, orderChanged: false, bumps: [], recordPath: "/g/BACKLOG.md" }) + "\n");
      check(unSummary.checked === true && unSummary.found === 1 && unSummary.triaged === 1 && unSummary.skippedMarked === 1 && unSummary.skippedTriaged === 2 && unSummary.recordPath === "/g/BACKLOG.md", `UNTRIAGED OK: valid summary parses`);
      let unThrew = false;
      try {
        parseUntriagedSummary("not json\n");
      } catch {
        unThrew = true;
      }
      check(unThrew, `UNTRIAGED OK: non-JSON summary throws loudly`);
      unThrew = false;
      try {
        parseUntriagedSummary(JSON.stringify({ ok: false, checked: false, found: 0, triaged: 0, skippedMarked: 0, skippedTriaged: 0, orderChanged: false, bumps: [], recordPath: "" }) + "\n");
      } catch {
        unThrew = true;
      }
      check(unThrew, `UNTRIAGED OK: a failed summary throws loudly`);
      // The script builder: shape only (the §D cases L–Q drive it).
      const unScript = triageUntriagedScript({ bunPath: BUN, scriptPath: "/r/scripts/triage-untriaged.ts", backlogFile: "/g/BACKLOG.md", goalFile: "/g/GOAL.md", triageId: "T", dryRun: false });
      check(unScript.includes("scripts/triage-untriaged.ts") && unScript.includes("--backlog") && unScript.includes("--goal") && unScript.includes("--triage-id"), `UNTRIAGED OK: untriaged script invokes triage-untriaged.ts with its flags`);
      check(!unScript.includes("--dry-run"), `UNTRIAGED OK: untriaged script omits --dry-run when false`);
      check(triageUntriagedScript({ bunPath: BUN, scriptPath: "/r/scripts/triage-untriaged.ts", backlogFile: "/g/BACKLOG.md", goalFile: "/g/GOAL.md", triageId: "T", dryRun: true }).includes("--dry-run"), `UNTRIAGED OK: untriaged script adds --dry-run when true`);
      // The null-run guard: a null or absent run yields a failed
      // report, never a throw (the lead-loop / dispatch pattern).
      const nullInput = { project: { linearProject: "P-BRA-2", repo: COPY_ROOT, stateDir: STATE_DIR }, run: null, owner: PM_OWNER } as unknown as TriageInput;
      let nullReport = null as ReturnType<typeof triageBacklog> | null;
      let nullThrew = false;
      try {
        nullReport = triageBacklog(nullInput);
      } catch {
        nullThrew = true;
      }
      check(!nullThrew && nullReport !== null && nullReport.verdict === "failed", `UNTRIAGED OK: a null run yields a failed report, never a throw`);
      check(nullReport !== null && nullReport.notes.some((n) => /no run object/.test(n)), `UNTRIAGED OK: the null-run report names the missing run`);
      const absentInput = { project: { linearProject: "P-BRA-2", repo: COPY_ROOT, stateDir: STATE_DIR }, owner: PM_OWNER } as unknown as TriageInput;
      let absentReport = null as ReturnType<typeof triageBacklog> | null;
      let absentThrew = false;
      try {
        absentReport = triageBacklog(absentInput);
      } catch {
        absentThrew = true;
      }
      check(!absentThrew && absentReport !== null && absentReport.verdict === "failed", `UNTRIAGED OK: an absent run yields a failed report, never a throw`);
      // The report fields: defaults when the step did not run,
      // populated when it did.
      const rUntriageDefaults = buildTriageReport({ ...baseReport, verdict: "triaged", dryRun: false });
      check(rUntriageDefaults.untriagedChecked === false && rUntriageDefaults.untriagedFound === 0 && rUntriageDefaults.untriagedNote === "untriaged step did not run", `UNTRIAGED OK: report defaults when the step did not run`);
      const rUntriage = buildTriageReport({ ...baseReport, verdict: "triaged", dryRun: false, untriagedChecked: true, untriagedFound: 3, untriagedTriaged: 1, untriagedSkipped: 2, untriagedOrderChanged: true, untriagedBumps: ["BRA-245 P0 → P1 (bumped by new P0 work)"], untriagedRecordPath: "/g/BACKLOG.md", untriagedNote: "untriaged: 3 found, 1 triaged, 2 skipped; settled order changed" });
      check(rUntriage.untriagedChecked === true && rUntriage.untriagedFound === 3 && rUntriage.untriagedTriaged === 1 && rUntriage.untriagedSkipped === 2, `UNTRIAGED OK: report carries the step counts`);
      check(rUntriage.untriagedOrderChanged === true && rUntriage.untriagedBumps.length === 1, `UNTRIAGED OK: report carries the order change + ripple`);
      check(rUntriage.notes.some((n) => /untriaged: 3 found, 1 triaged, 2 skipped/.test(n)), `UNTRIAGED OK: report notes the step counts`);
    }

    // --------------------------------------------- §D live CLI runs
    console.log("\n=== §D live CLI runs on direct (BACKLOG.md rank) ===");
    // No stub Linear CLI: the workflow makes no Linear call, so no
    // case needs one. buildCase seeds the fixture BACKLOG.md (the
    // rank path's open list) and the fixture GOAL.md (step 3b).

    // ---- Case A: happy path.
    {
      const c = buildCase("A-happy");
      const out = driveRun("run-bra210a-A", c.input);
      if (out) {
        check(out.verdict === "triaged", `A verdict triaged (got ${out.verdict}: ${JSON.stringify(out.notes)})`);
        check(out.owner === PM_OWNER, `A owner is the PM lead (got ${out.owner})`);
        check(out.launchedBy === "test-director", `A launchedBy recorded`);
        check(out.cancelChecked === false, `A no cancel check without a runId`);
        check(out.open === 15, `A open 15 (got ${out.open})`);
        check(
          JSON.stringify(out.counts) === JSON.stringify({ open: 15, ready: 10, gatedButSpeculable: 1, blocked: 2, parked: 2, duplicates: 0, wontFix: 0 }),
          `A counts match (got ${JSON.stringify(out.counts)})`,
        );
        check(out.drift.length === 12, `A drift has 12 entries (got ${out.drift.length})`);
        check(out.drift.every((d: any) => d.kind === "unknown-code-area"), `A every drift entry is unknown-code-area`);
        check(out.drift.some((d: any) => d.kind === "unknown-code-area" && d.issueId === "backlog:parallel-verification-bra-155"), `A drift flags the BACKLOG-only filing unknown-code-area`);
        check(out.drift.some((d: any) => d.kind === "unknown-code-area" && d.issueId === "backlog:dynamic-scheduler-bra-160"), `A drift flags BRA-160 unknown-code-area`);
        check(out.driftTruncated === 0, `A nothing truncated — the report carries the whole drift list (got ${out.driftTruncated})`);
        check(out.knownLimit === TRIAGE_KNOWN_LIMIT, `A report carries the known limit verbatim`);
        const queue = readJson(c.queuePath);
        check(queue !== null, `A dated queue JSON exists`);
        if (queue) {
          check(queue.triageId === "BRA-210a-A-happy", `A queue triageId (got ${queue.triageId})`);
          check(queue.source === "backlog:" + c.goalDir + "/BACKLOG.md", `A queue source names the BACKLOG.md open list (got ${queue.source})`);
          check(
            JSON.stringify((queue.items as any[]).map((i) => i.issueId)) === JSON.stringify(CASE_A_ORDER),
            `A queue order reproduces the BACKLOG.md order within buckets (got ${JSON.stringify((queue.items as any[]).map((i) => i.issueId))})`,
          );
          const byId: Record<string, any> = {};
          for (const item of queue.items as any[]) byId[item.issueId] = item;
          check(byId["backlog:parallel-verification-bra-155"] !== undefined, `A the BACKLOG-only filing is visible to triage`);
          check(byId["backlog:attribution-owner-bra-211"].codeArea === "Workflows/library" && JSON.stringify(byId["backlog:attribution-owner-bra-211"].files) === JSON.stringify([]), `A BRA-211 carries its filing's code area, files empty — never invented`);
          check(byId["backlog:dynamic-scheduler-bra-160"].bucket === "blocked" && JSON.stringify(byId["backlog:dynamic-scheduler-bra-160"].dependencies) === JSON.stringify(["BRA-211"]), `A BRA-160 is blocked by BRA-211`);
          check(byId["backlog:doc-workflow-bra-167"].bucket === "gated-but-speculable" && byId["backlog:doc-workflow-bra-167"].decisionGated === true, `A BRA-167 is gated-but-speculable`);
          check(byId["backlog:named-routing-bra-50"].bucket === "parked" && byId["backlog:named-routing-bra-50"].notes.includes("out of r2"), `A BRA-50 is parked as out of r2`);
          check(byId["backlog:parallel-verification-bra-155"].notes.includes("unknown code area"), `A BRA-155 notes its unknown code area`);
          check(
            byId["backlog:merge-workflow-bra-159"] === undefined && byId["backlog:worker-per-copy-bra-156"] === undefined && byId["backlog:engine-trap-fix-bra-129"] === undefined,
            `A the three closed filings are not in the queue`,
          );
        }
        const stable = readJson(c.stableQueuePath);
        check(stable !== null && JSON.stringify(stable?.items) === JSON.stringify(queue?.items), `A stable queue JSON matches the dated one`);
        const driftNote = read(c.driftNotePath);
        check(driftNote !== null && driftNote.includes("**backlog:parallel-verification-bra-155**") && driftNote.includes("## Unknown code area"), `A drift note exists and lists the BACKLOG-only filing`);
        check(driftNote !== null && !driftNote.includes("## Unslotted") && !driftNote.includes("## Stale state"), `A drift note carries no Linear-era sections`);
        check(!fs.existsSync(path.join(c.workDir, "issues.json")) && !fs.existsSync(path.join(c.workDir, "fetch.err")), `A no Linear fetch artifacts in the work dir`);
      }
    }

    // ---- Case B: dry-run (computes, writes nothing).
    {
      const c = buildCase("B-dryrun");
      c.input.run.dryRun = true;
      const out = driveRun("run-bra210a-B", c.input);
      if (out) {
        check(out.verdict === "dry-run", `B verdict dry-run (got ${out.verdict}: ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.queuePath) && !fs.existsSync(c.driftNotePath) && !fs.existsSync(c.stableQueuePath), `B no outputs written`);
        check(out.open === 15, `B dry-run still counts 15 open (got ${out.open})`);
        check(read(path.join(c.goalDir, "BACKLOG.md")) === FIXTURE_BACKLOG_RANK, `B BACKLOG.md is byte-identical in dry-run`);
      }
    }

    // ---- Case C: BACKLOG.md missing (verdict failed — the open
    // list is the input; no BACKLOG.md, no triage).
    {
      const c = buildCase("C-nobacklog");
      fs.rmSync(path.join(c.goalDir, "BACKLOG.md"));
      const out = driveRun("run-bra210a-C", c.input);
      if (out) {
        check(out.verdict === "failed", `C verdict failed (got ${out.verdict})`);
        check(out.notes.some((n: string) => /rank: BACKLOG\.md problem: BACKLOG\.md not found/.test(n)), `C note names the missing BACKLOG.md (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.queuePath) && !fs.existsSync(c.driftNotePath) && !fs.existsSync(c.stableQueuePath), `C nothing written`);
      }
    }

    // ---- Case D: BACKLOG.md with no open filings (verdict failed
    // — the closed filings do not count as an open list).
    {
      const c = buildCase("D-noopen");
      const closedOnly = `## Unfiled: merge workflow (BRA-159)\n\n- **Priority:** High, Work Tier 4.\n- **CLOSED** Nov 19 (Meroki-verified): the merge workflow landed.\n\n## Unfiled: worker-per-copy (BRA-156)\n\n- **Priority:** High, Work Tier 4.\n- **Status:** FIXED and LANDED with the BRA-210 merge (Nov 21).\n`;
      fs.writeFileSync(path.join(c.goalDir, "BACKLOG.md"), closedOnly);
      const out = driveRun("run-bra210a-D", c.input);
      if (out) {
        check(out.verdict === "failed", `D verdict failed (got ${out.verdict})`);
        check(out.notes.some((n: string) => /rank: BACKLOG\.md problem: BACKLOG\.md has no open filings/.test(n)), `D note names the empty open list (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.queuePath) && !fs.existsSync(c.driftNotePath) && !fs.existsSync(c.stableQueuePath), `D nothing written`);
      }
    }

    // ---- Case E: GOAL.md missing (verdict failed — the rank no
    // longer reads GOAL.md, but step 3b still needs its
    // parallel-work map, so the run refuses there, loudly. The
    // rank succeeded before the 3b failure, so the rank outputs
    // are on disk — the refusal reports the failure, it does not
    // roll back the rank's atomic writes.)
    {
      const c = buildCase("E-nogoal");
      fs.rmSync(path.join(c.goalDir, "GOAL.md"));
      const out = driveRun("run-bra210a-E", c.input);
      if (out) {
        check(out.verdict === "failed", `E verdict failed (got ${out.verdict})`);
        check(out.notes.some((n: string) => /untriaged: GOAL\.md problem: GOAL\.md not found/.test(n)), `E note names the missing GOAL.md (got ${JSON.stringify(out.notes)})`);
        check(fs.existsSync(c.queuePath) && fs.existsSync(c.driftNotePath) && fs.existsSync(c.stableQueuePath), `E the rank outputs are on disk — the rank succeeded before the 3b failure`);
      }
    }

    // ---- Case F: size regression (~1,200 open filings). The rank
    // summary's drift list is capped at 50: the summary stays
    // small while the drift note carries the full list — the case
    // proves the cap holds at BACKLOG.md scale, which is the
    // actual risk (the full drift list on the real file is
    // ~140KB, over the ~60KB trap cap). The filings are already
    // marked, so step 3b skips them all and writes nothing — the
    // case measures the rank, not the marker pass.
    {
      const c = buildCase("F-size");
      const parts: string[] = [];
      for (let i = 0; i < 1200; i++) {
        const n = String(i).padStart(4, "0");
        parts.push(`## Unfiled: size filing ${n}\n\n- **Priority:** Low, Work Tier 4.\n- **Marker:** pm-triage: size-filing-${n}/2026-11-21.\n`);
      }
      fs.writeFileSync(path.join(c.goalDir, "BACKLOG.md"), parts.join("\n"));
      const out = driveRun("run-bra210a-F", c.input);
      if (out) {
        check(out.verdict === "triaged", `F verdict triaged with 1,200 filings (got ${out.verdict}: ${JSON.stringify(out.notes)})`);
        check(out.open === 1200, `F open still 1200 (got ${out.open})`);
        check(out.drift.length === 50, `F report drift capped at 50 (got ${out.drift.length})`);
        check(out.driftTruncated === 1150, `F driftTruncated names the 1,150 not carried (got ${out.driftTruncated})`);
        check(out.notes.some((n: string) => /drift truncated: the report carries the first 50 of 1200 drift entries/.test(n)), `F note names the truncation (got ${JSON.stringify(out.notes)})`);
        const queue = readJson(c.queuePath);
        check(queue !== null && (queue.items as any[]).length === 1200, `F queue has 1200 items`);
        const driftNote = read(c.driftNotePath);
        check(driftNote !== null && driftNote.includes("backlog:size-filing-1199"), `F drift note carries the full list — the last filing is in it`);
      }
    }

    // ---- Case G: owner missing.
    // Two halves. Owner ABSENT → the CLI refuses the submit at the
    // input-schema level (owner is required in TriageInput), so no
    // run exists at all. Owner EMPTY → the schema accepts the
    // string and the workflow's own guard refuses with verdict
    // failed. Either way a run without an owner never proceeds:
    // the brief's "verdict failed" is the empty-string half, and
    // the absent half is the stronger guarantee (no run, not even
    // a failed one).
    {
      const c = buildCase("G-noowner");
      const noOwnerInput: Record<string, any> = { ...c.input };
      delete noOwnerInput.owner;
      const absentFile = path.join(WORKDIR, "input-run-bra210a-G-absent.json");
      fs.writeFileSync(absentFile, JSON.stringify(noOwnerInput));
      const sub = cli([
        "run", TRIAGE,
        "--run-id", "run-bra210a-G-absent",
        "--input-file", absentFile,
        "--state-dir", STATE_DIR,
        "--adapter", "direct", "--clock", "real", "--gates", "hold",
      ]);
      check(sub.rc !== 0, `G submit without owner is refused (got rc ${sub.rc})`);
      check(/must have required property 'owner'/.test(sub.out + sub.err), `G refusal names the missing owner (got ${JSON.stringify((sub.out + sub.err).slice(0, 200))})`);
      const out = driveRun("run-bra210a-G", { ...c.input, owner: "" });
      if (out) {
        check(out.verdict === "failed", `G verdict failed with empty owner (got ${out.verdict})`);
        check(out.notes.some((n: string) => /no owner string/.test(n)), `G note names the missing owner (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.queuePath) && !fs.existsSync(c.driftNotePath) && !fs.existsSync(c.stableQueuePath), `G nothing written`);
      }
    }

    // ---- Case H: cancelled run (verdict failed, nothing written).
    // The cancel check reads project.stateDir/queue.json — a scratch
    // dir with a hand-crafted entry marking this run cancelled,
    // while the real run lives in the test's state dir. Deterministic:
    // no timing race, no live cancel needed.
    {
      const c = buildCase("H-cancelled");
      const cancelStateDir = path.join(c.dir, "cancel-state");
      fs.mkdirSync(cancelStateDir, { recursive: true });
      fs.writeFileSync(
        path.join(cancelStateDir, "queue.json"),
        JSON.stringify([{ runId: "run-bra210a-H", status: "cancelled" }]),
      );
      c.input.project.stateDir = cancelStateDir;
      c.input.run.runId = "run-bra210a-H";
      const out = driveRun("run-bra210a-H", c.input);
      if (out) {
        check(out.verdict === "failed", `H verdict failed (got ${out.verdict})`);
        check(out.cancelled === true && out.cancelChecked === true, `H report says cancelled + cancelChecked`);
        check(out.notes.some((n: string) => /run cancelled/.test(n)), `H note names the cancellation (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.queuePath) && !fs.existsSync(c.driftNotePath) && !fs.existsSync(c.stableQueuePath), `H nothing written`);
      }
    }

    // ---- Case I: duplicates (same title twice → queued once).
    {
      const c = buildCase("I-dups");
      const dupSection = `
## Unfiled: attribution + owner (BRA-211)

- **Priority:** Urgent, Work Tier 4.
- **Code area:** Workflows/library.
`;
      fs.appendFileSync(path.join(c.goalDir, "BACKLOG.md"), dupSection);
      const out = driveRun("run-bra210a-I", c.input);
      if (out) {
        check(out.verdict === "triaged", `I verdict triaged (got ${out.verdict})`);
        check(out.open === 16, `I open counts the duplicate (got ${out.open})`);
        check(out.counts.duplicates === 1, `I counts.duplicates is 1 (got ${out.counts.duplicates})`);
        check(JSON.stringify(out.duplicates) === JSON.stringify(["backlog:attribution-owner-bra-211"]), `I report duplicates lists the key (got ${JSON.stringify(out.duplicates)})`);
        const queue = readJson(c.queuePath);
        check(queue !== null && (queue.items as any[]).length === 15, `I queue has 15 items — the duplicate queued once`);
        check(queue !== null && (queue.items as any[]).filter((i: any) => i.issueId === "backlog:attribution-owner-bra-211").length === 1, `I the duplicate key appears once in the queue`);
      }
    }

    // ---- Case J: wont-fix (run input parks the item with a reason).
    {
      const c = buildCase("J-wontfix");
      c.input.run.wontFix = [{ issueId: "backlog:parallel-verification-bra-155", reason: "superseded by BRA-213" }];
      const out = driveRun("run-bra210a-J", c.input);
      if (out) {
        check(out.verdict === "triaged", `J verdict triaged (got ${out.verdict})`);
        check(out.counts.wontFix === 1, `J counts.wontFix is 1 (got ${out.counts.wontFix})`);
        check(JSON.stringify(out.wontFix) === JSON.stringify([{ issueId: "backlog:parallel-verification-bra-155", reason: "superseded by BRA-213" }]), `J report wontFix recorded (got ${JSON.stringify(out.wontFix)})`);
        const queue = readJson(c.queuePath);
        const item155 = queue !== null ? (queue.items as any[]).find((i: any) => i.issueId === "backlog:parallel-verification-bra-155") : null;
        check(item155 !== undefined && item155 !== null && item155.bucket === "parked", `J BRA-155 is parked (got ${item155?.bucket})`);
        check(item155 !== null && item155.notes.some((n: string) => n.includes("won't-fix: superseded by BRA-213")), `J BRA-155 carries the won't-fix reason (got ${JSON.stringify(item155?.notes)})`);
      }
    }
    // ---- Case K: refusal after the cancel check ran reports
    // cancelChecked true (a 3b failure with a runId present —
    // the check ran, it just did not cancel). Guards the report
    // accuracy: the refused() helper reads the live flag. The
    // rank succeeded before the 3b failure, so the rank outputs
    // are on disk — the refusal reports the failure, it does not
    // roll back the rank's atomic writes.
    {
      const c = buildCase("K-cancelchecked");
      const cancelStateDir = path.join(c.dir, "cancel-state");
      fs.mkdirSync(cancelStateDir, { recursive: true });
      fs.writeFileSync(
        path.join(cancelStateDir, "queue.json"),
        JSON.stringify([{ runId: "run-bra210a-K", status: "queued" }]),
      );
      c.input.project.stateDir = cancelStateDir;
      c.input.run.runId = "run-bra210a-K";
      fs.rmSync(path.join(c.goalDir, "GOAL.md"));
      const out = driveRun("run-bra210a-K", c.input);
      if (out) {
        check(out.verdict === "failed", `K verdict failed (got ${out.verdict})`);
        check(out.cancelChecked === true, `K report says cancelChecked true — the check ran before the 3b failure`);
        check(out.cancelled === false, `K report says not cancelled`);
        check(out.notes.some((n: string) => /untriaged: GOAL\.md problem: GOAL\.md not found/.test(n)), `K note names the missing GOAL.md (got ${JSON.stringify(out.notes)})`);
        check(fs.existsSync(c.queuePath) && fs.existsSync(c.driftNotePath) && fs.existsSync(c.stableQueuePath), `K the rank outputs are on disk — the rank succeeded before the 3b failure`);
      }
    }
    // ---- Case L: untriaged happy path — a new filing is triaged,
    // the marker + record entry land on disk, the verdicts are in
    // the record, and the BACKLOG triage still runs.
    {
      const c = buildUntriagedCase("L-untriaged", FIXTURE_BACKLOG);
      const out = driveRun("run-bra210a-L", c.input);
      if (out) {
        check(out.verdict === "triaged", `L verdict triaged (got ${out.verdict})`);
        check(out.untriagedChecked === true, `L the untriaged step ran`);
        check(out.untriagedFound === 1, `L one filing found (got ${out.untriagedFound})`);
        check(out.untriagedTriaged === 1, `L one filing triaged (got ${out.untriagedTriaged})`);
        check(out.untriagedSkipped === 3, `L three filings skipped (got ${out.untriagedSkipped})`);
        check(out.untriagedOrderChanged === false, `L the settled order is unchanged`);
        check(out.untriagedRecordPath === c.backlogPath, `L the record path is the fixture BACKLOG.md`);
        const backlog = read(c.backlogPath) ?? "";
        check(backlog.includes("- **Marker:** pm-triage: new-filing-needs-triage/"), `L marker written on the triaged filing`);
        check(backlog.includes("Re-triage pass (") && backlog.includes("checkUntriaged, BRA-210a-L-untriaged"), `L record entry written with this run's triage id`);
        check(backlog.includes("**new filing needs triage:** triaged"), `L record carries the verdict for the new filing`);
        check(backlog.includes("**worker restart — the server restarts on a replacement (High):** skipped (triaged as filed)"), `L record carries the skipped-as-filed verdict`);
        check(countOccurrences(backlog, "- **Marker:** pm-triage: already-marked-filing/2026-11-28.") === 1, `L the already-marked filing is not re-marked`);
        const queue = readJson(c.queuePath);
        check(queue !== null && (queue.items as any[]).length === 4, `L the BACKLOG queue still written (got ${queue !== null ? (queue.items as any[]).length : "none"})`);
      }
    }
    // ---- Case M: dry-run — the counts are computed, BACKLOG.md
    // is unchanged, and no queue/drift outputs are written.
    {
      const c = buildUntriagedCase("M-dryrun", FIXTURE_BACKLOG);
      c.input.run.dryRun = true;
      const out = driveRun("run-bra210a-M", c.input);
      if (out) {
        check(out.verdict === "dry-run", `M verdict dry-run (got ${out.verdict})`);
        check(out.untriagedChecked === true && out.untriagedFound === 1 && out.untriagedTriaged === 1, `M the untriaged counts are computed in dry-run (got ${out.untriagedFound}/${out.untriagedTriaged})`);
        check(read(c.backlogPath) === FIXTURE_BACKLOG, `M BACKLOG.md is byte-identical in dry-run`);
        check(!fs.existsSync(c.queuePath) && !fs.existsSync(c.driftNotePath) && !fs.existsSync(c.stableQueuePath), `M nothing written`);
      }
    }
    // ---- Case N: no BACKLOG.md — the rank refuses before the
    // step runs (the open list is the input; the step's skip is
    // unreachable via the workflow, only when the step is driven
    // on its own).
    {
      const c = buildCase("N-nobacklog");
      fs.rmSync(path.join(c.goalDir, "BACKLOG.md"));
      const out = driveRun("run-bra210a-N", c.input);
      if (out) {
        check(out.verdict === "failed", `N verdict failed (got ${out.verdict})`);
        check(out.notes.some((n: string) => /rank: BACKLOG\.md problem: BACKLOG\.md not found/.test(n)), `N the note names the missing BACKLOG.md (got ${JSON.stringify(out.notes)})`);
        check(out.untriagedChecked === false, `N the untriaged step did not run`);
        check(!fs.existsSync(c.queuePath) && !fs.existsSync(c.driftNotePath) && !fs.existsSync(c.stableQueuePath), `N nothing written`);
      }
    }
    // ---- Case O: two-pass (X1a/X1b) — pass 2 picks up only the
    // new filing and skips the marked ones; a third pass with
    // nothing new writes nothing.
    {
      const c = buildUntriagedCase("O-twopass", FIXTURE_BACKLOG);
      const out1 = driveRun("run-bra210a-O1", c.input);
      if (out1) {
        check(out1.verdict === "triaged" && out1.untriagedTriaged === 1, `O pass 1 triages one filing (got ${out1.untriagedTriaged})`);
      }
      const afterPass1 = read(c.backlogPath) ?? "";
      check(countOccurrences(afterPass1, "Re-triage pass (") === 1, `O pass 1 writes one record entry`);
      const secondFiling = `
## Unfiled: second new filing (Medium)

- **Recorded:** Nov 29, ~01:00 PST, by the Director.
- **Source:** touches \`library/triage.ts\`.
`;
      fs.appendFileSync(c.backlogPath, secondFiling);
      c.input.run.triageId = "BRA-210a-O2";
      const out2 = driveRun("run-bra210a-O2", c.input);
      if (out2) {
        check(out2.verdict === "triaged" && out2.untriagedFound === 1 && out2.untriagedTriaged === 1, `O pass 2 triages only the new filing (got ${out2.untriagedFound}/${out2.untriagedTriaged})`);
        check(out2.untriagedSkipped === 4, `O pass 2 skips the four marked filings (got ${out2.untriagedSkipped})`);
        const queue2 = readJson(c.queuePath);
        check(queue2 !== null && (queue2.items as any[]).length === 5, `O pass 2 queue has 5 items — the new filing is visible to the rank`);
      }
      const afterPass2 = read(c.backlogPath) ?? "";
      check(countOccurrences(afterPass2, "Re-triage pass (") === 2, `O pass 2 writes a second record entry`);
      check(afterPass2.includes("- **Marker:** pm-triage: second-new-filing-medium/"), `O pass 2 marks the second filing`);
      check(countOccurrences(afterPass2, "- **Marker:** pm-triage: new-filing-needs-triage/") === 1, `O the first filing is not re-marked on pass 2`);
      c.input.run.triageId = "BRA-210a-O3";
      const out3 = driveRun("run-bra210a-O3", c.input);
      if (out3) {
        check(out3.verdict === "triaged" && out3.untriagedFound === 0 && out3.untriagedTriaged === 0, `O pass 3 finds nothing new (got ${out3.untriagedFound}/${out3.untriagedTriaged})`);
        check(out3.untriagedSkipped === 5, `O pass 3 skips all five marked filings (got ${out3.untriagedSkipped})`);
      }
      check(read(c.backlogPath) === afterPass2, `O pass 3 writes nothing — BACKLOG.md is byte-identical`);
    }
    // ---- Case P: order dispute (H2c) — an untriaged dispute
    // filing triggers a full re-triage: every filing gets a
    // verdict, and the record says why.
    {
      const disputeBacklog = FIXTURE_BACKLOG + `
## Unfiled: dispute the settled order

- **Recorded:** Nov 29, ~01:00 PST, by the Director.
- **Source:** this filing disputes the settled order — please re-triage the whole backlog.
`;
      const c = buildUntriagedCase("P-dispute", disputeBacklog);
      const out = driveRun("run-bra210a-P", c.input);
      if (out) {
        check(out.verdict === "triaged", `P verdict triaged (got ${out.verdict})`);
        check(out.untriagedFound === 5, `P all five filings are re-triaged (got ${out.untriagedFound})`);
        check(out.untriagedTriaged === 5, `P five verdicts (got ${out.untriagedTriaged})`);
        check(out.untriagedSkipped === 0, `P nothing skipped in a full re-triage (got ${out.untriagedSkipped})`);
        const backlog = read(c.backlogPath) ?? "";
        check(backlog.includes("full re-triage — order disputed by"), `P the record says why the whole backlog was re-triaged`);
        check(backlog.includes("**already marked filing (Medium):** kept as filed"), `P the already-marked filing is verified as kept-as-filed`);
        check(backlog.includes("**dispute the settled order:** triaged"), `P the dispute filing itself is triaged`);
      }
    }
    // ---- Case Q: cancelled run — the step never runs
    // (check-then-act): verdict failed, BACKLOG.md unchanged.
    {
      const c = buildUntriagedCase("Q-cancelled", FIXTURE_BACKLOG);
      const cancelStateDir = path.join(c.dir, "cancel-state");
      fs.mkdirSync(cancelStateDir, { recursive: true });
      fs.writeFileSync(
        path.join(cancelStateDir, "queue.json"),
        JSON.stringify([{ runId: "run-bra210a-Q", status: "cancelled" }]),
      );
      c.input.project.stateDir = cancelStateDir;
      c.input.run.runId = "run-bra210a-Q";
      const out = driveRun("run-bra210a-Q", c.input);
      if (out) {
        check(out.verdict === "failed", `Q verdict failed (got ${out.verdict})`);
        check(out.cancelled === true, `Q report says cancelled`);
        check(out.untriagedChecked === false, `Q the untriaged step did not run on a cancelled run`);
        check(read(c.backlogPath) === FIXTURE_BACKLOG, `Q BACKLOG.md is byte-identical — the step never ran`);
        check(!fs.existsSync(c.queuePath) && !fs.existsSync(c.driftNotePath) && !fs.existsSync(c.stableQueuePath), `Q nothing written`);
      }
    }
  } finally {
    await stopServer();
  }

  console.log("");
  if (FAILURES.length) {
    console.log(`BRA210A FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return 1;
  }
  console.log("PASS bra210a triage workflow (inventory check, agentts check, pure unit checks, live scratch-tree runs — all through the CLI on direct)");
  return 0;
}

process.exit(await main());
