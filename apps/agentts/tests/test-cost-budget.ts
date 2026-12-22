#!/usr/bin/env bun
/**
 * Run-level cost budget (backlog slice 4).
 *
 * A per-run token/time cap set at submit (--max-tokens /
 * --max-wall-ms), enforced before each fresh trap dispatch: a
 * dispatch that would cross the cap is refused named
 * (COST BUDGET PARKED, cap + usage in the detail) and the run
 * parks held at the trap — not failed, snapshot intact — until
 * `agentts budget <runId> --max-tokens N` raises the cap enough
 * for the pending trap to fit, which re-queues it. Usage is
 * journal-derived (adapter-reported tokens, else the spec's
 * declared tokensEst; summed trap dispatch wallMs), so query /
 * budget read the same numbers in a fresh process (cross-shift).
 * Distinct from BRA-169 (per-workflow expected cost at enqueue)
 * and BRA-49 (pool quotas): this is THIS run's spend.
 *
 *   A. Token park + cross-shift + raise: two 60-token jobs under
 *      maxTokens 100 — the second dispatch is refused, the run
 *      parks held named with usage 60, journal carries
 *      cost-budget-parked, query/budget in fresh processes show
 *      cap+usage+park, an insufficient raise (110) stays parked
 *      exit 2 with refreshed numbers, a sufficient raise (120)
 *      re-queues and the run completes with usage 120.
 *   B. Wall park: two execs (counter + 0.3s sleep) under
 *      maxWallMs 100 — the second exec never runs (counter stays
 *      1), usage wallMs >= 100 in query, raise + drive completes
 *      (counter 2).
 *   C. Hostile: garbage caps (--max-tokens 0 / abc) refused named
 *      with nothing submitted; a negative declared tokensEst
 *      fails the run named at dispatch (never counted as zero);
 *      budget on an unknown run and on a terminal run refused
 *      named, nothing changed.
 *   D. Under cap / no cap: a capped run under its cap and an
 *      uncapped run both complete; usage is agent-visible after
 *      completion (declared tokens summed), budget show exits 0.
 *   E. Unknown-cost at cap: 100 declared + an undeclared job
 *      under maxTokens 100 parks (usage at cap, next cost
 *      unknown); raising to 101 lets the unknown-cost trap
 *      dispatch (the named residual: unknown is not invented).
 *   F. Fork inherits the cap, replay is free: the parked run
 *      from A forked at trap 1 replays trap 0 from the seed
 *      (not charged) and dispatches trap 1 fresh under the same
 *      cap — fork usage is 60, source stays parked.
 *   G. --wait surfaces the park: exit 2, COST BUDGET PARKED
 *      printed, no gate instructions.
 *
 * Every leg drives through fresh CLI processes over a state dir,
 * so cross-shift is by construction, not a special case.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-cost-budget.ts
 *   (run.sh sets DURABLETS_HOST and runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";

const WORKDIR = process.env.COST_BUDGET_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "cost-budget-"));
fs.mkdirSync(WORKDIR, { recursive: true });

const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-cost-budget.ts");

const FAILURES: string[] = [];
function check(cond: boolean, msg: string): void {
  if (cond) console.log(msg);
  else {
    console.log(`FAIL: ${msg}`);
    FAILURES.push(msg);
  }
}

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function journalEvents(stateDir: string, runId: string): any[] {
  const p = path.join(stateDir, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs
    .readFileSync(p, "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l));
}

function queueEntry(stateDir: string, runId: string): any {
  const q = JSON.parse(fs.readFileSync(path.join(stateDir, "queue.json"), "utf8"));
  const entries = (Array.isArray(q) ? q : q.entries).filter((e: any) => e.runId === runId);
  return entries[entries.length - 1];
}

function submit(
  stateDir: string,
  runId: string,
  input: unknown,
  adapter: "mock" | "direct",
  extra: string[] = [],
): { rc: number; out: string; err: string } {
  return cli([
    "run", WORKFLOW,
    "--run-id", runId,
    "--adapter", adapter,
    "--input", JSON.stringify(input),
    "--state-dir", stateDir,
    ...extra,
  ]);
}

function drive(stateDir: string, adapter: "mock" | "direct"): { rc: number; out: string; err: string } {
  return cli(["queue", "run", "--adapter", adapter, "--state-dir", stateDir]);
}

function query(stateDir: string, runId: string): any {
  const r = cli(["query", runId, "--state-dir", stateDir]);
  try {
    return JSON.parse(r.out);
  } catch {
    return null;
  }
}

const twoJobs = { steps: [{ kind: "job", tokensEst: 60 }, { kind: "job", tokensEst: 60 }] };

// ---------------------------------------------------------------- A. token park
{
  const sd = stateDirFor("a-state");
  const sub = submit(sd, "cost-a", twoJobs, "mock", ["--max-tokens", "100"]);
  check(sub.rc === 0 && sub.out.includes("RUN cost-a") && sub.out.includes("cost budget"),
    `A SUBMIT OK: capped run submitted, cap echoed (rc ${sub.rc})`);
  check(queueEntry(sd, "cost-a")?.costBudget?.maxTokens === 100,
    `A SUBMIT OK: cap recorded on the queue entry`);
  const drv = drive(sd, "mock");
  check(drv.rc === 0 && drv.out.includes("held cost-a") && drv.out.includes("COST BUDGET PARKED"),
    `A PARK OK: queue run parks the run held, named (rc ${drv.rc}, out ${JSON.stringify(drv.out.slice(0, 200))})`);
  const entry = queueEntry(sd, "cost-a");
  check(entry?.status === "held" && entry?.costPark?.reason === "cost-budget-exceeded",
    `A PARK OK: entry held with a costPark record (status ${entry?.status})`);
  check(entry?.costPark?.usage?.tokens === 60 && entry?.costPark?.nextTokensEst === 60,
    `A PARK OK: park carries usage 60 + next est 60 (got ${JSON.stringify(entry?.costPark?.usage)})`);
  check(String(entry?.costPark?.detail).includes("maxTokens 100") && String(entry?.costPark?.detail).includes("agentts budget cost-a"),
    `A PARK OK: detail names the cap and the raise verb`);
  const events = journalEvents(sd, "cost-a");
  const parked = events.filter((e) => e.event === "cost-budget-parked");
  check(parked.length === 1 && parked[0].usage?.tokens === 60 && parked[0].budget?.maxTokens === 100,
    `A JOURNAL OK: exactly one cost-budget-parked event with cap+usage (got ${parked.length})`);
  const dispatched = events.filter((e) => e.event === "trap-dispatched");
  check(dispatched.length === 1 && dispatched[0].tokensEst === 60,
    `A REFUSED OK: only the first job dispatched, declared est journaled (got ${dispatched.length} dispatched)`);
  check(!events.some((e) => e.event === "trap-dispatch" && e.trapId === entry.costPark.trapId),
    `A REFUSED OK: the refused trap was never dispatched (no trap-dispatch for ${entry.costPark.trapId})`);

  // Cross-shift: fresh processes read cap + usage + park.
  const q = query(sd, "cost-a");
  check(q?.status === "held" && q?.costBudget?.maxTokens === 100 && q?.usage?.tokens === 60 &&
      q?.usage?.tokensDeclaredTraps === 1 && q?.costPark?.reason === "cost-budget-exceeded",
    `A QUERY OK: fresh-process query shows held + cap + usage 60 + park (got ${JSON.stringify(q)})`);
  const show = cli(["budget", "cost-a", "--state-dir", sd]);
  let shown: any = null;
  try { shown = JSON.parse(show.out); } catch { /* asserted below */ }
  check(show.rc === 2 && shown?.usage?.tokens === 60 && shown?.costPark?.detail?.includes("COST BUDGET PARKED"),
    `A BUDGET-SHOW OK: budget verb shows usage + park, exit 2 while parked (rc ${show.rc})`);
  const res = cli(["result", "cost-a", "--state-dir", sd]);
  check(res.rc === 2 && res.out.includes("COST BUDGET PARKED") && !res.out.includes("deliver-gate"),
    `A RESULT OK: result names the park, exit 2, no gate instructions (rc ${res.rc})`);

  // A second drive does not re-dispatch or re-park-spam.
  const drv2 = drive(sd, "mock");
  check(drv2.rc === 0 && queueEntry(sd, "cost-a")?.status === "held" &&
      journalEvents(sd, "cost-a").filter((e) => e.event === "cost-budget-parked").length === 1,
    `A HELD OK: re-drive leaves the parked run held, no duplicate park event`);

  // Insufficient raise: applied, still parked, refreshed numbers.
  const raise110 = cli(["budget", "cost-a", "--max-tokens", "110", "--state-dir", sd]);
  let r110: any = null;
  try { r110 = JSON.parse(raise110.out); } catch { /* asserted below */ }
  check(raise110.rc === 2 && r110?.status === "held" && r110?.costBudget?.maxTokens === 110 &&
      String(r110?.costPark?.detail).includes("maxTokens 110"),
    `A RAISE-SHORT OK: raise to 110 applied but still parked exit 2, detail refreshed (rc ${raise110.rc})`);
  check(queueEntry(sd, "cost-a")?.status === "held",
    `A RAISE-SHORT OK: entry stays held after the insufficient raise`);

  // ------------------------------------------------------------ F. fork (before A completes)
  const fork = cli(["fork", "cost-a", "--at-trap", "1", "--as", "cost-a-fork", "--state-dir", sd]);
  check(fork.rc === 0, `F FORK OK: fork of the parked run at trap 1 enqueued (rc ${fork.rc}, err ${fork.err.slice(0, 200)})`);
  check(queueEntry(sd, "cost-a-fork")?.costBudget?.maxTokens === 110,
    `F FORK OK: fork inherits the source cap (110)`);
  const forkDrive = drive(sd, "mock");
  check(forkDrive.rc === 0 && queueEntry(sd, "cost-a-fork")?.status === "done",
    `F FORK OK: fork completes under the inherited cap (replay free, trap 1 fresh 60 <= 110)`);
  const fq = query(sd, "cost-a-fork");
  check(fq?.usage?.tokens === 60 && fq?.usage?.tokensDeclaredTraps === 1,
    `F FORK OK: fork usage charges only the fresh dispatch (60, got ${JSON.stringify(fq?.usage)})`);
  check(queueEntry(sd, "cost-a")?.status === "held",
    `F FORK OK: source stays parked, untouched by the fork drive`);

  // Sufficient raise re-queues; drive completes.
  const raise120 = cli(["budget", "cost-a", "--max-tokens", "120", "--state-dir", sd]);
  let r120: any = null;
  try { r120 = JSON.parse(raise120.out); } catch { /* asserted below */ }
  check(raise120.rc === 0 && r120?.status === "queued" && r120?.costPark === null,
    `A RAISE OK: raise to 120 clears the park and re-queues (rc ${raise120.rc})`);
  const drv3 = drive(sd, "mock");
  check(drv3.rc === 0 && queueEntry(sd, "cost-a")?.status === "done",
    `A COMPLETE OK: raised run drives to done`);
  const doneRes = cli(["result", "cost-a", "--state-dir", sd]);
  let output: any = null;
  try { output = JSON.parse(doneRes.out); } catch { /* asserted below */ }
  check(output?.done === 2 && output?.scores?.length === 2,
    `A COMPLETE OK: result carries both jobs (got ${JSON.stringify(output)})`);
  const qDone = query(sd, "cost-a");
  check(qDone?.usage?.tokens === 120 && qDone?.usage?.trapsDispatched === 2 && qDone?.costPark === null,
    `A USAGE OK: final usage 120 over 2 dispatched traps, park cleared (got ${JSON.stringify(qDone?.usage)})`);
  check(journalEvents(sd, "cost-a").some((e) => e.event === "cost-budget-updated" && e.released === true),
    `A JOURNAL OK: the releasing raise is journaled`);
}

// ---------------------------------------------------------------- B. wall park
{
  const sd = stateDirFor("b-state");
  const counter = path.join(WORKDIR, "b-counter.txt");
  const input = {
    steps: [
      { kind: "exec", counterFile: counter, sleepSec: 0.3 },
      { kind: "exec", counterFile: counter, sleepSec: 0 },
    ],
  };
  const sub = submit(sd, "cost-b", input, "direct", ["--max-wall-ms", "100"]);
  check(sub.rc === 0, `B SUBMIT OK: wall-capped run submitted (rc ${sub.rc})`);
  const drv = drive(sd, "direct");
  const counterAfterPark = fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) : 0;
  check(drv.rc === 0 && drv.out.includes("COST BUDGET PARKED") && counterAfterPark === 1,
    `B PARK OK: second exec refused before running — counter stays 1 (rc ${drv.rc}, counter ${counterAfterPark})`);
  const q = query(sd, "cost-b");
  check(q?.status === "held" && q?.usage?.wallMs >= 100 && q?.costBudget?.maxWallMs === 100,
    `B QUERY OK: usage wallMs ${q?.usage?.wallMs} >= cap 100, held with park`);
  check(String(q?.costPark?.detail).includes("maxWallMs 100"),
    `B PARK OK: detail names maxWallMs`);
  const raise = cli(["budget", "cost-b", "--max-wall-ms", "100000", "--state-dir", sd]);
  check(raise.rc === 0, `B RAISE OK: wall cap raised, run re-queued (rc ${raise.rc})`);
  const drv2 = drive(sd, "direct");
  const counterFinal = Number(fs.readFileSync(counter, "utf8"));
  check(drv2.rc === 0 && queueEntry(sd, "cost-b")?.status === "done" && counterFinal === 2,
    `B COMPLETE OK: raised run completes, counter 2 (status ${queueEntry(sd, "cost-b")?.status})`);
}

// ---------------------------------------------------------------- C. hostile
{
  const sd = stateDirFor("c-state");
  for (const bad of ["0", "abc", "-5", "1.5"]) {
    const r = submit(sd, `cost-c-bad-${bad}`, twoJobs, "mock", ["--max-tokens", bad]);
    check(r.rc === 1 && r.err.includes("cost-budget refused") && r.err.includes("--max-tokens"),
      `C HOSTILE OK: --max-tokens ${bad} refused named (rc ${r.rc})`);
  }
  const badWall = submit(sd, "cost-c-badwall", twoJobs, "mock", ["--max-wall-ms", "0"]);
  check(badWall.rc === 1 && badWall.err.includes("--max-wall-ms"),
    `C HOSTILE OK: --max-wall-ms 0 refused named (rc ${badWall.rc})`);
  const qBad = cli(["query", "cost-c-bad-0", "--state-dir", sd]);
  check(qBad.rc === 1 && qBad.err.includes("REFUSED"),
    `C HOSTILE OK: refused submit enqueued nothing (query refuses, rc ${qBad.rc})`);

  // Negative declared estimate: loud failure, never zero-counted.
  const neg = submit(sd, "cost-c-neg", { steps: [{ kind: "job", tokensEst: -5 }] }, "mock", ["--max-tokens", "100"]);
  check(neg.rc === 0, `C NEG-EST OK: run with a negative estimate submits (the spec is the workflow's)`);
  const negDrive = drive(sd, "mock");
  const negEntry = queueEntry(sd, "cost-c-neg");
  check(negEntry?.status === "failed" && String(negEntry?.error).includes("invalid tokensEst"),
    `C NEG-EST OK: negative tokensEst fails named at dispatch, not parked/completed (status ${negEntry?.status}, error ${String(negEntry?.error).slice(0, 120)})`);
  check(negDrive.rc === 1, `C NEG-EST OK: queue run reports the failure (rc ${negDrive.rc})`);

  const unknown = cli(["budget", "cost-c-nope", "--max-tokens", "10", "--state-dir", sd]);
  check(unknown.rc === 1 && unknown.err.includes("REFUSED") && unknown.err.includes("no run cost-c-nope"),
    `C HOSTILE OK: budget on an unknown run refused named (rc ${unknown.rc})`);
  const terminal = cli(["budget", "cost-c-neg", "--max-tokens", "10", "--state-dir", sd]);
  check(terminal.rc === 1 && terminal.err.includes("REFUSED") && terminal.err.includes("failed"),
    `C HOSTILE OK: budget on a terminal run refused named (rc ${terminal.rc})`);
  const badRaise = cli(["budget", "cost-c-neg", "--max-tokens", "0", "--state-dir", sd]);
  check(badRaise.rc === 1 && badRaise.err.includes("cost-budget refused"),
    `C HOSTILE OK: garbage raise refused named before any change (rc ${badRaise.rc})`);
}

// ---------------------------------------------------------------- D. under cap / no cap
{
  const sd = stateDirFor("d-state");
  const under = submit(sd, "cost-d-under", twoJobs, "mock", ["--max-tokens", "1000", "--max-wall-ms", "100000"]);
  check(under.rc === 0, `D UNDER OK: under-cap run submitted`);
  const noCap = submit(sd, "cost-d-nocap", twoJobs, "mock");
  check(noCap.rc === 0 && !noCap.out.includes("cost budget"), `D NO-CAP OK: uncapped run submitted, no cap echoed`);
  const drv = drive(sd, "mock");
  check(drv.rc === 0 && queueEntry(sd, "cost-d-under")?.status === "done" &&
      queueEntry(sd, "cost-d-nocap")?.status === "done",
    `D OK: under-cap and uncapped runs both complete`);
  check(!journalEvents(sd, "cost-d-under").some((e) => e.event === "cost-budget-parked"),
    `D UNDER OK: no park event under the cap`);
  const q = query(sd, "cost-d-nocap");
  check(q?.costBudget === null && q?.usage?.tokens === 120,
    `D USAGE OK: uncapped usage still agent-visible (120 declared, got ${JSON.stringify(q?.usage)})`);
  const show = cli(["budget", "cost-d-under", "--state-dir", sd]);
  check(show.rc === 0, `D BUDGET-SHOW OK: budget show on a done uncapped-park run exits 0 (rc ${show.rc})`);
}

// ---------------------------------------------------------------- E. unknown-cost at cap
{
  const sd = stateDirFor("e-state");
  const input = { steps: [{ kind: "job", tokensEst: 100 }, { kind: "job" }] };
  const sub = submit(sd, "cost-e", input, "mock", ["--max-tokens", "100"]);
  check(sub.rc === 0, `E SUBMIT OK: unknown-cost run submitted`);
  drive(sd, "mock");
  const entry = queueEntry(sd, "cost-e");
  check(entry?.status === "held" && String(entry?.costPark?.detail).includes("unknown token cost"),
    `E PARK OK: undeclared job at the cap parks named unknown-cost (status ${entry?.status})`);
  const raise = cli(["budget", "cost-e", "--max-tokens", "101", "--state-dir", sd]);
  check(raise.rc === 0, `E RAISE OK: cap 101 re-queues (usage 100 under cap)`);
  drive(sd, "mock");
  check(queueEntry(sd, "cost-e")?.status === "done",
    `E COMPLETE OK: unknown-cost trap dispatches under the raised cap (named residual)`);
}

// ---------------------------------------------------------------- G. --wait surfaces the park
{
  const sd = stateDirFor("g-state");
  const r = cli([
    "run", WORKFLOW, "--run-id", "cost-g", "--adapter", "mock",
    "--input", JSON.stringify(twoJobs), "--max-tokens", "100",
    "--wait", "--state-dir", sd,
  ]);
  check(r.rc === 2 && r.out.includes("COST BUDGET PARKED") && !r.out.includes("deliver-gate"),
    `G WAIT OK: --wait exits 2 naming the park, no gate instructions (rc ${r.rc})`);
}

if (FAILURES.length) {
  console.log(`\n${FAILURES.length} FAILURE(S)`);
  process.exit(1);
}
console.log("\nALL OK");
