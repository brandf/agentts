#!/usr/bin/env bun
/**
 * Child workflows with parent-close policy (backlog slice 13).
 *
 * `run({ workflow, input, parentClosePolicy })` starts the child
 * as its own queued run and returns a ChildHandle at once; when
 * the parent closes (done / failed / cancelled) the policy is
 * honored: terminate (hard cancel, no cleanup), request-cancel
 * (CancellationError delivered at the child's next drive,
 * catchable for cleanup), abandon (child drives independently).
 *
 *   A. Abandon + sync coexistence: parent returns handle, child
 *      completes in the same queue run; a synchronous run() of
 *      the same child file in the same parent also works;
 *      provenance + action on query (parent and child).
 *   B. Terminate, child never started: parent closes first,
 *      child cancelled named, never executes.
 *   C. Terminate, child held at a gate: cancelling the held
 *      parent terminates the held child; it never executes.
 *   D. Request-cancel with cleanup: held child catches the
 *      delivered CancellationError, runs cleanup exec, ends
 *      done cleaned=true. Request visible on query before
 *      delivery (cross-process).
 *   E. Request-cancel uncaught: held child ends cancelled, its
 *      post-gate exec never runs.
 *   F. Request-cancel, child never started: cancelled outright,
 *      named "never started" (nothing to clean up).
 *   G. Parent fails after spawning: terminate child cancelled.
 *   H. Hostile policies refused named, nothing started: garbage
 *      through run() (catchable) and through a direct trap()
 *      (host refusal, run fails named).
 *   I. Reconcile cross-shift: parent terminal flip landed but
 *      policy application did not (simulated crash window by
 *      hand-editing the queue record) — next queue run in a
 *      fresh process applies terminate, named on stderr.
 *   J. Nested abandon chain completes; self-spawning past the
 *      depth cap is refused named and the chain stops.
 *   K. Concurrency-group supersede of a held parent terminates
 *      its held child in the same enqueue.
 *   L. Child already terminal when parent closes: recorded
 *      already-terminal, child result untouched.
 *   M. Exactly-once: parent held + resumed after spawning, gate
 *      answers cross-process, child executes exactly once, one
 *      queue entry.
 *
 * Every leg uses fresh CLI processes over a state dir, so
 * cross-shift is by construction.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-child-policy.ts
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

const WORKDIR =
  process.env.CHILD_POLICY_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "child-policy-"));
fs.mkdirSync(WORKDIR, { recursive: true });

const PARENT = path.join(ROOT, "tests", "workflows", "workflow-child-policy-parent.ts");
const CHILD = path.join(ROOT, "tests", "workflows", "workflow-child-policy-child.ts");
const HOSTILE = path.join(ROOT, "tests", "workflows", "workflow-child-policy-hostile.ts");
const NESTED = path.join(ROOT, "tests", "workflows", "workflow-child-policy-nested.ts");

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
  const p = path.join(stateDir, "queue.json");
  if (!fs.existsSync(p)) return [];
  const q = JSON.parse(fs.readFileSync(p, "utf8"));
  return Array.isArray(q) ? q : q.entries;
}
function latestEntry(stateDir: string, runId: string): any {
  const es = queueEntries(stateDir).filter((e) => e.runId === runId);
  return es[es.length - 1];
}
function log(stateDir: string): string[] {
  const p = path.join(stateDir, "counter.txt.log");
  return fs.existsSync(p)
    ? fs.readFileSync(p, "utf8").trim().split("\n").filter(Boolean)
    : [];
}
function submitParent(
  sd: string,
  runId: string,
  input: Record<string, unknown>,
  extra: string[] = [],
) {
  return cli([
    "run", PARENT, "--run-id", runId, "--adapter", "direct",
    "--state-dir", sd, "--owner", "lead-x",
    "--input", JSON.stringify({ counterFile: path.join(sd, "counter.txt"), ...input }),
    ...extra,
  ]);
}
function drive(sd: string) {
  return cli(["queue", "run", "--adapter", "direct", "--state-dir", sd]);
}
function query(sd: string, runId: string): any {
  const r = cli(["query", runId, "--state-dir", sd]);
  return r.rc === 0 ? JSON.parse(r.out) : null;
}
function result(sd: string, runId: string) {
  return cli(["result", runId, "--state-dir", sd]);
}

// ---------------------------------------------------------------- A. abandon
{
  const sd = stateDirFor("a-abandon");
  const sub = submitParent(sd, "pa", {
    policy: "abandon", childMode: "exec", label: "kid-a", syncToo: true,
  });
  check(sub.rc === 0, `A OK: parent submitted (${sub.rc} ${sub.err.trim()})`);
  const d = drive(sd);
  check(d.rc === 0 && d.out.includes("done pa") && d.out.includes("done pa/trap-0/child"),
    `A OK: parent + abandoned child done in one queue run (${d.out.trim().split("\n").join("; ")})`);
  check(JSON.stringify(log(sd)) === JSON.stringify(["kid-a:sync", "kid-a"]),
    `A OK: sync child and detached child both executed once (${log(sd).join(",")})`);
  const res = result(sd, "pa");
  check(res.out.includes('"childRunId": "pa/trap-0/child"') && res.out.includes('"syncLabel": "kid-a:sync"'),
    `A OK: parent result carries the ChildHandle + sync result`);
  const qp = query(sd, "pa");
  check(qp?.children?.length === 1 && qp.children[0].parentClosePolicy === "abandon" &&
    qp.children[0].parentCloseAction === "abandoned" && qp.children[0].status === "done",
    `A OK: query parent lists child with policy + abandoned action (${JSON.stringify(qp?.children)})`);
  const qc = query(sd, "pa/trap-0/child");
  check(qc?.child?.parentRunId === "pa" && qc.child.parentClosed?.action === "abandoned",
    `A OK: query child carries provenance + parentClosed record`);
}

// ---------------------------------------------------------------- B. terminate unstarted
{
  const sd = stateDirFor("b-terminate-unstarted");
  submitParent(sd, "pb", { policy: "terminate", childMode: "exec", label: "kid-b" });
  const d = drive(sd);
  const child = latestEntry(sd, "pb/trap-0/child");
  check(d.out.includes("done pb") && child?.status === "cancelled" &&
    String(child.cancelReason).includes('parentClosePolicy "terminate"'),
    `B OK: parent done, unstarted child terminated named (${child?.status} ${child?.cancelReason})`);
  check(log(sd).length === 0, `B OK: terminated child never executed`);
  const qp = query(sd, "pb");
  check(qp?.children?.[0]?.parentCloseAction === "terminated",
    `B OK: query names terminated action`);
}

// ---------------------------------------------------------------- C. terminate held
{
  const sd = stateDirFor("c-terminate-held");
  submitParent(sd, "pc", {
    policy: "terminate", childMode: "gate-exec", label: "kid-c", holdGate: true,
  });
  const d1 = drive(sd);
  check(latestEntry(sd, "pc")?.status === "held" &&
    latestEntry(sd, "pc/trap-0/child")?.status === "held",
    `C OK: parent + child both held at gates (parent ${latestEntry(sd, "pc")?.status}, child ${latestEntry(sd, "pc/trap-0/child")?.status}; ${d1.out.trim().split("\n").join("; ")})`);
  const cancel = cli(["cancel", "pc", "--owner", "lead-x", "--state-dir", sd]);
  check(cancel.rc === 0, `C OK: parent cancelled (${cancel.rc} ${cancel.err.trim()})`);
  check(latestEntry(sd, "pc/trap-0/child")?.status === "cancelled",
    `C OK: held child terminated at parent cancel, before any drive`);
  drive(sd);
  check(log(sd).length === 0 && result(sd, "pc/trap-0/child").out.includes("cancelled"),
    `C OK: terminated child never executes on later drives`);
}

// ---------------------------------------------------------------- D. request-cancel cleanup
{
  const sd = stateDirFor("d-request-cleanup");
  submitParent(sd, "pd", {
    policy: "request-cancel", childMode: "gate-cleanup", label: "kid-d", holdGate: true,
  });
  drive(sd);
  check(latestEntry(sd, "pd/trap-0/child")?.status === "held",
    `D OK: child held at gate before parent close`);
  cli(["cancel", "pd", "--owner", "lead-x", "--state-dir", sd]);
  const qc = query(sd, "pd/trap-0/child");
  check(qc?.status === "held" && qc.cancelRequested?.trigger === "parent-close-request-cancel",
    `D OK: cancel requested (not flipped) and visible cross-process (${JSON.stringify(qc?.cancelRequested)})`);
  const d2 = drive(sd);
  const res = result(sd, "pd/trap-0/child");
  check(res.out.includes('"cleaned": true') && latestEntry(sd, "pd/trap-0/child")?.status === "done",
    `D OK: delivered cancellation caught, cleanup ran, child done (${d2.out.trim().split("\n").join("; ")}; ${res.out.trim()})`);
  check(JSON.stringify(log(sd)) === JSON.stringify(["kid-d:cleanup"]),
    `D OK: only the cleanup exec ran (${log(sd).join(",")})`);
  check(query(sd, "pd")?.children?.[0]?.parentCloseAction === "cancel-requested",
    `D OK: query names cancel-requested action`);
}

// ---------------------------------------------------------------- E. request-cancel uncaught
{
  const sd = stateDirFor("e-request-uncaught");
  submitParent(sd, "pe", {
    policy: "request-cancel", childMode: "gate-exec", label: "kid-e", holdGate: true,
  });
  drive(sd);
  cli(["cancel", "pe", "--owner", "lead-x", "--state-dir", sd]);
  drive(sd);
  const child = latestEntry(sd, "pe/trap-0/child");
  check(child?.status === "cancelled" && log(sd).length === 0,
    `E OK: uncaught delivered cancellation ends child cancelled, no exec (${child?.status})`);
}

// ---------------------------------------------------------------- F. request-cancel unstarted
{
  const sd = stateDirFor("f-request-unstarted");
  submitParent(sd, "pf", { policy: "request-cancel", childMode: "exec", label: "kid-f" });
  drive(sd);
  const child = latestEntry(sd, "pf/trap-0/child");
  check(child?.status === "cancelled" &&
    String(child.cancelReason).includes("never started") && log(sd).length === 0,
    `F OK: never-started request-cancel child cancelled outright named (${child?.cancelReason})`);
}

// ---------------------------------------------------------------- G. parent fails
{
  const sd = stateDirFor("g-parent-fails");
  submitParent(sd, "pg", {
    policy: "terminate", childMode: "exec", label: "kid-g", failAfter: true,
  });
  const d = drive(sd);
  const child = latestEntry(sd, "pg/trap-0/child");
  check(d.out.includes("failed pg") && child?.status === "cancelled" && log(sd).length === 0,
    `G OK: parent failure closes terminate child (${d.out.trim().split("\n").join("; ")})`);
  check(query(sd, "pg")?.children?.[0]?.parentCloseAction === "terminated",
    `G OK: query names terminated action after parent failure`);
}

// ---------------------------------------------------------------- H. hostile
{
  const sd = stateDirFor("h-hostile");
  const input = (mode: string) =>
    JSON.stringify({ counterFile: path.join(sd, "counter.txt"), mode });
  cli(["run", HOSTILE, "--run-id", "ph1", "--adapter", "direct", "--state-dir", sd,
    "--owner", "lead-x", "--input", input("wrapper")]);
  drive(sd);
  const res = result(sd, "ph1");
  check(res.out.includes("parentClosePolicy must be") && res.out.includes("nothing started") &&
    queueEntries(sd).length === 1 && log(sd).length === 0,
    `H OK: garbage policy through run() refused named, nothing started (${res.out.trim()})`);
  cli(["run", HOSTILE, "--run-id", "ph2", "--adapter", "direct", "--state-dir", sd,
    "--owner", "lead-x", "--input", input("direct")]);
  const d2 = drive(sd);
  const childEntries = queueEntries(sd).filter((e) => e.child);
  check(d2.out.includes("failed ph2") && latestEntry(sd, "ph2")?.error?.includes("parentClosePolicy") &&
    childEntries.length === 0 && log(sd).length === 0,
    `H OK: garbage policy through direct trap() refused named by host, nothing started (${latestEntry(sd, "ph2")?.error})`);
}

// ---------------------------------------------------------------- I. reconcile
{
  const sd = stateDirFor("i-reconcile");
  submitParent(sd, "pi", {
    policy: "terminate", childMode: "gate-exec", label: "kid-i", holdGate: true,
  });
  drive(sd);
  check(latestEntry(sd, "pi/trap-0/child")?.status === "held",
    `I OK: child held before simulated crash window`);
  // Simulate: parent terminal flip landed, process died before
  // applying the policy. Hand-edit ONLY the parent status.
  const qPath = path.join(sd, "queue.json");
  const q = JSON.parse(fs.readFileSync(qPath, "utf8"));
  for (const e of q) if (e.runId === "pi") e.status = "done";
  fs.writeFileSync(qPath, JSON.stringify(q, null, 2));
  const d = drive(sd);
  const child = latestEntry(sd, "pi/trap-0/child");
  check(child?.status === "cancelled" && d.err.includes("parent-close") &&
    d.err.includes("reconciled") && log(sd).length === 0,
    `I OK: fresh-process reconcile terminates child named (${d.err.trim().split("\n").join("; ")})`);
}

// ---------------------------------------------------------------- J. nested + depth cap
{
  const sd = stateDirFor("j-nested");
  const input = (generations: number, label: string) =>
    JSON.stringify({ counterFile: path.join(sd, "counter.txt"), generations, label });
  cli(["run", NESTED, "--run-id", "pj", "--adapter", "direct", "--state-dir", sd,
    "--owner", "lead-x", "--input", input(2, "gen")]);
  drive(sd);
  check(JSON.stringify(log(sd)) === JSON.stringify(["gen", "gen.1", "gen.1.1"]) &&
    queueEntries(sd).every((e) => e.status === "done"),
    `J OK: nested abandon chain completes (${log(sd).join(",")})`);

  const sd2 = stateDirFor("j-depth");
  cli(["run", NESTED, "--run-id", "pj2", "--adapter", "direct", "--state-dir", sd2,
    "--owner", "lead-x",
    "--input", JSON.stringify({
      counterFile: path.join(sd2, "counter.txt"), generations: 20, label: "deep",
    })]);
  drive(sd2);
  const entries = queueEntries(sd2);
  const failed = entries.filter((e) => e.status === "failed");
  check(entries.length === 9 && failed.length === 1 &&
    String(failed[0].error).includes("depth cap 8") && log(sd2).length === 9,
    `J OK: self-spawn stops at depth cap 8, refused named (entries ${entries.length}, failed ${failed.length}, execs ${log(sd2).length}, err ${failed[0]?.error})`);
}

// ---------------------------------------------------------------- K. supersede parent
{
  const sd = stateDirFor("k-supersede");
  submitParent(sd, "pk", {
    policy: "terminate", childMode: "gate-exec", label: "kid-k", holdGate: true,
  }, ["--concurrency-group", "lane-k"]);
  drive(sd);
  check(latestEntry(sd, "pk/trap-0/child")?.status === "held",
    `K OK: child held before supersede`);
  const sup = cli([
    "run", CHILD, "--run-id", "pk2", "--adapter", "direct", "--state-dir", sd,
    "--owner", "lead-x", "--concurrency-group", "lane-k", "--cancel-in-progress",
    "--input", JSON.stringify({
      counterFile: path.join(sd, "counter.txt"), label: "sup", mode: "exec",
    }),
  ]);
  check(sup.rc === 0 && latestEntry(sd, "pk")?.status === "cancelled" &&
    latestEntry(sd, "pk/trap-0/child")?.status === "cancelled",
    `K OK: supersede cancels parent and terminates its child in the same enqueue`);
  drive(sd);
  check(JSON.stringify(log(sd)) === JSON.stringify(["sup"]),
    `K OK: only the superseder executed (${log(sd).join(",")})`);
}

// ---------------------------------------------------------------- L. already terminal
{
  const sd = stateDirFor("l-already-terminal");
  submitParent(sd, "pl", {
    policy: "terminate", childMode: "exec", label: "kid-l", holdGate: true,
  });
  drive(sd);
  check(latestEntry(sd, "pl/trap-0/child")?.status === "done" &&
    latestEntry(sd, "pl")?.status === "held",
    `L OK: child done while parent still held`);
  cli(["cancel", "pl", "--owner", "lead-x", "--state-dir", sd]);
  const qp = query(sd, "pl");
  const res = result(sd, "pl/trap-0/child");
  check(qp?.children?.[0]?.parentCloseAction === "already-terminal" &&
    res.out.includes('"label": "kid-l"'),
    `L OK: already-terminal recorded, child result untouched (${JSON.stringify(qp?.children)})`);
}

// ---------------------------------------------------------------- M. exactly once
{
  const sd = stateDirFor("m-exactly-once");
  submitParent(sd, "pm", {
    policy: "abandon", childMode: "gate-exec", label: "kid-m", holdGate: true,
  });
  drive(sd);
  check(latestEntry(sd, "pm")?.status === "held" &&
    latestEntry(sd, "pm/trap-0/child")?.status === "held",
    `M OK: detached gate child does not hold parent beyond its own gate; both held independently`);
  cli(["deliver-gate", "pm", '{"answer":"yes"}', "--state-dir", sd]);
  drive(sd);
  check(latestEntry(sd, "pm")?.status === "done" &&
    latestEntry(sd, "pm/trap-0/child")?.status === "held" && log(sd).length === 0,
    `M OK: parent resumes + closes, abandoned child still held, not executed, not cancelled`);
  cli(["deliver-gate", "pm/trap-0/child", '{"answer":"yes"}', "--state-dir", sd]);
  drive(sd);
  drive(sd);
  const childEntries = queueEntries(sd).filter((e) => e.runId === "pm/trap-0/child");
  check(latestEntry(sd, "pm/trap-0/child")?.status === "done" &&
    JSON.stringify(log(sd)) === JSON.stringify(["kid-m"]) && childEntries.length === 1,
    `M OK: child executes exactly once across re-drives, one queue entry (${log(sd).join(",")})`);
}

console.log(
  FAILURES.length === 0
    ? `child-policy ${checks} OK`
    : `child-policy FAIL ${FAILURES.length}/${checks}: ${FAILURES.join(" | ")}`,
);
process.exit(FAILURES.length === 0 ? 0 : 1);
