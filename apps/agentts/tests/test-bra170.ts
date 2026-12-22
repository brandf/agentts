#!/usr/bin/env bun
/**
 * Audit-driven workflow revisions as a standing loop (Linear BRA-170 — r3).
 *
 * BRA-161 builds the proposer (ledger stage times + audit bottleneck
 * calls -> revision proposals, never self-applied). This item makes it
 * routine: each audit cycle proposes revisions, each proposal is
 * reviewed the same way any workflow change is, and the next audit
 * measures whether the revision helped — before/after on the same
 * stage times, closing each revision with the numbers.
 *
 * The closure record is the lead-settled contract (BRA-161 review
 * Note 5): a close is a SUPERSEDING APPENDED LINE with the same
 * proposalId, in the same append-only proposals file, status
 * "closed", outcome "helped" or "not-helped", plus the closing
 * measurement. The file stays append-only; the read surface folds
 * lines by proposalId, latest line wins. The close function
 * (closeProposal) and the fold landed with the BRA-161 fix round
 * and are in the snapshot (re-snapshot: module md5
 * c08d53eef608243f9ffd4b76f4e07c2a, 630 lines) — the loop calls
 * closeProposal and the tests below prove the close-line
 * application end to end: a decided close is applied, the folded
 * view reads closed, and the proposals file gains the close line.
 * No close remains decided-but-not-applied.
 *
 * Sections:
 *   A. Unit — pure closure decisions (checkClosure, decideClosures),
 *      the latest-wins fold, the cycle-record round trip, and
 *      runLoopCycle on hand-built state dirs: derivation, helped
 *      close applied, not-helped close applied after 3 open cycles,
 *      the data gate (no new data audits nothing), and the
 *      re-decision idempotence of an already-closed proposal.
 *   B. Integration — Host + mock adapter + REAL clock: real runs of
 *      the loop fixture seed a baseline, regress, and fail runs of
 *      another workflow land in the same ledger; a loop cycle
 *      derives the stage-split + dispatch-rule proposals, the
 *      fixture file is byte-identical afterwards (never
 *      self-applied), and a recovery cycle closes the stage-split
 *      helped while the dispatch-rule stays open.
 *   C. E2E — real CLI runs (direct adapter, real exec/clock, no
 *      mocks) plus the loop CLI (`bun
 *      src/microarchitecture-loop.ts`): regression flagged with
 *      numbers as a proposal, dedup across runs, a recovery cycle
 *      closing helped, no-new-data cycles, no proposals on an
 *      empty state dir, bad args and corrupt baselines exit 1,
 *      and the fixture file untouched by the CLI.
 *
 *   DURABLETS_HOST=<built C host> DQUICKTS=<dquickts tree> bun tests/test-bra170.ts
 *   (run.sh sets both.)
 *
 * Run outputs go to $BRA170_WORKDIR (scratch, set by run.sh) or a
 * fresh mkdtemp dir. Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn } from "bun";

import { Host } from "../src/host";
import { MockAdapter } from "../plugins/mock/src/mock-adapter";
import { loadLedger, ledgerFile, type LedgerEntry } from "../src/run-ledger";
import {
  auditWorkflows,
  runWorkflowAudit,
  workflowBaselinesFile,
  AUDIT_MIN_RUNS,
  type WorkflowBaselinesFile,
  type AuditReport,
  type AuditMetricResult,
  type WorkflowObservations,
} from "../src/workflow-audit";
import * as loop from "../src/microarchitecture-loop";
import {
  runLoopCycle,
  checkClosure,
  decideClosures,
  loadLoopCycles,
  appendLoopRecords,
  loopFile,
  resolveCloseProposal,
  LOOP_ESCALATE_AFTER_CYCLES,
  LOOP_MIN_NEW_DONE_RUNS,
  LOOP_CADENCE_DAYS,
  type LoopCycleRecord,
} from "../src/microarchitecture-loop";
import {
  deriveProposals,
  runProposer,
  proposalsFile,
  loadProposals,
  loadLatestProposals,
  foldProposals,
  proposalIdFor,
  type MicroarchitectureProposal,
} from "../src/microarchitecture";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";

const WORKDIR = process.env.BRA170_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bra170-"));
const STATE_DIR = path.join(WORKDIR, "state");
const E2E_DIR = path.join(WORKDIR, "e2e-state");
const E2E_EMPTY_DIR = path.join(WORKDIR, "e2e-empty-state");
for (const d of [STATE_DIR, E2E_DIR, E2E_EMPTY_DIR]) fs.mkdirSync(d, { recursive: true });

// Standing rule: any test that submits in-process sets
// AGENTTS_WORKER_SERVER first, or notifyEvent posts to the
// production port 18741. No test server runs here, so point it at
// a dead port — notifyEvent is fire-and-forget.
process.env.AGENTTS_WORKER_SERVER = "http://127.0.0.1:9";

const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-bra170-loop.ts");
const FAIL_WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-bra110-fail.ts");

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

// Margin (rotation-69 triage 3): the seeded-baseline plausibility
// bound was an absolute <500ms. Under tier-1 load the seeded
// fast-run median measured 588ms, and with the audit's 4.0x
// latency multiple the threshold (2352ms) sat above the 2000ms
// slow runs — no stage-split derived, seven downstream FAILs,
// then an unguarded deref crashed the section. The bound is now
// derived from the slow sleep: baseline < SLOW_SLEEP_MS / 4
// guarantees threshold (baseline x 4.0) < SLOW_SLEEP_MS < slow-run
// wall, so the regression stays detectable at any load the bound
// admits, and the quadrupled slow sleep gives the seeded median
// load headroom the absolute 500ms never had (588ms in the
// rotation-69 drive; 1082ms at load ~36 in prime proof — the
// 4000ms/1000ms first cut still broke, hence 8000/2000).
//
// Margin, recovery side (r2 release tier1c, Dec 19 2026): the
// seed runs slept 30ms, so the seeded baseline was host-overhead
// noise, not sleep (122ms in that drive — threshold 488ms). The
// recovery runs also slept 30ms, but under tier-1 load their
// median wall breached 488ms (and the last-3 confirm median too),
// so the recovery audit FAILed: no helped close, and the proposer
// appended a NEW stage-split (proposalId carries the observed
// median) — exactly the 3 INT FAILs, with the proposals file
// still at 3 lines and the dispatch-rule still proposed at
// openCycles 2. The audit's 4.0x multiple sits just above the
// documented ~3.6x tier-1 median swing (workflow-audit.ts), so a
// noise-scaled threshold has no recovery margin. Fix: seed with
// a deterministic sleep that dominates the overhead, so the
// threshold scales with sleep. SEED_SLEEP_MS=500: nominal
// baseline ~590ms in-process (threshold ~2360ms; recovery wall
// 30ms + overhead must median above that to fail — ~5x the
// headroom of the 488ms threshold), and at the load-~36 overhead
// class (~1052ms over the sleep) the baseline is ~1552ms, still
// under the 2000ms bound with threshold ~6208ms < 8000ms slow
// sleep, so derivation keeps its margin too. Recovery runs stay
// at 30ms — recovered means back within threshold, not back to
// the seed sleep. Same seed sleep in the E2E CLI section (its
// baseline was ~300ms of CLI overhead, threshold 1200ms — the
// same latent breach).
const SLOW_SLEEP_MS = 8_000;
const SEED_SLEEP_MS = 500;
const RECOVERY_SLEEP_MS = 30;
const SEEDED_BASELINE_PLAUSIBLE_MAX_MS = SLOW_SLEEP_MS / 4;
function seededBaselineVerdict(
  baseline: number | null,
  bound: number = SEEDED_BASELINE_PLAUSIBLE_MAX_MS,
): string | null {
  if (typeof baseline === "number" && baseline > 0 && baseline < bound) return null;
  return `seeded baseline ${baseline}ms is not below the plausible bound ${bound}ms (slow sleep ${SLOW_SLEEP_MS}ms / 4)`;
}

function mkEntry(
  runId: string,
  workflow: string,
  wallMs: number | null,
  opts: { status?: "done" | "failed"; gateHoldMs?: number | null; tokens?: number | null } = {},
): LedgerEntry {
  return {
    version: 1,
    runId,
    workflow,
    status: opts.status ?? "done",
    adapter: "direct",
    startedAt: "2026-11-20T00:00:00.000Z",
    finishedAt: "2026-11-20T00:00:01.000Z",
    wallMs,
    gateHoldMs: opts.gateHoldMs ?? null,
    traps: { total: 1, byType: { sleep: { results: 1, errors: 0 } }, jobsCompleted: 0, jobsFailed: 0 },
    tokens: {
      total: opts.tokens ?? null,
      reportedTraps: opts.tokens === undefined || opts.tokens === null ? 0 : 1,
      totalTraps: 1,
    },
    error: opts.status === "failed" ? "boom" : null,
  };
}

function emptyFile(): WorkflowBaselinesFile {
  return { version: 1, generated: "2026-11-20T00:00:00.000Z", metrics: {} };
}

function mkProposal(change: string, overrides: Partial<MicroarchitectureProposal> = {}): MicroarchitectureProposal {
  return {
    version: 1,
    proposalId: "bra170-test",
    generatedAt: "2026-11-20T00:00:00.000Z",
    workflow: "wf",
    metric: "wallMs",
    kind: "stage-split",
    change,
    order: 1,
    predictedEffect: {
      metricId: "wf::wallMs",
      before: 448,
      after: 300,
      delta: 148,
      deltaPct: 33,
      basis: "test",
    },
    measurement: {
      metricId: "wf::wallMs",
      baseline: 100,
      threshold: 300,
      window: 5,
      closesWhen: "test",
    },
    safety: { removesSafetyCheck: false, flags: [] },
    status: "proposed",
    ...overrides,
  };
}

function mkResult(
  metricId: string,
  workflow: string,
  metric: "wallMs" | "tokens",
  verdict: AuditMetricResult["verdict"],
  observed: number | null,
): AuditMetricResult {
  return {
    metricId,
    workflow,
    metric,
    verdict,
    observed,
    observedRuns: 5,
    baseline: 100,
    threshold: 300,
    confirmObserved: null,
    ratcheted: false,
    detail: "test",
  };
}

function mkReport(
  results: AuditMetricResult[],
  observations: WorkflowObservations[],
): AuditReport {
  return {
    workflows: [...new Set(results.map((r) => r.workflow))],
    results,
    observations,
    failures: results.filter((r) => r.verdict === "fail").length,
    seeded: [],
    ratchetLogLines: [],
    ok: results.every((r) => r.verdict !== "fail"),
  };
}

function writeBaselines(dir: string, baseline = 100, threshold = 300): void {
  const file: WorkflowBaselinesFile = {
    version: 1,
    generated: "2026-11-20T00:00:00.000Z",
    metrics: {
      "wf::wallMs": { unit: "ms", kind: "latency", baseline, threshold, multiple: 3, history: [], greenStreak: 0 },
    },
  };
  fs.mkdirSync(path.join(dir, "ledger"), { recursive: true });
  fs.writeFileSync(workflowBaselinesFile(dir), JSON.stringify(file, null, 2) + "\n");
}

function writeLedger(dir: string, entries: LedgerEntry[]): void {
  fs.mkdirSync(path.join(dir, "ledger"), { recursive: true });
  fs.appendFileSync(ledgerFile(dir), entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
}

async function main(): Promise<number> {
  // ---------------------------------------------------------- A. unit
  console.log("=== A. unit: closure decisions / fold / cycle records ===");
  // The loop never self-applies, by construction: no apply
  // function exists in the module at all.
  const exportedNames = Object.keys(loop);
  check(
    !exportedNames.some((n) => n.toLowerCase().includes("apply")),
    `UNIT OK: the module exports no apply function (exports: ${exportedNames.filter((n) => n.toLowerCase().includes("apply")).join(", ") || "none"})`,
  );
  check(
    typeof (loop as unknown as Record<string, unknown>).applyProposal === "undefined",
    "UNIT OK: applyProposal does not exist on the module",
  );
  // The close function IS in this snapshot — it landed with the
  // BRA-161 fix round (re-snapshot) and the loop applies closes
  // through it. The closePending assertions are gone: a decided
  // close is applied, and the assertions below prove the close
  // line is written and the folded view reads closed.
  check(
    resolveCloseProposal() !== null,
    "UNIT OK: closeProposal is in the snapshot (BRA-161 fix round) — closes are applied, not pending",
  );

  // checkClosure: wallMs pass / confirmed-pass -> helped; fail ->
  // open; seeded / no result -> unmeasured.
  const p = mkProposal("Split the slowest stage of workflow wf");
  const passRep = mkReport([mkResult("wf::wallMs", "wf", "wallMs", "pass", 100)], []);
  const closed1 = checkClosure(p, passRep);
  check(closed1.disposition === "helped" && closed1.measuredAfter === 100, `UNIT OK: a passing audit closes the proposal as helped (measuredAfter ${closed1.measuredAfter})`);
  const confRep = mkReport([mkResult("wf::wallMs", "wf", "wallMs", "confirmed-pass", 120)], []);
  check(checkClosure(p, confRep).disposition === "helped", "UNIT OK: a confirmed-pass also closes as helped");
  const failRep = mkReport([mkResult("wf::wallMs", "wf", "wallMs", "fail", 445)], []);
  const closed2 = checkClosure(p, failRep);
  check(closed2.disposition === "open" && closed2.measuredAfter === 445, `UNIT OK: a failing audit leaves the proposal open (measuredAfter ${closed2.measuredAfter})`);
  const seedRep = mkReport([mkResult("wf::wallMs", "wf", "wallMs", "seeded", 100)], []);
  check(checkClosure(p, seedRep).disposition === "unmeasured", "UNIT OK: a seeded audit cannot judge the proposal yet");
  const emptyRep = mkReport([], []);
  check(checkClosure(p, emptyRep).disposition === "unmeasured", "UNIT OK: no audit result for the metric is unmeasured");
  // checkClosure: failedRuns 0 -> helped; >0 -> open; no
  // observation -> unmeasured.
  const pd = mkProposal("Hold failing runs of workflow flaky", {
    proposalId: "bra170-flaky",
    workflow: "flaky",
    metric: "failedRuns",
    kind: "dispatch-rule",
    measurement: { metricId: "flaky::failedRuns", baseline: null, threshold: null, window: 5, closesWhen: "0 failed runs" },
  });
  const obs0: WorkflowObservations = { workflow: "flaky", doneRuns: 5, failedRuns: 0, wallMedian: 100, wallRuns: 5, tokenMedian: null, tokenRuns: 0, newestRunId: "r5" };
  const obs2: WorkflowObservations = { ...obs0, failedRuns: 2 };
  check(checkClosure(pd, mkReport([], [obs0])).disposition === "helped", "UNIT OK: 0 failed runs in the window closes the dispatch-rule as helped");
  const closed3 = checkClosure(pd, mkReport([], [obs2]));
  check(closed3.disposition === "open" && closed3.measuredAfter === 2, "UNIT OK: 2 failed runs leaves the dispatch-rule open");
  check(checkClosure(pd, mkReport([], [])).disposition === "unmeasured", "UNIT OK: no observation for the workflow is unmeasured");

  // decideClosures: helped closes; open counts up; the third
  // consecutive open cycle closes as not-helped; unmeasured does
  // not count.
  const dec1 = decideClosures([p], passRep, {});
  check(dec1[0].outcome === "helped" && dec1[0].openCycles === 0, "UNIT OK: a helped proposal closes with openCycles reset");
  const dec2 = decideClosures([p], failRep, {});
  check(dec2[0].outcome === null && dec2[0].openCycles === 1, "UNIT OK: the first open cycle counts 1 and stays open");
  const dec3 = decideClosures([p], failRep, { [p.proposalId]: 2 });
  check(dec3[0].outcome === "not-helped" && dec3[0].openCycles === 0, "UNIT OK: the third consecutive open cycle closes as not-helped");
  const dec4 = decideClosures([p], seedRep, { [p.proposalId]: 1 });
  check(dec4[0].outcome === null && dec4[0].openCycles === 1, "UNIT OK: an unmeasured cycle does not advance the open count");

  // foldProposals: latest line wins per proposalId; a closed line
  // folds a proposal to closed; other ids are kept.
  const closedLine = { ...p, status: "closed" } as unknown as MicroarchitectureProposal;
  const folded = foldProposals([p, mkProposal("other", { proposalId: "bra170-other" }), closedLine]);
  check(folded.length === 2, `UNIT OK: the fold keeps one line per proposalId (got ${folded.length})`);
  check(
    (folded.find((x) => x.proposalId === p.proposalId) as unknown as { status?: string }).status === "closed",
    "UNIT OK: the latest line wins — a closed line folds the proposal to closed",
  );
  check(
    folded.find((x) => x.proposalId === "bra170-other")?.status === "proposed",
    "UNIT OK: the other proposal still reads proposed",
  );

  // Cycle-record round trip + tolerance.
  const loopDir = path.join(WORKDIR, "loop-state");
  fs.mkdirSync(loopDir, { recursive: true });
  const loopPath = loopFile(loopDir);
  const rec1: LoopCycleRecord = {
    version: 1, kind: "cycle", cycleId: "cycle-1", startedAt: "2026-11-20T00:00:00.000Z",
    cadenceDays: 1, window: 5, entriesRead: 6, doneRuns: 6, newDoneRuns: 6, noNewData: false,
    auditOk: false, auditFailures: 1, proposalsDerived: 1, proposalsAppended: 1,
    ready: ["bra170-x"], flagged: [], closedHelped: [], closedNotHelped: [],
    closePending: [], stillOpen: ["bra170-x"], unmeasured: [], openCycles: { "bra170-x": 1 },
  };
  appendLoopRecords(loopPath, [rec1]);
  const loaded1 = loadLoopCycles(loopPath);
  check(loaded1.cycles.length === 1 && loaded1.skipped === 0, `UNIT OK: the cycle record round-trips (got ${loaded1.cycles.length} cycles, skipped ${loaded1.skipped})`);
  check(loaded1.cycles[0].cycleId === "cycle-1" && loaded1.cycles[0].openCycles["bra170-x"] === 1, "UNIT OK: the round-tripped cycle keeps its id + openCycles map");
  fs.appendFileSync(loopPath, "{not json\n");
  fs.appendFileSync(loopPath, JSON.stringify({ version: 99, kind: "cycle" }) + "\n");
  const loadedBad = loadLoopCycles(loopPath);
  check(loadedBad.cycles.length === 1 && loadedBad.skipped === 2, `UNIT OK: corrupt + wrong-version cycle lines are skipped, never fatal (got ${loadedBad.cycles.length} cycles, skipped ${loadedBad.skipped})`);

  // runLoopCycle on hand-built state dirs (pre-written baselines,
  // so no seeding semantics are involved).
  const synthDir = path.join(WORKDIR, "synth-state");
  writeBaselines(synthDir);
  writeLedger(synthDir, [
    mkEntry("r1", "wf", 98), mkEntry("r2", "wf", 102), mkEntry("r3", "wf", 100),
    mkEntry("r4", "wf", 445), mkEntry("r5", "wf", 452), mkEntry("r6", "wf", 448),
  ]);
  const cyc1 = runLoopCycle(synthDir);
  check(!cyc1.noNewData, "UNIT OK: the first cycle has new data");
  check(cyc1.cycle.cycleId === "cycle-1" && cyc1.cycle.cadenceDays === LOOP_CADENCE_DAYS, `UNIT OK: cycle-1 carries the daily cadence (got ${cyc1.cycle.cadenceDays})`);
  check(cyc1.cycle.entriesRead === 6 && cyc1.cycle.newDoneRuns === 6, `UNIT OK: cycle-1 reads 6 ledger entries (got ${cyc1.cycle.entriesRead})`);
  check(cyc1.cycle.auditOk === false && cyc1.cycle.auditFailures === 1, `UNIT OK: cycle-1's audit fails once (got failures ${cyc1.cycle.auditFailures})`);
  check(cyc1.proposerResult !== null && cyc1.proposerResult.proposals.length === 1, `UNIT OK: cycle-1 derives 1 proposal (got ${cyc1.proposerResult?.proposals.length ?? 0})`);
  const p1 = cyc1.proposerResult!.proposals[0];
  check(p1.kind === "stage-split" && p1.predictedEffect.before === 445, `UNIT OK: cycle-1's proposal is a stage-split from 445 (got ${p1.kind} from ${p1.predictedEffect.before})`);
  check(cyc1.cycle.ready.length === 1 && cyc1.cycle.flagged.length === 0, "UNIT OK: cycle-1's proposal is ready, none flagged");
  check(cyc1.stillOpen.length === 1 && cyc1.cycle.openCycles[p1.proposalId] === 1, `UNIT OK: the proposal stays open after cycle-1 with openCycles 1 (got ${cyc1.cycle.openCycles[p1.proposalId]})`);
  check(cyc1.closePending.length === 0, "UNIT OK: nothing to close after cycle-1");
  check(loadProposals(proposalsFile(synthDir)).proposals.length === 1, "UNIT OK: the proposals file holds exactly 1 line after cycle-1");

  // Cycle 2: five fast runs — the proposal is decided helped and
  // the close is APPLIED through the contract close function: the
  // proposals file gains the superseding close line and the folded
  // view reads closed.
  writeLedger(synthDir, [
    mkEntry("r7", "wf", 100), mkEntry("r8", "wf", 100), mkEntry("r9", "wf", 100),
    mkEntry("r10", "wf", 100), mkEntry("r11", "wf", 100),
  ]);
  const cyc2 = runLoopCycle(synthDir);
  check(!cyc2.noNewData && cyc2.cycle.newDoneRuns === 5, `UNIT OK: cycle-2 sees 5 new done runs (got ${cyc2.cycle.newDoneRuns})`);
  check(cyc2.cycle.auditOk === true, "UNIT OK: cycle-2's audit is green after the recovery");
  check(cyc2.closedHelped.length === 1, `UNIT OK: cycle-2 closes 1 proposal as helped (got ${cyc2.closedHelped.length})`);
  check(
    cyc2.closedHelped[0].proposalId === p1.proposalId,
    `UNIT OK: the closed proposal is the stage-split from cycle-1 (got ${cyc2.closedHelped[0]?.proposalId})`,
  );
  check(cyc2.closePending.length === 0, "UNIT OK: nothing is pending — the decided close was applied");
  check(cyc2.cycle.closedHelped.includes(p1.proposalId), "UNIT OK: the cycle record carries the helped close");
  check(cyc2.stillOpen.length === 0 && cyc2.cycle.openCycles[p1.proposalId] === undefined, "UNIT OK: the helped proposal is not still-open work");
  check(loadProposals(proposalsFile(synthDir)).proposals.length === 2, "UNIT OK: the proposals file holds exactly 2 lines after cycle-2 — the original plus the superseding close line");
  const folded2 = loadLatestProposals(proposalsFile(synthDir)).proposals;
  check(
    folded2.length === 1 && folded2[0].status === "closed",
    "UNIT OK: the folded view (module read surface) reads closed — the close line supersedes the original",
  );
  check(
    folded2[0].closure?.outcome === "helped" &&
      folded2[0].closure.measurement.metricId === "wf::wallMs" &&
      folded2[0].closure.measurement.observed === 100 &&
      folded2[0].closure.measurement.window === 5,
    `UNIT OK: the close line carries outcome helped with the closing measurement (observed ${folded2[0].closure?.measurement.observed}, window ${folded2[0].closure?.measurement.window})`,
  );

  // Cycle 3 immediately: no new data — the audit is skipped and
  // the baselines file is byte-identical.
  const baseBefore = fs.readFileSync(workflowBaselinesFile(synthDir), "utf8");
  const cyc3 = runLoopCycle(synthDir);
  check(cyc3.noNewData && cyc3.cycle.newDoneRuns === 0, "UNIT OK: cycle-3 with no new runs records no new data");
  check(cyc3.auditReport === null && cyc3.proposerResult === null, "UNIT OK: the no-new-data cycle runs neither audit nor proposer");
  check(
    fs.readFileSync(workflowBaselinesFile(synthDir), "utf8") === baseBefore,
    "UNIT OK: the baselines file is byte-identical after a no-new-data cycle — the audit never ran",
  );
  check(loadLoopCycles(loopFile(synthDir)).cycles.length === 3, "UNIT OK: the loop file holds 3 cycle records");

  // Re-decision idempotence: three more fast runs — the proposal
  // is already closed, so the cycle decides no close at all (never
  // double-applied, never escalated, never re-closed).
  writeLedger(synthDir, [mkEntry("r12", "wf", 100), mkEntry("r13", "wf", 100), mkEntry("r14", "wf", 100)]);
  const cyc4 = runLoopCycle(synthDir);
  check(
    cyc4.closedHelped.length === 0 && cyc4.closePending.length === 0,
    `UNIT OK: the already-closed proposal is not re-decided (closed ${cyc4.closedHelped.length}, pending ${cyc4.closePending.length})`,
  );
  check(loadProposals(proposalsFile(synthDir)).proposals.length === 2, "UNIT OK: the proposals file still holds exactly 2 lines after the re-decision — no second close line");
  const folded4 = loadLatestProposals(proposalsFile(synthDir)).proposals;
  check(
    folded4.length === 1 && folded4[0].status === "closed" && folded4[0].closure?.outcome === "helped",
    "UNIT OK: the folded view still reads closed helped after the re-decision",
  );

  // Escalation: a stable slow median stays open 3 cycles, then
  // closes as not-helped — applied through the contract close
  // function.
  const escDir = path.join(WORKDIR, "esc-state");
  writeBaselines(escDir);
  writeLedger(escDir, [
    mkEntry("e1", "wf", 100), mkEntry("e2", "wf", 100), mkEntry("e3", "wf", 100),
    mkEntry("e4", "wf", 448), mkEntry("e5", "wf", 448), mkEntry("e6", "wf", 448),
  ]);
  const esc1 = runLoopCycle(escDir);
  const escP = esc1.proposerResult!.proposals[0];
  check(esc1.stillOpen.length === 1 && esc1.cycle.openCycles[escP.proposalId] === 1, "UNIT OK: escalation cycle-1 leaves the proposal open (openCycles 1)");
  writeLedger(escDir, [mkEntry("e7", "wf", 448), mkEntry("e8", "wf", 448), mkEntry("e9", "wf", 448)]);
  const esc2 = runLoopCycle(escDir);
  check(esc2.proposerResult!.appended === 0 && esc2.stillOpen.length === 1 && esc2.cycle.openCycles[escP.proposalId] === 2, "UNIT OK: escalation cycle-2 re-derives the same proposal (duplicate) and counts openCycles 2");
  writeLedger(escDir, [mkEntry("e10", "wf", 448), mkEntry("e11", "wf", 448), mkEntry("e12", "wf", 448)]);
  const esc3 = runLoopCycle(escDir);
  check(
    esc3.closedNotHelped.length === 1 && esc3.closedNotHelped[0].proposalId === escP.proposalId,
    `UNIT OK: the third open cycle closes as not-helped (got ${esc3.closedNotHelped.length} closed)`,
  );
  check(esc3.closePending.length === 0, "UNIT OK: nothing is pending — the not-helped close was applied");
  check(esc3.cycle.closedNotHelped.includes(escP.proposalId), "UNIT OK: the cycle record carries the not-helped close");
  check(loadProposals(proposalsFile(escDir)).proposals.length === 2, "UNIT OK: the proposals file holds exactly 2 lines after the escalation — the original plus the close line");
  const foldedEsc = loadLatestProposals(proposalsFile(escDir)).proposals;
  check(
    foldedEsc.length === 1 && foldedEsc[0].status === "closed" &&
      foldedEsc[0].closure?.outcome === "not-helped" &&
      foldedEsc[0].closure.measurement.observed === 448 &&
      foldedEsc[0].closure.measurement.window === 5,
    `UNIT OK: the folded view reads closed not-helped with the closing measurement (observed ${foldedEsc[0].closure?.measurement.observed}, window ${foldedEsc[0].closure?.measurement.window})`,
  );

  // --------------------------------------------- B. integration (host)
  console.log("=== B. integration: Host + mock adapter + real clock ===");
  const host = new Host({ stateDir: STATE_DIR, adapter: new MockAdapter({ gates: "auto" }), clock: "real" });
  async function runFixture(runId: string, sleepMs: number): Promise<void> {
    host.submit(WORKFLOW, { runId, input: { sleepMs } });
    // Gap #3: real sleep suspends on a durable timer — drive until due.
    for (let i = 0; i < 10; i++) {
      const q = await host.runQueue();
      const e = q.find((x) => x.runId === runId);
      if (!e || e.status !== "held" || !e.timerHold) break;
      await Bun.sleep(Math.max(0, e.timerHold.wakeAtMs - Date.now()) + 5);
    }
  }
  const fixtureBefore = fs.readFileSync(WORKFLOW, "utf8");
  await runFixture("run-bra170-fast-1", SEED_SLEEP_MS);
  await runFixture("run-bra170-fast-2", SEED_SLEEP_MS);
  await runFixture("run-bra170-fast-3", SEED_SLEEP_MS);
  const intCyc1 = runLoopCycle(STATE_DIR);
  check(!intCyc1.noNewData, "INT OK: the seed cycle has new data");
  check(intCyc1.proposerResult !== null && intCyc1.proposerResult.proposals.length === 0, `INT OK: the seed cycle derives no proposals (got ${intCyc1.proposerResult?.proposals.length ?? 0})`);
  const intSeed = intCyc1.auditReport!.results.find((r) => r.metric === "wallMs")!;
  check(intSeed.verdict === "seeded", `INT OK: the seed cycle's audit seeds from real runs (verdict ${intSeed.verdict})`);
  // Hostile: an over-bound seeded baseline is rejected by name,
  // with the bound in the verdict — never a silent cascade.
  const hostileVerdict = seededBaselineVerdict(SEEDED_BASELINE_PLAUSIBLE_MAX_MS + 1);
  check(
    hostileVerdict !== null && hostileVerdict.includes(`${SEEDED_BASELINE_PLAUSIBLE_MAX_MS}ms`),
    `MARGIN OK: an over-bound seeded baseline fails naming the bound (got: ${hostileVerdict})`,
  );
  // Cross-shift: an in-bound baseline at the load-~36 overhead
  // class (seed sleep + ~1052ms overhead = 1552ms) is admitted,
  // and the bound keeps the next cycle's regression detectable:
  // bound x the audit's 4.0 latency multiple never exceeds the
  // slow sleep.
  check(
    seededBaselineVerdict(SEED_SLEEP_MS + 1052) === null &&
      SEEDED_BASELINE_PLAUSIBLE_MAX_MS * 4 <= SLOW_SLEEP_MS,
    `MARGIN OK: a ${SEED_SLEEP_MS + 1052}ms load-class baseline is plausible under the ${SEEDED_BASELINE_PLAUSIBLE_MAX_MS}ms bound and bound x4 <= slow sleep ${SLOW_SLEEP_MS}ms, so the regression cycle still derives`,
  );
  check(
    seededBaselineVerdict(intSeed.baseline) === null,
    `INT OK: the seeded baseline is a plausible seed-run median (got ${intSeed.baseline}ms, bound ${SEEDED_BASELINE_PLAUSIBLE_MAX_MS}ms)`,
  );
  // Recovery-side margin: the baseline is sleep-dominated, so
  // the threshold the recovery median must stay under is at
  // least 4x the seed sleep — never the 488ms noise threshold
  // the tier1c recovery median breached.
  check(
    intSeed.baseline !== null && intSeed.baseline >= SEED_SLEEP_MS &&
      intSeed.threshold !== null && intSeed.threshold >= SEED_SLEEP_MS * 4,
    `MARGIN OK: the seeded threshold is sleep-scaled, not noise-scaled (baseline ${intSeed.baseline}ms, threshold ${intSeed.threshold}ms, seed sleep ${SEED_SLEEP_MS}ms)`,
  );

  await runFixture("run-bra170-slow-1", SLOW_SLEEP_MS);
  await runFixture("run-bra170-slow-2", SLOW_SLEEP_MS);
  await runFixture("run-bra170-slow-3", SLOW_SLEEP_MS);
  host.submit(FAIL_WORKFLOW, { runId: "run-bra170-fail-1", input: { note: "loop-fail-1" } });
  await host.runQueue();
  host.submit(FAIL_WORKFLOW, { runId: "run-bra170-fail-2", input: { note: "loop-fail-2" } });
  await host.runQueue();
  const intCyc2 = runLoopCycle(STATE_DIR);
  check(intCyc2.proposerResult !== null && intCyc2.proposerResult.proposals.length === 2, `INT OK: two bottleneck calls derive two proposals (got ${intCyc2.proposerResult?.proposals.length ?? 0})`);
  const stageSplit = intCyc2.proposerResult!.proposals.find((p) => p.kind === "stage-split");
  const dispatchRule = intCyc2.proposerResult!.proposals.find((p) => p.kind === "dispatch-rule");
  check(stageSplit !== undefined, "INT OK: the slow workflow derives a stage-split proposal");
  check(dispatchRule !== undefined, "INT OK: the failing workflow derives a dispatch-rule proposal");
  check(
    dispatchRule !== undefined && dispatchRule.order === 1 && stageSplit !== undefined && stageSplit.order === 2,
    `INT OK: the dispatch-rule (100% predicted) orders first, the stage-split second (got dispatch #${dispatchRule?.order}, stage-split #${stageSplit?.order})`,
  );
  check(intCyc2.ready.length === 2 && intCyc2.flagged.length === 0, `INT OK: both proposals are ready, none flagged (ready ${intCyc2.ready.length}, flagged ${intCyc2.flagged.length})`);
  check(intCyc2.stillOpen.length === 2, `INT OK: both proposals stay open after cycle-2 (got ${intCyc2.stillOpen.length})`);
  check(
    fs.readFileSync(WORKFLOW, "utf8") === fixtureBefore,
    "INT OK: the fixture workflow file is byte-identical after the loop cycles — the loop never self-applies",
  );

  // Recovery: five fast runs — the stage-split is closed helped
  // (applied), the dispatch-rule stays open (its workflow still
  // has 2 failed runs in the window).
  await runFixture("run-bra170-fast-4", RECOVERY_SLEEP_MS);
  await runFixture("run-bra170-fast-5", RECOVERY_SLEEP_MS);
  await runFixture("run-bra170-fast-6", RECOVERY_SLEEP_MS);
  await runFixture("run-bra170-fast-7", RECOVERY_SLEEP_MS);
  await runFixture("run-bra170-fast-8", RECOVERY_SLEEP_MS);
  const intCyc3 = runLoopCycle(STATE_DIR);
  const intRecovery = intCyc3.auditReport!.results.find(
    (r) => r.metric === "wallMs" && r.workflow === stageSplit?.workflow,
  );
  check(
    intCyc3.closedHelped.length === 1 && intCyc3.closedHelped[0]?.proposalId === stageSplit?.proposalId,
    `INT OK: the recovery cycle closes the stage-split helped (got closedHelped [${intCyc3.closedHelped.map((p) => p.proposalId).join(", ")}], recovery audit ${intRecovery?.verdict} observed ${intRecovery?.observed}ms threshold ${intRecovery?.threshold}ms)`,
  );
  check(intCyc3.closePending.length === 0, "INT OK: nothing is pending — the helped close was applied");
  check(
    intCyc3.stillOpen.length === 1 && intCyc3.stillOpen[0]?.proposalId === dispatchRule?.proposalId,
    `INT OK: the dispatch-rule stays open — its workflow still has failed runs in the window (got stillOpen [${intCyc3.stillOpen.map((p) => p.proposalId).join(", ")}])`,
  );
  check(intCyc3.cycle.openCycles[dispatchRule?.proposalId ?? ""] === 2, `INT OK: the dispatch-rule counts openCycles 2 (got ${intCyc3.cycle.openCycles[dispatchRule?.proposalId ?? ""]})`);
  check(loadProposals(proposalsFile(STATE_DIR)).proposals.length === 3, "INT OK: the proposals file holds exactly 3 lines — the 2 originals plus the close line");
  const foldedInt = loadLatestProposals(proposalsFile(STATE_DIR)).proposals;
  check(
    foldedInt.find((p) => p.proposalId === stageSplit?.proposalId)?.status === "closed" &&
      foldedInt.find((p) => p.proposalId === stageSplit?.proposalId)?.closure?.outcome === "helped",
    `INT OK: the folded view reads the stage-split closed helped (got ${foldedInt.find((p) => p.proposalId === stageSplit?.proposalId)?.status}/${foldedInt.find((p) => p.proposalId === stageSplit?.proposalId)?.closure?.outcome ?? "no closure"}, folded [${foldedInt.map((p) => `${p.kind}:${p.status}`).join(", ")}])`,
  );
  check(
    foldedInt.find((p) => p.proposalId === dispatchRule?.proposalId)?.status === "proposed",
    "INT OK: the folded view still reads the dispatch-rule proposed",
  );
  const intCyc4 = runLoopCycle(STATE_DIR);
  check(intCyc4.noNewData, "INT OK: the cycle right after, with no new runs, records no new data");
  check(loadLoopCycles(loopFile(STATE_DIR)).cycles.length === 4, "INT OK: the loop file holds 4 cycle records");

  // ------------------------------------------------------- C. e2e (CLI)
  console.log("=== C. e2e: real CLI runs + the loop CLI ===");
  if (!process.env.DURABLETS_HOST) {
    fail("E2E FAIL: DURABLETS_HOST is not set — run.sh sets it; refusing to guess a C host");
  } else {
    async function cliRun(stateDir: string, sleepMs: number): Promise<{ rc: number; out: string; err: string }> {
      const p = spawn(
        [BUN, path.join(ROOT, "src", "cli.ts"), "run", WORKFLOW, "--wait", "--adapter", "direct", "--clock", "real", "--state-dir", stateDir, "--input", JSON.stringify({ sleepMs })],
        { stdout: "pipe", stderr: "pipe", env: { ...process.env } },
      );
      const [out, err] = await Promise.all([
        new Response(p.stdout).text().catch(() => ""),
        new Response(p.stderr).text().catch(() => ""),
      ]);
      return { rc: await p.exited, out, err };
    }
    async function loopCli(stateDir: string, extra: string[] = []): Promise<{ rc: number; out: string; err: string }> {
      const p = spawn(
        [BUN, path.join(ROOT, "src", "microarchitecture-loop.ts"), "--state-dir", stateDir, ...extra],
        { stdout: "pipe", stderr: "pipe", env: { ...process.env } },
      );
      const [out, err] = await Promise.all([
        new Response(p.stdout).text().catch(() => ""),
        new Response(p.stderr).text().catch(() => ""),
      ]);
      return { rc: await p.exited, out, err };
    }

    for (let i = 1; i <= 3; i++) {
      const r = await cliRun(E2E_DIR, SEED_SLEEP_MS);
      check(r.rc === 0, `E2E OK: seed CLI run ${i} exits 0 (got ${r.rc})`);
    }
    const e2eCyc1 = await loopCli(E2E_DIR);
    check(e2eCyc1.rc === 0, `E2E OK: the seed loop CLI exits 0 (got ${e2eCyc1.rc})`);
    check(e2eCyc1.out.includes("0 proposal(s)"), `E2E OK: the seed cycle derives 0 proposals (got: ${e2eCyc1.out.split("\n")[0]})`);
    for (let i = 1; i <= 3; i++) {
      const r = await cliRun(E2E_DIR, SLOW_SLEEP_MS);
      check(r.rc === 0, `E2E OK: slow CLI run ${i} exits 0 (got ${r.rc})`);
    }
    const e2eCyc2 = await loopCli(E2E_DIR);
    check(e2eCyc2.rc === 0, `E2E OK: the regression loop CLI exits 0 (got ${e2eCyc2.rc})`);
    check(e2eCyc2.out.includes("1 proposal(s) derived, 1 new"), `E2E OK: the regression cycle derives 1 new proposal (got: ${e2eCyc2.out.split("\n")[0]})`);
    check(loadProposals(proposalsFile(E2E_DIR)).proposals.length === 1, "E2E OK: the proposals file holds 1 proposal after the regression cycle");
    const e2eCyc2b = await loopCli(E2E_DIR);
    check(e2eCyc2b.rc === 0, `E2E OK: the immediate re-run exits 0 (got ${e2eCyc2b.rc})`);
    check(e2eCyc2b.out.includes("NO NEW DATA"), `E2E OK: the immediate re-run reports NO NEW DATA (got: ${e2eCyc2b.out.split("\n")[0]})`);
    for (let i = 1; i <= 5; i++) {
      const r = await cliRun(E2E_DIR, RECOVERY_SLEEP_MS);
      check(r.rc === 0, `E2E OK: recovery CLI run ${i} exits 0 (got ${r.rc})`);
    }
    const e2eCyc3 = await loopCli(E2E_DIR);
    check(e2eCyc3.rc === 0, `E2E OK: the recovery loop CLI exits 0 (got ${e2eCyc3.rc})`);
    check(e2eCyc3.out.includes("CLOSED") && !e2eCyc3.out.includes("CLOSE PENDING"), `E2E OK: the recovery cycle closes helped through the CLI (got: ${e2eCyc3.out.split("\n").slice(1).join(" ")})`);
    check(loadProposals(proposalsFile(E2E_DIR)).proposals.length === 2, "E2E OK: the proposals file holds exactly 2 lines — the original plus the superseding close line");
    const foldedE2e = loadLatestProposals(proposalsFile(E2E_DIR)).proposals;
    check(
      foldedE2e.length === 1 && foldedE2e[0].status === "closed" && foldedE2e[0].closure?.outcome === "helped",
      "E2E OK: the folded view reads the proposal closed helped after the CLI recovery cycle",
    );
    check(
      fs.readFileSync(WORKFLOW, "utf8") === fixtureBefore,
      "E2E OK: the fixture workflow file is byte-identical after the loop CLI — the loop never self-applies",
    );

    const e2eEmpty = await loopCli(E2E_EMPTY_DIR);
    check(e2eEmpty.rc === 0, `E2E OK: the loop CLI on an empty state dir exits 0 (got ${e2eEmpty.rc})`);
    check(e2eEmpty.out.includes("NO NEW DATA"), `E2E OK: the empty run reports NO NEW DATA (got: ${e2eEmpty.out.split("\n")[0]})`);
    const emptyCycles = loadLoopCycles(loopFile(E2E_EMPTY_DIR)).cycles;
    check(emptyCycles.length === 1 && emptyCycles[0].noNewData === true, "E2E OK: the empty run records one no-new-data cycle");
    check(!fs.existsSync(proposalsFile(E2E_EMPTY_DIR)), "E2E OK: no proposals file is written when there is nothing to propose");

    const badArg = await loopCli(E2E_DIR, ["--nope"]);
    check(badArg.rc === 1, `E2E OK: an unknown arg exits 1 (got ${badArg.rc})`);
    const applyArg = await loopCli(E2E_DIR, ["apply"]);
    check(applyArg.rc === 1, `E2E OK: there is no apply subcommand — 'apply' exits 1 (got ${applyArg.rc})`);
    const missingValue = await loopCli(E2E_DIR, ["--window"]);
    check(missingValue.rc === 1, `E2E OK: a flag with a missing value exits 1 (got ${missingValue.rc})`);
    check(missingValue.err.includes("usage:"), `E2E OK: the missing-value error prints usage (got: ${missingValue.err.slice(0, 80)})`);
    const flagAsValue = await loopCli(E2E_DIR, ["--window", "--state-dir"]);
    check(flagAsValue.rc === 1, `E2E OK: a flag consumed as another flag's value exits 1 (got ${flagAsValue.rc})`);
    check(!fs.existsSync(path.join(ROOT, "--window")), "E2E OK: the rejected invocation writes no garbage '--window' directory");

    // Corrupt baselines, last: three more runs first so the data
    // gate passes and the audit actually runs (and fails loudly).
    const corruptPath = workflowBaselinesFile(E2E_DIR);
    fs.writeFileSync(corruptPath, "{not json\n");
    for (let i = 1; i <= 3; i++) {
      const r = await cliRun(E2E_DIR, 30);
      check(r.rc === 0, `E2E OK: post-corruption CLI run ${i} exits 0 (got ${r.rc})`);
    }
    const corrupt = await loopCli(E2E_DIR);
    check(corrupt.rc === 1, `E2E OK: a corrupt baselines file exits 1 (got ${corrupt.rc})`);
    check(corrupt.err.includes("corrupt"), `E2E OK: the corrupt-baselines error says corrupt (got: ${corrupt.err.slice(0, 120)})`);
  }

  if (FAILURES.length > 0) {
    console.log(`\nFAIL bra170 audit-driven workflow revisions as a standing loop — ${FAILURES.length} check(s) failed`);
    return 1;
  }
  console.log("\nPASS bra170 audit-driven workflow revisions as a standing loop (audit cycle proposes revisions in the proposal format; each proposal is reviewed like any workflow change; the next audit measures before/after and closes with the numbers — helped, or not-helped after 3 open cycles; the loop never self-applies; closes are the contract's superseding lines, applied through the BRA-161 close function)");
  return 0;
}

process.exit(await main());
