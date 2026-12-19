#!/usr/bin/env bun
/**
 * Per-workflow token budgets enforced at dispatch (Linear BRA-169
 * — r3 speed batch, item 4).
 *
 * The global token quota (BRA-49) caps tokens per rolling hour
 * across the whole pool; nothing caps what ONE workflow may spend
 * on a single run. This item adds it, on the two things that
 * already exist: the run ledger (BRA-165) records each run's
 * tokens, and the efficiency audit (BRA-166) keeps a per-workflow
 * token baseline. Budgets live in
 * <stateDir>/ledger/workflow-token-budgets.json, keyed by the
 * workflowPath as submitted (the ledger/audit key); a budget is
 * seeded from the audit `<workflow>::tokens` threshold or recorded
 * by hand with a reason. The dispatch hook is Host.enqueue — the
 * single choke point where every run enters the queue — and the
 * check reads the workflow's recorded budget against its expected
 * cost (caller estimate, else the audit window median of its
 * token-reporting runs).
 *
 * The three over-budget dispositions, settled by this item:
 *   HELD — expected in (budget, 3x budget], not splittable: the
 *     run waits for a budget decision (raise, split by hand, or
 *     cancel). A held run is not a failed run and must not starve:
 *     releaseBudgetHold re-checks fresh and flips held -> queued
 *     only when the run now fits.
 *   SPLIT — expected in (budget, 3x budget], splittable: the run
 *     is refused with the plan named (pieceCount = ceil(expected
 *     / budget), each piece <= budget); the caller splits the
 *     input and re-submits. The Host cannot split an arbitrary
 *     workflow's input.
 *   ESCALATED — expected > 3x budget (the audit's tokens
 *     multiple): a genuine blowup, sent to the lead with the
 *     numbers, whether or not it is splittable — splitting a
 *     blowup would hide it.
 * Plus the two §C rules: a workflow with no recorded budget is
 * REFUSED once enforcement is armed (never defaulted to
 * unlimited), and a budget recorded with no token-reporting runs
 * and no estimate is UNKNOWN-COST (held — unknown is never zero).
 *
 * Arming (the quotas precedent: unconfigured means no
 * enforcement): the budgets file existing ARMS enforcement for
 * the state dir. A state dir with no budgets file dispatches
 * exactly as today — landing this item changes nothing until the
 * first budget is recorded.
 *
 * Sections:
 *   A. Unit — the pure check on synthetic ledger entries, plus
 *      budget record / seed / corrupt-file round trips (no host,
 *      no engine).
 *   B. Integration — Host + mock adapter + virtual clock: unarmed
 *      submit proceeds; armed no-budget submit refuses (nothing
 *      enqueued); over-budget submit enqueues held with the
 *      numbers, runQueue skips it, releaseBudgetHold throws while
 *      it still does not fit and flips it once the budget allows;
 *      unknown-cost holds until token reporting arrives; split /
 *      escalated submits throw with the plan / numbers named.
 *   C. E2E — real CLI runs, direct adapter, real exec/clock:
 *      unarmed `run --wait` completes; armed no-budget CLI submit
 *      refuses (REFUSED: on stderr, rc 1); armed over-budget CLI
 *      `run --wait` reports BUDGET HELD (rc 2) instead of pointing
 *      the run at deliver-gate.
 *
 *   DURABLETS_HOST=<built C host> DQUICKTS=<dquickts tree> bun tests/test-bra169.ts
 *   (run.sh sets both.)
 *
 * Run outputs go to $BRA169_WORKDIR (scratch, set by run.sh) or a
 * fresh mkdtemp dir. Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn } from "bun";

import { Host, HostRefusalError } from "../src/host";
import { MockAdapter } from "../plugins/mock/src/mock-adapter";
import {
  appendLedgerEntry,
  loadLedger,
  ledgerFile,
  type LedgerEntry,
} from "../src/run-ledger";
import {
  auditMetricId,
  saveWorkflowBaselines,
  type WorkflowBaselinesFile,
} from "../src/workflow-audit";
import {
  checkDispatchBudget,
  checkTokenBudget,
  loadTokenBudgets,
  recordTokenBudget,
  seedTokenBudgetsFromAudit,
  tokenBudgetsFile,
  type TokenBudgetsFile,
} from "../src/token-budgets";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";

// Per-section-attempt workdir namespacing (bra134 pattern): a
// section retry re-enters the same BRA169_WORKDIR, but a prior
// attempt killed mid-section leaves state behind — including the
// deliberately corrupt `{not json` budgets file the unit section
// writes into unit-record to prove corrupt files throw loudly.
// Re-entering that workdir crashed the retry uncaught at its first
// loadTokenBudgets (rotation 77: ok24, zero FAILs). If the workdir
// already holds prior-attempt state, use the first free `-a<N>`
// sibling; a fresh workdir is used as-is.
const KNOWN_SUBDIRS = [
  "unit-record", "unit-bad-entry", "unit-seed", "unit-io", "unit-io-empty",
  "b1-unarmed", "b2-nobudget", "b3-under", "b4-held", "b5-unknown",
  "b6-split", "b7-escalated", "b8-estimate", "b9-release", "b10-estimate-seam",
  "e2e-unarmed", "e2e-nobudget", "e2e-held",
];
function attemptWorkdir(base: string): string {
  const used = (d: string) => KNOWN_SUBDIRS.some((s) => fs.existsSync(path.join(d, s)));
  if (!used(base)) return base;
  for (let n = 2; n < 100; n++) {
    const cand = `${base}-a${n}`;
    if (!used(cand)) return cand;
  }
  throw new Error(`bra169: no free attempt workdir for ${base}`);
}
const WORKDIR = attemptWorkdir(
  process.env.BRA169_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bra169-")),
);

// Standing rule: any test that submits in-process sets
// AGENTTS_WORKER_SERVER first, or notifyEvent posts to the
// production port 18741. No test server runs here, so point it at
// a dead port — notifyEvent is fire-and-forget.
process.env.AGENTTS_WORKER_SERVER = "http://127.0.0.1:9";

const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-bra165-ledger.ts");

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

/** One synthetic ledger entry: a done run of `workflow` whose
 * token total is `tokensTotal` (null = the run reported no tokens). */
function synthEntry(runId: string, workflow: string, tokensTotal: number | null): LedgerEntry {
  return {
    version: 1,
    runId,
    workflow,
    status: "done",
    adapter: "mock",
    startedAt: null,
    finishedAt: null,
    wallMs: 100,
    gateHoldMs: null,
    traps: { total: 1, byType: {}, jobsCompleted: 0, jobsFailed: 0 },
    tokens: { total: tokensTotal, reportedTraps: tokensTotal === null ? 0 : 1, totalTraps: 1 },
    error: null,
  };
}

/** Seed a state dir's ledger with done runs of `workflow` whose
 * token totals are `tokenTotals` (median of the reporting ones is
 * what the check reads). */
let seedCounter = 0;
function seedLedger(stateDir: string, workflow: string, tokenTotals: (number | null)[]): void {
  const file = ledgerFile(stateDir);
  tokenTotals.forEach((total) => appendLedgerEntry(file, synthEntry(`seed-${seedCounter++}`, workflow, total)));
}

function readQueue(stateDir: string): any[] {
  const p = path.join(stateDir, "queue.json");
  if (!fs.existsSync(p)) return [];
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function queueEntry(stateDir: string, runId: string): any {
  return readQueue(stateDir).find((e) => e.runId === runId);
}

async function runCli(args: string[]): Promise<{ rc: number; out: string; err: string }> {
  const cli = spawn([BUN, path.join(ROOT, "src", "cli.ts"), ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env },
  });
  const [out, err] = await Promise.all([
    new Response(cli.stdout).text().catch(() => ""),
    new Response(cli.stderr).text().catch(() => ""),
  ]);
  return { rc: await cli.exited, out, err };
}

function budgetsWith(workflow: string, budgetTokens: number): TokenBudgetsFile {
  return {
    version: 1,
    generated: new Date().toISOString(),
    budgets: {
      [workflow]: {
        workflow,
        budgetTokens,
        source: { kind: "manual", reason: "unit test" },
        recordedAt: new Date().toISOString(),
      },
    },
  };
}

async function main(): Promise<number> {
  // ---------------------------------------------------------- A. unit
  console.log("=== A. unit: pure budget check + record/seed round trips ===");
  const WF = "workflows/wf-a.ts";
  const entries110 = [synthEntry("r1", WF, 100), synthEntry("r2", WF, 120), synthEntry("r3", WF, 110)];

  // Not armed: no budgets file, no enforcement.
  const unarmed = checkTokenBudget({ budgets: null, entries: entries110, workflow: WF });
  check(unarmed.verdict === "allow", `UNIT OK: not armed (no budgets file) allows (got ${unarmed.verdict})`);
  check(unarmed.budget === null && unarmed.expected === null, "UNIT OK: not-armed check carries no budget and no expected cost");

  // Armed, no budget for the workflow: refused, never unlimited.
  const armedEmpty: TokenBudgetsFile = { version: 1, generated: new Date().toISOString(), budgets: {} };
  const noBudget = checkTokenBudget({ budgets: armedEmpty, entries: entries110, workflow: WF });
  check(noBudget.verdict === "refused-no-budget", `UNIT OK: armed with no budget refuses (got ${noBudget.verdict})`);
  check(noBudget.detail.includes("never defaulted to unlimited"), `UNIT OK: refusal names the never-unlimited rule (got ${noBudget.detail.slice(0, 120)})`);

  // Expected cost is the ledger median: 100/120/110 -> 110.
  const under = checkTokenBudget({ budgets: budgetsWith(WF, 200), entries: entries110, workflow: WF });
  check(under.verdict === "allow" && under.expected === 110 && under.expectedSource === "ledger-median", `UNIT OK: median 110 <= budget 200 allows (got ${under.verdict}, expected ${under.expected}, source ${under.expectedSource})`);
  const atBudget = checkTokenBudget({ budgets: budgetsWith(WF, 110), entries: entries110, workflow: WF });
  check(atBudget.verdict === "allow", `UNIT OK: expected == budget allows (got ${atBudget.verdict})`);

  // Over budget, not splittable -> held.
  const held = checkTokenBudget({ budgets: budgetsWith(WF, 100), entries: entries110, workflow: WF });
  check(held.verdict === "held" && held.budget === 100 && held.expected === 110, `UNIT OK: 110 > 100, not splittable, holds (got ${held.verdict}, budget ${held.budget}, expected ${held.expected})`);
  check(held.reason === "over-budget" && held.detail.includes("110") && held.detail.includes("100"), `UNIT OK: hold names the numbers (got ${held.detail.slice(0, 140)})`);

  // Over budget, splittable -> split with the piece count.
  const split2 = checkTokenBudget({ budgets: budgetsWith(WF, 100), entries: entries110, workflow: WF, splittable: true });
  check(split2.verdict === "split" && split2.pieceCount === 2 && split2.perPieceBudget === 100, `UNIT OK: 110 over a 100 budget splits into 2 pieces (got ${split2.verdict}, pieces ${split2.pieceCount})`);
  const split3 = checkTokenBudget({ budgets: budgetsWith(WF, 50), entries: entries110, workflow: WF, splittable: true });
  check(split3.verdict === "split" && split3.pieceCount === 3, `UNIT OK: 110 over a 50 budget splits into 3 pieces (got pieces ${split3.pieceCount})`);

  // The 3x boundary: == 3x budget is a hold/split, > 3x escalates.
  const entries330 = [synthEntry("r1", WF, 300), synthEntry("r2", WF, 360), synthEntry("r3", WF, 330)];
  const at3x = checkTokenBudget({ budgets: budgetsWith(WF, 110), entries: entries330, workflow: WF });
  check(at3x.verdict === "held", `UNIT OK: expected == 3x budget (330) holds, does not escalate (got ${at3x.verdict})`);
  const at3xSplit = checkTokenBudget({ budgets: budgetsWith(WF, 110), entries: entries330, workflow: WF, splittable: true });
  check(at3xSplit.verdict === "split" && at3xSplit.pieceCount === 3, `UNIT OK: 330 over a 110 budget splits into 3 (got ${at3xSplit.verdict}, pieces ${at3xSplit.pieceCount})`);
  const entries331 = [synthEntry("r1", WF, 300), synthEntry("r2", WF, 360), synthEntry("r3", WF, 331)];
  const over3x = checkTokenBudget({ budgets: budgetsWith(WF, 110), entries: entries331, workflow: WF });
  check(over3x.verdict === "escalated", `UNIT OK: expected 331 > 3x budget 110 escalates (got ${over3x.verdict})`);
  const over3xSplittable = checkTokenBudget({ budgets: budgetsWith(WF, 110), entries: entries331, workflow: WF, splittable: true });
  check(over3xSplittable.verdict === "escalated", `UNIT OK: a blowup escalates even when splittable — splitting would hide it (got ${over3xSplittable.verdict})`);
  check(over3x.detail.includes("3x"), `UNIT OK: escalation names the 3x bound (got ${over3x.detail.slice(0, 140)})`);

  // Unknown cost: budget recorded, no run reported tokens.
  const noReporting = [synthEntry("r1", WF, null), synthEntry("r2", WF, null), synthEntry("r3", WF, null)];
  const unknown = checkTokenBudget({ budgets: budgetsWith(WF, 100), entries: noReporting, workflow: WF });
  check(unknown.verdict === "unknown-cost" && unknown.expected === null, `UNIT OK: no token-reporting runs is unknown-cost, not allow (got ${unknown.verdict})`);
  // Another workflow's token runs do not feed this workflow's median.
  const otherOnly = [synthEntry("r1", "workflows/other.ts", 1000)];
  const unknown2 = checkTokenBudget({ budgets: budgetsWith(WF, 100), entries: otherOnly, workflow: WF });
  check(unknown2.verdict === "unknown-cost", `UNIT OK: another workflow's tokens do not un-unknown this one (got ${unknown2.verdict})`);

  // Caller estimate overrides the ledger median.
  const estAllow = checkTokenBudget({ budgets: budgetsWith(WF, 100), entries: entries110, workflow: WF, estimatedTokens: 90 });
  check(estAllow.verdict === "allow" && estAllow.expected === 90 && estAllow.expectedSource === "estimate", `UNIT OK: estimate 90 overrides median 110 and allows (got ${estAllow.verdict}, expected ${estAllow.expected}, source ${estAllow.expectedSource})`);
  const estHeld = checkTokenBudget({ budgets: budgetsWith(WF, 100), entries: entries110, workflow: WF, estimatedTokens: 250 });
  check(estHeld.verdict === "held", `UNIT OK: estimate 250 over a 100 budget holds (got ${estHeld.verdict})`);
  const estEscalated = checkTokenBudget({ budgets: budgetsWith(WF, 100), entries: entries110, workflow: WF, estimatedTokens: 400 });
  check(estEscalated.verdict === "escalated", `UNIT OK: estimate 400 > 3x budget escalates (got ${estEscalated.verdict})`);
  for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY, "200" as unknown as number]) {
    let threw = false;
    try {
      checkTokenBudget({ budgets: budgetsWith(WF, 100), entries: entries110, workflow: WF, estimatedTokens: bad });
    } catch {
      threw = true;
    }
    check(threw, `UNIT OK: invalid estimate ${String(bad)} throws loudly (never silently substituted)`);
  }

  // Record / load round trips, and the arming rule.
  const recDir = path.join(WORKDIR, "unit-record");
  check(loadTokenBudgets(recDir) === null, "UNIT OK: loadTokenBudgets returns null when the file is absent (not armed)");
  const recorded = recordTokenBudget(recDir, WF, 200, "unit test budget");
  check(recorded.budgetTokens === 200 && recorded.source.kind === "manual" && recorded.source.reason === "unit test budget", "UNIT OK: recordTokenBudget records the budget with the human reason");
  check(fs.existsSync(tokenBudgetsFile(recDir)), "UNIT OK: recording the first budget creates the file — that is the arming act");
  const reloaded = loadTokenBudgets(recDir)!;
  check(reloaded.budgets[WF]?.budgetTokens === 200, `UNIT OK: recorded budget reloads (got ${reloaded.budgets[WF]?.budgetTokens})`);
  const raised = recordTokenBudget(recDir, WF, 300, "raised for the test");
  check(raised.budgetTokens === 300 && raised.recordedAt === recorded.recordedAt, "UNIT OK: re-recording raises the budget and keeps the original recordedAt");
  for (const [badBudget, badReason] of [[0, "x"], [-5, "x"], [Number.NaN, "x"], [200, ""], [200, "   "]] as const) {
    let threw = false;
    try {
      recordTokenBudget(recDir, WF, badBudget, badReason);
    } catch {
      threw = true;
    }
    check(threw, `UNIT OK: recordTokenBudget refuses budget ${String(badBudget)} / reason ${JSON.stringify(badReason)}`);
  }
  fs.writeFileSync(tokenBudgetsFile(recDir), "{not json\n");
  let corruptThrew = false;
  try {
    loadTokenBudgets(recDir);
  } catch (e) {
    corruptThrew = String((e as Error).message).includes("corrupt token budgets file");
  }
  check(corruptThrew, "UNIT OK: a corrupt budgets file throws loudly (never silently disarms enforcement)");

  // Kill-class hostile + cross-shift (rotation 77): a prior attempt
  // killed after the corrupt-file check leaves `{not json` in
  // unit-record; the section retry re-entering the same workdir must
  // namespace to a fresh `-a<N>` sibling instead of crashing
  // uncaught at its first load, and the atomic save must leave no
  // tmp file behind.
  {
    const hostileBase = path.join(WORKDIR, "killclass-hostile");
    const priorRec = path.join(hostileBase, "unit-record");
    fs.mkdirSync(path.dirname(tokenBudgetsFile(priorRec)), { recursive: true });
    fs.writeFileSync(tokenBudgetsFile(priorRec), "{not json\n");
    const retryDir = attemptWorkdir(hostileBase);
    const retryRec = path.join(retryDir, "unit-record");
    const freshLoad = loadTokenBudgets(retryRec);
    recordTokenBudget(retryRec, WF, 200, "kill-class retry budget");
    const roundTrip = loadTokenBudgets(retryRec)?.budgets[WF]?.budgetTokens;
    const tmpLeftovers = fs.readdirSync(path.dirname(tokenBudgetsFile(retryRec)))
      .filter((f) => f.includes(".tmp-"));
    check(
      retryDir === `${hostileBase}-a2` && freshLoad === null && roundTrip === 200 && tmpLeftovers.length === 0,
      `KILLCLASS HOSTILE OK: prior-attempt workdir with corrupt budgets file namespaces to -a2, fresh load null, record/load round-trip 200, no tmp leftover (got ${retryDir}, load ${freshLoad}, roundTrip ${roundTrip}, tmp ${tmpLeftovers.join(",")})`,
    );
    const freshBase = path.join(WORKDIR, "killclass-fresh");
    check(
      attemptWorkdir(freshBase) === freshBase &&
        fs.readFileSync(tokenBudgetsFile(priorRec), "utf8") === "{not json\n" &&
        loadTokenBudgets(retryRec)?.budgets[WF]?.budgetTokens === 200,
      "KILLCLASS CROSS-SHIFT OK: fresh workdir used as-is after namespacing; prior corrupt state untouched and retry state independent (kill-then-retry isolation)",
    );
  }

  // Per-entry validation: a hand-edited entry with a bad budgetTokens
  // must throw the corrupt-file error, not produce NaN dispositions.
  const badDir = path.join(WORKDIR, "unit-bad-entry");
  const writeBadBudgets = (budgetTokens: unknown) => {
    fs.mkdirSync(path.join(badDir, "ledger"), { recursive: true });
    fs.writeFileSync(tokenBudgetsFile(badDir), JSON.stringify({
      version: 1,
      generated: new Date().toISOString(),
      budgets: { [WF]: { workflow: WF, budgetTokens, source: { kind: "manual", reason: "hand-edited" }, recordedAt: new Date().toISOString() } },
    }));
  };
  for (const badTokens of ["200", 0, -5, null] as const) {
    writeBadBudgets(badTokens);
    let badEntryThrew = false;
    try {
      loadTokenBudgets(badDir);
    } catch (e) {
      badEntryThrew = String((e as Error).message).includes("corrupt token budgets file");
    }
    check(badEntryThrew, `UNIT OK: a budgets entry with budgetTokens ${JSON.stringify(badTokens)} throws the corrupt-file error`);
  }
  writeBadBudgets(200);
  check(loadTokenBudgets(badDir)!.budgets[WF]?.budgetTokens === 200, "UNIT OK: a budgets entry with a valid budgetTokens still loads");

  // Seed from the audit baselines.
  const seedDir = path.join(WORKDIR, "unit-seed");
  const baselines: WorkflowBaselinesFile = {
    version: 1,
    generated: new Date().toISOString(),
    metrics: {
      [auditMetricId(WF, "tokens")]: { unit: "tokens", kind: "tokens", baseline: 100, threshold: 300, multiple: 3, history: [100], greenStreak: 1 },
      [auditMetricId("workflows/wf-lat.ts", "wallMs")]: { unit: "ms", kind: "latency", baseline: 1000, threshold: 3000, multiple: 3, history: [1000], greenStreak: 1 },
    },
  };
  saveWorkflowBaselines(seedDir, baselines);
  const seeded = seedTokenBudgetsFromAudit(seedDir);
  check(seeded.seeded.join(",") === WF, `UNIT OK: seed fills the tokens-baseline workflow (got ${seeded.seeded.join(",")})`);
  check(seeded.alreadyRecorded.length === 0, "UNIT OK: nothing already recorded on the first seed");
  const seededEntry = loadTokenBudgets(seedDir)!.budgets[WF]!;
  check(seededEntry.budgetTokens === 300 && seededEntry.source.kind === "audit-baseline" && seededEntry.source.baseline === 100 && seededEntry.source.multiple === 3, `UNIT OK: seeded budget is the audit threshold 300 (baseline 100 x 3) (got ${seededEntry.budgetTokens}, source ${seededEntry.source.kind})`);
  check(!loadTokenBudgets(seedDir)!.budgets["workflows/wf-lat.ts"], "UNIT OK: a wallMs-only workflow is not seeded (no tokens baseline to seed from)");
  recordTokenBudget(seedDir, WF, 250, "hand-set, must not be overwritten");
  const reseeded = seedTokenBudgetsFromAudit(seedDir);
  check(reseeded.seeded.length === 0 && reseeded.alreadyRecorded.join(",") === WF, "UNIT OK: re-seeding never overwrites a recorded budget");
  check(loadTokenBudgets(seedDir)!.budgets[WF]!.budgetTokens === 250, "UNIT OK: the recorded 250 survives the re-seed");

  // checkDispatchBudget: the enqueue path's entry point (I/O).
  const ioDir = path.join(WORKDIR, "unit-io");
  seedLedger(ioDir, WF, [100, 120, 110]);
  recordTokenBudget(ioDir, WF, 100, "io test");
  const ioHeld = checkDispatchBudget(ioDir, { workflow: WF });
  check(ioHeld.verdict === "held" && ioHeld.expected === 110, `UNIT OK: checkDispatchBudget reads the ledger + budgets and holds (got ${ioHeld.verdict}, expected ${ioHeld.expected})`);
  const ioUnarmed = checkDispatchBudget(path.join(WORKDIR, "unit-io-empty"), { workflow: WF });
  check(ioUnarmed.verdict === "allow", `UNIT OK: checkDispatchBudget on a state dir with no budgets file allows (got ${ioUnarmed.verdict})`);

  // --------------------------------------------- B. integration (host)
  console.log("=== B. integration: Host + mock adapter + virtual clock ===");

  // B1: unarmed — no budgets file, the run dispatches exactly as today.
  const dirUnarmed = path.join(WORKDIR, "b1-unarmed");
  const hostUnarmed = new Host({ stateDir: dirUnarmed, adapter: new MockAdapter({ gates: "auto" }), clock: "virtual" });
  hostUnarmed.submit(WORKFLOW, { runId: "run-b1", input: {} });
  check(queueEntry(dirUnarmed, "run-b1")?.status === "queued", "INT OK: unarmed submit enqueues as queued");
  await hostUnarmed.runQueue();
  check(queueEntry(dirUnarmed, "run-b1")?.status === "done", `INT OK: unarmed run completes (got ${queueEntry(dirUnarmed, "run-b1")?.status})`);
  check(!fs.existsSync(tokenBudgetsFile(dirUnarmed)), "INT OK: running unarmed does not create a budgets file (no self-arming)");

  // B2: armed, no budget for the workflow — refused, nothing enqueued.
  const dirNoBudget = path.join(WORKDIR, "b2-nobudget");
  recordTokenBudget(dirNoBudget, "workflows/other.ts", 100, "arms enforcement for another workflow");
  const hostNoBudget = new Host({ stateDir: dirNoBudget, adapter: new MockAdapter({ gates: "auto" }), clock: "virtual" });
  let refused = false;
  let refusedMsg = "";
  try {
    hostNoBudget.submit(WORKFLOW, { runId: "run-b2", input: {} });
  } catch (e) {
    refused = e instanceof HostRefusalError;
    refusedMsg = e instanceof Error ? e.message : String(e);
  }
  check(refused, `INT OK: armed no-budget submit throws HostRefusalError (got ${refusedMsg.slice(0, 120)})`);
  check(refusedMsg.includes("no token budget recorded"), `INT OK: refusal names the no-budget rule (got ${refusedMsg.slice(0, 160)})`);
  check(queueEntry(dirNoBudget, "run-b2") === undefined, "INT OK: the refused submit enqueues nothing");

  // B3: under budget — queued, runs, done.
  const dirUnder = path.join(WORKDIR, "b3-under");
  seedLedger(dirUnder, WORKFLOW, [100, 120, 110]);
  recordTokenBudget(dirUnder, WORKFLOW, 200, "covers the 110 median");
  const hostUnder = new Host({ stateDir: dirUnder, adapter: new MockAdapter({ gates: "auto" }), clock: "virtual" });
  hostUnder.submit(WORKFLOW, { runId: "run-b3", input: {} });
  check(queueEntry(dirUnder, "run-b3")?.status === "queued", "INT OK: under-budget submit enqueues as queued");
  await hostUnder.runQueue();
  check(queueEntry(dirUnder, "run-b3")?.status === "done", `INT OK: under-budget run completes (got ${queueEntry(dirUnder, "run-b3")?.status})`);

  // B4: over budget, not splittable — held with the numbers, skipped
  // by runQueue, release throws while it still does not fit, flips
  // once the budget is raised.
  const dirHeld = path.join(WORKDIR, "b4-held");
  seedLedger(dirHeld, WORKFLOW, [100, 120, 110]);
  recordTokenBudget(dirHeld, WORKFLOW, 100, "below the 110 median");
  const hostHeld = new Host({ stateDir: dirHeld, adapter: new MockAdapter({ gates: "auto" }), clock: "virtual" });
  hostHeld.submit(WORKFLOW, { runId: "run-b4", input: {} });
  const heldEntry = queueEntry(dirHeld, "run-b4");
  check(heldEntry?.status === "held", `INT OK: over-budget submit enqueues as held (got ${heldEntry?.status})`);
  check(heldEntry?.budgetHold?.verdict === "held" && heldEntry?.budgetHold?.budget === 100 && heldEntry?.budgetHold?.expected === 110 && heldEntry?.budgetHold?.expectedSource === "ledger-median", `INT OK: the hold record carries the numbers (verdict ${heldEntry?.budgetHold?.verdict}, budget ${heldEntry?.budgetHold?.budget}, expected ${heldEntry?.budgetHold?.expected}, source ${heldEntry?.budgetHold?.expectedSource})`);
  check(typeof heldEntry?.budgetHold?.detail === "string" && heldEntry.budgetHold.detail.includes("110"), "INT OK: the hold record carries a one-line detail with the numbers");
  await hostHeld.runQueue();
  check(queueEntry(dirHeld, "run-b4")?.status === "held", "INT OK: runQueue skips a budget-held entry (still held, not driven)");
  let releaseThrew = false;
  let releaseMsg = "";
  try {
    hostHeld.releaseBudgetHold("run-b4");
  } catch (e) {
    releaseThrew = e instanceof HostRefusalError;
    releaseMsg = e instanceof Error ? e.message : String(e);
  }
  check(releaseThrew && releaseMsg.includes("still does not fit"), `INT OK: release throws while the run still does not fit (got ${releaseMsg.slice(0, 160)})`);
  recordTokenBudget(dirHeld, WORKFLOW, 200, "raised so the held run fits");
  const released = hostHeld.releaseBudgetHold("run-b4");
  check(released.status === "queued" && released.budgetHold === undefined, `INT OK: release flips held -> queued and clears the hold (got ${released.status}, budgetHold ${released.budgetHold === undefined ? "cleared" : "still present"})`);
  await hostHeld.runQueue();
  check(queueEntry(dirHeld, "run-b4")?.status === "done", `INT OK: the released run completes (got ${queueEntry(dirHeld, "run-b4")?.status})`);

  // B5: unknown cost — held until token reporting arrives.
  const dirUnknown = path.join(WORKDIR, "b5-unknown");
  seedLedger(dirUnknown, WORKFLOW, [null, null, null]);
  recordTokenBudget(dirUnknown, WORKFLOW, 100, "budget recorded, no reporting runs");
  const hostUnknown = new Host({ stateDir: dirUnknown, adapter: new MockAdapter({ gates: "auto" }), clock: "virtual" });
  hostUnknown.submit(WORKFLOW, { runId: "run-b5", input: {} });
  const unknownEntry = queueEntry(dirUnknown, "run-b5");
  check(unknownEntry?.status === "held" && unknownEntry?.budgetHold?.verdict === "unknown-cost" && unknownEntry?.budgetHold?.expected === null, `INT OK: no token-reporting runs holds as unknown-cost (got ${unknownEntry?.status}/${unknownEntry?.budgetHold?.verdict}, expected ${unknownEntry?.budgetHold?.expected})`);
  await hostUnknown.runQueue();
  check(queueEntry(dirUnknown, "run-b5")?.status === "held", "INT OK: runQueue skips an unknown-cost hold");
  seedLedger(dirUnknown, WORKFLOW, [80, 90, 85]);
  const releasedUnknown = hostUnknown.releaseBudgetHold("run-b5");
  check(releasedUnknown.status === "queued", `INT OK: token reporting arriving (median 85 <= 100) releases the hold (got ${releasedUnknown.status})`);
  await hostUnknown.runQueue();
  check(queueEntry(dirUnknown, "run-b5")?.status === "done", `INT OK: the released unknown-cost run completes (got ${queueEntry(dirUnknown, "run-b5")?.status})`);

  // B6: split — refused with the plan named, nothing enqueued.
  const dirSplit = path.join(WORKDIR, "b6-split");
  seedLedger(dirSplit, WORKFLOW, [100, 120, 110]);
  recordTokenBudget(dirSplit, WORKFLOW, 100, "below the 110 median");
  const hostSplit = new Host({ stateDir: dirSplit, adapter: new MockAdapter({ gates: "auto" }), clock: "virtual" });
  let splitMsg = "";
  try {
    hostSplit.submit(WORKFLOW, { runId: "run-b6", input: {}, splittable: true });
  } catch (e) {
    splitMsg = e instanceof Error ? e.message : String(e);
  }
  check(splitMsg.includes("SPLIT") && splitMsg.includes("2 piece"), `INT OK: splittable over-budget submit refuses with the split plan (got ${splitMsg.slice(0, 160)})`);
  check(queueEntry(dirSplit, "run-b6") === undefined, "INT OK: the split refusal enqueues nothing");
  recordTokenBudget(dirSplit, WORKFLOW, 50, "tightened to force 3 pieces");
  let split3Msg = "";
  try {
    hostSplit.submit(WORKFLOW, { runId: "run-b6b", input: {}, splittable: true });
  } catch (e) {
    split3Msg = e instanceof Error ? e.message : String(e);
  }
  check(split3Msg.includes("3 piece"), `INT OK: 110 over a 50 budget names 3 pieces (got ${split3Msg.slice(0, 160)})`);

  // B7: escalated — refused with the numbers, even when splittable.
  const dirEsc = path.join(WORKDIR, "b7-escalated");
  seedLedger(dirEsc, WORKFLOW, [100, 120, 110]);
  recordTokenBudget(dirEsc, WORKFLOW, 30, "110 is a blowup against 30");
  const hostEsc = new Host({ stateDir: dirEsc, adapter: new MockAdapter({ gates: "auto" }), clock: "virtual" });
  let escMsg = "";
  try {
    hostEsc.submit(WORKFLOW, { runId: "run-b7", input: {}, splittable: true });
  } catch (e) {
    escMsg = e instanceof Error ? e.message : String(e);
  }
  check(escMsg.includes("ESCALATED") && escMsg.includes("3x"), `INT OK: blowup submit refuses as escalated even when splittable (got ${escMsg.slice(0, 160)})`);
  check(queueEntry(dirEsc, "run-b7") === undefined, "INT OK: the escalated refusal enqueues nothing");

  // B8: a caller estimate at submit overrides the ledger median.
  const dirEst = path.join(WORKDIR, "b8-estimate");
  seedLedger(dirEst, WORKFLOW, [100, 120, 110]);
  recordTokenBudget(dirEst, WORKFLOW, 100, "below the 110 median, above a 90 estimate");
  const hostEst = new Host({ stateDir: dirEst, adapter: new MockAdapter({ gates: "auto" }), clock: "virtual" });
  hostEst.submit(WORKFLOW, { runId: "run-b8", input: {}, tokensEst: 90 });
  check(queueEntry(dirEst, "run-b8")?.status === "queued", "INT OK: estimate 90 under a 100 budget queues (median 110 does not block it)");
  await hostEst.runQueue();
  check(queueEntry(dirEst, "run-b8")?.status === "done", `INT OK: the estimate-queued run completes (got ${queueEntry(dirEst, "run-b8")?.status})`);
  let estEscMsg = "";
  try {
    hostEst.submit(WORKFLOW, { runId: "run-b8b", input: {}, tokensEst: 400 });
  } catch (e) {
    estEscMsg = e instanceof Error ? e.message : String(e);
  }
  check(estEscMsg.includes("ESCALATED"), `INT OK: estimate 400 over a 100 budget escalates at submit (got ${estEscMsg.slice(0, 120)})`);

  // B9: release throws on a non-held entry and on an unknown run.
  const dirRel = path.join(WORKDIR, "b9-release");
  const hostRel = new Host({ stateDir: dirRel, adapter: new MockAdapter({ gates: "auto" }), clock: "virtual" });
  hostRel.submit(WORKFLOW, { runId: "run-b9", input: {} });
  await hostRel.runQueue();
  let relDoneMsg = "";
  try {
    hostRel.releaseBudgetHold("run-b9");
  } catch (e) {
    relDoneMsg = e instanceof Error ? e.message : String(e);
  }
  check(relDoneMsg.includes("not budget-held"), `INT OK: release on a done run throws (got ${relDoneMsg.slice(0, 120)})`);
  let relMissingMsg = "";
  try {
    hostRel.releaseBudgetHold("run-no-such");
  } catch (e) {
    relMissingMsg = e instanceof Error ? e.message : String(e);
  }
  check(relMissingMsg.includes("no queue entry"), `INT OK: release on an unknown run throws (got ${relMissingMsg.slice(0, 120)})`);

  // B10: a non-number estimate at the enqueue seam throws loudly (re-review
  // NOTE 2) — it is forwarded to the check, never silently dropped for the
  // ledger median. Undefined stays on the median path; a valid number stays
  // on the estimate path. The string case is the proof: before this fix the
  // seam dropped it and the median decided, so no throw happened.
  const dirSeam = path.join(WORKDIR, "b10-estimate-seam");
  seedLedger(dirSeam, WORKFLOW, [100, 120, 110]);
  recordTokenBudget(dirSeam, WORKFLOW, 100, "below the 110 median");
  const hostSeam = new Host({ stateDir: dirSeam, adapter: new MockAdapter({ gates: "auto" }), clock: "virtual" });
  let seamMsg = "";
  try {
    hostSeam.submit(WORKFLOW, { runId: "run-b10a", input: {}, tokensEst: "200" as unknown as number });
  } catch (e) {
    seamMsg = e instanceof Error ? e.message : String(e);
  }
  check(seamMsg.includes("estimatedTokens must be a finite number"), `INT OK: a string estimate at submit throws loudly (got ${seamMsg.slice(0, 120)})`);
  check(queueEntry(dirSeam, "run-b10a") === undefined, "INT OK: the string-estimate submit enqueues nothing");
  hostSeam.submit(WORKFLOW, { runId: "run-b10b", input: {} });
  check(queueEntry(dirSeam, "run-b10b")?.status === "held" && queueEntry(dirSeam, "run-b10b")?.budgetHold?.expected === 110 && queueEntry(dirSeam, "run-b10b")?.budgetHold?.expectedSource === "ledger-median", `INT OK: no estimate uses the ledger median (got ${queueEntry(dirSeam, "run-b10b")?.status}/${queueEntry(dirSeam, "run-b10b")?.budgetHold?.expected}/${queueEntry(dirSeam, "run-b10b")?.budgetHold?.expectedSource})`);
  hostSeam.submit(WORKFLOW, { runId: "run-b10c", input: {}, tokensEst: 90 });
  check(queueEntry(dirSeam, "run-b10c")?.status === "queued", "INT OK: a numeric estimate under budget queues (median 110 does not block it)");

  // ------------------------------------------------------- C. e2e (CLI)
  console.log("=== C. e2e: real CLI runs, direct adapter, real exec/clock ===");
  if (!process.env.DURABLETS_HOST) {
    fail("E2E FAIL: DURABLETS_HOST is not set — run.sh sets it; refusing to guess a C host");
  } else {
    // C1: unarmed CLI run completes.
    const e2eUnarmed = path.join(WORKDIR, "e2e-unarmed");
    const c1 = await runCli(["run", WORKFLOW, "--wait", "--adapter", "direct", "--clock", "real", "--state-dir", e2eUnarmed, "--input", "{}"]);
    if (c1.rc !== 0) {
      console.log(`CLI stdout: ${c1.out.slice(-1500)}`);
      console.log(`CLI stderr: ${c1.err.slice(-1500)}`);
    }
    check(c1.rc === 0, `E2E OK: unarmed CLI run --wait exits 0 (got ${c1.rc})`);

    // C2: armed, no budget for the workflow — REFUSED on stderr, rc 1.
    const e2eNoBudget = path.join(WORKDIR, "e2e-nobudget");
    recordTokenBudget(e2eNoBudget, "workflows/other.ts", 100, "arms enforcement for another workflow");
    const c2 = await runCli(["run", WORKFLOW, "--wait", "--adapter", "direct", "--clock", "real", "--state-dir", e2eNoBudget, "--input", "{}"]);
    check(c2.rc === 1, `E2E OK: armed no-budget CLI submit exits 1 (got ${c2.rc})`);
    check(c2.err.includes("REFUSED:") && c2.err.includes("token-budget") && c2.err.includes("no token budget recorded"), `E2E OK: CLI refusal names the token budget on stderr (got ${c2.err.slice(-300)})`);
    check(readQueue(e2eNoBudget).length === 0, "E2E OK: the refused CLI submit enqueues nothing");

    // C3: armed, over budget — BUDGET HELD (rc 2), not a gate hint.
    const e2eHeld = path.join(WORKDIR, "e2e-held");
    seedLedger(e2eHeld, WORKFLOW, [100, 120, 110]);
    recordTokenBudget(e2eHeld, WORKFLOW, 100, "below the 110 median");
    const c3 = await runCli(["run", WORKFLOW, "--wait", "--adapter", "direct", "--clock", "real", "--state-dir", e2eHeld, "--input", "{}"]);
    check(c3.rc === 2, `E2E OK: armed over-budget CLI run --wait exits 2 (held) (got ${c3.rc})`);
    check(c3.out.includes("BUDGET HELD") && c3.out.includes("expected 110"), `E2E OK: CLI reports BUDGET HELD with the numbers (got ${c3.out.slice(-400)})`);
    check(!c3.out.includes("deliver-gate"), "E2E OK: a budget-held run is NOT pointed at deliver-gate");
    const c3Entry = readQueue(e2eHeld)[0];
    check(c3Entry?.status === "held" && c3Entry?.budgetHold?.verdict === "held" && c3Entry?.budgetHold?.expected === 110, `E2E OK: the CLI-held entry carries the hold record (got ${c3Entry?.status}/${c3Entry?.budgetHold?.verdict}, expected ${c3Entry?.budgetHold?.expected})`);
  }

  if (FAILURES.length > 0) {
    console.log(`\nFAIL bra169 per-workflow token budgets (${FAILURES.length} failures)`);
    return 1;
  }
  console.log("\nPASS bra169 per-workflow token budgets (budget recorded per workflow; dispatch refuses / holds / splits / escalates over-budget runs; no budget is refused, never unlimited)");
  return 0;
}

process.exit(await main());
