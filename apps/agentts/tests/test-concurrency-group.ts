#!/usr/bin/env bun
/**
 * Concurrency groups, cancel-in-progress (backlog slice 8).
 *
 * `agentts run <wf> --concurrency-group G [--cancel-in-progress]`:
 * runs sharing a group are one lane (GitHub Actions semantics).
 * With cancel-in-progress, the submit atomically cancels every
 * older queued/running/held run in the group — named on stdout,
 * in the victim's cancelReason + supersededBy, in the new run's
 * supersededRunIds, and in the victim's journal
 * (run-cancelled / trigger concurrency-cancel-in-progress).
 * Without it, the new run queues behind the older ones and
 * cancels nothing. Terminal runs are never rewritten.
 *
 *   A. Queued supersede, cross-shift: A queued in group g, B
 *      submitted into g with cancel-in-progress from a fresh
 *      process — A cancelled named everywhere, B queued; drive
 *      completes B only (counter 1: A never executed); result /
 *      query in fresh processes name the supersede.
 *   B. Group without cancel-in-progress: both runs queue and
 *      both complete (counter 2), nothing cancelled.
 *   C. Held supersede: a run parked at a signal gate (in the
 *      inbox) is superseded — cancelled, out of the inbox,
 *      inbox resume + signal refused named, its exec never ran.
 *   D. Running + terminal + chain: a running-status victim is
 *      flipped cancelled (previousStatus named in the journal);
 *      a done run in the group is untouched; C superseding B
 *      does not rewrite A's record (A still names B).
 *   E. Hostile refusals cancel nothing: cancel-in-progress
 *      without a group, empty group, newline group, overlong
 *      group, duplicated flag, missing value swallowing the next
 *      flag, duplicate runId submit with cancel-in-progress —
 *      each refused named, the older run still queued, nothing
 *      enqueued.
 *   F. Identity edges: a superseded runId re-submitted into the
 *      group with cancel-in-progress lives (never cancels
 *      itself, old entry stays cancelled naming its superseder);
 *      an owner/launcher-attributed victim is superseded by a
 *      different launcher naming the group (group = authority),
 *      with both sides named in the journal.
 *
 * Every leg drives through fresh CLI processes over a state dir,
 * so cross-shift is by construction, not a special case.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-concurrency-group.ts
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

const WORKDIR = process.env.CONCURRENCY_GROUP_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "concurrency-group-"));
fs.mkdirSync(WORKDIR, { recursive: true });

const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-concurrency-group.ts");

const FAILURES: string[] = [];
let checks = 0;
function check(cond: boolean, msg: string): void {
  checks++;
  if (cond) console.log(msg);
  else {
    console.log(`FAIL: ${msg}`);
    FAILURES.push(msg);
  }
}

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function queueEntries(stateDir: string): any[] {
  const q = JSON.parse(fs.readFileSync(path.join(stateDir, "queue.json"), "utf8"));
  return Array.isArray(q) ? q : q.entries;
}
function latestEntry(stateDir: string, runId: string): any {
  const es = queueEntries(stateDir).filter((e) => e.runId === runId);
  return es[es.length - 1];
}
function journalEvents(stateDir: string, runId: string): any[] {
  const p = path.join(stateDir, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
}
function counter(stateDir: string): number {
  const p = path.join(stateDir, "counter.txt");
  return fs.existsSync(p) ? Number(fs.readFileSync(p, "utf8")) : 0;
}
function submit(
  stateDir: string, runId: string, mode: string, extra: string[] = [],
): { rc: number; out: string; err: string } {
  return cli([
    "run", WORKFLOW, "--run-id", runId, "--adapter", "direct",
    "--input", JSON.stringify({ counterFile: path.join(stateDir, "counter.txt"), mode }),
    "--state-dir", stateDir, ...extra,
  ]);
}
function drive(stateDir: string): { rc: number; out: string; err: string } {
  return cli(["queue", "run", "--adapter", "direct", "--state-dir", stateDir]);
}
function query(stateDir: string, runId: string): any {
  const r = cli(["query", runId, "--state-dir", stateDir]);
  try { return JSON.parse(r.out); } catch { return null; }
}

// ---------------------------------------------------------------- A. queued supersede
{
  const sd = stateDirFor("a-queued");
  const a = submit(sd, "cg-a1", "exec", ["--concurrency-group", "deploy"]);
  check(a.rc === 0 && a.out.includes("concurrency group: deploy") && !a.out.includes("superseded:"),
    `A OK: first run queues in group deploy, supersedes nobody (${a.rc} ${a.err.trim()})`);
  const b = submit(sd, "cg-a2", "exec", ["--concurrency-group", "deploy", "--cancel-in-progress"]);
  check(b.rc === 0 && b.out.includes("concurrency group: deploy (cancel-in-progress)") &&
    b.out.includes("superseded: cg-a1 cancelled"),
    `A OK: cancel-in-progress submit names the superseded run on stdout (${b.out.trim().split("\n").join(" | ")})`);
  const ea = latestEntry(sd, "cg-a1");
  const eb = latestEntry(sd, "cg-a2");
  check(ea.status === "cancelled" && ea.supersededBy?.runId === "cg-a2" && ea.supersededBy?.group === "deploy" &&
    String(ea.cancelReason).includes('superseded by run cg-a2 in concurrency group "deploy"'),
    `A OK: victim cancelled with named reason + supersededBy provenance`);
  check(eb.status === "queued" && eb.concurrencyGroup === "deploy" && eb.cancelInProgress === true &&
    JSON.stringify(eb.supersededRunIds) === JSON.stringify(["cg-a1"]),
    `A OK: new run queued carrying group + cancelInProgress + supersededRunIds`);
  const ev = journalEvents(sd, "cg-a1").find((e) => e.event === "run-cancelled");
  check(ev?.trigger === "concurrency-cancel-in-progress" && ev?.supersededBy === "cg-a2" &&
    ev?.group === "deploy" && ev?.previousStatus === "queued",
    `A OK: victim journal names trigger/group/superseder/previousStatus`);
  // A different group and an ungrouped run are untouched lanes.
  submit(sd, "cg-a-other", "exec", ["--concurrency-group", "other"]);
  submit(sd, "cg-a-plain", "exec");
  const c = submit(sd, "cg-a3", "exec", ["--concurrency-group", "deploy", "--cancel-in-progress"]);
  check(c.out.includes("superseded: cg-a2 cancelled") && !c.out.includes("cg-a-other") && !c.out.includes("cg-a-plain"),
    `A OK: supersede is group-scoped — other-group and ungrouped runs untouched`);
  drive(sd);
  check(latestEntry(sd, "cg-a3").status === "done" && latestEntry(sd, "cg-a1").status === "cancelled" &&
    latestEntry(sd, "cg-a2").status === "cancelled" && counter(sd) === 3,
    `A OK: drive completes only the newest group run (+ other lanes); superseded runs never executed (counter ${counter(sd)})`);
  const res = cli(["result", "cg-a1", "--state-dir", sd]);
  check(res.rc === 0 && res.out.includes("cancelled") && res.out.includes("superseded by run cg-a2"),
    `A OK: fresh-process result names the supersede (${res.out.trim()})`);
  const q = query(sd, "cg-a1");
  check(q?.status === "cancelled" && q?.concurrencyGroup === "deploy" && q?.supersededBy?.runId === "cg-a2",
    `A OK: fresh-process query carries group + supersededBy`);
  const q3 = query(sd, "cg-a3");
  check(q3?.cancelInProgress === true && JSON.stringify(q3?.supersededRunIds) === JSON.stringify(["cg-a2"]),
    `A OK: fresh-process query of the superseder names who it cancelled`);
}

// ---------------------------------------------------------------- B. group, no cancel
{
  const sd = stateDirFor("b-no-cancel");
  submit(sd, "cg-b1", "exec", ["--concurrency-group", "lane"]);
  const b2 = submit(sd, "cg-b2", "exec", ["--concurrency-group", "lane"]);
  check(b2.rc === 0 && !b2.out.includes("superseded:") &&
    latestEntry(sd, "cg-b1").status === "queued" && latestEntry(sd, "cg-b2").status === "queued",
    `B OK: group without cancel-in-progress queues behind, cancels nothing`);
  drive(sd);
  check(latestEntry(sd, "cg-b1").status === "done" && latestEntry(sd, "cg-b2").status === "done" && counter(sd) === 2,
    `B OK: both grouped runs complete (counter ${counter(sd)})`);
}

// ---------------------------------------------------------------- C. held supersede
{
  const sd = stateDirFor("c-held");
  submit(sd, "cg-c1", "gate", ["--concurrency-group", "deploy"]);
  drive(sd);
  check(latestEntry(sd, "cg-c1").status === "held", `C OK: gate run parks held`);
  const inboxBefore = cli(["inbox", "--json", "--state-dir", sd]);
  check(inboxBefore.out.includes("cg-c1"), `C OK: held run is in the parked-decision inbox`);
  const c2 = submit(sd, "cg-c2", "exec", ["--concurrency-group", "deploy", "--cancel-in-progress"]);
  check(c2.rc === 0 && c2.out.includes("superseded: cg-c1 cancelled") &&
    latestEntry(sd, "cg-c1").status === "cancelled",
    `C OK: held run superseded and cancelled named`);
  const ev = journalEvents(sd, "cg-c1").find((e) => e.event === "run-cancelled");
  check(ev?.previousStatus === "held", `C OK: journal names previousStatus held`);
  const inboxAfter = cli(["inbox", "--json", "--state-dir", sd]);
  check(!inboxAfter.out.includes("cg-c1"), `C OK: superseded held run leaves the inbox (no stale decision)`);
  const resume = cli(["inbox", "resume", "cg-c1", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  check(resume.rc !== 0, `C OK: inbox resume of a superseded run refused (rc ${resume.rc})`);
  const signal = cli(["signal", "cg-c1", "proceed", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  check(signal.rc !== 0 && (signal.err + signal.out).includes("cancelled"),
    `C OK: signal to a superseded run refused named cancelled, no stale answer queued (rc ${signal.rc})`);
  drive(sd);
  check(latestEntry(sd, "cg-c2").status === "done" && counter(sd) === 1,
    `C OK: only the superseding run executed (counter ${counter(sd)})`);
}

// ---------------------------------------------------------------- D. running + terminal + chain
{
  const sd = stateDirFor("d-running");
  submit(sd, "cg-d-done", "exec", ["--concurrency-group", "deploy"]);
  drive(sd);
  check(latestEntry(sd, "cg-d-done").status === "done", `D OK: first group run completes`);
  submit(sd, "cg-d-run", "exec", ["--concurrency-group", "deploy"]);
  // Simulate a mid-drive victim: the BRA-211 flag flip is the
  // contract — the driver stops it at the next step boundary.
  const q = queueEntries(sd);
  q.find((e) => e.runId === "cg-d-run").status = "running";
  fs.writeFileSync(path.join(sd, "queue.json"), JSON.stringify(q, null, 2));
  const d2 = submit(sd, "cg-d2", "exec", ["--concurrency-group", "deploy", "--cancel-in-progress"]);
  check(d2.out.includes("superseded: cg-d-run cancelled") && !d2.out.includes("cg-d-done"),
    `D OK: running victim superseded named; done run not named`);
  check(latestEntry(sd, "cg-d-run").status === "cancelled" &&
    journalEvents(sd, "cg-d-run").find((e) => e.event === "run-cancelled")?.previousStatus === "running",
    `D OK: running victim flipped cancelled, previousStatus running in journal`);
  const done = latestEntry(sd, "cg-d-done");
  check(done.status === "done" && !done.cancelReason && !done.supersededBy,
    `D OK: terminal done run untouched — settled report never rewritten`);
  const d3 = submit(sd, "cg-d3", "exec", ["--concurrency-group", "deploy", "--cancel-in-progress"]);
  check(d3.out.includes("superseded: cg-d2 cancelled") &&
    latestEntry(sd, "cg-d-run").supersededBy?.runId === "cg-d2" &&
    JSON.stringify(latestEntry(sd, "cg-d3").supersededRunIds) === JSON.stringify(["cg-d2"]),
    `D OK: chain — newest supersedes only the live run, older records not rewritten`);
}

// ---------------------------------------------------------------- E. hostile refusals
{
  const sd = stateDirFor("e-hostile");
  submit(sd, "cg-e1", "exec", ["--concurrency-group", "deploy"]);
  const cases: [string, string[]][] = [
    ["cancel-in-progress without a group", ["--cancel-in-progress"]],
    ["empty group", ["--concurrency-group", "", "--cancel-in-progress"]],
    ["whitespace group", ["--concurrency-group", "   ", "--cancel-in-progress"]],
    ["newline group", ["--concurrency-group", "deploy\nsuperseded: fake cancelled", "--cancel-in-progress"]],
    ["overlong group", ["--concurrency-group", "g".repeat(129), "--cancel-in-progress"]],
    ["duplicated group flag", ["--concurrency-group", "deploy", "--concurrency-group", "other", "--cancel-in-progress"]],
    ["missing group value", ["--concurrency-group", "--cancel-in-progress"]],
  ];
  for (const [name, extra] of cases) {
    const r = submit(sd, "cg-e-bad", "exec", extra);
    check(r.rc !== 0 && (r.err + r.out).includes("concurrency-group refused") &&
      latestEntry(sd, "cg-e1").status === "queued" && !latestEntry(sd, "cg-e-bad"),
      `E OK: ${name} refused named, older run still queued, nothing enqueued`);
  }
  // A refused submit (duplicate live runId) must cancel nothing,
  // even carrying a valid group + cancel-in-progress.
  const dup = submit(sd, "cg-e1", "exec", ["--concurrency-group", "deploy", "--cancel-in-progress"]);
  check(dup.rc !== 0 && latestEntry(sd, "cg-e1").status === "queued" &&
    queueEntries(sd).filter((e) => e.runId === "cg-e1").length === 1,
    `E OK: duplicate-runId submit refused, cancels nothing (rc ${dup.rc})`);
  drive(sd);
  check(latestEntry(sd, "cg-e1").status === "done" && counter(sd) === 1,
    `E OK: the older run survives every hostile submit and completes`);
}

// ---------------------------------------------------------------- F. identity edges
{
  const sd = stateDirFor("f-identity");
  submit(sd, "cg-f1", "exec", ["--concurrency-group", "deploy", "--launched-by", "lead-a", "--owner", "lead-a"]);
  const f2 = submit(sd, "cg-f2", "exec",
    ["--concurrency-group", "deploy", "--cancel-in-progress", "--launched-by", "lead-b"]);
  check(f2.rc === 0 && latestEntry(sd, "cg-f1").status === "cancelled",
    `F OK: owner/launcher-attributed victim superseded by a different launcher naming the group (group = authority)`);
  const ev = journalEvents(sd, "cg-f1").find((e) => e.event === "run-cancelled");
  check(ev?.cancelledBy === "lead-b" && ev?.launchedBy === "lead-a" && ev?.owner === "lead-a",
    `F OK: journal names both sides of the supersede (cancelledBy/launchedBy/owner)`);
  // Re-submit the superseded runId into the group: it lives, and
  // supersedes the currently-live run — never itself.
  const again = submit(sd, "cg-f1", "exec", ["--concurrency-group", "deploy", "--cancel-in-progress"]);
  const entries = queueEntries(sd).filter((e) => e.runId === "cg-f1");
  check(again.rc === 0 && again.out.includes("superseded: cg-f2 cancelled") &&
    entries.length === 2 && entries[0].status === "cancelled" &&
    entries[0].supersededBy?.runId === "cg-f2" && entries[1].status === "queued",
    `F OK: superseded runId re-submitted lives; old entry stays cancelled naming its superseder`);
  drive(sd);
  check(latestEntry(sd, "cg-f1").status === "done" && latestEntry(sd, "cg-f2").status === "cancelled" && counter(sd) === 1,
    `F OK: re-submitted run completes, its superseder never executed (counter ${counter(sd)})`);
}

console.log(FAILURES.length ? `\n${FAILURES.length} FAILURES of ${checks} checks` : `\nPASS (${checks} checks)`);
process.exit(FAILURES.length ? 1 : 0);
