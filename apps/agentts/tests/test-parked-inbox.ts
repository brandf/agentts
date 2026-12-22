#!/usr/bin/env bun
/**
 * Parked-decision inbox (backlog slice 5).
 *
 * Suspended human/decide gates — plus named signals, cost-budget
 * parks, token-budget holds, and a child gate holding its parent —
 * as ONE agent-triaged queue: `agentts inbox` lists every held run
 * oldest-first with age + question/options/detail + the exact
 * resume verb; `agentts inbox resume` dispatches to the existing
 * validated path for the park kind; `agentts inbox cancel` cancels
 * a parked run only. Queue+journal derived, no new state file, so
 * a fresh process after a restart lists/resumes the same inbox.
 *
 *   A. Real parked list: a human gate, a named signal, and a
 *      cost-budget park in one state dir list as 3 inbox items
 *      (exit 2) with kind/question/options/signal/detail/resume
 *      hint; a done run and a queued run are NOT decisions.
 *      Backdated park records order oldest-first with real ages.
 *   B. Gate resume: off-options and wrong-shape answers refused
 *      named, nothing queued, still listed; a valid answer
 *      re-queues, leaves the inbox, and drives to done.
 *   C. Signal resume: off-options refused; valid answer resumes
 *      through signalRun and completes.
 *   D. Cost resume: no caps and an answer both refused named; an
 *      insufficient raise exits 2 still parked/listed; a
 *      sufficient raise re-queues and completes.
 *   E. Cancel: a parked gate inbox-cancels, leaves the inbox,
 *      reads cancelled, never resurrects on drive; re-cancel and
 *      resume-after-cancel refused named.
 *   F. Held child: a parent held by its child's gate lists as
 *      held-child with the child's question; resuming the PARENT
 *      answers the child and the tree completes.
 *   G. Token-budget + unknown holds: crafted held entries (the
 *      BRA-169 record shape / no record) list with context; the
 *      token-budget resume refuses while it still does not fit,
 *      the unknown hold's resume refuses named, its cancel works.
 *   H. Hostile: empty inbox exits 0; unknown run, bogus
 *      subcommand, garbage answer JSON, caps on a gate, resume of
 *      a done/queued run, inbox-cancel of a queued run — all
 *      refused named, nothing changed.
 *
 * Every leg drives through fresh CLI processes over a state dir,
 * so cross-shift is by construction, not a special case.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-parked-inbox.ts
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

const WORKDIR = process.env.PARKED_INBOX_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "parked-inbox-"));
fs.mkdirSync(WORKDIR, { recursive: true });

const GATE_WF = path.join(ROOT, "tests", "workflows", "workflow-parked-inbox.ts");
const COST_WF = path.join(ROOT, "tests", "workflows", "workflow-cost-budget.ts");
const PARENT_WF = path.join(ROOT, "tests", "workflows", "workflow-bra105-parent-gate.ts");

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

function queueEntry(stateDir: string, runId: string): any {
  const q = JSON.parse(fs.readFileSync(path.join(stateDir, "queue.json"), "utf8"));
  const entries = (Array.isArray(q) ? q : q.entries).filter((e: any) => e.runId === runId);
  return entries[entries.length - 1];
}

function inbox(stateDir: string): { rc: number; items: any[]; err: string } {
  const r = cli(["inbox", "--json", "--state-dir", stateDir]);
  try {
    const parsed = JSON.parse(r.out);
    return { rc: r.rc, items: parsed.parked ?? [], err: r.err };
  } catch {
    return { rc: r.rc, items: [], err: r.err || r.out };
  }
}

function submitGate(stateDir: string, runId: string, mode: string, question: string) {
  return cli(["run", GATE_WF, "--run-id", runId, "--adapter", "mock", "--gates", "hold",
    "--input", JSON.stringify({ mode, question }), "--state-dir", stateDir]);
}

function drive(stateDir: string) {
  return cli(["queue", "run", "--adapter", "mock", "--gates", "hold", "--state-dir", stateDir]);
}

function resume(stateDir: string, runId: string, ...rest: string[]) {
  return cli(["inbox", "resume", runId, ...rest, "--state-dir", stateDir]);
}

function resultJson(stateDir: string, runId: string): any {
  const r = cli(["result", runId, "--state-dir", stateDir]);
  try { return JSON.parse(r.out); } catch { return null; }
}

// ---------------------------------------------------------------- A. real parked list
const sd = stateDirFor("a-state");
{
  check(submitGate(sd, "inbox-gate", "gate", "ship it?").rc === 0, `A SUBMIT OK: human-gate run submitted`);
  check(submitGate(sd, "inbox-signal", "signal", "approve the plan?").rc === 0, `A SUBMIT OK: signal-gate run submitted`);
  const cost = cli(["run", COST_WF, "--run-id", "inbox-cost", "--adapter", "mock",
    "--input", JSON.stringify({ steps: [{ kind: "job", tokensEst: 60 }, { kind: "job", tokensEst: 60 }] }),
    "--max-tokens", "100", "--state-dir", sd]);
  check(cost.rc === 0, `A SUBMIT OK: cost-capped run submitted`);
  const done = cli(["run", COST_WF, "--run-id", "inbox-done", "--adapter", "mock",
    "--input", JSON.stringify({ steps: [{ kind: "job", tokensEst: 10 }] }), "--state-dir", sd]);
  check(done.rc === 0, `A SUBMIT OK: soon-done run submitted`);
  const drv = drive(sd);
  check(drv.rc === 0, `A DRIVE OK: queue drive parks the decisions (rc ${drv.rc})`);
  check(submitGate(sd, "inbox-queued", "gate", "later?").rc === 0, `A SUBMIT OK: queued run submitted, not driven`);

  const list = inbox(sd);
  const byId = new Map(list.items.map((p: any) => [p.runId, p]));
  check(list.rc === 2 && list.items.length === 3,
    `A INBOX OK: exactly the 3 parked decisions listed, exit 2 (rc ${list.rc}, count ${list.items.length}: ${list.items.map((p: any) => p.runId).join(",")})`);
  check(byId.get("inbox-gate")?.kind === "gate" && byId.get("inbox-gate")?.question === "ship it?" &&
      JSON.stringify(byId.get("inbox-gate")?.options) === JSON.stringify(["approve", "reject"]) &&
      byId.get("inbox-gate")?.resumeHint?.includes("inbox resume inbox-gate"),
    `A GATE OK: gate item carries question + options + resume verb (got ${JSON.stringify(byId.get("inbox-gate"))})`);
  check(byId.get("inbox-signal")?.kind === "signal" && byId.get("inbox-signal")?.signal === "approve-plan" &&
      byId.get("inbox-signal")?.question === "approve the plan?",
    `A SIGNAL OK: signal item names the signal + question`);
  check(byId.get("inbox-cost")?.kind === "cost-budget" &&
      String(byId.get("inbox-cost")?.detail).includes("COST BUDGET PARKED") &&
      byId.get("inbox-cost")?.resumeHint?.includes("--max-tokens"),
    `A COST OK: cost item carries the park detail + raise verb`);
  check(list.items.every((p: any) => p.ageMs >= 0 && p.parkedAt && p.workflow && p.status === "held"),
    `A CONTEXT OK: every item carries age + parkedAt + workflow + held status`);
  check(!byId.has("inbox-done") && !byId.has("inbox-queued"),
    `A EXCLUDE OK: done and queued runs are not inbox decisions`);

  // Age ordering: backdate the gate park 2h and the cost park 1h in
  // their durable records; a fresh process must order oldest-first.
  const journalPath = path.join(sd, "journals", "inbox-gate.journal");
  const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000).toISOString();
  fs.writeFileSync(journalPath, fs.readFileSync(journalPath, "utf8").split("\n").map((line) => {
    if (!line.trim()) return line;
    const e = JSON.parse(line);
    if (e.event === "gate-held" || e.event === "trap") e.wallTs = twoHoursAgo;
    return JSON.stringify(e);
  }).join("\n"));
  const queuePath = path.join(sd, "queue.json");
  const queue = JSON.parse(fs.readFileSync(queuePath, "utf8"));
  for (const e of (Array.isArray(queue) ? queue : queue.entries)) {
    if (e.runId === "inbox-cost" && e.costPark) {
      e.costPark.parkedAt = new Date(Date.now() - 3_600_000).toISOString();
    }
  }
  fs.writeFileSync(queuePath, JSON.stringify(queue, null, 2));
  const aged = inbox(sd);
  check(aged.items.map((p: any) => p.runId).join(",") === "inbox-gate,inbox-cost,inbox-signal" &&
      aged.items[0].ageMs > 7_000_000 && aged.items[1].ageMs > 3_500_000,
    `A AGE OK: oldest-first with real ages after backdating (order ${aged.items.map((p: any) => p.runId).join(",")}, ages ${aged.items.map((p: any) => p.ageMs).join(",")})`);
  const human = cli(["inbox", "--state-dir", sd]);
  check(human.rc === 2 && human.out.includes("inbox-gate") && human.out.includes("ship it?") &&
      human.out.includes("resume: agentts inbox resume inbox-gate"),
    `A HUMAN OK: plain list shows age/kind/question/resume verb (rc ${human.rc})`);
}

// ---------------------------------------------------------------- B. gate resume
{
  const offOptions = resume(sd, "inbox-gate", JSON.stringify({ answer: "maybe" }));
  check(offOptions.rc === 1 && offOptions.err.includes("REFUSED") && offOptions.err.includes("options"),
    `B HOSTILE OK: off-options gate answer refused named (rc ${offOptions.rc})`);
  const wrongShape = resume(sd, "inbox-gate", JSON.stringify({ verdict: "approve" }));
  check(wrongShape.rc === 1 && wrongShape.err.includes("REFUSED"),
    `B HOSTILE OK: wrong-shape gate answer refused named (rc ${wrongShape.rc})`);
  const noAnswer = resume(sd, "inbox-gate");
  check(noAnswer.rc === 1 && noAnswer.err.includes("pass an answer"),
    `B HOSTILE OK: gate resume without an answer refused named (rc ${noAnswer.rc})`);
  check(inbox(sd).items.some((p: any) => p.runId === "inbox-gate") &&
      queueEntry(sd, "inbox-gate")?.status === "held",
    `B HOSTILE OK: refused answers queued nothing — still parked and listed`);
  const ok = resume(sd, "inbox-gate", JSON.stringify({ answer: "approve" }));
  check(ok.rc === 0 && ok.out.includes('"queued"'), `B RESUME OK: valid answer re-queues (rc ${ok.rc})`);
  check(!inbox(sd).items.some((p: any) => p.runId === "inbox-gate"),
    `B RESUME OK: resumed run leaves the inbox`);
  // The queued run from A would park on this drive; cancel it plainly first.
  cli(["cancel", "inbox-queued", "--state-dir", sd]);
  check(drive(sd).rc === 0 && queueEntry(sd, "inbox-gate")?.status === "done" &&
      resultJson(sd, "inbox-gate")?.answer === "approve",
    `B COMPLETE OK: resumed gate drives to done with the answer`);
}

// ---------------------------------------------------------------- C. signal resume
{
  const offOptions = resume(sd, "inbox-signal", JSON.stringify({ answer: "maybe" }));
  check(offOptions.rc === 1 && offOptions.err.includes("REFUSED"),
    `C HOSTILE OK: off-options signal answer refused named (rc ${offOptions.rc})`);
  const ok = resume(sd, "inbox-signal", JSON.stringify({ answer: "reject" }));
  check(ok.rc === 0 && ok.out.includes("approve-plan"), `C RESUME OK: signal delivered via inbox (rc ${ok.rc})`);
  check(drive(sd).rc === 0 && queueEntry(sd, "inbox-signal")?.status === "done" &&
      resultJson(sd, "inbox-signal")?.answer === "reject",
    `C COMPLETE OK: resumed signal drives to done with the answer`);
}

// ---------------------------------------------------------------- D. cost resume
{
  const noCaps = resume(sd, "inbox-cost");
  check(noCaps.rc === 1 && noCaps.err.includes("cost-parked"),
    `D HOSTILE OK: cost resume without a raise refused named (rc ${noCaps.rc})`);
  const withAnswer = resume(sd, "inbox-cost", JSON.stringify({ answer: "approve" }));
  check(withAnswer.rc === 1 && withAnswer.err.includes("takes no answer"),
    `D HOSTILE OK: answer to a cost park refused named (rc ${withAnswer.rc})`);
  const short = resume(sd, "inbox-cost", "--max-tokens", "110");
  check(short.rc === 2 && inbox(sd).items.some((p: any) => p.runId === "inbox-cost"),
    `D RAISE-SHORT OK: insufficient raise exits 2, still parked and listed (rc ${short.rc})`);
  const ok = resume(sd, "inbox-cost", "--max-tokens", "120");
  check(ok.rc === 0 && ok.out.includes('"queued"'), `D RESUME OK: sufficient raise re-queues (rc ${ok.rc})`);
  check(drive(sd).rc === 0 && queueEntry(sd, "inbox-cost")?.status === "done",
    `D COMPLETE OK: raised cost run drives to done`);
  const empty = inbox(sd);
  check(empty.rc === 0 && empty.items.length === 0,
    `D EMPTY OK: inbox empty after every decision resumed, exit 0 (rc ${empty.rc})`);
}

// ---------------------------------------------------------------- E. cancel
{
  check(submitGate(sd, "inbox-cancel", "gate", "cancel me?").rc === 0, `E SUBMIT OK: gate run submitted`);
  drive(sd);
  check(inbox(sd).items.some((p: any) => p.runId === "inbox-cancel"), `E PARKED OK: run listed before cancel`);
  const cancelled = cli(["inbox", "cancel", "inbox-cancel", "--reason", "no longer needed", "--state-dir", sd]);
  check(cancelled.rc === 0 && cancelled.out.includes("CANCELLED inbox-cancel"),
    `E CANCEL OK: parked run inbox-cancelled (rc ${cancelled.rc})`);
  check(!inbox(sd).items.some((p: any) => p.runId === "inbox-cancel") &&
      queueEntry(sd, "inbox-cancel")?.status === "cancelled",
    `E CANCEL OK: cancelled run leaves the inbox`);
  const res = cli(["result", "inbox-cancel", "--state-dir", sd]);
  check(res.out.includes("cancelled"), `E CANCEL OK: result reads cancelled`);
  drive(sd);
  check(queueEntry(sd, "inbox-cancel")?.status === "cancelled",
    `E CANCEL OK: a later drive does not resurrect the cancelled run`);
  const again = cli(["inbox", "cancel", "inbox-cancel", "--state-dir", sd]);
  check(again.rc === 1 && again.err.includes("REFUSED") && again.err.includes("not parked"),
    `E HOSTILE OK: re-cancel refused named (rc ${again.rc})`);
  const resumeCancelled = resume(sd, "inbox-cancel", JSON.stringify({ answer: "approve" }));
  check(resumeCancelled.rc === 1 && resumeCancelled.err.includes("not parked"),
    `E HOSTILE OK: resume after cancel refused named (rc ${resumeCancelled.rc})`);
}

// ---------------------------------------------------------------- F. held child
{
  const fsd = stateDirFor("f-state");
  const sub = cli(["run", PARENT_WF, "--run-id", "inbox-parent", "--adapter", "mock",
    "--gates", "hold", "--state-dir", fsd]);
  check(sub.rc === 0, `F SUBMIT OK: parent run submitted (rc ${sub.rc}, err ${sub.err.slice(0, 200)})`);
  drive(fsd);
  const list = inbox(fsd);
  const item = list.items.find((p: any) => p.runId === "inbox-parent");
  check(list.items.length === 1 && item?.kind === "held-child" && item?.question === "approve child?" &&
      typeof item?.childRunId === "string" && item.childRunId.length > 0,
    `F INBOX OK: parent lists as held-child with the child's question (got ${JSON.stringify(item)})`);
  const ok = resume(fsd, "inbox-parent", JSON.stringify({ answer: "yes" }));
  check(ok.rc === 0 && ok.out.includes("child"), `F RESUME OK: resuming the parent answers the child (rc ${ok.rc})`);
  check(drive(fsd).rc === 0 && queueEntry(fsd, "inbox-parent")?.status === "done" &&
      resultJson(fsd, "inbox-parent")?.approved === "yes",
    `F COMPLETE OK: the tree completes with the child's answer`);
}

// ---------------------------------------------------------------- G. token-budget + unknown holds
{
  const gsd = stateDirFor("g-state");
  const wf = "/workflows/expensive.ts";
  fs.mkdirSync(path.join(gsd, "ledger"), { recursive: true });
  fs.writeFileSync(path.join(gsd, "ledger", "workflow-token-budgets.json"), JSON.stringify({
    version: 1, generated: new Date().toISOString(),
    budgets: { [wf]: { workflow: wf, budgetTokens: 100, source: { kind: "manual", reason: "inbox test" }, recordedAt: new Date().toISOString() } },
  }, null, 2));
  const heldAt = new Date(Date.now() - 30 * 60_000).toISOString();
  fs.writeFileSync(path.join(gsd, "queue.json"), JSON.stringify([
    {
      runId: "inbox-token", workflowPath: wf, adapter: "mock", status: "held",
      enqueuedAt: heldAt,
      budgetHold: {
        workflow: wf, budget: 100, expected: 110, expectedSource: "ledger-median",
        verdict: "held", reason: "over budget", detail: "expected 110 tokens over budget 100", heldAt,
      },
    },
    {
      runId: "inbox-unknown-held", workflowPath: wf, adapter: "mock", status: "held",
      enqueuedAt: new Date().toISOString(),
    },
  ], null, 2));
  const list = inbox(gsd);
  const token = list.items.find((p: any) => p.runId === "inbox-token");
  const unknown = list.items.find((p: any) => p.runId === "inbox-unknown-held");
  check(list.items.length === 2 && token?.kind === "token-budget" &&
      String(token?.detail).includes("110") && token?.ageMs > 1_700_000,
    `G TOKEN OK: token-budget hold lists with numbers + age (got ${JSON.stringify(token)})`);
  check(unknown?.kind === "held" && String(unknown?.detail).includes("no recognized decision"),
    `G UNKNOWN OK: unrecognized hold is listed, never hidden (got ${JSON.stringify(unknown)})`);
  const tokenResume = resume(gsd, "inbox-token");
  check(tokenResume.rc === 1 && tokenResume.err.includes("REFUSED") &&
      queueEntry(gsd, "inbox-token")?.status === "held",
    `G TOKEN OK: resume refuses while the hold still does not fit, still held (rc ${tokenResume.rc})`);
  const unknownResume = resume(gsd, "inbox-unknown-held", JSON.stringify({ answer: "approve" }));
  check(unknownResume.rc === 1 && unknownResume.err.includes("no recognized decision"),
    `G UNKNOWN OK: unknown hold resume refused named (rc ${unknownResume.rc})`);
  const unknownCancel = cli(["inbox", "cancel", "inbox-unknown-held", "--state-dir", gsd]);
  check(unknownCancel.rc === 0 && queueEntry(gsd, "inbox-unknown-held")?.status === "cancelled",
    `G UNKNOWN OK: unknown hold can still be inbox-cancelled`);
}

// ---------------------------------------------------------------- H. hostile
{
  const hsd = stateDirFor("h-state");
  const empty = cli(["inbox", "--state-dir", hsd]);
  check(empty.rc === 0 && empty.out.includes("inbox empty"), `H EMPTY OK: empty inbox exits 0 (rc ${empty.rc})`);
  const unknown = resume(hsd, "inbox-nope", JSON.stringify({ answer: "approve" }));
  check(unknown.rc === 1 && unknown.err.includes("REFUSED") && unknown.err.includes("no run inbox-nope"),
    `H HOSTILE OK: resume of an unknown run refused named (rc ${unknown.rc})`);
  const bogus = cli(["inbox", "frobnicate", "--state-dir", hsd]);
  check(bogus.rc === 1 && bogus.err.includes("unknown subcommand"),
    `H HOSTILE OK: bogus inbox subcommand refused named (rc ${bogus.rc})`);
  check(submitGate(hsd, "inbox-h-gate", "gate", "hostile?").rc === 0, `H SUBMIT OK: gate run submitted`);
  const queuedResume = resume(hsd, "inbox-h-gate", JSON.stringify({ answer: "approve" }));
  check(queuedResume.rc === 1 && queuedResume.err.includes("not parked"),
    `H HOSTILE OK: resume of a queued (not parked) run refused named (rc ${queuedResume.rc})`);
  const queuedCancel = cli(["inbox", "cancel", "inbox-h-gate", "--state-dir", hsd]);
  check(queuedCancel.rc === 1 && queuedCancel.err.includes("not parked") &&
      queueEntry(hsd, "inbox-h-gate")?.status === "queued",
    `H HOSTILE OK: inbox-cancel of a queued run refused, unchanged (rc ${queuedCancel.rc})`);
  drive(hsd);
  const garbage = resume(hsd, "inbox-h-gate", "not-json");
  check(garbage.rc === 1 && garbage.err.includes("not valid JSON"),
    `H HOSTILE OK: garbage answer JSON refused named (rc ${garbage.rc})`);
  const capsOnGate = resume(hsd, "inbox-h-gate", "--max-tokens", "100");
  check(capsOnGate.rc === 1 && capsOnGate.err.includes("not cost-budget"),
    `H HOSTILE OK: cap flags on a gate refused named (rc ${capsOnGate.rc})`);
  check(queueEntry(hsd, "inbox-h-gate")?.status === "held",
    `H HOSTILE OK: hostile resumes changed nothing — still held`);
  const ok = resume(hsd, "inbox-h-gate", JSON.stringify({ answer: "approve" }));
  check(ok.rc === 0, `H RESUME OK: the real answer still resumes after hostile attempts`);
  drive(hsd);
  const doneResume = resume(hsd, "inbox-h-gate", JSON.stringify({ answer: "approve" }));
  check(queueEntry(hsd, "inbox-h-gate")?.status === "done" && doneResume.rc === 1 &&
      doneResume.err.includes("not parked"),
    `H HOSTILE OK: resume of a done run refused named (rc ${doneResume.rc})`);
}

if (FAILURES.length) {
  console.log(`\n${FAILURES.length} FAILURE(S)`);
  process.exit(1);
}
console.log("\nALL OK");
