#!/usr/bin/env bun
/**
 * Replay/eval (backlog slice 6, Dec 22, 2026): re-execute a settled
 * recorded run against a new prompt / model / code and score the
 * diff — `agentts replay <runId> [--workflow PATH] [--adapter NAME]
 * [--as ID]` + `agentts replay diff <runId> <replayId>` /
 * Host.replayRun + Host.replayDiff. The replay is fork-at-0 without
 * the seed: same input, every trap dispatched fresh, either the
 * source's frozen workflow + trap pin (identical code) or a newly
 * frozen workflow validated on the submit path. The diff is pure
 * journal + queue derivation (root + combinator branches + child
 * runs, aligned by branch path + ordinal), so a fresh process
 * scores identically (cross-shift).
 *
 * What this proves:
 *   A. Identical replay reproduces the recorded trap sequence:
 *      same types + arg hashes in order, diff identical, score 1,
 *      output same, source journal byte-identical; a diff before
 *      the replay drives names every trap missing-in-replay and
 *      never reads identical.
 *   B. New model (different canned decide answer): trap 0
 *      answer-changed named as first divergence, sleep same,
 *      output changed, score 1/2.
 *   C. New prompt/code (--workflow v2): workflowChanged, trap 0
 *      and trap 1 arg-changed, trap 2 extra-in-replay, output
 *      changed, score 0; CLI diff exits 2 with the same JSON a
 *      fresh Host computes (cross-shift byte-identical diff).
 *   D. Failed recording: identical replay of a failed source
 *      scores identical (same failure); replaying it against the
 *      fixed v2 names status failed -> done and output
 *      replay-only.
 *   E. Branch traps: all() branch decides score by branch path +
 *      ordinal, recordedTraps counts branches, identical replay.
 *   F. CLI end to end in separate processes: run --wait, replay,
 *      queue run, replay diff exit 0 identical.
 *   G. Hostile refusals, all named, nothing enqueued: unknown
 *      source, unsettled (queued) source, duplicate replay id,
 *      invalid --as, missing --workflow file, input the new
 *      workflow's contract refuses, unknown --adapter; diff
 *      refusals: unknown replay, diff against a run that is not
 *      a replay of the source, diff of the source against itself;
 *      CLI: unknown source, --workflow without a value, diff
 *      missing an id.
 *   H. Replay-of-state-edit: a source edited while held at its
 *      gate replays IDENTICAL — the edit's patch is honored
 *      before the gate trap dispatches, the replayed workflow
 *      observes the edited document, and the diff names the
 *      edited fields as honored with final state matching.
 *      The same workflow unedited replays identical with no
 *      edits named. All CLI, separate processes (cross-shift).
 *   I. Divergence named: new code returning before the edited
 *      gate never reaches the edit — diff exits 2 naming the
 *      edit NOT honored with its fields; new code overwriting
 *      state after the gate diverges with the edit still named
 *      honored and the final-state difference attributed.
 *   J. Cross-shift kill: replay of an edited kill-mode source,
 *      driver SIGKILLed mid-exec after the edit was honored,
 *      restart finishes with exactly one honored-edit marker
 *      and an identical diff.
 *   K. Hostile recording: a forged state-edited event naming a
 *      secret key appended to the source journal refuses the
 *      replay named, nothing enqueued, no secret value echoed.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-replay-eval.ts
 *   (run.sh sets DURABLETS_HOST.) Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Host, HostRefusalError, trapArgHash } from "../src/host";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";

const WORKDIR = process.env.REPLAY_EVAL_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "replay-eval-"));
fs.mkdirSync(WORKDIR, { recursive: true });

const WF = path.join(ROOT, "tests", "workflows", "workflow-replay-eval.ts");
const WF_V2 = path.join(ROOT, "tests", "workflows", "workflow-replay-eval-v2.ts");
const WF_BAD = path.join(ROOT, "tests", "workflows", "workflow-replay-eval-badinput.ts");
const WF_BRANCHES = path.join(ROOT, "tests", "workflows", "workflow-replay-eval-branches.ts");
const WF_STATE_EDIT = path.join(ROOT, "tests", "workflows", "workflow-state-edit.ts");
const WF_EDIT_EARLY = path.join(ROOT, "tests", "workflows", "workflow-replay-state-edit-early.ts");
const WF_EDIT_OVERWRITE = path.join(ROOT, "tests", "workflows", "workflow-replay-state-edit-overwrite.ts");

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

/** Canned decide answering one fixed choice, counting dispatches. */
function fixedDecide(choice: string): { fn: any; count: () => number } {
  let n = 0;
  return {
    fn: () => {
      n++;
      return { value: { choice, confidence: 0.9 } };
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

function cliAsync(args: string[]) {
  const p = spawn(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
    detached: true,
  });
  let out = "";
  let err = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (err += d));
  const done = new Promise<{ rc: number; out: string; err: string }>((resolve) => {
    p.on("close", (rc) => resolve({ rc: rc ?? 1, out, err }));
  });
  return { done, pid: p.pid ?? -1 };
}

function parseJson(text: string): any {
  try { return JSON.parse(text); } catch { return null; }
}

function counterLines(sd: string): string[] {
  const p = path.join(sd, "counter.txt");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
}

function queueStatus(sd: string, runId: string): string | undefined {
  const q = JSON.parse(fs.readFileSync(path.join(sd, "queue.json"), "utf8"));
  const entries = (Array.isArray(q) ? q : q.entries).filter((e: any) => e.runId === runId);
  return entries[entries.length - 1]?.status;
}

async function refusal(fn: () => unknown): Promise<string> {
  try {
    await fn();
    return "";
  } catch (e) {
    return e instanceof HostRefusalError ? e.message : `WRONG ERROR TYPE: ${e}`;
  }
}

function trapSequence(host: Host, runId: string): string[] {
  return host
    .journal(runId)
    .filter((e) => e.event === "trap")
    .map((e) => `${e.ordinal}:${e.type}:${trapArgHash(e.arg)}`);
}

// ---------------------------------------------------------------- A/B/C. identical, model, prompt/code
{
  const sd = stateDirFor("main");
  const host = new Host({ stateDir: sd });
  host.setCanned("decide", fixedDecide("revise").fn);
  host.submit(WF, { runId: "eval-src", input: { word: "hello", fail: false } });
  await host.runQueue();
  const srcRes = host.result("eval-src");
  check(srcRes.status === "done" && (srcRes.output as any)?.echoed === "hello",
    `A SOURCE OK: recorded run done (got ${srcRes.status} ${JSON.stringify(srcRes.output)})`);
  const srcSeq = trapSequence(host, "eval-src");
  check(srcSeq.length === 2 && srcSeq[0].includes(":decide:") && srcSeq[1].includes(":sleep:"),
    `A SEQUENCE OK: recorded sequence is decide,sleep (got ${srcSeq.join(" ")})`);
  const srcJournalHash = createHash("sha256").update(fs.readFileSync(host.journalPath("eval-src"))).digest("hex");

  const replay = await host.replayRun("eval-src");
  check(replay.runId === "eval-src-replay" && replay.replayOf.runId === "eval-src" &&
    replay.workflowChanged === false && replay.recordedTraps === 2 && replay.status === "queued",
    `A REPLAY OK: default replay queued, recorded code, 2 recorded traps (got ${JSON.stringify(replay)})`);
  const entry = host.readQueue().find((e) => e.runId === "eval-src-replay");
  check(entry?.replayOf?.runId === "eval-src" && (entry?.input as any)?.word === "hello",
    "A PROVENANCE OK: queue entry carries replayOf + the recorded input");

  const early = host.replayDiff("eval-src", "eval-src-replay");
  check(!early.identical && early.score.trapScore === 0 &&
    early.traps.every((t) => t.kind === "missing-in-replay") && early.replayStatus === "pending",
    `A EARLY DIFF OK: diff before drive names every trap missing, never identical (got ${early.summary})`);

  const host2 = new Host({ stateDir: sd });
  const d2 = fixedDecide("revise");
  host2.setCanned("decide", d2.fn);
  await host2.runQueue();
  check(host2.result("eval-src-replay").status === "done" && d2.count() === 1,
    "A DRIVE OK: fresh Host drove the replay, decide dispatched fresh exactly once");
  check(JSON.stringify(trapSequence(host2, "eval-src-replay")) === JSON.stringify(srcSeq),
    "A REPRODUCES OK: replay trap sequence (ordinal:type:argHash) identical to the recording");
  const diff = host2.replayDiff("eval-src", "eval-src-replay");
  check(diff.identical && diff.score.trapScore === 1 && diff.score.matchedTraps === 2 &&
    diff.firstDivergence === null && diff.output.kind === "same" && diff.statusMatch,
    `A IDENTICAL OK: diff identical, score 1, output same (got ${diff.summary})`);
  check(createHash("sha256").update(fs.readFileSync(host.journalPath("eval-src"))).digest("hex") === srcJournalHash,
    "A SOURCE UNTOUCHED OK: source journal byte-identical after replay + diff");

  // B. New model: same code, different decide answer.
  await host2.replayRun("eval-src", { as: "eval-keep" });
  const host3 = new Host({ stateDir: sd });
  host3.setCanned("decide", fixedDecide("keep").fn);
  await host3.runQueue();
  const keepDiff = host3.replayDiff("eval-src", "eval-keep");
  check(!keepDiff.identical && keepDiff.firstDivergence?.key === "trap-0" &&
    keepDiff.firstDivergence?.kind === "answer-changed" &&
    keepDiff.traps[1].kind === "same" && keepDiff.output.kind === "changed" &&
    keepDiff.score.trapScore === 0.5,
    `B MODEL OK: answer-changed at trap 0 named first, sleep same, output changed, score 0.5 (got ${keepDiff.summary})`);

  // C. New prompt/code: v2 workflow.
  const v2 = await host3.replayRun("eval-src", { as: "eval-v2", workflowPath: WF_V2 });
  check(v2.workflowChanged === true && v2.workflowPath === WF_V2,
    `C WORKFLOW OK: v2 replay froze new code, workflowChanged named (got ${JSON.stringify(v2)})`);
  const host4 = new Host({ stateDir: sd });
  host4.setCanned("decide", fixedDecide("revise").fn);
  await host4.runQueue();
  check(host4.result("eval-v2").status === "done" &&
    (host4.result("eval-v2").output as any)?.echoed === "v2-hello",
    "C DRIVE OK: v2 replay completed with the new echoed word");
  const v2Diff = host4.replayDiff("eval-src", "eval-v2");
  check(!v2Diff.identical && v2Diff.workflowChanged &&
    v2Diff.traps.map((t) => t.kind).join(",") === "arg-changed,arg-changed,extra-in-replay" &&
    v2Diff.firstDivergence?.key === "trap-0" && v2Diff.score.trapScore === 0 &&
    v2Diff.output.kind === "changed",
    `C DIFF OK: prompt arg-changed, sleep arg-changed, gate extra, score 0 (got ${v2Diff.summary})`);

  // Cross-shift: a fresh CLI process scores byte-identically, exit 2.
  const cliDiff = cli(["replay", "diff", "eval-src", "eval-v2", "--state-dir", sd]);
  let cliJson: any = null;
  try { cliJson = JSON.parse(cliDiff.out); } catch { /* checked below */ }
  check(cliDiff.rc === 2 && cliJson?.identical === false &&
    JSON.stringify(cliJson) === JSON.stringify(JSON.parse(JSON.stringify(v2Diff))),
    `C CLI DIFF OK: CLI diff exit 2, JSON identical to a fresh Host's diff (rc ${cliDiff.rc})`);
  const cliSame = cli(["replay", "diff", "eval-src", "eval-src-replay", "--state-dir", sd]);
  check(cliSame.rc === 0 && cliSame.out.includes('"identical": true'),
    `C CLI IDENTICAL OK: CLI diff of the identical replay exits 0 (rc ${cliSame.rc})`);
}

// ---------------------------------------------------------------- D. failed recording
{
  const sd = stateDirFor("failed");
  const host = new Host({ stateDir: sd });
  host.setCanned("decide", fixedDecide("revise").fn);
  host.submit(WF, { runId: "fail-src", input: { word: "boom", fail: true } });
  await host.runQueue();
  check(host.result("fail-src").status === "failed", "D SOURCE OK: recorded run failed after its traps");

  await host.replayRun("fail-src", { as: "fail-replay" });
  const host2 = new Host({ stateDir: sd });
  host2.setCanned("decide", fixedDecide("revise").fn);
  await host2.runQueue();
  const sameFail = host2.replayDiff("fail-src", "fail-replay");
  check(sameFail.identical && sameFail.sourceStatus === "failed" && sameFail.replayStatus === "failed" &&
    sameFail.output.kind === "none" && sameFail.output.sourceErrorHash !== null &&
    sameFail.output.sourceErrorHash === sameFail.output.replayErrorHash,
    `D SAME FAILURE OK: identical replay of a failed recording scores identical (got ${sameFail.summary})`);

  await host2.replayRun("fail-src", { as: "fail-fixed", workflowPath: WF_V2 });
  const host3 = new Host({ stateDir: sd });
  host3.setCanned("decide", fixedDecide("revise").fn);
  await host3.runQueue();
  const fixed = host3.replayDiff("fail-src", "fail-fixed");
  check(!fixed.identical && !fixed.statusMatch && fixed.sourceStatus === "failed" &&
    fixed.replayStatus === "done" && fixed.output.kind === "replay-only" &&
    fixed.summary.includes("failed -> done"),
    `D FIXED OK: replay against the fix names status failed -> done, output replay-only (got ${fixed.summary})`);
}

// ---------------------------------------------------------------- E. branch traps
{
  const sd = stateDirFor("branches");
  const host = new Host({ stateDir: sd });
  host.setCanned("decide", fixedDecide("revise").fn);
  host.submit(WF_BRANCHES, { runId: "branch-src" });
  await host.runQueue();
  check(host.result("branch-src").status === "done" &&
    (host.result("branch-src").output as any)?.joined === "revise+revise",
    `E SOURCE OK: branch run done (got ${JSON.stringify(host.result("branch-src").output)})`);
  const replay = await host.replayRun("branch-src");
  check(replay.recordedTraps === 2,
    `E RECORDED OK: recordedTraps counts branch traps, not just root (got ${replay.recordedTraps})`);
  const host2 = new Host({ stateDir: sd });
  host2.setCanned("decide", fixedDecide("revise").fn);
  await host2.runQueue();
  const diff = host2.replayDiff("branch-src", "branch-src-replay");
  check(diff.identical && diff.traps.length === 2 &&
    diff.traps.every((t) => t.key.includes("branch-") && t.kind === "same"),
    `E BRANCH DIFF OK: branch traps scored by branch path + ordinal, identical (got ${diff.traps.map((t) => t.key).join(",")})`);
}

// ---------------------------------------------------------------- F. CLI end to end
{
  const sd = stateDirFor("cli");
  const run = cli(["run", WF, "--run-id", "cli-src", "--input", JSON.stringify({ word: "cli", fail: false }), "--wait", "--state-dir", sd]);
  check(run.rc === 0 && run.out.includes('"echoed": "cli"'),
    `F CLI RUN OK: recorded run via CLI (rc ${run.rc}, out ${run.out.slice(0, 120)})`);
  const replay = cli(["replay", "cli-src", "--state-dir", sd]);
  let replayJson: any = null;
  try { replayJson = JSON.parse(replay.out); } catch { /* checked below */ }
  check(replay.rc === 0 && replayJson?.runId === "cli-src-replay" && replayJson?.recordedTraps === 2,
    `F CLI REPLAY OK: agentts replay queued the default id (rc ${replay.rc})`);
  const drive = cli(["queue", "run", "--state-dir", sd]);
  check(drive.rc === 0, `F CLI DRIVE OK: queue run drove the replay (rc ${drive.rc})`);
  const diff = cli(["replay", "diff", "cli-src", "cli-src-replay", "--state-dir", sd]);
  check(diff.rc === 0 && diff.out.includes('"identical": true') && diff.out.includes('"trapScore": 1'),
    `F CLI DIFF OK: separate-process replay reproduced the recording, diff exit 0 (rc ${diff.rc})`);
  const v2 = cli(["replay", "cli-src", "--workflow", WF_V2, "--as", "cli-v2", "--state-dir", sd]);
  check(v2.rc === 0 && v2.out.includes('"workflowChanged":true'),
    `F CLI V2 OK: CLI replay --workflow froze new code (rc ${v2.rc})`);
  cli(["queue", "run", "--state-dir", sd]);
  const v2Diff = cli(["replay", "diff", "cli-src", "cli-v2", "--state-dir", sd]);
  check(v2Diff.rc === 2 && v2Diff.out.includes('"kind": "arg-changed"'),
    `F CLI V2 DIFF OK: CLI v2 diff exit 2 naming arg-changed (rc ${v2Diff.rc})`);
}

// ---------------------------------------------------------------- G. hostile refusals
{
  const sd = stateDirFor("main");
  const host = new Host({ stateDir: sd });
  const queueLen = () => host.readQueue().length;
  const before = queueLen();

  const unknown = await refusal(() => host.replayRun("no-such-run"));
  check(unknown.includes("no run no-such-run"), `G UNKNOWN OK: unknown source refused named (${unknown.slice(0, 80)})`);
  const dup = await refusal(() => host.replayRun("eval-src"));
  check(dup.includes("already exists"), "G DUP OK: second default replay refused named");
  const badAs = await refusal(() => host.replayRun("eval-src", { as: "a/b" }));
  check(badAs.includes("not a valid run id"), "G BAD AS OK: slash in --as refused named");
  const selfAs = await refusal(() => host.replayRun("eval-src", { as: "eval-src" }));
  check(selfAs.includes("source run itself") || selfAs.includes("already exists"),
    "G SELF OK: --as naming the source refused named");
  const missingWf = await refusal(() =>
    host.replayRun("eval-src", { as: "eval-missing-wf", workflowPath: path.join(sd, "nope.ts") }));
  check(missingWf.includes("does not exist"), `G MISSING WORKFLOW OK: missing --workflow refused named (${missingWf.slice(0, 90)})`);
  const badInput = await refusal(() =>
    host.replayRun("eval-src", { as: "eval-bad-input", workflowPath: WF_BAD }));
  check(badInput.includes("cannot replay") && badInput.includes("input"),
    `G BAD INPUT OK: input the new contract refuses is a named enqueue refusal (${badInput.slice(0, 110)})`);
  const badAdapter = await refusal(() =>
    host.replayRun("eval-src", { as: "eval-bad-adapter", adapter: "nope-xyz" }));
  check(badAdapter.includes("unknown adapter"), `G BAD ADAPTER OK: unknown --adapter refused named (${badAdapter.slice(0, 90)})`);
  check(queueLen() === before, `G NOTHING ENQUEUED OK: refusals enqueued nothing (queue ${before} -> ${queueLen()})`);
  check(!fs.existsSync(host.journalPath("eval-missing-wf")) && !fs.existsSync(host.journalPath("eval-bad-input")),
    "G NO JOURNAL OK: refusals wrote no journal");

  // Unsettled source: queued, never driven.
  const sd2 = stateDirFor("unsettled");
  const uh = new Host({ stateDir: sd2 });
  uh.submit(WF, { runId: "queued-src", input: { word: "x", fail: false } });
  const unsettled = await refusal(() => uh.replayRun("queued-src"));
  check(unsettled.includes("not settled") && uh.readQueue().length === 1,
    `G UNSETTLED OK: queued source refused named, nothing enqueued (${unsettled.slice(0, 90)})`);

  // Diff refusals: wrong golden is never scored.
  const diffUnknown = await refusal(() => host.replayDiff("eval-src", "no-such-replay"));
  check(diffUnknown.includes("no run no-such-replay"), "G DIFF UNKNOWN OK: unknown replay refused named");
  const diffWrong = await refusal(() => host.replayDiff("eval-src", "eval-keep"));
  check(diffWrong === "", "G DIFF RIGHT GOLDEN OK: a real replay of the source scores (control)");
  const diffSelf = await refusal(() => host.replayDiff("eval-src", "eval-src"));
  check(diffSelf.includes("not a replay of"), `G DIFF SELF OK: source vs itself refused named (${diffSelf.slice(0, 90)})`);
  const diffOther = await refusal(() => host.replayDiff("eval-keep", "eval-v2"));
  check(diffOther.includes("not a replay of") && diffOther.includes("eval-src"),
    `G DIFF WRONG GOLDEN OK: provenance mismatch refused naming the real source (${diffOther.slice(0, 110)})`);

  const cliUnknown = cli(["replay", "no-such-run", "--state-dir", sd]);
  check(cliUnknown.rc === 1 && cliUnknown.err.includes("REFUSED") && cliUnknown.err.includes("no run no-such-run"),
    `G CLI UNKNOWN OK: CLI unknown source refused named (rc ${cliUnknown.rc})`);
  const cliNoValue = cli(["replay", "eval-src", "--workflow", "--state-dir", sd]);
  check(cliNoValue.rc === 1 && cliNoValue.err.includes("--workflow needs a value"),
    `G CLI NO VALUE OK: --workflow without a value refused named (rc ${cliNoValue.rc})`);
  const cliDiffMissing = cli(["replay", "diff", "eval-src", "--state-dir", sd]);
  check(cliDiffMissing.rc === 1, `G CLI DIFF MISSING OK: diff missing an id exits 1 (rc ${cliDiffMissing.rc})`);
  check(queueLen() === before, "G CLI NOTHING OK: CLI refusals enqueued nothing");
}

// ---------------------------------------------------------------- H/I/J/K. replay-of-state-edit
{
  const sd = stateDirFor("state-edit");
  const submitState = (runId: string, mode: string, dir = sd) =>
    cli(["run", WF_STATE_EDIT, "--run-id", runId, "--adapter", "direct", "--gates", "hold",
      "--input", JSON.stringify({ mode, counterFile: path.join(dir, "counter.txt") }),
      "--state-dir", dir]);
  const driveHold = (dir = sd) =>
    cli(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", dir]);
  const resume = (runId: string, dir = sd) =>
    cli(["inbox", "resume", runId, JSON.stringify({ answer: "approve" }), "--state-dir", dir]);
  const resultOf = (runId: string, dir = sd) => parseJson(cli(["result", runId, "--state-dir", dir]).out);
  const diffOf = (src: string, rep: string, dir = sd) => {
    const r = cli(["replay", "diff", src, rep, "--state-dir", dir]);
    return { ...r, json: parseJson(r.out) };
  };

  // H. Edited source: replay honors the edit, identical, fields named.
  check(submitState("edit-src", "gate").rc === 0, "H SOURCE OK: state-edit gate run submitted");
  driveHold();
  check(queueStatus(sd, "edit-src") === "held", "H SOURCE OK: source held at its gate");
  const edit = cli(["state", "edit", "edit-src",
    JSON.stringify({ plan: "final", attempts: 2, note: null }), "--by", "eval-probe",
    "--state-dir", sd]);
  check(edit.rc === 2, `H EDIT OK: held state edited (rc ${edit.rc})`);
  resume("edit-src");
  driveHold();
  const srcRes = resultOf("edit-src");
  check(queueStatus(sd, "edit-src") === "done" && srcRes?.value === "observed-final",
    `H SOURCE DONE OK: recorded run observed the edit (${srcRes?.value})`);

  const replay = cli(["replay", "edit-src", "--state-dir", sd]);
  const replayJson = parseJson(replay.out);
  check(replay.rc === 0 && replayJson?.editedKeys?.join(",") === "attempts,note,plan" &&
      replayJson?.stateEdits?.length === 1 &&
      replayJson.stateEdits[0].applyBeforeTrapOrdinal === 1 &&
      replayJson.stateEdits[0].editedBy === "eval-probe",
    `H REPLAY OK: replay enqueue names the edited fields + apply point (got ${replay.out.slice(0, 200)})`);
  driveHold();
  check(queueStatus(sd, "edit-src-replay") === "held", "H REPLAY HELD OK: replay parks at the same gate");
  const replayState = parseJson(cli(["state", "edit-src-replay", "--state-dir", sd]).out);
  check(replayState?.state?.plan === "final" && replayState?.state?.attempts === 2 &&
      !("note" in (replayState?.state ?? {})) && replayState?.edits?.length === 1,
    `H HONORED AT GATE OK: replay state at the gate is the edited document (${JSON.stringify(replayState?.state)})`);
  resume("edit-src-replay");
  driveHold();
  const repRes = resultOf("edit-src-replay");
  check(queueStatus(sd, "edit-src-replay") === "done" && repRes?.value === "observed-final",
    `H OBSERVED OK: replayed workflow observed the edited state (${repRes?.value})`);
  const diff = diffOf("edit-src", "edit-src-replay");
  check(diff.rc === 0 && diff.json?.identical === true &&
      diff.json?.stateEdits?.honored === true &&
      diff.json?.stateEdits?.editedKeys?.join(",") === "attempts,note,plan" &&
      diff.json?.stateEdits?.stateMatch === true &&
      diff.json?.stateEdits?.edits?.[0]?.detail?.includes("honored") &&
      diff.json?.summary?.includes("recorded state edits honored (attempts, note, plan)"),
    `H IDENTICAL OK: edited replay identical, diff names edited fields honored (rc ${diff.rc} ${diff.json?.summary})`);
  const diffAgain = diffOf("edit-src", "edit-src-replay");
  check(diffAgain.rc === 0 && diffAgain.out === diff.out,
    "H CROSS-SHIFT OK: fresh-process diff byte-identical");

  // H control: unedited source replays identical, no edits named.
  submitState("plain-src", "gate");
  driveHold();
  resume("plain-src");
  driveHold();
  check(resultOf("plain-src")?.value === "observed-draft", "H PLAIN SOURCE OK: unedited run observed draft");
  const plainReplay = parseJson(cli(["replay", "plain-src", "--state-dir", sd]).out);
  check(plainReplay?.editedKeys?.length === 0 && plainReplay?.stateEdits?.length === 0,
    "H PLAIN REPLAY OK: no edited fields named for an unedited source");
  driveHold();
  resume("plain-src-replay");
  driveHold();
  const plainDiff = diffOf("plain-src", "plain-src-replay");
  check(plainDiff.rc === 0 && plainDiff.json?.identical === true &&
      plainDiff.json?.stateEdits?.editedKeys?.length === 0 &&
      plainDiff.json?.stateEdits?.stateMatch === true &&
      !plainDiff.json?.summary?.includes("state edits"),
    `H PLAIN IDENTICAL OK: without an edit the replay matches, nothing named (rc ${plainDiff.rc} ${plainDiff.json?.summary})`);

  // I. Divergence named: early-return new code never reaches the edit.
  const early = cli(["replay", "edit-src", "--workflow", WF_EDIT_EARLY, "--as", "edit-early", "--state-dir", sd]);
  check(early.rc === 0, `I EARLY REPLAY OK: early-return replay queued (rc ${early.rc})`);
  driveHold();
  check(queueStatus(sd, "edit-early") === "done" && resultOf("edit-early")?.value === "early-return",
    "I EARLY DONE OK: new code returned before the edited gate");
  const earlyDiff = diffOf("edit-src", "edit-early");
  check(earlyDiff.rc === 2 && earlyDiff.json?.identical === false &&
      earlyDiff.json?.stateEdits?.honored === false &&
      earlyDiff.json?.stateEdits?.edits?.[0]?.detail?.includes("NOT honored") &&
      earlyDiff.json?.stateEdits?.edits?.[0]?.detail?.includes("attempts, note, plan") &&
      earlyDiff.json?.summary?.includes("NOT honored") &&
      earlyDiff.json?.stateEdits?.stateMatch === false,
    `I NOT-HONORED NAMED OK: divergence attributed to the unreached edit with its fields (rc ${earlyDiff.rc} ${earlyDiff.json?.summary})`);

  // I. Divergence named: overwriting new code, edit honored then overwritten.
  const ow = cli(["replay", "edit-src", "--workflow", WF_EDIT_OVERWRITE, "--as", "edit-overwrite", "--state-dir", sd]);
  check(ow.rc === 0, `I OVERWRITE REPLAY OK: overwrite replay queued (rc ${ow.rc})`);
  driveHold();
  resume("edit-overwrite");
  driveHold();
  check(resultOf("edit-overwrite")?.value === "observed-v2",
    "I OVERWRITE DONE OK: new code overwrote the honored edit after the gate");
  const owDiff = diffOf("edit-src", "edit-overwrite");
  check(owDiff.rc === 2 && owDiff.json?.identical === false &&
      owDiff.json?.stateEdits?.honored === true &&
      owDiff.json?.stateEdits?.editedKeys?.join(",") === "attempts,note,plan" &&
      owDiff.json?.stateEdits?.stateMatch === false &&
      owDiff.json?.summary?.includes("recorded state edits honored (attempts, note, plan)") &&
      owDiff.json?.summary?.includes("final state documents differ"),
    `I OVERWRITE NAMED OK: divergence with edited fields named honored + final state differ (rc ${owDiff.rc} ${owDiff.json?.summary})`);

  // J. Cross-shift kill: honored edit survives a driver SIGKILL exactly once.
  const sdKill = stateDirFor("state-edit-kill");
  submitState("kill-src", "kill", sdKill);
  driveHold(sdKill);
  cli(["state", "edit", "kill-src", '{"plan":"kill-revised"}', "--by", "eval-probe", "--state-dir", sdKill]);
  resume("kill-src", sdKill);
  driveHold(sdKill);
  check(queueStatus(sdKill, "kill-src") === "done" &&
      JSON.parse(resultOf("kill-src", sdKill)?.stateJson ?? "{}").plan === "kill-revised",
    "J SOURCE OK: kill-mode source done observing its edit");
  check(cli(["replay", "kill-src", "--state-dir", sdKill]).rc === 0, "J REPLAY OK: replay queued");
  driveHold(sdKill);
  check(queueStatus(sdKill, "kill-src-replay") === "held", "J REPLAY HELD OK: replay parks at the gate, edit honored");
  resume("kill-src-replay", sdKill);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sdKill]);
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline &&
      counterLines(sdKill).filter((l) => l === "observed-kill-revised").length < 2) {
    await Bun.sleep(50);
  }
  check(counterLines(sdKill).filter((l) => l === "observed-kill-revised").length === 2,
    `J IN FLIGHT OK: replay slow exec observing the honored edit (counter=${counterLines(sdKill).join(",")})`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  driveHold(sdKill);
  const killJournal = fs.readFileSync(
    path.join(sdKill, "journals", "kill-src-replay.journal"), "utf8");
  const markers = killJournal.split("\n").filter((l) => l.includes("replayedStateEdit")).length;
  check(queueStatus(sdKill, "kill-src-replay") === "done" && markers === 1 &&
      JSON.parse(resultOf("kill-src-replay", sdKill)?.stateJson ?? "{}").plan === "kill-revised",
    `J KILL OK: restart finishes, exactly one honored-edit marker, edited state observed (markers ${markers})`);
  const killDiff = diffOf("kill-src", "kill-src-replay", sdKill);
  check(killDiff.rc === 0 && killDiff.json?.identical === true &&
      killDiff.json?.stateEdits?.honored === true &&
      killDiff.json?.stateEdits?.editedKeys?.join(",") === "plan",
    `J IDENTICAL OK: post-kill diff identical naming the honored field (rc ${killDiff.rc} ${killDiff.json?.summary})`);

  // K. Hostile recording: forged secret-named edit refuses the replay.
  const srcJournal = path.join(sd, "journals", "edit-src.journal");
  fs.appendFileSync(srcJournal, JSON.stringify({
    event: "state-edited", runId: "edit-src", editedBy: "forger",
    diff: { apiToken: { before: null, after: "hunter2" } },
    state: { plan: "final", attempts: 2, apiToken: "hunter2" },
    wallTs: new Date().toISOString(),
  }) + "\n");
  const queueBefore = JSON.parse(fs.readFileSync(path.join(sd, "queue.json"), "utf8"));
  const forged = cli(["replay", "edit-src", "--as", "edit-forged", "--state-dir", sd]);
  const queueAfter = JSON.parse(fs.readFileSync(path.join(sd, "queue.json"), "utf8"));
  check(forged.rc === 1 && forged.err.includes("REFUSED") &&
      forged.err.includes("recorded state edit #1") &&
      forged.err.includes("apiToken") && !forged.err.includes("hunter2") &&
      JSON.stringify(queueAfter).length === JSON.stringify(queueBefore).length &&
      !fs.existsSync(path.join(sd, "journals", "edit-forged.journal")),
    `K FORGED OK: secret-named recorded edit refused named, nothing enqueued, no secret echoed (rc ${forged.rc} ${forged.err.trim().slice(0, 140)})`);
}

// ---------------------------------------------------------------- verdict
if (FAILURES.length) {
  console.log(`\nFAIL replay-eval (${FAILURES.length} failures of ${checks} checks)`);
  process.exit(1);
}
console.log(`\nPASS replay-eval (${checks} OK: identical replay reproduces the recorded trap sequence with score 1, new-model answer-changed and new-prompt/code arg-changed + extra named with first divergence, failed recording replays identical and against the fix names status/output, branch traps scored by path, CLI replay/diff exit 0/2 cross-process with byte-identical diff, hostile refusals named with nothing enqueued, recorded held-state edits honored so an edited source replays identical with edited fields named and an unedited source matches unnamed, unreached/overwritten edits diverge named, SIGKILL cross-shift exactly one honored-edit marker, forged secret-named recorded edit refused named)`);
