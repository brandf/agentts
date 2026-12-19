// Audit-driven workflow revisions as a standing loop (BRA-170).
//
// BRA-161 builds the mechanism (the proposer: ledger stage times +
// audit bottleneck calls -> revision proposals, never self-applied).
// This is the loop that makes it routine: each audit cycle proposes
// revisions, each proposal is reviewed the same way any workflow
// change is, and the next audit measures whether the revision helped
// — before/after on the same stage times, closing each revision with
// the numbers.
//
// A cycle, in order:
//   1. The audit runs (BRA-166, runWorkflowAudit) — the audit step
//      owns baselines: it seeds / ratchets / saves them and appends
//      the ratchet log. The loop does not re-implement the audit.
//   2. The proposer runs (BRA-161, runProposer) — the audit inside
//      it is in-memory (baselines read, never saved); it derives
//      proposals and appends the new ones.
//   3. Closure is decided: every open proposal is checked against
//      the FRESH audit report (checkClosure + decideClosures, pure).
//      A wallMs/tokens proposal closes as helped when the audit's
//      verdict for its metric is pass / confirmed-pass — the audit
//      owns the threshold, so the loop takes the audit's verdict,
//      never a re-comparison. A dispatch-rule proposal closes as
//      helped when the audit window for its workflow records 0
//      failed runs. A proposal the audit cannot judge yet (seeded /
//      unknown / no-baseline, or no observation) stays open and
//      does not count toward the close bound. A proposal still open
//      (measured, still failing) after LOOP_ESCALATE_AFTER_CYCLES
//      (3) consecutive cycles closes as NOT-HELPED — the
//      measurement says it did not help within its window, and the
//      lead adjudicates not-helped closes.
//   4. The loop's own state is a record, not a hope: one cycle
//      record per cycle, appended to
//      <stateDir>/ledger/microarchitecture-loop.jsonl (append-only
//      JSONL, the ledger's shape discipline). The cycle record is
//      the loop's run record — what the cycle did, in numbers. It
//      is NOT the closure record.
//
// THE CLOSURE RECORD (lead-settled contract, BRA-161 review Note 5):
// the closure is a SUPERSEDING APPENDED LINE with the same
// proposalId, in the SAME append-only proposals file
// (<stateDir>/ledger/microarchitecture-proposals.jsonl). A close is
// a new line carrying the same proposalId, status "closed", outcome
// "helped" or "not-helped", plus the closing measurement that
// closed it. The file stays append-only (no in-place rewrite);
// there is no separate closure file. The read surface folds lines
// by proposalId, latest line wins — so a closed proposal reads as
// closed. The proposals file is the single source of truth for
// proposal status; the loop file is the loop's run record only.
//
// The close function (closeProposal(file, proposalId, outcome,
// measurement)) and the latest-wins fold (foldProposals /
// loadLatestProposals) landed with the BRA-161 fix round and are
// in the snapshot — the loop adopts the module's fold and read
// surface and calls the module's close function. The loop NEVER
// hand-rolls the close line: the line format (the exact outcome /
// measurement shape) is the fix round's. The closePending record
// below is the fallback only, for a snapshot that lacks the close
// function — with this snapshot it stays empty, and the tests
// prove a decided close is applied, not pending.
//
// The loop never self-applies: there is no apply function in this
// module and no `apply` subcommand in the CLI — the same guarantee
// as BRA-161, tested the same way. The loop never closes a proposal
// by assertion: a proposal closes only when the fresh audit's
// numbers satisfy its measurement (its closesWhen, evaluated by
// checkClosure against the report).
//
// The review gate is the existing gate (a reviewing worker reads
// the diff; the lead judges; Quality verifies) — the lead settles
// it, not this module. The loop only records which proposals are
// ready for review in each cycle record. A safety-flagged proposal
// never reaches the ready list (BRA-161's splitProposals); it goes
// to the lead as a design decision.
//
// Cadence (settled by the implementing worker): ONE CYCLE PER DAY,
// invoked by a cron job running the loop CLI with --state-dir —
// the same shape as the server-restart workflow's trigger (a
// 15-minute cron invoking the CLI, installed by the lead, not by
// the workflow). The cron registration itself is a deployment
// record, owned at landing — it is not a code change in this repo.
// The cycle is DATA-GATED, not just clock-gated: it only audits /
// proposes when the ledger holds at least AUDIT_MIN_RUNS (3) new
// done runs since the last cycle; otherwise it records "no new
// data" and proposes nothing. Running the audit on unchanged data
// would re-push identical observations and could ratchet a
// baseline on stale data, so the gate skips the audit entirely —
// a no-new-data cycle writes one cycle record and nothing else.
//
// Notes on what the contract subsumes (settled decisions):
// - Supersede: a drifting observation creates a new proposal for
//   the same workflow + metric + kind, and the old one stays open.
//   It is NOT superseded by a separate record — it closes as
//   not-helped after 3 open cycles, because its closesWhen was
//   never met. The cycle record shows both (old closed
//   not-helped, new still open), so the lead can read it.
// - Reopen: not in the contract. A helped proposal whose workflow
//   regresses to the SAME observed number derives the same
//   proposal id, which the proposer dedups — so no new proposal
//   appears and the folded view still reads closed. The
//   re-regression stays visible as an audit failure with no open
//   proposal (the cycle record shows auditFailures), and a reopen
//   line is a follow-up for the fix round / PM — the loop does not
//   invent one. A regression to a DIFFERENT number derives a new
//   proposal normally, so the narrow case is the exact-same-number
//   one.
//
// Runnable: bun src/microarchitecture-loop.ts [--state-dir DIR]
//           [--workflows a,b] [--window N]
// Exit 0: the cycle ran (proposals derived, or no new data —
// no data is input, not a failure of this job). Exit 1: bad
// arguments, an unreadable state dir, or a corrupt baselines file
// (the audit fails loudly on those, and the loop does too).
import * as fs from "node:fs";
import * as path from "node:path";

import { loadLedger, ledgerFile } from "./run-ledger";
import {
  runWorkflowAudit,
  AUDIT_MIN_RUNS,
  type AuditReport,
} from "./workflow-audit";
import {
  runProposer,
  proposalsFile,
  splitProposals,
  loadLatestProposals,
  type MicroarchitectureProposal,
  type ProposerResult,
} from "./microarchitecture";
import * as micro from "./microarchitecture";

/** Loop format version (bump only on a breaking record change). */
export const LOOP_VERSION = 1;

/** Cadence, in days: one cycle per day, invoked by cron. The cycle
 * record carries the cadence it was configured with, so a change
 * of cadence is visible in the record. */
export const LOOP_CADENCE_DAYS = 1;

/** New done runs since the last cycle that make a cycle worth
 * running. Below this the cycle records "no new data" and audits
 * nothing — the audit window needs AUDIT_MIN_RUNS runs to decide. */
export const LOOP_MIN_NEW_DONE_RUNS = AUDIT_MIN_RUNS;

/** Consecutive measured-still-open cycles after which a proposal
 * closes as not-helped. The lead adjudicates not-helped closes. */
export const LOOP_ESCALATE_AFTER_CYCLES = 3;

/** Where the loop's own records live under a state dir
 * (append-only JSONL, the ledger's shape discipline). Cycle
 * records only — the closure lives in the proposals file. */
export function loopFile(stateDir: string): string {
  return path.join(stateDir, "ledger", "microarchitecture-loop.jsonl");
}

/** The closing measurement carried to the close function: the
 * proposal's own measurement window with the fresh audit's
 * observed number. This is the BRA-161 fix round's shape (Note 5)
 * — `{ metricId, observed, window }`, the evidence the loop
 * checked, never an assertion. The observed number is always a
 * plain number on a close: a helped/open decision is always
 * measured (checkClosure returns a number for both). */
export interface ClosingMeasurement {
  metricId: string;
  observed: number;
  window: number;
}

/** The close function as the BRA-161 fix round specifies it
 * (Note 5): closeProposal(file, proposalId, outcome, measurement).
 * The proposals file comes first — the close appends the
 * superseding line to that file. */
export type CloseProposalFn = (
  file: string,
  proposalId: string,
  outcome: "helped" | "not-helped",
  measurement: ClosingMeasurement,
) => MicroarchitectureProposal;

/** Resolve the close function from the microarchitecture module.
 * Returns the module's closeProposal — in this snapshot (BRA-161
 * fix round) it is present; null only for a snapshot that predates
 * the fix round, in which case closes record as close pending
 * (decided, not applied) instead of being hand-rolled. */
export function resolveCloseProposal(): CloseProposalFn | null {
  const fn = (micro as unknown as { closeProposal?: unknown }).closeProposal;
  return typeof fn === "function" ? (fn as CloseProposalFn) : null;
}

/** One record per cycle — what the cycle did, in numbers. The
 * loop's run record only; proposal status lives in the folded
 * proposals file. */
export interface LoopCycleRecord {
  version: typeof LOOP_VERSION;
  kind: "cycle";
  cycleId: string;
  startedAt: string;
  /** Cadence, in days, the cycle was configured with. */
  cadenceDays: number;
  window: number;
  /** Ledger length watermark (append-only, so a length is a valid
   * watermark). */
  entriesRead: number;
  doneRuns: number;
  newDoneRuns: number;
  /** True when the cycle skipped the audit for lack of new data. */
  noNewData: boolean;
  /** Null on a no-new-data cycle (no audit ran). */
  auditOk: boolean | null;
  auditFailures: number | null;
  proposalsDerived: number;
  proposalsAppended: number;
  /** Proposal ids ready for review this cycle. */
  ready: string[];
  /** Proposal ids safety-flagged this cycle. */
  flagged: string[];
  /** Proposal ids closed as helped this cycle. */
  closedHelped: string[];
  /** Proposal ids closed as not-helped this cycle (measured open
   * for LOOP_ESCALATE_AFTER_CYCLES cycles; the lead adjudicates). */
  closedNotHelped: string[];
  /** Closes decided this cycle but NOT applied — the fallback
   * only, for a snapshot whose module lacks the close function.
   * With this snapshot (BRA-161 fix round) the close function is
   * present and this stays empty; a decided close is applied, and
   * the tests prove it. */
  closePending: Array<{
    proposalId: string;
    outcome: "helped" | "not-helped";
    measuredAfter: number | null;
  }>;
  /** Proposal ids still open after this cycle. */
  stillOpen: string[];
  /** Proposal ids the audit could not judge this cycle (seeded /
   * unknown / no-baseline, or no observation). */
  unmeasured: string[];
  /** Consecutive measured-open cycles per still-open proposal —
   * the loop's run state, carried forward in the record. */
  openCycles: Record<string, number>;
}

/** The latest-wins fold lives in the microarchitecture module
 * (foldProposals / loadLatestProposals, BRA-161 fix round) and is
 * imported above — the loop does not keep its own copy. */

/** Read the loop's cycle records (tolerant: corrupt lines are
 * skipped, never fatal — the ledger's rule). */
export function loadLoopCycles(file: string): {
  cycles: LoopCycleRecord[];
  skipped: number;
} {
  const cycles: LoopCycleRecord[] = [];
  let skipped = 0;
  if (!fs.existsSync(file)) return { cycles, skipped };
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line) as LoopCycleRecord;
      if (rec?.version !== LOOP_VERSION || rec?.kind !== "cycle") {
        throw new Error("not a loop cycle record");
      }
      cycles.push(rec);
    } catch {
      skipped += 1;
    }
  }
  return { cycles, skipped };
}

/** Append loop cycle records, creating the ledger dir when needed.
 * A write failure throws — the loop file IS this job's record, so
 * a failed write is a failed run, not a best-effort miss. */
export function appendLoopRecords(file: string, records: LoopCycleRecord[]): void {
  if (records.length === 0) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

/** Check one open proposal against a fresh audit report. Pure: no
 * I/O. Returns the disposition the numbers support plus the fresh
 * observed number (null when the audit could not measure it).
 * "helped" means the next audit's numbers satisfy the proposal's
 * closesWhen; "open" means measured and still failing; "unmeasured"
 * means the audit cannot judge yet (seeded / unknown /
 * no-baseline, or no observation for the workflow). */
export function checkClosure(
  p: MicroarchitectureProposal,
  report: AuditReport,
): { disposition: "helped" | "open" | "unmeasured"; measuredAfter: number | null } {
  if (p.metric === "failedRuns") {
    const obs = report.observations.find((o) => o.workflow === p.workflow);
    if (!obs) return { disposition: "unmeasured", measuredAfter: null };
    if (obs.failedRuns === 0) return { disposition: "helped", measuredAfter: 0 };
    return { disposition: "open", measuredAfter: obs.failedRuns };
  }
  const result = report.results.find((r) => r.metricId === p.measurement.metricId);
  if (!result) return { disposition: "unmeasured", measuredAfter: null };
  if (result.verdict === "pass" || result.verdict === "confirmed-pass") {
    return { disposition: "helped", measuredAfter: result.observed };
  }
  if (result.verdict === "fail") {
    return { disposition: "open", measuredAfter: result.observed };
  }
  return { disposition: "unmeasured", measuredAfter: result.observed };
}

export interface ClosureDecision {
  proposal: MicroarchitectureProposal;
  /** What the fresh audit says about this proposal. */
  disposition: "helped" | "open" | "unmeasured";
  /** "helped" / "not-helped" close, or null when the proposal
   * stays open. */
  outcome: "helped" | "not-helped" | null;
  measuredAfter: number | null;
  /** Consecutive measured-open cycles after this cycle (0 when
   * the proposal closes or was unmeasured). */
  openCycles: number;
}

/** Decide the closure of every open proposal against a fresh audit
 * report. Pure: no I/O. A helped proposal closes; a proposal
 * measured open for LOOP_ESCALATE_AFTER_CYCLES consecutive cycles
 * closes as not-helped; anything else stays open (unmeasured
 * cycles do not increment the count). */
export function decideClosures(
  open: MicroarchitectureProposal[],
  report: AuditReport,
  prevOpenCycles: Record<string, number>,
): ClosureDecision[] {
  return open.map((p) => {
    const { disposition, measuredAfter } = checkClosure(p, report);
    const before = prevOpenCycles[p.proposalId] ?? 0;
    if (disposition === "helped") {
      return { proposal: p, disposition, outcome: "helped", measuredAfter, openCycles: 0 };
    }
    if (disposition === "unmeasured") {
      return { proposal: p, disposition, outcome: null, measuredAfter, openCycles: before };
    }
    const after = before + 1;
    if (after >= LOOP_ESCALATE_AFTER_CYCLES) {
      return { proposal: p, disposition, outcome: "not-helped", measuredAfter, openCycles: 0 };
    }
    return { proposal: p, disposition, outcome: null, measuredAfter, openCycles: after };
  });
}

export interface LoopCycleResult {
  cycle: LoopCycleRecord;
  /** Null on a no-new-data cycle (no audit ran). */
  auditReport: AuditReport | null;
  /** Null on a no-new-data cycle (no proposer ran). */
  proposerResult: ProposerResult | null;
  closedHelped: MicroarchitectureProposal[];
  closedNotHelped: MicroarchitectureProposal[];
  closePending: Array<{
    proposal: MicroarchitectureProposal;
    outcome: "helped" | "not-helped";
    measuredAfter: number | null;
  }>;
  stillOpen: MicroarchitectureProposal[];
  unmeasured: MicroarchitectureProposal[];
  ready: MicroarchitectureProposal[];
  flagged: MicroarchitectureProposal[];
  /** True when the cycle skipped the audit for lack of new data. */
  noNewData: boolean;
}

/** Run one loop cycle over a state dir: the audit (which owns
 * baselines), then the proposer, then closure decisions against
 * the fresh audit, then the closes (via the contract close
 * function when present, else recorded as close pending), then
 * the record. Returns the result. Throws on a corrupt baselines
 * file (the audit fails loudly on those). */
export function runLoopCycle(
  stateDir: string,
  opts: { workflows?: string[]; window?: number } = {},
): LoopCycleResult {
  const startedAt = new Date().toISOString();
  const { entries } = loadLedger(ledgerFile(stateDir));
  const doneRuns = entries.filter((e) => e.status === "done").length;
  const { cycles } = loadLoopCycles(loopFile(stateDir));
  const last = cycles.length > 0 ? cycles[cycles.length - 1] : null;
  const cycleId = `cycle-${cycles.length + 1}`;
  const newDoneRuns = Math.max(0, doneRuns - (last?.doneRuns ?? 0));
  const prevOpenCycles: Record<string, number> = last ? { ...last.openCycles } : {};

  const baseCycle = (
    overrides: Partial<LoopCycleRecord>,
  ): LoopCycleRecord => ({
    version: LOOP_VERSION,
    kind: "cycle",
    cycleId,
    startedAt,
    cadenceDays: LOOP_CADENCE_DAYS,
    window: opts.window ?? 5,
    entriesRead: entries.length,
    doneRuns,
    newDoneRuns,
    noNewData: false,
    auditOk: null,
    auditFailures: null,
    proposalsDerived: 0,
    proposalsAppended: 0,
    ready: [],
    flagged: [],
    closedHelped: [],
    closedNotHelped: [],
    closePending: [],
    stillOpen: [],
    unmeasured: [],
    openCycles: { ...prevOpenCycles },
    ...overrides,
  });

  // Data gate: without new done runs the audit would re-push
  // identical observations and could ratchet a baseline on stale
  // data — so the cycle records "no new data" and audits nothing.
  if (newDoneRuns < LOOP_MIN_NEW_DONE_RUNS) {
    const cycle = baseCycle({ noNewData: true, openCycles: { ...prevOpenCycles } });
    appendLoopRecords(loopFile(stateDir), [cycle]);
    return {
      cycle,
      auditReport: null,
      proposerResult: null,
      closedHelped: [],
      closedNotHelped: [],
      closePending: [],
      stillOpen: [],
      unmeasured: [],
      ready: [],
      flagged: [],
      noNewData: true,
    };
  }

  // 1. The audit runs — the audit step owns baselines (seeds /
  //    ratchets / saves them, appends the ratchet log).
  const report = runWorkflowAudit(stateDir, opts);
  // 2. The proposer runs — its audit is in-memory (baselines read,
  //    never saved); it derives proposals and appends the new ones.
  const proposer = runProposer(stateDir, opts);
  const { ready, flagged } = splitProposals(proposer.proposals);

  // 3. Closure decisions: every open proposal (folded view,
  //    latest line wins, via the module's loadLatestProposals)
  //    against the fresh report.
  const { proposals: open } = loadLatestProposals(proposalsFile(stateDir));
  const openProposed = open.filter((p) => p.status === "proposed");
  const decisions = decideClosures(openProposed, report, prevOpenCycles);

  // 4. Apply the closes via the contract close function when it
  //    is present; otherwise record them as close pending — decided,
  //    not applied, never claimed as closed. The loop never
  //    hand-rolls the close line.
  const closeFn = resolveCloseProposal();
  const closedHelped: MicroarchitectureProposal[] = [];
  const closedNotHelped: MicroarchitectureProposal[] = [];
  const closePending: LoopCycleResult["closePending"] = [];
  const stillOpen: MicroarchitectureProposal[] = [];
  const unmeasured: MicroarchitectureProposal[] = [];
  const openCycles: Record<string, number> = {};
  for (const d of decisions) {
    if (d.outcome === null) {
      if (d.disposition === "unmeasured") {
        unmeasured.push(d.proposal);
      } else {
        stillOpen.push(d.proposal);
      }
      if (d.openCycles > 0) openCycles[d.proposal.proposalId] = d.openCycles;
      continue;
    }
    // A close decision with no observed number cannot be
    // evidenced — the audit judged with no observation. Stay open
    // and do not advance the count (unmeasured); the next cycle
    // re-decides fresh. This cannot happen on a real audit (a
    // helped/open verdict always carries an observed number), but
    // a close must never be written with a null observation.
    if (d.outcome !== null && d.measuredAfter === null) {
      unmeasured.push(d.proposal);
      const before = prevOpenCycles[d.proposal.proposalId] ?? 0;
      if (before > 0) openCycles[d.proposal.proposalId] = before;
      continue;
    }
    const measurement: ClosingMeasurement = {
      metricId: d.proposal.measurement.metricId,
      observed: d.measuredAfter as number,
      window: d.proposal.measurement.window,
    };
    if (closeFn) {
      closeFn(proposalsFile(stateDir), d.proposal.proposalId, d.outcome, measurement);
      if (d.outcome === "helped") closedHelped.push(d.proposal);
      else closedNotHelped.push(d.proposal);
    } else {
      closePending.push({
        proposal: d.proposal,
        outcome: d.outcome,
        measuredAfter: d.measuredAfter,
      });
    }
  }

  const cycle = baseCycle({
    auditOk: report.ok,
    auditFailures: report.failures,
    proposalsDerived: proposer.proposals.length,
    proposalsAppended: proposer.appended,
    ready: ready.map((p) => p.proposalId),
    flagged: flagged.map((p) => p.proposalId),
    closedHelped: closedHelped.map((p) => p.proposalId),
    closedNotHelped: closedNotHelped.map((p) => p.proposalId),
    closePending: closePending.map((c) => ({
      proposalId: c.proposal.proposalId,
      outcome: c.outcome,
      measuredAfter: c.measuredAfter,
    })),
    // A close-pending proposal stays open in the folded view, but
    // it was decided closed — it is not still-open work, and its
    // open-cycle count does not advance (the next cycle re-decides
    // it fresh).
    stillOpen: stillOpen.map((p) => p.proposalId),
    unmeasured: unmeasured.map((p) => p.proposalId),
    openCycles,
  });
  appendLoopRecords(loopFile(stateDir), [cycle]);
  return {
    cycle,
    auditReport: report,
    proposerResult: proposer,
    closedHelped,
    closedNotHelped,
    closePending,
    stillOpen,
    unmeasured,
    ready,
    flagged,
    noNewData: false,
  };
}

/** One-line-per-outcome cycle report, audit style. */
export function formatLoopCycleResult(result: LoopCycleResult): string {
  const lines: string[] = [];
  const c = result.cycle;
  if (result.noNewData) {
    lines.push(
      `${c.cycleId}: NO NEW DATA — ${c.newDoneRuns} new done run(s) since the last cycle ` +
        `(needs ${LOOP_MIN_NEW_DONE_RUNS}); audit skipped, nothing proposed`,
    );
    return lines.join("\n");
  }
  lines.push(
    `${c.cycleId}: audit ${c.auditOk ? "ok" : `FAILURES ${c.auditFailures}`} — ` +
      `${c.proposalsDerived} proposal(s) derived, ${c.proposalsAppended} new, ` +
      `${c.ready.length} ready for review, ${c.flagged.length} safety-flagged`,
  );
  for (const p of result.closedHelped) {
    lines.push(
      `CLOSED ${p.proposalId}: helped — ${p.predictedEffect.before} -> ` +
        `${p.measurement.metricId} now within threshold ` +
        `(closes when ${p.measurement.closesWhen})`,
    );
  }
  for (const p of result.closedNotHelped) {
    lines.push(
      `CLOSED ${p.proposalId}: NOT-HELPED — still failing after ${LOOP_ESCALATE_AFTER_CYCLES} cycles, to the lead as a design decision`,
    );
  }
  for (const cp of result.closePending) {
    lines.push(
      `CLOSE PENDING ${cp.proposal.proposalId}: decided ${cp.outcome.toUpperCase()} ` +
        `(${cp.proposal.predictedEffect.before} -> ${cp.measuredAfter ?? "?"}) ` +
        `— closeProposal not in this snapshot; stays open, never claimed as closed`,
    );
  }
  for (const p of result.stillOpen) {
    lines.push(`OPEN ${p.proposalId}: still failing, carried to the next cycle`);
  }
  for (const p of result.unmeasured) {
    lines.push(`UNMEASURED ${p.proposalId}: the audit cannot judge it yet, carried open`);
  }
  lines.push(
    `ledger entries read: ${c.entriesRead} (${c.newDoneRuns} new done runs)`,
  );
  return lines.join("\n");
}

function usage(): never {
  console.error(
    "usage:\n" +
      "  bun src/microarchitecture-loop.ts [--state-dir DIR] [--workflows a,b] [--window N]",
  );
  process.exit(1);
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) usage();
  const flagValue = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    if (i < 0) return undefined;
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      console.error(`${flag} requires a value, got ${value ?? "(none)"}`);
      usage();
    }
    return value;
  };
  const stateDir = flagValue("--state-dir") ?? (process.env.AGENTTS_STATE_DIR ?? path.resolve(".agentts-state"));
  const workflows = flagValue("--workflows")?.split(",").filter(Boolean);
  const windowRaw = flagValue("--window");
  const window = windowRaw !== undefined ? Number(windowRaw) : undefined;
  const allowed = new Set<string>(["--state-dir", "--workflows", "--window"]);
  if (stateDir) allowed.add(stateDir);
  if (workflows) allowed.add(workflows.join(","));
  if (windowRaw !== undefined) allowed.add(windowRaw);
  for (const a of argv) {
    if (!allowed.has(a)) {
      console.error(`unknown arg: ${a}`);
      usage();
    }
  }
  if (window !== undefined && !(window > 0)) {
    console.error(`--window must be positive, got ${windowRaw}`);
    usage();
  }
  try {
    const result = runLoopCycle(stateDir, { workflows, window });
    console.log(formatLoopCycleResult(result));
    process.exit(0);
  } catch (err) {
    console.error(`microarchitecture loop failed: ${(err as Error).message}`);
    process.exit(1);
  }
}
