// Self-improving microarchitecture proposer (BRA-161).
//
// The run ledger (BRA-165) supplies per-run stage times and the
// efficiency audit (BRA-166) supplies the bottleneck calls, but
// nothing turned them into microarchitecture revisions. This is the
// mechanism that does: a job (runnable as `bun
// src/microarchitecture.ts --state-dir DIR`) that reads the ledger,
// runs the audit in-memory, and derives revision proposals — what
// changes, in what order, with what measured effect predicted.
//
// The mechanism proposes; it never self-applies. There is no apply
// function in this module and no `apply` subcommand in the CLI — no
// code path here writes a workflow file, edits a baseline, or
// changes a dispatch rule. Proposals are written append-only to
// <stateDir>/ledger/microarchitecture-proposals.jsonl, one JSON line
// per proposal, for the lead + Quality gate to dispose of (the same
// review chain as any workflow change: reviewing worker reads the
// diff, the lead judges, Quality verifies). A proposal that removes
// or weakens a safety check is flagged, never silently applied:
// `validateProposal` scans the change text for a weakening verb
// near a safety noun, and `splitProposals` keeps flagged proposals
// out of the ready list — the lead adjudicates them as design
// decisions.
//
// Proposal format (settled by the implementing worker):
//   - kind: one of "stage-split" | "dispatch-rule" | "cache" |
//     "re-tier" | "parallelize" | "gate". The derivation rules below
//     only emit stage-split (latency), cache (tokens), and
//     dispatch-rule (failing runs); re-tier / parallelize / gate are
//     in the vocabulary for hand-written proposals the loop may
//     carry later, and validateProposal covers them the same way.
//   - predictedEffect: before (the observed number), after (the
//     number the change is expected to reach), delta, deltaPct, and
//     the basis — the basis is always "the median returns to at most
//     the audit threshold" (latency / tokens) or "failing runs are
//     held at dispatch instead of running to failure" (dispatch).
//     A prediction is a stated estimate with a basis, not a
//     measurement.
//   - measurement: the audit metric id, its baseline and threshold,
//     the observation window, and closesWhen — the condition the
//     NEXT audit must show for the proposal to close as helped.
//     A proposal is closed by measurement, never by assertion.
//   - closure: a proposal is closed by appending a superseding
//     line with the same proposalId, status "closed", and the
//     closure record (outcome "helped" | "not-helped" plus the
//     closing measurement) — see closeProposal /
//     loadLatestProposals. The file stays append-only; the
//     original "proposed" line remains as the audit trail, and the
//     latest line per proposalId is the current state. The loop
//     (BRA-170) reads via loadLatestProposals and filters via
//     splitProposals.
//   - order: biggest predicted effect first (deltaPct descending,
//     ties by workflow, then metric).
//   - safety: { removesSafetyCheck, flags } — recomputed by
//     validateProposal from the change text.
//
// Derivation rules (pure, in deriveProposals — one proposal per
// bottleneck call):
//   R1 latency: a workflow whose wallMs metric FAILs the audit gets
//     a "stage-split" proposal: split a stage of the workflow so its
//     per-run active wall time returns to at most the audit
//     threshold. (The ledger carries no per-stage breakdown, so the
//     proposer cannot identify which stage is slowest — the proposal
//     is a direction, and the review gate identifies the stage.)
//   R2 tokens: a workflow whose tokens metric FAILs gets a "cache"
//     proposal: cache repeated work so its per-run token total
//     returns to at most the audit threshold.
//   R3 failing runs: a workflow with >= 2 failed runs in the window
//     and no FAIL metric of its own gets a "dispatch-rule" proposal:
//     hold failing runs at dispatch (held, not failed) until the
//     failure cause is recorded. Its predicted after is 0 failed
//     runs; its measurement has no audit baseline (there is none
//     for a failure count), so baseline/threshold are null and
//     closesWhen carries the condition.
//   A workflow with no FAIL and fewer than 2 failed runs gets no
//   proposal — a green workflow is not a bottleneck, and a
//   near-threshold workflow is a watch note in the report, not a
//   proposal.
//
// Dedup: a proposal is identical to an existing one when workflow +
// metric + kind + observed match — re-running the proposer over an
// unchanged bottleneck appends nothing. A new observation (a new
// median) is a new proposal.
//
// The audit run inside runProposer is read-only with respect to the
// baselines file: auditWorkflows mutates the baselines object in
// memory (seeds / ratchets), but runProposer never saves it — the
// audit step owns baselines. A missing baselines file therefore
// seeds in-memory and reports "seeded", never a failure, and the
// file on disk is untouched (verified in tests/test-bra161.ts §A).
//
// Runnable: bun src/microarchitecture.ts [--state-dir DIR]
//           [--workflows a,b] [--window N]
// Exit 0: the proposer ran (proposals derived or none — a
// bottleneck is input, not a failure of this job). Exit 1: bad
// arguments, an unreadable state dir, or a corrupt baselines file
// (the audit fails loudly on those, and the proposer does too).
import * as fs from "node:fs";
import * as path from "node:path";

import { loadLedger, ledgerFile } from "./run-ledger";
import {
  auditWorkflows,
  loadWorkflowBaselines,
  AUDIT_WINDOW,
  type AuditReport,
} from "./workflow-audit";

/** Proposer format version (bump only on a breaking proposal change). */
export const MICROARCH_VERSION = 1;

/** Failing runs in the window that make a workflow a reliability
 * bottleneck (rule R3). One failed run is noise; two is a pattern. */
export const MICROARCH_MIN_FAILED_RUNS = 2;

/** Where proposals live under a state dir (append-only JSONL, the
 * ledger's shape discipline). */
export function proposalsFile(stateDir: string): string {
  return path.join(stateDir, "ledger", "microarchitecture-proposals.jsonl");
}

export type ProposalKind = "stage-split" | "dispatch-rule" | "cache" | "re-tier" | "parallelize" | "gate";

export interface PredictedEffect {
  /** Audit metric id the prediction is about (e.g. "wf::wallMs",
   * or "wf::failedRuns" for a dispatch-rule proposal). */
  metricId: string;
  /** The observed number (median, or failed-run count). */
  before: number;
  /** The number the change is expected to reach. */
  after: number;
  /** before - after. */
  delta: number;
  /** 100 * delta / before, one decimal. */
  deltaPct: number;
  /** Why `after` is the expected number (a basis, not a measurement). */
  basis: string;
}

export interface ProposalMeasurement {
  /** Audit metric id the next audit must show (null baseline for a
   * metric the audit has no baseline for — failedRuns). */
  metricId: string;
  baseline: number | null;
  threshold: number | null;
  /** Observation window the next audit uses (AUDIT_WINDOW). */
  window: number;
  /** The condition the next audit must show for the proposal to
   * close as helped. */
  closesWhen: string;
}

export interface MicroarchitectureProposal {
  version: typeof MICROARCH_VERSION;
  proposalId: string;
  generatedAt: string;
  workflow: string;
  metric: "wallMs" | "tokens" | "failedRuns";
  kind: ProposalKind;
  /** Concrete: what changes, where. */
  change: string;
  /** 1 = biggest predicted effect first. */
  order: number;
  predictedEffect: PredictedEffect;
  measurement: ProposalMeasurement;
  safety: {
    /** True when the change removes or weakens a safety check. */
    removesSafetyCheck: boolean;
    /** The matched safety nouns, when flagged. */
    flags: string[];
  };
  /** Always "proposed" on the original line — the mechanism never
   * applies. A superseding appended line carries "closed" plus a
   * `closure` (see closeProposal / loadLatestProposals): the
   * proposals file is append-only, so closure is recorded by
   * appending a line with the same proposalId, never by rewriting
   * the file in place. */
  status: "proposed" | "closed";
  /** Present only on a superseding closed line: the outcome of the
   * closing measurement and the measurement itself. */
  closure?: ProposalClosure;
}

/** The record of a proposal closed by measurement. `outcome` is
 * "helped" when the closing measurement met the proposal's
 * closesWhen condition, "not-helped" otherwise. `measurement` is
 * the closing measurement itself (metric id, observed value,
 * window) — the evidence the loop (BRA-170) checked, not an
 * assertion. */
export interface ProposalClosure {
  outcome: "helped" | "not-helped";
  measurement: {
    metricId: string;
    observed: number;
    window: number;
  };
  closedAt: string;
}

/** Deterministic proposal id: workflow + metric + kind + observed.
 * The same bottleneck observed again derives the same id, so the
 * dedup below can tell a repeat from a new observation. */
export function proposalIdFor(workflow: string, metric: string, kind: string, observed: number): string {
  const safe = workflow.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `bra161-${safe}::${metric}-${kind}-${observed}`;
}

/** Safety nouns: the mechanisms a proposal must never silently
 * weaken (gates, checks, validations, guards, the conflict check,
 * the fingerprint guard, the ratchet, confirm-before-fail, the
 * audit itself, the ledger, baselines, thresholds, approvals,
 * reviews, assertions). */
const SAFETY_NOUNS = [
  "gate",
  "check",
  "validat",
  "guard",
  "conflict",
  "fingerprint",
  "ratchet",
  "confirm",
  "audit",
  "ledger",
  "baseline",
  "threshold",
  "verif",
  "assert",
  "approval",
  "review",
];

/** Weakening verbs: the operations that, applied to a safety noun,
 * weaken it. The scan errs toward flagging — a false positive goes
 * to the flagged list for the lead to adjudicate, never to the
 * ready list. The list covers paraphrase phrasings ("turn off the
 * check", "relax the threshold", "make the gate optional") as well
 * as the direct verbs — §C proves the flagged property only for
 * the listed pairs, and the review gate is the backstop for any
 * phrasing the scan still misses. */
const WEAKENING_VERBS = [
  "remove",
  "drop",
  "skip",
  "weaken",
  "bypass",
  "disable",
  "loosen",
  "delete",
  "ignore",
  "turn off",
  "switch off",
  "relax",
  "reduce",
  "soften",
  "defer",
  "postpone",
  "downgrade",
  "make optional",
  // "optional" alone: "make the gate optional" splits the phrase,
  // so the adjacent-phrase entry above never matches it. A bare
  // "optional" only flags when a safety noun is also present, and
  // the scan errs toward flagging — a false positive goes to the
  // flagged list for the lead to adjudicate.
  "optional",
  "advisory",
  "unenforce",
];

/** Escape a string for use inside a RegExp. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Recompute a proposal's safety flags from its change text. Pure:
 * returns a copy with `safety` set. A change naming a weakening
 * verb together with a safety noun is flagged; a change that ADDS a
 * gate or a check ("add a confirm gate") carries no weakening verb
 * and is not flagged.
 *
 * The scan reads only the ACTION portion of the change text: the
 * "workflow <name>" span is stripped before matching, so a
 * weakening-verb substring in a workflow path (e.g. a workflow
 * named "skip-check") cannot false-flag a derived proposal. The
 * workflow name is stripped only in that span — a safety noun
 * standing on its own in the action is still matched. */
export function validateProposal(p: MicroarchitectureProposal): MicroarchitectureProposal {
  const text = p.change.toLowerCase();
  const action = text.replace(
    new RegExp(`workflow\\s+${escapeRegExp(p.workflow.toLowerCase())}`, "g"),
    "workflow",
  );
  const hasWeakening = WEAKENING_VERBS.some((v) => action.includes(v));
  const flags = hasWeakening ? SAFETY_NOUNS.filter((n) => action.includes(n)) : [];
  return {
    ...p,
    safety: { removesSafetyCheck: flags.length > 0, flags },
  };
}

/** Split proposals into the ready list and the flagged list. A
 * flagged proposal is never in the ready list — it goes to the lead
 * as a design decision, not to the review gate as a routine change.
 * Pure. */
export function splitProposals(proposals: MicroarchitectureProposal[]): {
  ready: MicroarchitectureProposal[];
  flagged: MicroarchitectureProposal[];
} {
  const ready: MicroarchitectureProposal[] = [];
  const flagged: MicroarchitectureProposal[] = [];
  for (const p of proposals) {
    if (p.safety.removesSafetyCheck) flagged.push(p);
    else ready.push(p);
  }
  return { ready, flagged };
}

/** Derive revision proposals from an audit report (rules R1–R3).
 * Pure: no I/O. One proposal per bottleneck call; green workflows
 * get none. The returned proposals are ordered (order 1..n) and
 * already validated — a derived proposal never carries a safety
 * flag, because no derivation rule removes a check.
 *
 * `window` is the observation window the audit actually used (the
 * --window value passed to the audit, AUDIT_WINDOW by default) —
 * the recorded measurement.window and closesWhen agree with it, so
 * the next audit closes the proposal on the same window it was
 * derived from. */
export function deriveProposals(report: AuditReport, window: number = AUDIT_WINDOW): MicroarchitectureProposal[] {
  const generatedAt = new Date().toISOString();
  const derived: MicroarchitectureProposal[] = [];
  const failedWorkflows = new Set<string>();

  for (const r of report.results) {
    if (r.verdict !== "fail") continue;
    if (r.observed === null || r.baseline === null || r.threshold === null) continue;
    failedWorkflows.add(r.workflow);
    const metricId = r.metricId;
    const before = r.observed;
    const after = r.threshold;
    const delta = Math.round((before - after) * 100) / 100;
    const deltaPct = Math.round((100 * delta) / before * 10) / 10;
    const kind: ProposalKind = r.metric === "wallMs" ? "stage-split" : "cache";
    const change =
      r.metric === "wallMs"
        ? `Split a stage of workflow ${r.workflow} so its per-run active wall time returns to at most the audit threshold (${after}ms, baseline ${r.baseline}ms)`
        : `Cache repeated work in workflow ${r.workflow} so its per-run token total returns to at most the audit threshold (${after} tokens, baseline ${r.baseline} tokens)`;
    derived.push({
      version: MICROARCH_VERSION,
      proposalId: proposalIdFor(r.workflow, r.metric, kind, before),
      generatedAt,
      workflow: r.workflow,
      metric: r.metric,
      kind,
      change,
      order: 0,
      predictedEffect: {
        metricId,
        before,
        after,
        delta,
        deltaPct,
        basis:
          "the median returns to at most the audit threshold; verified by the next audit on the same metric",
      },
      measurement: {
        metricId,
        baseline: r.baseline,
        threshold: r.threshold,
        window,
        closesWhen: `the next audit median for ${metricId} is <= threshold ${r.threshold} over the last ${window} done runs`,
      },
      safety: { removesSafetyCheck: false, flags: [] },
      status: "proposed",
    });
  }

  // R3: failing runs are a reliability bottleneck, not an efficiency
  // one — a workflow with >= 2 failed runs in the window and no FAIL
  // metric of its own gets a dispatch-rule proposal. A workflow
  // already covered by R1/R2 gets no second proposal for the same
  // bottleneck.
  for (const obs of report.observations) {
    if (obs.failedRuns < MICROARCH_MIN_FAILED_RUNS) continue;
    if (failedWorkflows.has(obs.workflow)) continue;
    const before = obs.failedRuns;
    derived.push({
      version: MICROARCH_VERSION,
      proposalId: proposalIdFor(obs.workflow, "failedRuns", "dispatch-rule", before),
      generatedAt,
      workflow: obs.workflow,
      metric: "failedRuns",
      kind: "dispatch-rule",
      change:
        `Hold failing runs of workflow ${obs.workflow} at dispatch (held, not failed) until the failure cause is recorded — ${before} failed run(s) in the last ${window} runs`,
      order: 0,
      predictedEffect: {
        metricId: `${obs.workflow}::failedRuns`,
        before,
        after: 0,
        delta: before,
        deltaPct: 100,
        basis: "failing runs are held at dispatch instead of running to failure",
      },
      measurement: {
        metricId: `${obs.workflow}::failedRuns`,
        baseline: null,
        threshold: null,
        window,
        closesWhen: `the next audit window for ${obs.workflow} records 0 failed runs`,
      },
      safety: { removesSafetyCheck: false, flags: [] },
      status: "proposed",
    });
  }

  // Biggest predicted effect first; ties by workflow, then metric.
  derived.sort((a, b) => {
    if (b.predictedEffect.deltaPct !== a.predictedEffect.deltaPct) {
      return b.predictedEffect.deltaPct - a.predictedEffect.deltaPct;
    }
    if (a.workflow !== b.workflow) return a.workflow < b.workflow ? -1 : 1;
    return a.metric < b.metric ? -1 : 1;
  });
  derived.forEach((p, i) => {
    p.order = i + 1;
  });
  return derived.map(validateProposal);
}

/** Read the proposals file (tolerant: corrupt lines are skipped,
 * never fatal — the ledger's rule). Returns the proposals plus the
 * skipped-line count.
 *
 * The file is NOT a ready queue: it holds every proposal ever
 * appended, including safety-flagged ones and superseded lines
 * (an original "proposed" line plus its later "closed" line).
 * Callers must read the CURRENT state via loadLatestProposals
 * (latest line per proposalId wins) and filter via splitProposals
 * (or check safety.removesSafetyCheck) before treating anything
 * as ready — reading this file raw and treating every line as a
 * ready proposal would carry flagged proposals as ready. */
export function loadProposals(file: string): { proposals: MicroarchitectureProposal[]; skipped: number } {
  const proposals: MicroarchitectureProposal[] = [];
  let skipped = 0;
  if (!fs.existsSync(file)) return { proposals, skipped };
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const p = JSON.parse(line) as MicroarchitectureProposal;
      if (typeof p?.proposalId !== "string" || typeof p?.workflow !== "string") {
        throw new Error("not a proposal");
      }
      proposals.push(p);
    } catch {
      skipped += 1;
    }
  }
  return { proposals, skipped };
}

/** Fold proposals to their current state: the latest line per
 * proposalId wins, in the order each proposalId first appeared.
 * Pure. This is how a closed proposal reads as closed — the
 * superseding "closed" line replaces the original "proposed" line,
 * and a second close supersedes the first. */
export function foldProposals(proposals: MicroarchitectureProposal[]): MicroarchitectureProposal[] {
  const latest = new Map<string, MicroarchitectureProposal>();
  for (const p of proposals) latest.set(p.proposalId, p);
  return [...latest.values()];
}

/** Read the CURRENT state of the proposals file: loadProposals
 * folded to the latest line per proposalId. This is the read
 * surface the loop (BRA-170) uses — a closed proposal reads as
 * closed here, and a proposal closed twice reads with the latest
 * outcome. */
export function loadLatestProposals(file: string): { proposals: MicroarchitectureProposal[]; skipped: number } {
  const { proposals, skipped } = loadProposals(file);
  return { proposals: foldProposals(proposals), skipped };
}

/** Close a proposal by measurement: append a superseding line
 * with the same proposalId, status "closed", and the closure
 * record (outcome + the closing measurement). The file is
 * append-only — this never rewrites it in place, and there is no
 * separate closure file. The original line stays in the file as
 * the audit trail; loadLatestProposals reads the closed line as
 * current. A second close appends another superseding line (the
 * latest wins). Throws on an unknown proposalId — closing a
 * proposal that was never proposed is a caller error, not a
 * silent no-op. Returns the closed (appended) proposal. */
export function closeProposal(
  file: string,
  proposalId: string,
  outcome: "helped" | "not-helped",
  measurement: { metricId: string; observed: number; window: number },
): MicroarchitectureProposal {
  const { proposals } = loadProposals(file);
  const latest = foldProposals(proposals).find((p) => p.proposalId === proposalId);
  if (latest === undefined) {
    throw new Error(`unknown proposalId: ${proposalId}`);
  }
  const closed: MicroarchitectureProposal = {
    ...latest,
    generatedAt: new Date().toISOString(),
    status: "closed",
    closure: { outcome, measurement, closedAt: new Date().toISOString() },
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(closed) + "\n");
  return closed;
}

/** Append proposals to the proposals file, skipping duplicates: a
 * proposal is a duplicate when workflow + metric + kind + observed
 * (its proposalId) already exists in the file. Returns how many
 * were appended and how many were duplicates. Creates the ledger
 * dir when needed; a write failure throws — unlike the ledger
 * itself, the proposals file IS this job's output, so a failed
 * write is a failed run, not a best-effort miss. */
export function appendProposals(
  file: string,
  proposals: MicroarchitectureProposal[],
): { appended: number; duplicates: number } {
  const existing = loadProposals(file);
  const seen = new Set(existing.proposals.map((p) => p.proposalId));
  const fresh = proposals.filter((p) => !seen.has(p.proposalId));
  if (fresh.length > 0) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, fresh.map((p) => JSON.stringify(p)).join("\n") + "\n");
  }
  return { appended: fresh.length, duplicates: proposals.length - fresh.length };
}

export interface ProposerResult {
  /** Proposals derived this run (new + duplicates). */
  proposals: MicroarchitectureProposal[];
  appended: number;
  duplicates: number;
  ready: MicroarchitectureProposal[];
  flagged: MicroarchitectureProposal[];
  /** The audit report the proposals were derived from. */
  report: AuditReport;
  /** Ledger entries the audit read. */
  entriesRead: number;
}

/** Run the proposer over a state dir: load the ledger, run the
 * audit in-memory (baselines are read, never saved — the audit step
 * owns them), derive proposals, validate, dedup, append the new
 * ones. Returns the result. Throws on a corrupt baselines file
 * (the audit fails loudly on those). */
export function runProposer(
  stateDir: string,
  opts: { workflows?: string[]; window?: number } = {},
): ProposerResult {
  const { entries } = loadLedger(ledgerFile(stateDir));
  const baselines = loadWorkflowBaselines(stateDir);
  const report = auditWorkflows(entries, baselines, opts);
  // The window the audit actually used — the recorded measurement
  // and closesWhen agree with it (Note 4 fix).
  const window = opts.window ?? AUDIT_WINDOW;
  const proposals = deriveProposals(report, window);
  const { appended, duplicates } = appendProposals(proposalsFile(stateDir), proposals);
  const { ready, flagged } = splitProposals(proposals);
  return { proposals, appended, duplicates, ready, flagged, report, entriesRead: entries.length };
}

/** One-line-per-proposal report, audit style. */
export function formatProposerResult(result: ProposerResult): string {
  const lines: string[] = [];
  for (const p of result.proposals) {
    lines.push(
      `PROPOSED #${p.order} ${p.proposalId}: ${p.kind} — ${p.change} ` +
        `(predicted ${p.predictedEffect.before} -> ${p.predictedEffect.after} ${p.metric === "failedRuns" ? "failed runs" : p.metric === "wallMs" ? "ms" : "tokens"}, ` +
        `-${p.predictedEffect.deltaPct}%; closes when ${p.measurement.closesWhen})` +
        (p.safety.removesSafetyCheck ? ` [SAFETY-FLAGGED: ${p.safety.flags.join(", ")}]` : ""),
    );
  }
  lines.push(
    `\n${result.proposals.length === 0 ? "NO BOTTLENECK CALLS" : `${result.proposals.length} PROPOSAL(S)`} — ` +
      `${result.appended} new, ${result.duplicates} duplicate(s), ` +
      `${result.ready.length} ready for review, ${result.flagged.length} safety-flagged ` +
      `(ledger entries read: ${result.entriesRead})`,
  );
  return lines.join("\n");
}

function usage(): never {
  console.error(
    "usage:\n" +
      "  bun src/microarchitecture.ts [--state-dir DIR] [--workflows a,b] [--window N]",
  );
  process.exit(1);
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) usage();
  const flagValue = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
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
    const result = runProposer(stateDir, { workflows, window });
    console.log(formatProposerResult(result));
    process.exit(0);
  } catch (err) {
    console.error(`microarchitecture proposer failed: ${(err as Error).message}`);
    process.exit(1);
  }
}
