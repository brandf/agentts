#!/usr/bin/env bun
/**
 * Event-bus automations (backlog slice 11).
 *
 * `agentts automation add <name> --on done --run <wf>`: a run
 * lifecycle event starts the rule's workflow synchronously in
 * the process that emits it — no polling, no tick timeout.
 *
 *   A. Done starts the rule, cross-shift: rule added in one
 *      process, source submitted in another, driven in a third
 *      — the triggered run executes in the SAME queue-run pass,
 *      input placeholders substituted, provenance on query,
 *      fireCount/journal named.
 *   B. Chain: done -> B, B done -> C, one drive, order proven
 *      by the counter log; owner inherited, launchedBy names
 *      the rule.
 *   C. Failed / cancelled / gate-held events each start their
 *      rule; a held source's follow-up runs while it is held.
 *   D. Hostile rule creation refused named, nothing written:
 *      unknown/worker-pool event, bad/duplicate name, missing
 *      workflow, unknown placeholder, duplicated flag, missing
 *      flag value, empty match.
 *   E. No retro-fire (rule added after done), disabled rule
 *      never fires, enable re-arms, remove/unknown-remove.
 *   F. Self-triggering rule depth-caps at 8 (9 runs total,
 *      named in the last journal); re-driving delivers no
 *      duplicate; a pre-created runId collision fails named
 *      without touching the source outcome.
 *   G. A firing failure (input the action refuses) never fails
 *      the source: source done, no triggered run, lastError +
 *      journal name it.
 *   H. Corrupt rule store: lifecycle still completes, firing
 *      failure named, list/add refuse named without overwriting.
 *   I. Run-submitted fires at submit time (triggered run queued
 *      before any drive), then one drive runs both.
 *
 * Every leg uses fresh CLI processes over a state dir, so
 * cross-shift is by construction.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-automations.ts
 *   (run.sh sets DURABLETS_HOST and runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";

const WORKDIR = process.env.AUTOMATIONS_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "automations-"));
fs.mkdirSync(WORKDIR, { recursive: true });

const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-automation.ts");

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
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").trim().split("\n").filter(Boolean) : [];
}
function inputFor(stateDir: string, mode: string, label: string, note?: string): string {
  return JSON.stringify({
    counterFile: path.join(stateDir, "counter.txt"),
    mode,
    label,
    ...(note !== undefined ? { note } : {}),
  });
}
function submit(stateDir: string, runId: string, mode: string, label: string, extra: string[] = []) {
  return cli([
    "run", WORKFLOW, "--run-id", runId, "--adapter", "direct",
    "--input", inputFor(stateDir, mode, label),
    "--state-dir", stateDir, ...extra,
  ]);
}
function drive(stateDir: string) {
  return cli(["queue", "run", "--adapter", "direct", "--state-dir", stateDir]);
}
function addRule(stateDir: string, name: string, on: string, label: string, extra: string[] = []) {
  return cli([
    "automation", "add", name, "--on", on, "--run", WORKFLOW,
    "--input", inputFor(stateDir, "exec", label, "from {{runId}} via {{event}} status={{status}}"),
    "--state-dir", stateDir, ...extra,
  ]);
}
function listRules(stateDir: string): any[] {
  const r = cli(["automation", "list", "--json", "--state-dir", stateDir]);
  return r.rc === 0 ? JSON.parse(r.out) : [];
}
function journal(stateDir: string, runId: string): any[] {
  const p = path.join(stateDir, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
/** The deterministic triggered runId (automations.ts): readable
 * rule+source plus a hash of the full event identity. Replicated
 * here so a chain rule can match the triggered run before it
 * exists — which also pins the determinism. */
function triggeredId(rule: string, event: string, sourceRunId: string): string {
  const hash = crypto.createHash("sha256")
    .update(JSON.stringify([rule, event, sourceRunId, null]))
    .digest("hex").slice(0, 12);
  const readable = `auto-${rule}-${sourceRunId}`.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 96);
  return `${readable}-${hash}`;
}

// ---------------------------------------------------------------- A. done starts rule, cross-shift, same pass
{
  const sd = stateDirFor("a-done");
  const add = addRule(sd, "after-done", "done", "follow", ["--match-workflow", "workflow-automation.ts", "--match-run-id", "src-a"]);
  check(add.rc === 0 && add.out.includes("workflow-completed") && add.out.includes("no polling"),
    `A OK: rule added with done alias stored canonical (${add.rc} ${add.err.trim()})`);
  const sub = submit(sd, "src-a", "exec", "source");
  check(sub.rc === 0 && queueEntries(sd).length === 1,
    `A OK: source submitted, rule not fired before done (${sub.rc})`);
  const d = drive(sd);
  const tid = triggeredId("after-done", "workflow-completed", "src-a");
  check(d.rc === 0 && log(sd).join(",") === "source,follow" &&
    latestEntry(sd, "src-a")?.status === "done" && latestEntry(sd, tid)?.status === "done",
    `A OK: done event started follow-up in same queue-run pass, no second drive (log=${log(sd)} ${d.err.trim().slice(0, 200)})`);
  const q = cli(["query", tid, "--state-dir", sd]);
  const query = q.rc === 0 ? JSON.parse(q.out) : {};
  check(query.automation?.rule === "after-done" && query.automation?.event === "workflow-completed" &&
    query.automation?.sourceRunId === "src-a" && query.automation?.depth === 1,
    `A OK: query carries automation provenance cross-process (${q.out.trim().slice(0, 200)})`);
  const res = cli(["result", tid, "--state-dir", sd]);
  check(res.rc === 0 && res.out.includes("from src-a via workflow-completed status=done"),
    `A OK: input placeholders substituted from the event (${res.out.trim().slice(0, 200)})`);
  const rules = listRules(sd);
  check(rules.length === 1 && rules[0].fireCount === 1 && rules[0].lastTriggeredRunId === tid &&
    journal(sd, "src-a").some((e) => e.event === "automation-fired" && e.triggeredRunId === tid),
    `A OK: fireCount + lastTriggeredRunId + source journal automation-fired`);
  const again = drive(sd);
  check(again.rc === 0 && log(sd).join(",") === "source,follow" && listRules(sd)[0].fireCount === 1,
    `A OK: re-drive delivers no duplicate firing`);
}

// ---------------------------------------------------------------- B. chain in one drive
{
  const sd = stateDirFor("b-chain");
  const bId = triggeredId("step1", "workflow-completed", "chain-a");
  check(addRule(sd, "step1", "done", "B", ["--match-run-id", "chain-a"]).rc === 0 &&
    addRule(sd, "step2", "done", "C", ["--match-run-id", bId]).rc === 0,
    `B OK: chain rules added (step2 matches deterministic triggered id ${bId})`);
  submit(sd, "chain-a", "exec", "A", ["--owner", "lead-x"]);
  const d = drive(sd);
  const cId = triggeredId("step2", "workflow-completed", bId);
  check(d.rc === 0 && log(sd).join(",") === "A,B,C" &&
    latestEntry(sd, cId)?.status === "done" && latestEntry(sd, cId)?.automation?.depth === 2,
    `B OK: A done -> B done -> C in one drive, depth 2 (log=${log(sd)})`);
  check(latestEntry(sd, bId)?.owner === "lead-x" &&
    latestEntry(sd, bId)?.launchedBy === "automation:step1",
    `B OK: triggered run inherits owner, launchedBy names the rule`);
}

// ---------------------------------------------------------------- C. failed / cancelled / gate-held
{
  const sd = stateDirFor("c-events");
  addRule(sd, "on-fail", "failed", "after-fail", ["--match-run-id", "fail-src"]);
  addRule(sd, "on-cancel", "cancelled", "after-cancel", ["--match-run-id", "cancel-src"]);
  addRule(sd, "on-held", "held", "after-held", ["--match-run-id", "held-src"]);
  submit(sd, "fail-src", "fail", "boom");
  submit(sd, "cancel-src", "exec", "never");
  submit(sd, "held-src", "gate", "gated");
  const cancel = cli(["cancel", "cancel-src", "--state-dir", sd]);
  const cancelTid = triggeredId("on-cancel", "run-cancelled", "cancel-src");
  check(cancel.rc === 0 && latestEntry(sd, cancelTid)?.status === "queued",
    `C OK: cancel event queued its follow-up at cancel time (${cancel.rc} ${cancel.err.trim().slice(0, 160)})`);
  const d = drive(sd);
  check(d.rc === 1 && latestEntry(sd, "fail-src")?.status === "failed" &&
    latestEntry(sd, triggeredId("on-fail", "workflow-failed", "fail-src"))?.status === "done" &&
    latestEntry(sd, cancelTid)?.status === "done" &&
    !log(sd).includes("never"),
    `C OK: failed + cancelled follow-ups ran, cancelled source never executed (log=${log(sd)} fail=${latestEntry(sd, "fail-src")?.status} failTid=${latestEntry(sd, triggeredId("on-fail", "workflow-failed", "fail-src"))?.status} cancelTid=${latestEntry(sd, cancelTid)?.status} d=${d.rc} ${d.err.trim().slice(0, 160)})`);
  check(latestEntry(sd, "held-src")?.status === "held" &&
    latestEntry(sd, triggeredId("on-held", "gate-held", "held-src"))?.status === "done" &&
    log(sd).includes("after-held") && !log(sd).includes("gated"),
    `C OK: gate-held follow-up ran while source held (log=${log(sd)})`);
  const sig = cli(["signal", "held-src", "proceed", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  const d2 = drive(sd);
  check(sig.rc === 0 && latestEntry(sd, "held-src")?.status === "done" &&
    log(sd).filter((l) => l === "after-held").length === 1,
    `C OK: held source completes after signal, held rule fired exactly once (log=${log(sd)} sig=${sig.rc} ${sig.err.trim().slice(0, 160)} held=${latestEntry(sd, "held-src")?.status} d2=${d2.rc})`);
}

// ---------------------------------------------------------------- D. hostile creation
{
  const sd = stateDirFor("d-hostile");
  const good = addRule(sd, "good", "done", "x");
  const cases: Array<[string, string[]]> = [
    ["worker-pool event", ["automation", "add", "r1", "--on", "job-completed", "--run", WORKFLOW, "--state-dir", sd]],
    ["unknown event", ["automation", "add", "r2", "--on", "exploded", "--run", WORKFLOW, "--state-dir", sd]],
    ["bad name", ["automation", "add", "9bad name", "--on", "done", "--run", WORKFLOW, "--state-dir", sd]],
    ["duplicate name", ["automation", "add", "good", "--on", "done", "--run", WORKFLOW, "--state-dir", sd]],
    ["missing workflow", ["automation", "add", "r3", "--on", "done", "--run", path.join(sd, "nope.ts"), "--state-dir", sd]],
    ["unknown placeholder", ["automation", "add", "r4", "--on", "done", "--run", WORKFLOW, "--input", JSON.stringify({ note: "{{runid}}" }), "--state-dir", sd]],
    ["duplicated flag", ["automation", "add", "r5", "--on", "done", "--on", "failed", "--run", WORKFLOW, "--state-dir", sd]],
    ["missing flag value", ["automation", "add", "r6", "--on", "--run", WORKFLOW, "--state-dir", sd]],
    ["empty match", ["automation", "add", "r7", "--on", "done", "--run", WORKFLOW, "--match-run-id", "  ", "--state-dir", sd]],
    ["bad input json", ["automation", "add", "r8", "--on", "done", "--run", WORKFLOW, "--input", "{nope", "--state-dir", sd]],
    ["unknown subcommand", ["automation", "explode", "--state-dir", sd]],
  ];
  let allRefused = good.rc === 0;
  for (const [label, args] of cases) {
    const r = cli(args);
    if (r.rc === 0 || !/refused/i.test(r.err)) {
      allRefused = false;
      console.log(`  hostile case ${label}: rc=${r.rc} err=${r.err.trim().slice(0, 160)}`);
    }
  }
  check(allRefused && listRules(sd).length === 1 && listRules(sd)[0].name === "good",
    `D OK: ${cases.length} hostile creations refused named, store unchanged`);
}

// ---------------------------------------------------------------- E. no retro-fire / disable / enable / remove
{
  const sd = stateDirFor("e-lifecycle");
  submit(sd, "early", "exec", "early");
  drive(sd);
  addRule(sd, "late", "done", "late-follow", ["--match-run-id", "early"]);
  const d = drive(sd);
  check(d.rc === 0 && log(sd).join(",") === "early" && listRules(sd)[0].fireCount === 0,
    `E OK: rule added after done does not retro-fire`);
  addRule(sd, "toggle-off", "done", "off-follow", ["--match-run-id", "t1"]);
  const dis = cli(["automation", "disable", "toggle-off", "--state-dir", sd]);
  submit(sd, "t1", "exec", "t1");
  drive(sd);
  check(dis.rc === 0 && !log(sd).includes("off-follow"),
    `E OK: disabled rule never fires (log=${log(sd)})`);
  addRule(sd, "toggle-on", "done", "on-follow", ["--match-run-id", "t2"]);
  cli(["automation", "disable", "toggle-on", "--state-dir", sd]);
  const en = cli(["automation", "enable", "toggle-on", "--state-dir", sd]);
  submit(sd, "t2", "exec", "t2");
  drive(sd);
  check(en.rc === 0 && log(sd).includes("on-follow"),
    `E OK: re-enabled rule fires on the next done event (log=${log(sd)})`);
  const rm = cli(["automation", "remove", "toggle-on", "--state-dir", sd]);
  const rmUnknown = cli(["automation", "remove", "toggle-on", "--state-dir", sd]);
  check(rm.rc === 0 && rmUnknown.rc !== 0 && /refused/i.test(rmUnknown.err) &&
    !listRules(sd).some((r) => r.name === "toggle-on"),
    `E OK: remove works, unknown remove refused named`);
}

// ---------------------------------------------------------------- F. depth cap + collision
{
  const sd = stateDirFor("f-loop");
  addRule(sd, "loop", "done", "loop-run", ["--match-workflow", "workflow-automation.ts"]);
  submit(sd, "loop-src", "exec", "loop-run");
  const d = drive(sd);
  const entries = queueEntries(sd);
  const deepest = entries.filter((e) => e.automation).sort((a, b) => b.automation.depth - a.automation.depth)[0];
  check(d.rc === 0 && entries.length === 9 && log(sd).length === 9 &&
    deepest?.automation?.depth === 8 && listRules(sd)[0].fireCount === 8,
    `F OK: self-triggering rule depth-capped at 8 (runs=${entries.length} log=${log(sd).length})`);
  check(journal(sd, deepest.runId).some((e) => e.event === "automation-failed" && /depth cap/.test(e.error ?? "")),
    `F OK: depth cap named in deepest run journal`);
  const again = drive(sd);
  check(again.rc === 0 && queueEntries(sd).length === 9 && log(sd).length === 9,
    `F OK: re-drive after cap starts nothing more`);
}
{
  const sd = stateDirFor("f-collision");
  addRule(sd, "collide", "done", "follow", ["--match-run-id", "col-src"]);
  const tid = triggeredId("collide", "workflow-completed", "col-src");
  submit(sd, tid, "exec", "squatter");
  submit(sd, "col-src", "exec", "source");
  const d = drive(sd);
  check(d.rc === 0 && latestEntry(sd, "col-src")?.status === "done" &&
    !log(sd).includes("follow") &&
    journal(sd, "col-src").some((e) => e.event === "automation-failed" && /already exists/.test(e.error ?? "")),
    `F OK: pre-created triggered runId collision fails named, source still done (log=${log(sd)})`);
}

// ---------------------------------------------------------------- G. firing failure never fails source
{
  const sd = stateDirFor("g-fire-fail");
  const bad = cli([
    "automation", "add", "bad-input", "--on", "done", "--run", WORKFLOW,
    "--input", JSON.stringify({ counterFile: path.join(sd, "counter.txt"), mode: "exec" }),
    "--match-run-id", "g-src", "--state-dir", sd,
  ]);
  submit(sd, "g-src", "exec", "source");
  const d = drive(sd);
  const rule = listRules(sd)[0];
  check(bad.rc === 0 && d.rc === 0 && latestEntry(sd, "g-src")?.status === "done" &&
    queueEntries(sd).length === 1 && rule.fireCount === 0 && typeof rule.lastError === "string" &&
    journal(sd, "g-src").some((e) => e.event === "automation-failed"),
    `G OK: action input refused at fire time named in lastError+journal, source done (lastError=${String(rule.lastError).slice(0, 120)})`);
}

// ---------------------------------------------------------------- H. corrupt store
{
  const sd = stateDirFor("h-corrupt");
  addRule(sd, "victim", "done", "follow");
  fs.writeFileSync(path.join(sd, "automations.json"), "{corrupt");
  submit(sd, "h-src", "exec", "source");
  const d = drive(sd);
  const list = cli(["automation", "list", "--state-dir", sd]);
  const add = addRule(sd, "another", "done", "x");
  check(d.rc === 0 && latestEntry(sd, "h-src")?.status === "done" &&
    /automation/.test(d.err) && list.rc !== 0 && /corrupt/.test(list.err) &&
    add.rc !== 0 && fs.readFileSync(path.join(sd, "automations.json"), "utf8") === "{corrupt",
    `H OK: corrupt store named, lifecycle completes, list/add refuse without overwriting`);
}

// ---------------------------------------------------------------- I. run-submitted fires at submit
{
  const sd = stateDirFor("i-submitted");
  addRule(sd, "on-submit", "submitted", "follow", ["--match-run-id", "sub-src"]);
  const sub = submit(sd, "sub-src", "exec", "source");
  const tid = triggeredId("on-submit", "run-submitted", "sub-src");
  check(sub.rc === 0 && latestEntry(sd, tid)?.status === "queued" && log(sd).length === 0,
    `I OK: run-submitted queued follow-up at submit time, before any drive`);
  const d = drive(sd);
  check(d.rc === 0 && log(sd).join(",") === "source,follow" &&
    latestEntry(sd, tid)?.status === "done",
    `I OK: one drive runs source + submitted-triggered follow-up (log=${log(sd)})`);
}

console.log(
  FAILURES.length === 0
    ? `PASS test-automations (${checks} checks)`
    : `FAIL test-automations (${FAILURES.length}/${checks} failed)`,
);
process.exit(FAILURES.length === 0 ? 0 : 1);
