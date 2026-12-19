// Per-workflow token budgets enforced at dispatch (BRA-169).
//
// The global token quota (quotas.ts, BRA-49) caps tokens per rolling
// hour across the whole pool; nothing caps what ONE workflow may
// spend on a single run. This is the per-workflow equivalent, built
// on the two things that already exist: the run ledger (BRA-165),
// which records each run's tokens, and the efficiency audit
// (BRA-166), which keeps a per-workflow token baseline.
//
// Model:
//   - One budget per workflow, recorded in
//     <stateDir>/ledger/workflow-token-budgets.json (with the ledger
//     and the audit baselines — baselines live with the ledger, not
//     in the repo, because wall time is machine-dependent and the
//     ledger is per state dir; budgets are the same kind of record).
//     The key is the workflowPath as submitted — the same key the
//     ledger and the audit use, so the three agree with no mapping.
//   - A budget is seeded from the audit baseline when one exists:
//     budget = the `<workflow>::tokens` threshold (baseline x the
//     audit's 3.0 tokens multiple). Seeding never overwrites a
//     recorded budget. A budget may also be recorded by hand
//     (recordTokenBudget): a human decision, reason required, like
//     the audit's loosen — the only other path in.
//   - The dispatch check (checkTokenBudget, pure) reads the
//     workflow's recorded budget and the expected cost of the next
//     run, and returns a verdict the caller enforces. The expected
//     cost is the caller-supplied estimate when one is given, else
//     the audit's window median of the workflow's token-reporting
//     runs (observeWorkflow, window 5) — the same footing as the
//     baseline the budget was seeded from, so a workflow that got
//     cheaper is not charged its old mean. Tokens stay explicit
//     unknown (the BRA-165 rule): a workflow with no
//     token-reporting runs has no expected cost, and the check says
//     so instead of inventing one.
//
// The dispatch hook (settled by this item): Host.enqueue — the
// single choke point where every run enters the queue. The check
// runs inside the enqueue lock, after the duplicate / defect-20
// guards, before the entry is written. The verdicts map onto the
// queue like this:
//   - allow -> the entry is queued, as today.
//   - held / unknown-cost -> the entry is enqueued with status
//     "held" and a budgetHold record naming the numbers. A held
//     entry is never driven (runQueue drives "queued" only), never
//     touched by repair, and cannot be re-submitted while held
//     (the duplicate guard) — it waits for a budget decision, and
//     it is not a failed run. releaseBudgetHold re-checks the
//     budget fresh and flips held -> queued only when the run now
//     fits; a held run that can never be released would be
//     starvation by another name.
//   - refused-no-budget / split / escalated -> enqueue throws a
//     HostRefusalError (the CLI surfaces it as REFUSED:) and
//     nothing is written. The refusal names the numbers, so the
//     caller can act: record a budget, split the input into the
//     named pieces and re-submit, or take the escalation to the
//     lead. A split is a plan, not an execution — the Host cannot
//     split an arbitrary workflow's input; the caller that knows
//     the input shape does the splitting.
//
// The three over-budget dispositions (settled by this item):
//   - expected in (budget, 3x budget] and the run is splittable
//     -> SPLIT, pieceCount = ceil(expected / budget), each piece
//     <= budget. A marginal overage that can be cut into pieces
//     is cut, not held.
//   - expected in (budget, 3x budget] and not splittable -> HELD.
//     The run waits for a budget decision; the decision is the
//     lead's (raise the budget, split it by hand, or cancel).
//   - expected > 3x budget -> ESCALATED, regardless of
//     splittability. 3.0 is the audit's tokens multiple (BRA-166):
//     the same bound that marks a genuine blowup. A 3x+ blowup is
//     not a routine overage to be cut into pieces — splitting it
//     would hide the blowup, so the lead decides with the numbers.
//   - No budget recorded (once enforcement is armed) -> REFUSED,
//     never defaulted to unlimited. The §C rule: a workflow with
//     no recorded budget is refused, not defaulted to unlimited.
//   - Expected cost unknown (budget recorded, no token-reporting
//     runs, no caller estimate) -> UNKNOWN-COST, held at enqueue.
//     Unknown is never zero: the check cannot verify the run fits,
//     so it does not silently allow an unverifiable spend. The
//     un-hold paths for the held entry itself are: the lead records
//     or raises a budget for the workflow, token reporting arrives
//     for the workflow (the ledger gains token-reporting runs and
//     the re-check knows the cost), or the lead removes the budgets
//     file (disarming enforcement). An estimate helps only a NEW
//     runId: releaseBudgetHold takes no estimate, and the duplicate
//     guard refuses re-submit of a held runId.
//
// Arming (the quotas precedent: a limit of 0 means "unconfigured",
// no enforcement): enforcement is armed only when the budgets file
// EXISTS. A state dir with no budgets file dispatches exactly as
// today — landing this item changes nothing until the first budget
// is recorded, so the fleet and its tier-1 keep running. Once the
// file exists, every workflow without a recorded budget refuses.
// A corrupt budgets file fails loudly (the audit's rule for its
// baselines file: a small JSON file we own must not silently pass
// a broken check) — a corrupt file refuses the submit with the
// corrupt-file message, it never silently disarms enforcement.
//
// Loosening is NEVER automatic. A budget moves only by
// recordTokenBudget (human decision, reason required) or by
// seeding a workflow that has none. Raising a budget to fit a run
// is a decision, recorded in the entry's source.reason — the
// mechanism never raises its own bar to pass a run.
import * as fs from "node:fs";
import * as path from "node:path";

import { loadLedger, ledgerFile, type LedgerEntry } from "./run-ledger";
import {
  AUDIT_MULTIPLES,
  AUDIT_WINDOW,
  auditMetricId,
  loadWorkflowBaselines,
  observeWorkflow,
} from "./workflow-audit";

/** Token-budget file format version (bump only on a breaking change). */
export const TOKEN_BUDGETS_VERSION = 1;

/** The blowup multiple: expected > 3x budget escalates. 3.0 is the
 * audit's tokens multiple (BRA-166) — the same bound that marks a
 * genuine token blowup. */
export const TOKEN_BUDGET_BLOWUP_MULTIPLE = AUDIT_MULTIPLES.tokens;

/** Where the per-workflow token budgets live under a state dir
 * (with the ledger and the audit baselines). */
export function tokenBudgetsFile(stateDir: string): string {
  return path.join(stateDir, "ledger", "workflow-token-budgets.json");
}

export interface TokenBudgetSource {
  kind: "audit-baseline" | "manual";
  /** `<workflow>::tokens` for an audit-seeded budget. */
  metricId?: string;
  /** The audit baseline the budget was seeded from. */
  baseline?: number;
  /** The audit multiple the budget was seeded from. */
  multiple?: number;
  /** Human reason for a manual recording (required). */
  reason?: string;
}

export interface TokenBudgetEntry {
  /** WorkflowPath as submitted — the ledger/audit key. */
  workflow: string;
  /** Max tokens one run of this workflow may spend. */
  budgetTokens: number;
  source: TokenBudgetSource;
  /** When the budget was first recorded (ISO). */
  recordedAt: string;
  /** When the budget was last changed (ISO). */
  updatedAt?: string;
}

export interface TokenBudgetsFile {
  version: 1;
  generated: string;
  budgets: Record<string, TokenBudgetEntry>;
}

function emptyBudgetsFile(): TokenBudgetsFile {
  return { version: 1, generated: new Date().toISOString(), budgets: {} };
}

/** Load the token budgets for a state dir. Returns null when the
 * file is absent — enforcement is NOT armed (see the header).
 * A corrupt file throws loudly: a broken budgets file must not
 * silently disarm enforcement. */
export function loadTokenBudgets(stateDir: string): TokenBudgetsFile | null {
  const file = tokenBudgetsFile(stateDir);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as TokenBudgetsFile;
    if (parsed?.version !== 1 || typeof parsed?.budgets !== "object" || parsed.budgets === null) {
      throw new Error("not a token budgets file");
    }
    // Per-entry shape: a hand-edited entry with a bad budgetTokens
    // must fail loudly here, not produce NaN dispositions downstream
    // (held, or split with pieceCount: NaN).
    for (const [key, entry] of Object.entries(parsed.budgets)) {
      if (
        typeof entry !== "object" || entry === null ||
        typeof (entry as TokenBudgetEntry).budgetTokens !== "number" ||
        !Number.isFinite((entry as TokenBudgetEntry).budgetTokens) ||
        (entry as TokenBudgetEntry).budgetTokens <= 0
      ) {
        throw new Error(`budget for ${key} has no positive finite budgetTokens`);
      }
    }
    return parsed;
  } catch (err) {
    throw new Error(`corrupt token budgets file at ${file}: ${(err as Error).message}`);
  }
}

export function saveTokenBudgets(stateDir: string, file: TokenBudgetsFile): void {
  const target = tokenBudgetsFile(stateDir);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // Atomic write (tmp in same dir + rename): an in-place
  // truncate-then-write killed mid-record would leave a truncated
  // budgets file, and the next dispatch would throw the corrupt-file
  // error. Rename is atomic on the same filesystem, so readers see
  // either the old file or the new one, never a partial write.
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(file, null, 2) + "\n");
    fs.renameSync(tmp, target);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw err;
  }
}

/** Record (or raise) a workflow's token budget. The ONLY manual
 * path — a human decision, reason required (the audit's loosen
 * rule). Creates the budgets file when absent, which ARMS
 * enforcement for the state dir. Returns the recorded entry. */
export function recordTokenBudget(
  stateDir: string,
  workflow: string,
  budgetTokens: number,
  reason: string,
): TokenBudgetEntry {
  if (!(budgetTokens > 0) || !Number.isFinite(budgetTokens)) {
    throw new Error(`recordTokenBudget requires a positive finite budget, got ${budgetTokens}`);
  }
  if (!reason.trim()) {
    throw new Error("recordTokenBudget requires a --reason (human decision, recorded)");
  }
  const file = loadTokenBudgets(stateDir) ?? emptyBudgetsFile();
  const now = new Date().toISOString();
  const existing = file.budgets[workflow];
  const entry: TokenBudgetEntry = {
    workflow,
    budgetTokens: Math.floor(budgetTokens),
    source: { kind: "manual", reason },
    recordedAt: existing?.recordedAt ?? now,
    updatedAt: now,
  };
  file.budgets[workflow] = entry;
  saveTokenBudgets(stateDir, file);
  return entry;
}

/** Seed budgets from the audit baselines: every workflow with a
 * `<workflow>::tokens` metric gets budget = threshold (baseline x
 * the audit's tokens multiple), unless it already has a recorded
 * budget — seeding never overwrites. A workflow with no tokens
 * metric has no baseline to seed from and is in neither list
 * (the audit's verdict for it is UNKNOWN). Returns the seeded
 * workflows and the ones skipped because a budget was already
 * recorded. */
export function seedTokenBudgetsFromAudit(stateDir: string): {
  seeded: string[];
  alreadyRecorded: string[];
} {
  const baselines = loadWorkflowBaselines(stateDir);
  const file = loadTokenBudgets(stateDir) ?? emptyBudgetsFile();
  const seeded: string[] = [];
  const alreadyRecorded: string[] = [];
  const now = new Date().toISOString();
  for (const [metricId, metric] of Object.entries(baselines.metrics)) {
    if (metric.kind !== "tokens") continue;
    const workflow = metricId.slice(0, -"::tokens".length);
    if (metricId !== auditMetricId(workflow, "tokens")) continue;
    if (file.budgets[workflow]) {
      alreadyRecorded.push(workflow);
      continue;
    }
    file.budgets[workflow] = {
      workflow,
      budgetTokens: metric.threshold,
      source: {
        kind: "audit-baseline",
        metricId,
        baseline: metric.baseline,
        multiple: metric.multiple,
      },
      recordedAt: now,
    };
    seeded.push(workflow);
  }
  if (seeded.length > 0) saveTokenBudgets(stateDir, file);
  return { seeded, alreadyRecorded };
}

export type TokenBudgetVerdict =
  | "allow"
  | "held"
  | "split"
  | "escalated"
  | "refused-no-budget"
  | "unknown-cost";

export interface TokenBudgetCheck {
  verdict: TokenBudgetVerdict;
  workflow: string;
  /** The recorded budget, or null when none is recorded (or
   * enforcement is not armed). */
  budget: number | null;
  /** Expected tokens for the next run, or null when unknown (no
   * token-reporting runs and no caller estimate). */
  expected: number | null;
  /** Where the expected cost came from. */
  expectedSource: "estimate" | "ledger-median" | null;
  /** Pieces to split into, when the verdict is "split". */
  pieceCount?: number;
  /** Max tokens per piece, when the verdict is "split". */
  perPieceBudget?: number;
  /** Stable reason code ("" for allow). */
  reason: string;
  /** One line, numbers included. */
  detail: string;
}

/** The dispatch check (BRA-169). Pure: no I/O. `budgets` is null
 * when the budgets file is absent — enforcement is NOT armed and
 * the check allows (the arming rule, see the header). `entries`
 * are the ledger entries the expected cost is read from. A caller
 * estimate overrides the ledger median when supplied; it must be
 * a finite number >= 0 (a garbage estimate is a caller bug and
 * throws loudly, never silently substituted). `splittable` says
 * the caller can cut the run into budget-sized pieces. */
export function checkTokenBudget(args: {
  budgets: TokenBudgetsFile | null;
  entries: LedgerEntry[];
  workflow: string;
  estimatedTokens?: number;
  splittable?: boolean;
}): TokenBudgetCheck {
  const { budgets, entries, workflow } = args;
  const base = (verdict: TokenBudgetVerdict, budget: number | null, expected: number | null, expectedSource: "estimate" | "ledger-median" | null, reason: string, detail: string, extra: Partial<TokenBudgetCheck> = {}): TokenBudgetCheck => ({
    verdict,
    workflow,
    budget,
    expected,
    expectedSource,
    reason,
    detail,
    ...extra,
  });

  // Not armed: no budgets file, no enforcement. The fleet and its
  // tier-1 dispatch exactly as today until the first budget is
  // recorded.
  if (budgets === null) {
    return base(
      "allow",
      null,
      null,
      null,
      "",
      `ALLOW ${workflow}: no token budgets file — enforcement not armed (no budget recorded yet)`,
    );
  }

  const entry = budgets.budgets[workflow];
  if (!entry) {
    return base(
      "refused-no-budget",
      null,
      null,
      null,
      "no-budget",
      `REFUSED ${workflow}: no token budget recorded — refused, never defaulted to unlimited (BRA-169)`,
    );
  }
  const budget = entry.budgetTokens;

  let expected: number | null = null;
  let expectedSource: "estimate" | "ledger-median" | null = null;
  if (args.estimatedTokens !== undefined) {
    if (typeof args.estimatedTokens !== "number" || !Number.isFinite(args.estimatedTokens) || args.estimatedTokens < 0) {
      throw new Error(`checkTokenBudget: estimatedTokens must be a finite number >= 0, got ${args.estimatedTokens}`);
    }
    expected = Math.floor(args.estimatedTokens);
    expectedSource = "estimate";
  } else {
    // The audit's window median over the workflow's token-reporting
    // runs — the same footing as the baseline the budget was seeded
    // from. Null when no run reported tokens: explicit unknown.
    expected = observeWorkflow(entries, workflow, AUDIT_WINDOW).tokenMedian;
    expectedSource = expected === null ? null : "ledger-median";
  }

  if (expected === null) {
    return base(
      "unknown-cost",
      budget,
      null,
      null,
      "unknown-cost",
      `UNKNOWN-COST ${workflow}: budget ${budget} tokens recorded, but no run reported tokens and no estimate given — expected cost unknown, cannot verify the run fits (held, never silently run)`,
    );
  }

  if (expected <= budget) {
    return base(
      "allow",
      budget,
      expected,
      expectedSource,
      "",
      `ALLOW ${workflow}: expected ${expected} tokens (${expectedSource}) <= budget ${budget}`,
    );
  }

  // Over budget. A genuine blowup escalates no matter what: the
  // audit's 3.0 multiple is the bound that marks one, and splitting
  // a blowup would hide it.
  if (expected > TOKEN_BUDGET_BLOWUP_MULTIPLE * budget) {
    return base(
      "escalated",
      budget,
      expected,
      expectedSource,
      "over-budget-escalated",
      `ESCALATED ${workflow}: expected ${expected} tokens (${expectedSource}) > 3x budget ${budget} — genuine blowup per the audit multiple, sent to the lead with the numbers (BRA-169)`,
    );
  }

  if (args.splittable) {
    const pieceCount = Math.ceil(expected / budget);
    return base(
      "split",
      budget,
      expected,
      expectedSource,
      "over-budget-split",
      `SPLIT ${workflow}: expected ${expected} tokens (${expectedSource}) > budget ${budget} — split into ${pieceCount} piece(s) of <= ${budget} tokens and re-submit (BRA-169)`,
      { pieceCount, perPieceBudget: budget },
    );
  }

  return base(
    "held",
    budget,
    expected,
    expectedSource,
    "over-budget",
    `HELD ${workflow}: expected ${expected} tokens (${expectedSource}) > budget ${budget} — held for a budget decision (raise the budget, split it by hand, or cancel; not a failed run)`,
  );
}

/** Load the ledger + budgets for a state dir and run the dispatch
 * check. The enqueue path's entry point: one load per submit (the
 * audit loads the same ledger per run; submits are infrequent).
 * A missing budgets file means not armed (allow); a corrupt one
 * throws loudly (loadTokenBudgets). */
export function checkDispatchBudget(
  stateDir: string,
  args: { workflow: string; estimatedTokens?: number; splittable?: boolean },
): TokenBudgetCheck {
  const { entries } = loadLedger(ledgerFile(stateDir));
  const budgets = loadTokenBudgets(stateDir);
  return checkTokenBudget({ budgets, entries, ...args });
}
