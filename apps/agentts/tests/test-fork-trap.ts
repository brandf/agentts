#!/usr/bin/env bun
/**
 * Fork-from-trap (backlog slice 2, Dec 22, 2026): branch a run at a
 * trap boundary — `agentts fork <runId> --at-trap N [--as ID]` /
 * Host.forkRunAtTrap. The fork's journal is seeded before enqueue
 * with the source's recorded answers for traps before N (root +
 * completed pre-boundary combinator branches, runId prefix
 * translated, fork-seed provenance + expect {type,argHash} list);
 * the drive replays history through the BRA-75 recorded-answer
 * check and dispatches fresh from trap N on. Only the latest
 * checkpoint is retained, so journal replay is the mechanism —
 * there is no snapshot at trap N to copy.
 *
 * What this proves:
 *   A. JudgeFixLoop fork: source converges in 5 loops; two forks at
 *      the loop-1 revise decide (trap 1) with different canned
 *      decide answers complete independently — keep-first diverges
 *      (loop 2 still mean 0.55), normal replay reproduces the
 *      source result exactly. Seeded traps are never re-dispatched
 *      (decide counter + no trap-dispatch before the boundary, in
 *      root or branch journals), a fresh Host drives each fork
 *      (cross-shift), and the source journal/result are untouched.
 *   B. CLI fork + queue run + result in separate processes.
 *   C. Clock reconstruction: fork at the decide after
 *      sleep+clock+cron replay; the fresh clock trap past the
 *      boundary reads the source's boundary time, not initial time.
 *   D. Hostile refusals, all named, nothing enqueued, no seed
 *      journal written: unknown run, --at-trap past the end,
 *      negative ordinal, duplicate --as, duplicate default id,
 *      invalid --as, missing recorded answer (fork past a held
 *      signal gate), incomplete combinator crossing (fork while
 *      suspended at an unjoined all()), bad CLI --at-trap. Forking
 *      AT the held gate works and the fork takes its own signal.
 *   E. Divergence guard: a tampered fork-seed expect argHash fails
 *      the drive named (fork-divergence), trap never dispatched.
 *   F. Edges: fork at trap 0 (nothing replayed), fork at trapCount
 *      (everything replayed, zero fresh dispatches, same result),
 *      and fork-of-fork.
 *   G. Cross-shift repair: a fork stranded "running" before its
 *      first slice is repaired to queued (seeded events are not
 *      dispatch activity), then drives to completion.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-fork-trap.ts
 *   (run.sh sets DURABLETS_HOST.) Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Host, HostRefusalError } from "../src/host";
import { decideLocal } from "../src/decision-model";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";

const WORKDIR = process.env.FORK_TRAP_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "fork-trap-"));
fs.mkdirSync(WORKDIR, { recursive: true });

const JFL = path.join(ROOT, "tests", "workflows", "workflow-judge-fix-loop.ts");
const CLOCK_WF = path.join(ROOT, "tests", "workflows", "workflow-fork-clock.ts");
const SIGNAL_WF = path.join(ROOT, "tests", "workflows", "workflow-signal-gate.ts");
const JFL_INPUT = JSON.parse(
  fs.readFileSync(path.join(ROOT, "tests", "fixtures", "judge-fix-loop-input.json"), "utf8"),
);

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

function stateDirFor(name: string): string {
  const sd = path.join(WORKDIR, name);
  fs.mkdirSync(sd, { recursive: true });
  return sd;
}

/** Decide handler: local decision model, counting dispatches, with
 * an optional queue of forced first answers (the what-if branch). */
function countingDecide(forced: string[] = []): { fn: any; count: () => number } {
  let n = 0;
  const queue = [...forced];
  return {
    fn: (_type: string, arg: any) => {
      n++;
      const choice = queue.shift();
      if (choice) return { value: { choice, confidence: 0.9 } };
      return { value: decideLocal(arg.question, arg.options) };
    },
    count: () => n,
  };
}

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

function refusal(fn: () => unknown): string {
  try {
    fn();
    return "";
  } catch (e) {
    return e instanceof HostRefusalError ? e.message : `WRONG ERROR TYPE: ${e}`;
  }
}

// ---------------------------------------------------------------- A. JudgeFixLoop forks
{
  const sd = stateDirFor("jfl");
  const src = "jfl-src";
  const host = new Host({ stateDir: sd });
  const d0 = countingDecide();
  host.setCanned("decide", d0.fn);
  host.submit(JFL, { runId: src, input: JFL_INPUT });
  await host.runQueue();
  const srcRes = host.result(src);
  check(srcRes.status === "done", `A SOURCE OK: judge-fix source done (got ${srcRes.status} ${srcRes.error ?? ""})`);
  const srcOut = host.output(src);
  const srcJournalPath = host.journalPath(src);
  const srcJournalHash = createHash("sha256").update(fs.readFileSync(srcJournalPath)).digest("hex");
  const srcTraps = host.journal(src).filter((e) => e.event === "trap");
  check(srcTraps.length > 1 && srcTraps[1].type === "decide", `A BOUNDARY OK: trap 1 is the loop-1 revise decide (got ${srcTraps[1]?.type})`);

  // Fork 1: keep instead of revise at trap 1. Fresh Host drives it.
  const fork1 = host.forkRunAtTrap(src, 1, { as: "jfl-keep-first" });
  check(fork1.runId === "jfl-keep-first" && fork1.replayedTraps === 1 && fork1.seededBranches === 3,
    `A FORK OK: fork queued replaying 1 root trap + 3 judge branches (got ${JSON.stringify(fork1)})`);
  const seedEvents = host.journal("jfl-keep-first");
  check(seedEvents[0]?.event === "fork-seed" && seedEvents[0]?.forkOf?.runId === src &&
    seedEvents.filter((e) => e.event === "trap-dispatched" && e.forkSeed === true).length === 1,
    "A SEED OK: fork journal starts with fork-seed provenance + 1 seeded trap-dispatched");
  const branchSeed = host.journal("jfl-keep-first/fork-0/branch-0");
  check(branchSeed.some((e) => e.event === "fork-seed") &&
    branchSeed.some((e) => e.event === "trap-dispatched" && e.forkSeed === true),
    "A BRANCH SEED OK: pre-boundary judge branch journal seeded under translated runId");

  const host2 = new Host({ stateDir: sd });
  const d1 = countingDecide(["keep"]);
  host2.setCanned("decide", d1.fn);
  await host2.runQueue();
  const r1 = host2.result("jfl-keep-first");
  check(r1.status === "done", `A FORK1 DONE OK: keep-first fork completed under a fresh Host (got ${r1.status} ${r1.error ?? ""})`);
  const out1 = host2.output("jfl-keep-first");
  check(out1 !== srcOut && out1.includes("mean 0.55"),
    "A DIVERGE OK: keep-first fork diverged from source (loop 2 still mean 0.55, item unrevised in loop 1)");
  check((r1.output as any)?.converged === true, "A FORK1 RESULT OK: keep-first fork still converged");
  const fork1Events = host2.journal("jfl-keep-first");
  const fork1Decides = fork1Events.filter((e) => e.event === "trap" && e.type === "decide").length;
  check(d1.count() === fork1Decides,
    `A COUNT OK: every decide in the fork dispatched fresh exactly once, none replayed past the boundary (counter ${d1.count()}, journal decides ${fork1Decides})`);
  check(!fork1Events.some((e) => e.event === "trap-dispatch" && (e.ordinal ?? 0) < 1),
    "A NO-REDISPATCH OK: no trap-dispatch before the boundary in the fork root journal");
  const branchEvents = host2.journal("jfl-keep-first/fork-0/branch-0");
  check(!branchEvents.some((e) => e.event === "trap-dispatch"),
    "A BRANCH NO-REDISPATCH OK: seeded judge branch never re-dispatched");

  // Fork 2: same source, same boundary, normal answers — reproduces source.
  const host3 = new Host({ stateDir: sd });
  const fork2 = host3.forkRunAtTrap(src, 1);
  check(fork2.runId === `${src}-fork-at-1`, `A DEFAULT ID OK: default fork id is <src>-fork-at-<N> (got ${fork2.runId})`);
  const d2 = countingDecide();
  host3.setCanned("decide", d2.fn);
  await host3.runQueue();
  const r2 = host3.result(fork2.runId);
  check(r2.status === "done" && JSON.stringify(r2.output) === JSON.stringify(srcRes.output),
    "A REPLAY-EXACT OK: normal-answer fork reproduced the source result exactly");
  check(host3.output(fork2.runId) === srcOut, "A REPLAY-OUTPUT OK: normal-answer fork output identical to source");

  const afterHash = createHash("sha256").update(fs.readFileSync(srcJournalPath)).digest("hex");
  check(afterHash === srcJournalHash, "A SOURCE UNTOUCHED OK: source journal byte-identical after two forks drove");
  check(host3.result(src).status === "done", "A SOURCE RESULT OK: source result still done");

  // -------------------------------------------------------------- B. CLI fork
  const cliFork = cli(["fork", src, "--at-trap", "1", "--as", "jfl-cli-fork", "--state-dir", sd]);
  let cliJson: any = null;
  try { cliJson = JSON.parse(cliFork.out); } catch { /* checked below */ }
  check(cliFork.rc === 0 && cliJson?.runId === "jfl-cli-fork" && cliJson?.forkedFrom?.trapOrdinal === 1,
    `B CLI FORK OK: agentts fork queued the branch (rc ${cliFork.rc}, out ${cliFork.out.slice(0, 160)})`);
  const cliDrive = cli(["queue", "run", "--state-dir", sd]);
  check(cliDrive.rc === 0, `B CLI DRIVE OK: queue run drove the CLI fork (rc ${cliDrive.rc}, err ${cliDrive.err.slice(0, 160)})`);
  const cliResult = cli(["result", "jfl-cli-fork", "--state-dir", sd]);
  check(cliResult.rc === 0 && cliResult.out.includes('"converged": true'),
    `B CLI RESULT OK: CLI fork converged (rc ${cliResult.rc})`);
  const cliBad = cli(["fork", src, "--at-trap", "x", "--state-dir", sd]);
  check(cliBad.rc === 1 && cliBad.err.includes("--at-trap"),
    `B CLI BAD N OK: non-integer --at-trap refused named (rc ${cliBad.rc})`);
  const cliUnknown = cli(["fork", "no-such-run", "--at-trap", "0", "--state-dir", sd]);
  check(cliUnknown.rc === 1 && cliUnknown.err.includes("REFUSED") && cliUnknown.err.includes("no run no-such-run"),
    `B CLI UNKNOWN OK: unknown source refused named via CLI (rc ${cliUnknown.rc})`);
}

// ---------------------------------------------------------------- C. clock reconstruction
{
  const sd = stateDirFor("clock");
  const host = new Host({ stateDir: sd });
  const d = countingDecide(["revise"]);
  host.setCanned("decide", d.fn);
  host.submit(CLOCK_WF, { runId: "clock-src" });
  await host.runQueue();
  const src = host.result("clock-src");
  check(src.status === "done" && (src.output as any)?.afterMs === Date.parse("2027-01-01T01:00:00.000Z"),
    `C SOURCE OK: clock source read boundary time 01:00 (got ${JSON.stringify(src.output)})`);

  host.forkRunAtTrap("clock-src", 3, { as: "clock-fork" });
  const host2 = new Host({ stateDir: sd });
  const d2 = countingDecide(["keep"]);
  host2.setCanned("decide", d2.fn);
  await host2.runQueue();
  const fork = host2.result("clock-fork");
  check(fork.status === "done" && (fork.output as any)?.choice === "keep",
    `C FORK OK: clock fork took the fresh decide answer (got ${JSON.stringify(fork.output)})`);
  check((fork.output as any)?.beforeMs === Date.parse("2027-01-01T00:01:00.000Z"),
    "C REPLAY CLOCK OK: replayed clock trap delivered its recorded 00:01 reading");
  check((fork.output as any)?.afterMs === Date.parse("2027-01-01T01:00:00.000Z"),
    "C RECONSTRUCT OK: fresh clock past the boundary read reconstructed 01:00, not initial time");
  check(d2.count() === 1, `C COUNT OK: only the boundary decide dispatched fresh (counter ${d2.count()})`);
}

// ---------------------------------------------------------------- D. hostile refusals
{
  const sd = stateDirFor("clock");
  const host = new Host({ stateDir: sd });
  const d = countingDecide(["revise"]);
  host.setCanned("decide", d.fn);
  host.submit(CLOCK_WF, { runId: "h-src" });
  await host.runQueue();
  const queueLen = () => host.readQueue().length;
  const before = queueLen();

  const unknown = refusal(() => host.forkRunAtTrap("h-nope", 0));
  check(unknown.includes("no run h-nope"), `D UNKNOWN OK: unknown source refused named (${unknown.slice(0, 80)})`);
  const tooBig = refusal(() => host.forkRunAtTrap("h-src", 99));
  check(tooBig.includes("past the end") && tooBig.includes("5 trap"),
    `D TOO BIG OK: --at-trap past the end refused naming the trap count (${tooBig.slice(0, 100)})`);
  const negative = refusal(() => host.forkRunAtTrap("h-src", -1));
  check(negative.includes("non-negative integer"), "D NEGATIVE OK: negative ordinal refused named");
  const badAs = refusal(() => host.forkRunAtTrap("h-src", 1, { as: "a/b" }));
  check(badAs.includes("not a valid run id"), "D BAD AS OK: slash in --as refused named");
  const dupAs = refusal(() => host.forkRunAtTrap("h-src", 1, { as: "h-src" }));
  check(dupAs.includes("already exists") || dupAs.includes("source run itself"),
    "D DUP AS OK: --as naming an existing run refused named");

  host.forkRunAtTrap("h-src", 3);
  const dupDefault = refusal(() => host.forkRunAtTrap("h-src", 3));
  check(dupDefault.includes("already exists"), "D DUP DEFAULT OK: second fork with the default id refused named");
  check(queueLen() === before + 1, `D NOTHING ENQUEUED OK: refusals enqueued nothing (queue ${before} -> ${queueLen()}, one real fork)`);
  check(!fs.existsSync(host.journalPath("h-nope")) && !fs.existsSync(path.join(sd, "journals", "a_b.journal")),
    "D NO SEED OK: refusals wrote no seed journal");

  // Missing recorded answer: fork past a held signal gate.
  const sd2 = stateDirFor("hostile-gate");
  const gh = new Host({ stateDir: sd2 });
  gh.submit(SIGNAL_WF, { runId: "gate-src" });
  await gh.runQueue();
  check(gh.result("gate-src").status === "held", "D GATE HELD OK: signal source held at its gate");
  const missing = refusal(() => gh.forkRunAtTrap("gate-src", 1));
  check(missing.includes("no recorded answer"),
    `D MISSING RECORDED OK: fork past an unsettled trap refused named (${missing.slice(0, 100)})`);
  check(gh.readQueue().length === 1, "D MISSING NOTHING OK: missing-recorded refusal enqueued nothing");
  // Fork AT the held gate: the fork holds at its own gate and takes
  // its own signal; the source stays held.
  gh.forkRunAtTrap("gate-src", 0, { as: "gate-fork" });
  await gh.runQueue();
  check(gh.result("gate-fork").status === "held", "D FORK AT GATE OK: fork at the held gate held at its own gate");
  gh.signalRun("gate-fork", "approve", { answer: "reject" });
  await gh.runQueue();
  const gf = gh.result("gate-fork");
  check(gf.status === "done" && (gf.output as any)?.answer === "reject",
    `D FORK SIGNAL OK: fork took its own signal answer (got ${JSON.stringify(gf.output)})`);
  check(gh.result("gate-src").status === "held", "D SOURCE STILL HELD OK: source gate untouched by the fork's signal");

  // Incomplete combinator crossing: suspended at an unjoined all().
  const sd3 = stateDirFor("jfl");
  const fh = new Host({ stateDir: sd3 });
  fh.submit(JFL, { runId: "jfl-suspended", input: JFL_INPUT });
  const rc = await fh.startRun(JFL, "jfl-suspended", JFL_INPUT);
  check(rc === 3, `D SUSPENDED OK: source suspended at the judge combinator (rc ${rc})`);
  const crossing = refusal(() => fh.forkRunAtTrap("jfl-suspended", 0));
  check(crossing.includes("has not joined"),
    `D INCOMPLETE COMBINATOR OK: boundary crossing an unjoined fork refused named (${crossing.slice(0, 110)})`);
  check(fh.readQueue().filter((e) => e.runId.startsWith("jfl-suspended-fork")).length === 0, "D CROSSING NOTHING OK: incomplete-combinator refusal enqueued nothing");
}

// ---------------------------------------------------------------- E. divergence guard
{
  const sd = stateDirFor("clock");
  const host = new Host({ stateDir: sd });
  host.setCanned("decide", countingDecide(["revise"]).fn);
  host.submit(CLOCK_WF, { runId: "div-src" });
  await host.runQueue();
  host.forkRunAtTrap("div-src", 3, { as: "div-fork" });
  // Tamper the seed's expect hash for ordinal 0.
  const jp = host.journalPath("div-fork");
  const lines = fs.readFileSync(jp, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  lines[0].expect[0].argHash = "0000000000000000";
  fs.writeFileSync(jp, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const host2 = new Host({ stateDir: sd });
  host2.setCanned("decide", countingDecide(["keep"]).fn);
  await host2.runQueue();
  const r = host2.result("div-fork");
  check(r.status === "failed" && (r.error ?? "").includes("fork divergence"),
    `E DIVERGENCE OK: tampered seed failed the fork named (got ${r.status} ${(r.error ?? "").slice(0, 90)})`);
  const events = host2.journal("div-fork");
  check(events.some((e) => e.event === "fork-divergence") &&
    !events.some((e) => e.event === "trap-dispatch" && (e.ordinal ?? 0) === 0),
    "E NO DISPATCH OK: fork-divergence journaled and the diverged trap never dispatched");
}

// ---------------------------------------------------------------- F. edges + fork-of-fork
{
  const sd = stateDirFor("clock");
  const host = new Host({ stateDir: sd });
  host.setCanned("decide", countingDecide(["revise"]).fn);
  host.submit(CLOCK_WF, { runId: "edge-src" });
  await host.runQueue();
  const srcOut = host.result("edge-src").output;

  host.forkRunAtTrap("edge-src", 0, { as: "edge-zero" });
  const h0 = new Host({ stateDir: sd });
  const d0 = countingDecide(["keep"]);
  h0.setCanned("decide", d0.fn);
  await h0.runQueue();
  check(h0.result("edge-zero").status === "done" && (h0.result("edge-zero").output as any)?.choice === "keep",
    "F FORK AT 0 OK: fork at trap 0 replayed nothing and took the fresh answer");

  host.forkRunAtTrap("edge-src", 5, { as: "edge-end" });
  const h5 = new Host({ stateDir: sd });
  const d5 = countingDecide(["keep"]);
  h5.setCanned("decide", d5.fn);
  await h5.runQueue();
  const end = h5.result("edge-end");
  check(end.status === "done" && JSON.stringify(end.output) === JSON.stringify(srcOut) && d5.count() === 0,
    `F FORK AT END OK: fork at trapCount replayed everything, zero fresh dispatches (counter ${d5.count()})`);

  // Fork-of-fork: branch the end fork at the decide.
  h5.forkRunAtTrap("edge-end", 3, { as: "edge-grandchild" });
  const hg = new Host({ stateDir: sd });
  hg.setCanned("decide", countingDecide(["keep"]).fn);
  await hg.runQueue();
  const gc = hg.result("edge-grandchild");
  check(gc.status === "done" && (gc.output as any)?.choice === "keep" &&
    (gc.output as any)?.afterMs === Date.parse("2027-01-01T01:00:00.000Z"),
    `F FORK OF FORK OK: grandchild fork diverged at the decide with clock intact (got ${JSON.stringify(gc.output)})`);
}

// ---------------------------------------------------------------- G. stranded repair
{
  const sd = stateDirFor("clock");
  const host = new Host({ stateDir: sd });
  host.setCanned("decide", countingDecide(["revise"]).fn);
  host.submit(CLOCK_WF, { runId: "rep-src" });
  await host.runQueue();
  host.forkRunAtTrap("rep-src", 3, { as: "rep-fork" });
  // Strand the fork: driver flipped it running and died before the
  // first slice (no registry entry, seeded journal only).
  const queuePath = path.join(sd, "queue.json");
  const q = JSON.parse(fs.readFileSync(queuePath, "utf8"));
  q.find((e: any) => e.runId === "rep-fork").status = "running";
  fs.writeFileSync(queuePath, JSON.stringify(q, null, 2));
  const host2 = new Host({ stateDir: sd });
  const report = host2.repairQueue();
  const action = report.actions.find((a) => a.runId === "rep-fork");
  check(action?.to === "queued",
    `G REPAIR OK: stranded fork repaired to queued, seeded events not dispatch activity (got ${action?.to}: ${action?.reason.slice(0, 80)})`);
  host2.setCanned("decide", countingDecide(["keep"]).fn);
  await host2.runQueue();
  check(host2.result("rep-fork").status === "done", "G REPAIRED DRIVE OK: repaired fork drove to completion");
}

// ---------------------------------------------------------------- verdict
if (FAILURES.length) {
  console.log(`\nFAIL fork-trap (${FAILURES.length} failures of ${checks} checks)`);
  process.exit(1);
}
console.log(`\nPASS fork-trap (${checks} OK: judge-fix forks diverge/reproduce independently with seeded traps never re-dispatched, CLI fork drives, clock reconstructed from replayed sleep/cron/clock, hostile refusals named with nothing enqueued, divergence guard fails named, fork at 0/end and fork-of-fork, stranded fork repaired to queued)`);
