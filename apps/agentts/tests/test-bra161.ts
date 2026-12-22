#!/usr/bin/env bun
/**
 * Self-improving microarchitecture proposer (Linear BRA-161 — r3).
 *
 * The run ledger (BRA-165) supplies per-run stage times and the
 * efficiency audit (BRA-166) supplies the bottleneck calls, but
 * nothing turned them into microarchitecture revisions. This build
 * is the mechanism: src/microarchitecture.ts reads the ledger, runs
 * the audit in-memory, and derives revision proposals — what
 * changes, in what order, with what measured effect predicted.
 * Each proposal carries the measurement that closes it (the audit
 * metric, its baseline and threshold, the window, and the
 * closesWhen condition), so a proposal is closed by measurement,
 * never by assertion. The mechanism proposes; it never self-applies
 * — there is no apply function in the module and no `apply`
 * subcommand in the CLI, and proposals are written append-only to
 * <stateDir>/ledger/microarchitecture-proposals.jsonl for the lead +
 * Quality gate to dispose of. A proposal that removes or weakens a
 * safety check is flagged, never silently applied.
 *
 * Sections:
 *   A. Unit — pure derivation / validation / dedup on synthetic
 *      ledger entries and audit reports (no host, no engine):
 *      the three derivation rules, ordering, proposal ids, the
 *      safety scan, the ready/flagged split, file round trips,
 *      and runProposer on a hand-built state dir (baselines file
 *      byte-identical afterwards — the audit run inside the
 *      proposer is read-only).
 *   B. Integration — Host + mock adapter + REAL clock: real runs of
 *      the propose fixture seed a baseline, regress, and fail runs
 *      of another workflow land in the same ledger; runProposer
 *      derives the stage-split + dispatch-rule proposals, the
 *      fixture file is byte-identical afterwards (never
 *      self-applied), and a second run appends nothing (dedup).
 *   C. E2E — real CLI runs (direct adapter, real exec/clock, no
 *      mocks) plus the proposer CLI (`bun
 *      src/microarchitecture.ts`): regression flagged with numbers
 *      as a proposal, dedup across runs, no proposals on an empty
 *      state dir, bad args and corrupt baselines exit 1, and the
 *      fixture file untouched by the CLI.
 *
 *   DURABLETS_HOST=<built C host> DQUICKTS=<dquickts tree> bun tests/test-bra161.ts
 *   (run.sh sets both.)
 *
 * Run outputs go to $BRA161_WORKDIR (scratch, set by run.sh) or a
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
  auditMetricId,
  type WorkflowBaselinesFile,
} from "../src/workflow-audit";
import * as micro from "../src/microarchitecture";
import {
  deriveProposals,
  validateProposal,
  splitProposals,
  loadProposals,
  loadLatestProposals,
  foldProposals,
  appendProposals,
  closeProposal,
  runProposer,
  proposalsFile,
  proposalIdFor,
  type MicroarchitectureProposal,
} from "../src/microarchitecture";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";

const WORKDIR = process.env.BRA161_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bra161-"));
const STATE_DIR = path.join(WORKDIR, "state");
const E2E_DIR = path.join(WORKDIR, "e2e-state");
const E2E_EMPTY_DIR = path.join(WORKDIR, "e2e-empty-state");
for (const d of [STATE_DIR, E2E_DIR, E2E_EMPTY_DIR]) fs.mkdirSync(d, { recursive: true });

// Standing rule: any test that submits in-process sets
// AGENTTS_WORKER_SERVER first, or notifyEvent posts to the
// production port 18741. No test server runs here, so point it at
// a dead port — notifyEvent is fire-and-forget.
process.env.AGENTTS_WORKER_SERVER = "http://127.0.0.1:9";

const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-bra161-propose.ts");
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

// Margin class (rotation-71 triage 3): the §B/§C fixtures seed a
// baseline from 30ms-sleep fast runs, then regress with slow runs
// that must cross the audit threshold (baseline x 4.0 latency
// multiple, workflow-audit.ts). Fixed absolute bounds break under
// drive load: the seeded wall median inflates (696ms observed vs
// the old unnamed <500 plausibility bound), the threshold rises
// with it, and a fixed slow sleep no longer crosses — one cascade
// of 10 FAILs. The plausibility bound is named and generous, and
// the slow sleep is DERIVED from the seeded baseline (10x, floored)
// so the slow median crosses 4x baseline by construction at any
// load — 10x, not merely >4x, because the §C --window 10 median
// over 3 fast + 3 slow runs averages the fast max with the slow
// min ((1+f)/2 must exceed 4, so f must exceed 7 with margin)
// load. An absurd/hung baseline fails named, never crashes.
const FAST_BASELINE_PLAUSIBLE_MS = 10_000;
const AUDIT_LATENCY_MULTIPLE = 4.0;
function deriveSlowSleepMs(
  baselineMs: unknown,
  floorMs: number,
): { ok: boolean; slowMs: number; reason: string } {
  if (typeof baselineMs !== "number" || !Number.isFinite(baselineMs) || baselineMs <= 0) {
    return {
      ok: false,
      slowMs: floorMs,
      reason: `baseline ${String(baselineMs)} is not a positive finite median`,
    };
  }
  if (baselineMs > FAST_BASELINE_PLAUSIBLE_MS) {
    return {
      ok: false,
      slowMs: floorMs,
      reason: `baseline ${baselineMs}ms exceeds FAST_BASELINE_PLAUSIBLE_MS=${FAST_BASELINE_PLAUSIBLE_MS} (fast runs hung?)`,
    };
  }
  return { ok: true, slowMs: Math.max(floorMs, Math.ceil(baselineMs * 10)), reason: "" };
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

function mkProposal(change: string): MicroarchitectureProposal {
  return {
    version: 1,
    proposalId: "bra161-test",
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
  };
}

async function main(): Promise<number> {
  // ---------------------------------------------------------- A. unit
  console.log("=== A. unit: pure derivation / validation / dedup ===");
  // The mechanism never self-applies, by construction: no apply
  // function exists in the module at all.
  const exportedNames = Object.keys(micro);
  check(
    !exportedNames.some((n) => n.toLowerCase().includes("apply")),
    `UNIT OK: the module exports no apply function (exports: ${exportedNames.filter((n) => n.toLowerCase().includes("apply")).join(", ") || "none"})`,
  );
  check(
    typeof (micro as unknown as Record<string, unknown>).applyProposal === "undefined",
    "UNIT OK: applyProposal does not exist on the module",
  );

  // R1: a latency FAIL derives one stage-split proposal carrying
  // the predicted measured effect + the measurement that closes it.
  const file1 = emptyFile();
  const seed3 = [mkEntry("r1", "wf", 98), mkEntry("r2", "wf", 102), mkEntry("r3", "wf", 100)];
  auditWorkflows(seed3, file1);
  const regressed = [...seed3, mkEntry("r4", "wf", 445), mkEntry("r5", "wf", 452), mkEntry("r6", "wf", 448)];
  const rep1 = auditWorkflows(regressed, file1);
  check(rep1.results.find((r) => r.metric === "wallMs")?.verdict === "fail", "UNIT OK: the audit FAILs the regressed workflow (input to R1)");
  const props1 = deriveProposals(rep1);
  check(props1.length === 1, `UNIT OK: one bottleneck call derives one proposal (got ${props1.length})`);
  const p1 = props1[0];
  check(p1.kind === "stage-split", `UNIT OK: a latency FAIL derives a stage-split proposal (got ${p1.kind})`);
  check(p1.metric === "wallMs" && p1.workflow === "wf", "UNIT OK: the proposal names the workflow + metric");
  check(
    p1.predictedEffect.before === 445 && p1.predictedEffect.after === 400 &&
      p1.predictedEffect.delta === 45 && p1.predictedEffect.deltaPct === 10.1,
    `UNIT OK: predicted effect is before 445 -> after 400, delta 45, -10.1% (got ${p1.predictedEffect.before} -> ${p1.predictedEffect.after}, delta ${p1.predictedEffect.delta}, ${p1.predictedEffect.deltaPct}%)`,
  );
  check(
    p1.predictedEffect.basis.includes("audit threshold"),
    "UNIT OK: the prediction carries its basis (return to at most the audit threshold)",
  );
  check(
    p1.measurement.metricId === "wf::wallMs" && p1.measurement.baseline === 100 &&
      p1.measurement.threshold === 400 && p1.measurement.window === 5 &&
      p1.measurement.closesWhen.includes("<= threshold 400"),
    `UNIT OK: the proposal carries the measurement that closes it (metric wf::wallMs, baseline 100, threshold 400, window 5; closesWhen: ${p1.measurement.closesWhen})`,
  );
  check(p1.order === 1 && p1.status === "proposed", `UNIT OK: order 1, status proposed (got ${p1.order}/${p1.status})`);
  check(p1.safety.removesSafetyCheck === false, "UNIT OK: a derived proposal carries no safety flag");
  check(
    p1.proposalId === proposalIdFor("wf", "wallMs", "stage-split", 445),
    `UNIT OK: the proposal id is deterministic (got ${p1.proposalId})`,
  );
  const props1Again = deriveProposals(rep1);
  check(
    props1Again[0].proposalId === p1.proposalId,
    "UNIT OK: deriving twice from the same report gives the same proposal id",
  );
  // NOTE 9 fix: the R1 change text no longer claims the proposer
  // knows which stage is slowest — the ledger carries no per-stage
  // breakdown, so the proposal is a direction ("split a stage").
  check(
    p1.change.includes("Split a stage of workflow wf"),
    `UNIT OK: the R1 change text says "split a stage of workflow" (got: ${p1.change.slice(0, 60)}...)`,
  );
  check(!p1.change.includes("slowest"), "UNIT OK: the R1 change text does not claim a slowest stage");

  // NOTE 4 fix: the derivation window is threaded through — the
  // recorded measurement.window and closesWhen agree with the
  // window the audit actually used.
  const props1w10 = deriveProposals(rep1, 10);
  check(props1w10.length === 1, `UNIT OK: deriving with window 10 still derives one proposal (got ${props1w10.length})`);
  check(
    props1w10[0].measurement.window === 10,
    `UNIT OK: the derived proposal records measurement.window 10 (got ${props1w10[0].measurement.window})`,
  );
  check(
    props1w10[0].measurement.closesWhen.includes("last 10 done runs"),
    `UNIT OK: closesWhen agrees with the window used (got: ${props1w10[0].measurement.closesWhen})`,
  );
  check(
    props1[0].measurement.window === 5,
    `UNIT OK: deriveProposals defaults to window 5 (got ${props1[0].measurement.window})`,
  );

  // R2: a tokens FAIL derives a cache proposal.
  const file2 = emptyFile();
  const mixed = [
    mkEntry("r1", "wf", 100, { tokens: 1000 }),
    mkEntry("r2", "wf", 100, { tokens: 1100 }),
    mkEntry("r3", "wf", 100, { tokens: 1050 }),
    mkEntry("r4", "wf", 100),
    mkEntry("r5", "wf", 100),
  ];
  auditWorkflows(mixed, file2);
  const tokReg = [
    ...mixed,
    mkEntry("t1", "wf", 100, { tokens: 4200 }),
    mkEntry("t2", "wf", 100, { tokens: 4250 }),
    mkEntry("t3", "wf", 100, { tokens: 4150 }),
  ];
  const rep2 = auditWorkflows(tokReg, file2);
  check(rep2.results.find((r) => r.metric === "tokens")?.verdict === "fail", "UNIT OK: the audit FAILs the token regression (input to R2)");
  const props2 = deriveProposals(rep2);
  check(props2.length === 1, `UNIT OK: one token bottleneck derives one proposal (got ${props2.length})`);
  check(props2[0].kind === "cache", `UNIT OK: a tokens FAIL derives a cache proposal (got ${props2[0].kind})`);
  check(
    props2[0].predictedEffect.before === 4200 && props2[0].predictedEffect.after === 3150 &&
      props2[0].predictedEffect.deltaPct === 25,
    `UNIT OK: token prediction is 4200 -> 3150, -25% (got ${props2[0].predictedEffect.before} -> ${props2[0].predictedEffect.after}, ${props2[0].predictedEffect.deltaPct}%)`,
  );

  // R3: >= 2 failed runs with no FAIL metric derives a dispatch-rule
  // proposal; one failed run is noise and derives nothing.
  const file3 = emptyFile();
  const flaky = [
    mkEntry("f1", "flaky", 100),
    mkEntry("f2", "flaky", 100),
    mkEntry("f3", "flaky", 100),
    mkEntry("f4", "flaky", 60000, { status: "failed" }),
    mkEntry("f5", "flaky", 60000, { status: "failed" }),
  ];
  const rep3 = auditWorkflows(flaky, file3);
  check(rep3.results.every((r) => r.verdict !== "fail"), "UNIT OK: no metric FAILs for the flaky workflow (R3's precondition)");
  const props3 = deriveProposals(rep3);
  check(props3.length === 1, `UNIT OK: 2 failed runs derive one proposal (got ${props3.length})`);
  check(props3[0].kind === "dispatch-rule", `UNIT OK: failing runs derive a dispatch-rule proposal (got ${props3[0].kind})`);
  check(props3[0].metric === "failedRuns", `UNIT OK: the dispatch-rule metric is failedRuns (got ${props3[0].metric})`);
  check(
    props3[0].predictedEffect.before === 2 && props3[0].predictedEffect.after === 0 &&
      props3[0].predictedEffect.deltaPct === 100,
    `UNIT OK: dispatch prediction is 2 -> 0 failed runs, -100% (got ${props3[0].predictedEffect.before} -> ${props3[0].predictedEffect.after})`,
  );
  check(
    props3[0].measurement.baseline === null && props3[0].measurement.threshold === null &&
      props3[0].measurement.closesWhen.includes("0 failed runs"),
    "UNIT OK: the dispatch measurement has no audit baseline — closesWhen carries the condition",
  );
  const oneFail = auditWorkflows(
    [mkEntry("f1", "flaky", 100), mkEntry("f2", "flaky", 100), mkEntry("f3", "flaky", 100), mkEntry("f4", "flaky", 60000, { status: "failed" })],
    emptyFile(),
  );
  check(deriveProposals(oneFail).length === 0, "UNIT OK: one failed run is noise — no proposal");

  // No bottleneck calls: a green workflow and an empty ledger
  // derive nothing.
  const green = auditWorkflows(seed3, emptyFile());
  check(deriveProposals(green).length === 0, "UNIT OK: a green workflow derives no proposals");
  const emptyRep = auditWorkflows([], emptyFile());
  check(deriveProposals(emptyRep).length === 0, "UNIT OK: an empty ledger derives no proposals");

  // Ordering: biggest predicted effect first, order 1..n.
  const file4 = emptyFile();
  const seedA = [mkEntry("a1", "wfA", 100), mkEntry("a2", "wfA", 100), mkEntry("a3", "wfA", 100)];
  const seedB = [mkEntry("b1", "wfB", 100), mkEntry("b2", "wfB", 100), mkEntry("b3", "wfB", 100)];
  auditWorkflows([...seedA, ...seedB], file4);
  const both = [
    ...seedA, ...seedB,
    mkEntry("a4", "wfA", 800), mkEntry("a5", "wfA", 800), mkEntry("a6", "wfA", 800),
    mkEntry("b4", "wfB", 500), mkEntry("b5", "wfB", 500), mkEntry("b6", "wfB", 500),
  ];
  const rep4 = auditWorkflows(both, file4);
  const props4 = deriveProposals(rep4);
  check(props4.length === 2, `UNIT OK: two bottleneck calls derive two proposals (got ${props4.length})`);
  check(
    props4[0]?.workflow === "wfA" && props4[0]?.order === 1 && props4[0]?.predictedEffect.deltaPct === 50,
    `UNIT OK: the biggest effect is order 1 (wfA, -50%, got ${props4[0]?.workflow} #${props4[0]?.order} ${props4[0]?.predictedEffect.deltaPct}%)`,
  );
  check(
    props4[1]?.workflow === "wfB" && props4[1]?.order === 2 && props4[1]?.predictedEffect.deltaPct === 20,
    `UNIT OK: the smaller effect is order 2 (wfB, -20%, got ${props4[1]?.workflow} #${props4[1]?.order} ${props4[1]?.predictedEffect.deltaPct}%)`,
  );

  // Safety scan: a weakening verb + a safety noun flags the
  // proposal; adding a gate does not.
  const removed = validateProposal(mkProposal("Remove the conflict check from the merge step"));
  check(removed.safety.removesSafetyCheck === true, "UNIT OK: removing the conflict check is flagged");
  check(removed.safety.flags.includes("conflict"), `UNIT OK: the flag names the safety noun (got [${removed.safety.flags.join(", ")}])`);
  const skipped = validateProposal(mkProposal("Skip validation of the workflow file before dispatch"));
  check(skipped.safety.removesSafetyCheck === true && skipped.safety.flags.includes("validat"), "UNIT OK: skipping validation is flagged");
  const loosened = validateProposal(mkProposal("Loosen the threshold for the slow workflow"));
  check(loosened.safety.removesSafetyCheck === true && loosened.safety.flags.includes("threshold"), "UNIT OK: loosening the threshold is flagged");
  const added = validateProposal(mkProposal("Add a confirm gate before dispatch of the slow workflow"));
  check(added.safety.removesSafetyCheck === false, "UNIT OK: adding a confirm gate is NOT flagged");
  const cached = validateProposal(mkProposal("Cache repeated work in workflow wf"));
  check(cached.safety.removesSafetyCheck === false, "UNIT OK: a cache proposal is NOT flagged");
  const split = splitProposals([removed, added, skipped]);
  check(
    split.ready.length === 1 && split.ready[0] === added &&
      split.flagged.length === 2,
    `UNIT OK: the ready list holds only the unflagged proposal (ready ${split.ready.length}, flagged ${split.flagged.length})`,
  );

  // NOTE 1 fix: the safety scan covers paraphrase phrasings for
  // weakening a check, not just the direct verbs.
  const paraphrases: Array<[string, string]> = [
    ["Turn off the conflict check", "conflict"],
    ["Relax the threshold", "threshold"],
    ["Make the gate optional", "gate"],
    ["Reduce the check frequency", "check"],
    ["Defer the fingerprint guard", "fingerprint"],
    ["Skip the review step", "review"],
  ];
  for (const [text, noun] of paraphrases) {
    const flagged = validateProposal(mkProposal(text));
    check(
      flagged.safety.removesSafetyCheck === true && flagged.safety.flags.includes(noun),
      `UNIT OK: "${text}" is flagged (flags [${flagged.safety.flags.join(", ")}])`,
    );
  }

  // NOTE 2 fix: the scan reads only the action portion — a
  // weakening-verb substring in a workflow path cannot false-flag
  // a derived proposal.
  const fileSkip = emptyFile();
  const seedSkip = [mkEntry("s1", "skip-check-wf", 100), mkEntry("s2", "skip-check-wf", 100), mkEntry("s3", "skip-check-wf", 100)];
  auditWorkflows(seedSkip, fileSkip);
  const regSkip = [
    ...seedSkip,
    mkEntry("s4", "skip-check-wf", 445),
    mkEntry("s5", "skip-check-wf", 452),
    mkEntry("s6", "skip-check-wf", 448),
  ];
  const repSkip = auditWorkflows(regSkip, fileSkip);
  const propsSkip = deriveProposals(repSkip);
  check(propsSkip.length === 1, `UNIT OK: the skip-check workflow derives one proposal (got ${propsSkip.length})`);
  check(
    propsSkip[0].safety.removesSafetyCheck === false,
    `UNIT OK: a workflow path containing "skip-check" does NOT false-flag its derived proposal (flags [${propsSkip[0].safety.flags.join(", ")}])`,
  );

  // File round trip + dedup: append once, append again, one line.
  const propDir = path.join(WORKDIR, "prop-state");
  fs.mkdirSync(propDir, { recursive: true });
  const propFile = proposalsFile(propDir);
  const first = appendProposals(propFile, props1);
  check(first.appended === 1 && first.duplicates === 0, `UNIT OK: first append writes 1 (got appended ${first.appended}, duplicates ${first.duplicates})`);
  check(fs.existsSync(propFile), "UNIT OK: the proposals file lives under <stateDir>/ledger/");
  const second = appendProposals(propFile, props1);
  check(second.appended === 0 && second.duplicates === 1, `UNIT OK: re-appending the same proposal is a duplicate (got appended ${second.appended}, duplicates ${second.duplicates})`);
  const loaded = loadProposals(propFile);
  check(loaded.proposals.length === 1 && loaded.skipped === 0, `UNIT OK: the proposals file round-trips 1 proposal (got ${loaded.proposals.length}, skipped ${loaded.skipped})`);
  check(loaded.proposals[0].proposalId === p1.proposalId, "UNIT OK: the round-tripped proposal keeps its id");
  fs.appendFileSync(propFile, "{not json\n");
  const loadedBad = loadProposals(propFile);
  check(loadedBad.proposals.length === 1 && loadedBad.skipped === 1, `UNIT OK: a corrupt proposals line is skipped, never fatal (got ${loadedBad.proposals.length} proposals, skipped ${loadedBad.skipped})`);

  // NOTE 5 fix: closure is a superseding appended line with the
  // same proposalId — the file stays append-only, and the latest
  // line per proposalId is the current state.
  const closeDir = path.join(WORKDIR, "close-state");
  fs.mkdirSync(closeDir, { recursive: true });
  const closeFile = proposalsFile(closeDir);
  const cFirst = appendProposals(closeFile, props1);
  check(cFirst.appended === 1, `UNIT OK: the close-state file holds the proposal (got appended ${cFirst.appended})`);
  const closed = closeProposal(closeFile, p1.proposalId, "helped", { metricId: "wf::wallMs", observed: 280, window: 5 });
  check(
    closed.status === "closed" && closed.closure?.outcome === "helped",
    `UNIT OK: closeProposal returns a closed line with outcome helped (got ${closed.status}/${closed.closure?.outcome})`,
  );
  check(closed.proposalId === p1.proposalId, "UNIT OK: the closed line keeps the same proposalId");
  check(
    closed.closure?.measurement.observed === 280 && closed.closure?.measurement.window === 5,
    "UNIT OK: the closed line carries the closing measurement (observed 280, window 5)",
  );
  const rawClosed = loadProposals(closeFile);
  check(rawClosed.proposals.length === 2, `UNIT OK: closing appends a superseding line — the raw file holds 2 lines (got ${rawClosed.proposals.length})`);
  const latest1 = loadLatestProposals(closeFile);
  check(
    latest1.proposals.length === 1 && latest1.proposals[0].status === "closed" &&
      latest1.proposals[0].closure?.outcome === "helped",
    `UNIT OK: loadLatestProposals folds to the closed line (got ${latest1.proposals.length} proposal(s), ${latest1.proposals[0].status}/${latest1.proposals[0].closure?.outcome})`,
  );
  closeProposal(closeFile, p1.proposalId, "not-helped", { metricId: "wf::wallMs", observed: 320, window: 5 });
  const latest2 = loadLatestProposals(closeFile);
  check(
    latest2.proposals.length === 1 && latest2.proposals[0].closure?.outcome === "not-helped",
    "UNIT OK: a second close supersedes the first (latest wins)",
  );
  check(
    loadProposals(closeFile).proposals.length === 3,
    "UNIT OK: the raw file keeps all three lines as the audit trail",
  );
  let threwUnknown = false;
  try {
    closeProposal(closeFile, "bra161-no-such-proposal", "helped", { metricId: "wf::wallMs", observed: 1, window: 5 });
  } catch {
    threwUnknown = true;
  }
  check(threwUnknown, "UNIT OK: closing an unknown proposalId throws");
  check(
    foldProposals([props1[0], closed]).length === 1 && foldProposals([props1[0], closed])[0].status === "closed",
    "UNIT OK: foldProposals keeps the latest line per proposalId",
  );

  // runProposer on a hand-built state dir: derives, appends, and
  // leaves the baselines file byte-identical (the audit run inside
  // the proposer is read-only — the audit step owns baselines).
  const synthDir = path.join(WORKDIR, "synth-state");
  fs.mkdirSync(path.join(synthDir, "ledger"), { recursive: true });
  fs.writeFileSync(
    ledgerFile(synthDir),
    [...seed3, ...regressed.slice(3)].map((e) => JSON.stringify(e)).join("\n") + "\n",
  );
  const synthBaselines = {
    version: 1,
    generated: "2026-11-20T00:00:00.000Z",
    metrics: {
      "wf::wallMs": { unit: "ms", kind: "latency", baseline: 100, threshold: 300, multiple: 3, history: [], greenStreak: 0 },
    },
  };
  const synthBasePath = workflowBaselinesFile(synthDir);
  fs.writeFileSync(synthBasePath, JSON.stringify(synthBaselines, null, 2) + "\n");
  const synthBefore = fs.readFileSync(synthBasePath, "utf8");
  const synthRes = runProposer(synthDir);
  check(synthRes.proposals.length === 1, `UNIT OK: runProposer derives 1 proposal from the synthetic state dir (got ${synthRes.proposals.length})`);
  check(synthRes.appended === 1 && synthRes.duplicates === 0, `UNIT OK: runProposer appends 1 (got appended ${synthRes.appended}, duplicates ${synthRes.duplicates})`);
  check(synthRes.ready.length === 1 && synthRes.flagged.length === 0, "UNIT OK: the synthetic proposal is ready, none flagged");
  check(synthRes.entriesRead === 6, `UNIT OK: the proposer read 6 ledger entries (got ${synthRes.entriesRead})`);
  check(
    fs.readFileSync(synthBasePath, "utf8") === synthBefore,
    "UNIT OK: the baselines file is byte-identical after runProposer — the audit run inside is read-only",
  );
  check(!fs.existsSync(path.join(synthDir, "ledger", "workflow-ratchet.log")), "UNIT OK: runProposer writes no ratchet log");
  const synthRes2 = runProposer(synthDir);
  check(synthRes2.appended === 0 && synthRes2.duplicates === 1, `UNIT OK: a second runProposer appends nothing (got appended ${synthRes2.appended}, duplicates ${synthRes2.duplicates})`);
  check(loadProposals(proposalsFile(synthDir)).proposals.length === 1, "UNIT OK: the proposals file still holds exactly 1 proposal");

  // NOTE 4 fix, end to end: runProposer with --window 10 threads
  // the window through the audit into the recorded measurement.
  // (3 seed + 7 regressed entries, so the window-10 median still
  // exceeds the threshold.)
  const synthDir10 = path.join(WORKDIR, "synth-state-10");
  fs.mkdirSync(path.join(synthDir10, "ledger"), { recursive: true });
  const entries10 = [
    mkEntry("w1", "wf", 98), mkEntry("w2", "wf", 102), mkEntry("w3", "wf", 100),
    mkEntry("w4", "wf", 445), mkEntry("w5", "wf", 452), mkEntry("w6", "wf", 448),
    mkEntry("w7", "wf", 446), mkEntry("w8", "wf", 450), mkEntry("w9", "wf", 449),
    mkEntry("w10", "wf", 447),
  ];
  fs.writeFileSync(ledgerFile(synthDir10), entries10.map((e) => JSON.stringify(e)).join("\n") + "\n");
  fs.writeFileSync(workflowBaselinesFile(synthDir10), JSON.stringify(synthBaselines, null, 2) + "\n");
  const synthRes10 = runProposer(synthDir10, { window: 10 });
  check(synthRes10.proposals.length === 1, `UNIT OK: runProposer --window 10 derives 1 proposal (got ${synthRes10.proposals.length})`);
  check(
    synthRes10.proposals[0].measurement.window === 10,
    `UNIT OK: the --window 10 proposal records measurement.window 10 (got ${synthRes10.proposals[0].measurement.window})`,
  );
  check(
    synthRes10.proposals[0].measurement.closesWhen.includes("last 10 done runs"),
    `UNIT OK: the --window 10 closesWhen agrees with the window used (got: ${synthRes10.proposals[0].measurement.closesWhen})`,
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
  await runFixture("run-bra161-fast-1", 30);
  await runFixture("run-bra161-fast-2", 30);
  await runFixture("run-bra161-fast-3", 30);
  const intEntries1 = loadLedger(ledgerFile(STATE_DIR)).entries;
  check(intEntries1.length === 3, `INT OK: three ledger entries after three fast runs (got ${intEntries1.length})`);
  const seedRep = runWorkflowAudit(STATE_DIR);
  const seedWall = seedRep.results.find((r) => r.metric === "wallMs")!;
  check(seedWall.verdict === "seeded", `INT OK: the audit seeds from real runs (verdict ${seedWall.verdict})`);
  const intDerivation = deriveSlowSleepMs(seedWall.baseline, 2000);
  check(
    intDerivation.ok,
    `INT OK: the seeded baseline is a plausible fast-run median (got ${seedWall.baseline}ms, bound FAST_BASELINE_PLAUSIBLE_MS=${FAST_BASELINE_PLAUSIBLE_MS}${intDerivation.ok ? "" : `; ${intDerivation.reason}`})`,
  );
  console.log(
    `MARGIN: bra161 §B baseline ${seedWall.baseline}ms, threshold ${seedWall.threshold}ms, derived slow sleep ${intDerivation.slowMs}ms`,
  );
  // HOSTILE: the derivation classifier pins the rotation-71 shape
  // (baseline 696ms -> slow sleep crosses the 4.0x threshold the
  // fixed 2000ms leg missed) and refuses absurd/hung baselines by
  // name instead of deriving an unbounded sleep or crashing.
  const hostile696 = deriveSlowSleepMs(696, 2000);
  const hostileAbsurd = deriveSlowSleepMs(600_000, 2000);
  const hostileGarbage = deriveSlowSleepMs(Number.NaN, 2000);
  check(
    hostile696.ok && hostile696.slowMs > 696 * AUDIT_LATENCY_MULTIPLE &&
      !hostileAbsurd.ok && hostileAbsurd.reason.includes("FAST_BASELINE_PLAUSIBLE_MS") &&
      !hostileGarbage.ok && hostileGarbage.reason.includes("not a positive finite median"),
    `INT HOSTILE OK: derivation crosses 4.0x at the rotation-71 baseline (696ms -> slow ${hostile696.slowMs}ms > threshold ${696 * AUDIT_LATENCY_MULTIPLE}ms) and absurd/garbage baselines fail named (got absurd ok=${hostileAbsurd.ok}, garbage ok=${hostileGarbage.ok})`,
  );
  check(seedRep.ok, "INT OK: seeding is not a failure");

  await runFixture("run-bra161-slow-1", intDerivation.slowMs);
  await runFixture("run-bra161-slow-2", intDerivation.slowMs);
  await runFixture("run-bra161-slow-3", intDerivation.slowMs);
  host.submit(FAIL_WORKFLOW, { runId: "run-bra161-fail-1", input: { note: "proposer-fail-1" } });
  await host.runQueue();
  host.submit(FAIL_WORKFLOW, { runId: "run-bra161-fail-2", input: { note: "proposer-fail-2" } });
  await host.runQueue();
  const intRes = runProposer(STATE_DIR);
  check(intRes.proposals.length === 2, `INT OK: two bottleneck calls derive two proposals (got ${intRes.proposals.length})`);
  const stageSplit = intRes.proposals.find((p) => p.kind === "stage-split");
  const dispatchRule = intRes.proposals.find((p) => p.kind === "dispatch-rule");
  check(stageSplit !== undefined, "INT OK: the slow workflow derives a stage-split proposal");
  check(dispatchRule !== undefined, "INT OK: the failing workflow derives a dispatch-rule proposal");
  check(
    dispatchRule !== undefined && dispatchRule.order === 1 && stageSplit !== undefined && stageSplit.order === 2,
    `INT OK: the dispatch-rule (100% predicted) orders first, the stage-split second (got dispatch #${dispatchRule?.order}, stage-split #${stageSplit?.order})`,
  );
  check(
    stageSplit !== undefined && stageSplit.workflow === WORKFLOW,
    "INT OK: the stage-split names the fixture workflow",
  );
  check(
    stageSplit !== undefined && typeof stageSplit.predictedEffect.before === "number" &&
      stageSplit.predictedEffect.before > (stageSplit.measurement.threshold ?? 0),
    `INT OK: the stage-split prediction starts above its threshold (before ${stageSplit?.predictedEffect.before}, threshold ${stageSplit?.measurement.threshold})`,
  );
  check(intRes.ready.length === 2 && intRes.flagged.length === 0, `INT OK: both proposals are ready, none flagged (ready ${intRes.ready.length}, flagged ${intRes.flagged.length})`);
  check(intRes.appended === 2, `INT OK: runProposer appends 2 (got ${intRes.appended})`);
  check(loadProposals(proposalsFile(STATE_DIR)).proposals.length === 2, "INT OK: the proposals file holds 2 proposals");
  check(
    fs.readFileSync(WORKFLOW, "utf8") === fixtureBefore,
    "INT OK: the fixture workflow file is byte-identical after the proposer runs — the mechanism never self-applies",
  );
  const intRes2 = runProposer(STATE_DIR);
  check(intRes2.appended === 0 && intRes2.duplicates === 2, `INT OK: a second runProposer appends nothing (got appended ${intRes2.appended}, duplicates ${intRes2.duplicates})`);
  // CROSS-SHIFT: a fresh Host instance (the next shift) over the
  // same durable state dir re-derives the same proposals from the
  // carried ledger/baselines and dedups against the filed ones —
  // state carried across instances, nothing re-appended.
  const hostNextShift = new Host({ stateDir: STATE_DIR, adapter: new MockAdapter({ gates: "auto" }), clock: "real" });
  void hostNextShift;
  const intRes3 = runProposer(STATE_DIR);
  const carriedIds = loadLatestProposals(proposalsFile(STATE_DIR)).proposals.map((p) => p.proposalId).sort();
  const derivedIds = intRes.proposals.map((p) => p.proposalId).sort();
  check(
    intRes3.appended === 0 && intRes3.duplicates === 2 &&
      carriedIds.length === 2 && carriedIds.join(",") === derivedIds.join(","),
    `INT CROSS-SHIFT OK: a fresh instance over the carried state dedups against the filed proposals (appended ${intRes3.appended}, duplicates ${intRes3.duplicates}, carried ids match derived: ${carriedIds.join(",") === derivedIds.join(",")})`,
  );

  // ------------------------------------------------------- C. e2e (CLI)
  console.log("=== C. e2e: real CLI runs + the proposer CLI ===");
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
    async function auditCli(stateDir: string): Promise<{ rc: number; out: string; err: string }> {
      const p = spawn(
        [BUN, path.join(ROOT, "src", "workflow-audit.ts"), "--state-dir", stateDir],
        { stdout: "pipe", stderr: "pipe", env: { ...process.env } },
      );
      const [out, err] = await Promise.all([
        new Response(p.stdout).text().catch(() => ""),
        new Response(p.stderr).text().catch(() => ""),
      ]);
      return { rc: await p.exited, out, err };
    }
    async function proposerCli(stateDir: string, extra: string[] = []): Promise<{ rc: number; out: string; err: string }> {
      const p = spawn(
        [BUN, path.join(ROOT, "src", "microarchitecture.ts"), "--state-dir", stateDir, ...extra],
        { stdout: "pipe", stderr: "pipe", env: { ...process.env } },
      );
      const [out, err] = await Promise.all([
        new Response(p.stdout).text().catch(() => ""),
        new Response(p.stderr).text().catch(() => ""),
      ]);
      return { rc: await p.exited, out, err };
    }

    // C1: seed fast, regress slow, the proposer CLI derives the
    // stage-split proposal with numbers; a second run dedups.
    const e2eFixtureBefore = fs.readFileSync(WORKFLOW, "utf8");
    for (let i = 1; i <= 3; i++) {
      const r = await cliRun(E2E_DIR, 30);
      check(r.rc === 0, `E2E OK: CLI fast run ${i} exits 0 (got ${r.rc})${r.rc !== 0 ? `: ${r.err.slice(-300)}` : ""}`);
    }
    const e2eSeed = await auditCli(E2E_DIR);
    check(e2eSeed.rc === 0 && e2eSeed.out.includes("SEEDED"), `E2E OK: audit CLI seeds from the fast runs (got rc ${e2eSeed.rc})`);
    // Slow sleep derived from the seeded baseline (floor 4000, the
    // old fixed raise): with the 4.0 latency multiple, the slow
    // median — and the C4 --window 10 median over 3 fast + 3 slow
    // runs — must cross 4x the fast baseline at any load. Guarded
    // read: an unreadable baselines file falls back to the floor
    // and the proposer checks below name the consequence.
    let e2eBaseline: unknown = null;
    try {
      const parsed = JSON.parse(fs.readFileSync(workflowBaselinesFile(E2E_DIR), "utf8")) as {
        metrics?: Record<string, { baseline?: unknown }>;
      };
      e2eBaseline = parsed.metrics?.[`${WORKFLOW}::wallMs`]?.baseline ?? null;
    } catch {
      e2eBaseline = null;
    }
    const e2eDerivation = deriveSlowSleepMs(e2eBaseline, 4000);
    console.log(
      `MARGIN: bra161 §C baseline ${String(e2eBaseline)}ms, derived slow sleep ${e2eDerivation.slowMs}ms${e2eDerivation.ok ? "" : ` (fallback: ${e2eDerivation.reason})`}`,
    );
    for (let i = 1; i <= 3; i++) {
      const r = await cliRun(E2E_DIR, e2eDerivation.slowMs);
      check(r.rc === 0, `E2E OK: CLI slow run ${i} exits 0 (got ${r.rc})`);
    }
    const e2eProp = await proposerCli(E2E_DIR);
    check(e2eProp.rc === 0, `E2E OK: proposer CLI exits 0 on the regression (got ${e2eProp.rc})${e2eProp.rc !== 0 ? `: ${e2eProp.err.slice(-300)}` : ""}`);
    check(e2eProp.out.includes("PROPOSED"), `E2E OK: the proposer CLI prints PROPOSED (got: ${e2eProp.out.split("\n")[0] ?? ""})`);
    check(e2eProp.out.includes("stage-split"), "E2E OK: the proposal kind is stage-split");
    check(e2eProp.out.includes("::wallMs"), "E2E OK: the proposal names the wallMs metric");
    check(e2eProp.out.includes("1 new"), `E2E OK: the proposer CLI reports 1 new proposal (got: ${e2eProp.out.split("\n").slice(-2).join(" ")})`);
    const e2eProps = loadProposals(proposalsFile(E2E_DIR));
    check(e2eProps.proposals.length === 1, `E2E OK: the proposals file holds 1 proposal (got ${e2eProps.proposals.length})`);
    check(e2eProps.proposals[0].kind === "stage-split" && e2eProps.proposals[0].status === "proposed", "E2E OK: the filed proposal is a proposed stage-split");
    check(
      e2eProps.proposals[0].measurement.closesWhen.includes("threshold"),
      "E2E OK: the filed proposal carries its closesWhen measurement",
    );
    const e2eProp2 = await proposerCli(E2E_DIR);
    check(e2eProp2.rc === 0, `E2E OK: second proposer CLI exits 0 (got ${e2eProp2.rc})`);
    check(e2eProp2.out.includes("0 new"), `E2E OK: the second run reports 0 new (dedup, got: ${e2eProp2.out.split("\n").slice(-2).join(" ")})`);
    check(loadProposals(proposalsFile(E2E_DIR)).proposals.length === 1, "E2E OK: the proposals file still holds exactly 1 proposal");
    check(
      fs.readFileSync(WORKFLOW, "utf8") === e2eFixtureBefore,
      "E2E OK: the fixture workflow file is byte-identical after the proposer CLI — the mechanism never self-applies",
    );

    // C2: an empty state dir proposes nothing and writes no file.
    const e2eEmpty = await proposerCli(E2E_EMPTY_DIR);
    check(e2eEmpty.rc === 0, `E2E OK: proposer CLI on an empty state dir exits 0 (got ${e2eEmpty.rc})`);
    check(e2eEmpty.out.includes("NO BOTTLENECK CALLS"), `E2E OK: the empty run reports NO BOTTLENECK CALLS (got: ${e2eEmpty.out.split("\n").slice(-2).join(" ")})`);
    check(!fs.existsSync(proposalsFile(E2E_EMPTY_DIR)), "E2E OK: no proposals file is written when there is nothing to propose");

    // C3: bad args and a corrupt baselines file exit 1. There is no
    // `apply` subcommand — asking for one is a bad arg.
    const badArg = await proposerCli(E2E_DIR, ["--nope"]);
    check(badArg.rc === 1, `E2E OK: an unknown arg exits 1 (got ${badArg.rc})`);
    const applyArg = await proposerCli(E2E_DIR, ["apply"]);
    check(applyArg.rc === 1, `E2E OK: there is no apply subcommand — 'apply' exits 1 (got ${applyArg.rc})`);
    fs.mkdirSync(path.join(E2E_EMPTY_DIR, "ledger"), { recursive: true });
    fs.writeFileSync(workflowBaselinesFile(E2E_EMPTY_DIR), "{not json\n");
    const corrupt = await proposerCli(E2E_EMPTY_DIR);
    check(corrupt.rc === 1, `E2E OK: a corrupt baselines file exits 1 (got ${corrupt.rc})`);
    check(corrupt.err.includes("corrupt"), `E2E OK: the corrupt-baselines error says corrupt (got: ${corrupt.err.slice(0, 120)})`);

    // C4: --window threads through the CLI into the recorded
    // measurement — the run derives over 10 runs and the filed
    // proposal records window 10 with a closesWhen to match.
    const e2eW10 = await proposerCli(E2E_DIR, ["--window", "10"]);
    check(e2eW10.rc === 0, `E2E OK: proposer CLI --window 10 exits 0 (got ${e2eW10.rc})${e2eW10.rc !== 0 ? `: ${e2eW10.err.slice(-300)}` : ""}`);
    check(
      e2eW10.out.includes("last 10 done runs"),
      `E2E OK: the --window 10 run records closesWhen over the last 10 done runs (got: ${e2eW10.out.split("\n")[0] ?? ""})`,
    );
    const e2eW10Props = loadProposals(proposalsFile(E2E_DIR)).proposals.filter((p) => p.measurement.window === 10);
    check(
      e2eW10Props.length === 1,
      `E2E OK: the --window 10 run files a proposal with measurement.window 10 (got ${e2eW10Props.length})`,
    );
  }

  if (FAILURES.length > 0) {
    console.log(`\nFAIL bra161 self-improving microarchitecture (${FAILURES.length} failures)`);
    return 1;
  }
  console.log("\nPASS bra161 self-improving microarchitecture (ledger + audit bottleneck calls derive ordered revision proposals with predicted effects + closing measurements; safety-flagged proposals stay out of the ready list; the mechanism never self-applies)");
  return 0;
}

process.exit(await main());
