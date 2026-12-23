#!/usr/bin/env bun
/**
 * Eval harness trap (PM sequence 2026-12-23b slice 3).
 *   A. Pass: weighted rubric scores, eval-scored journaled
 *      with per-criterion scores, timeline plain words.
 *   B. Below threshold parks held named with scores; inbox
 *      lists override/fail; wrong answer refused named
 *      nothing queued; override resumes passed:false
 *      overridden:true; separate run fail answer throws
 *      EvalBelowThreshold named.
 *   C. onFail throw: immediate named throw, eval-failed.
 *   D. Hostile: empty rubric/bad threshold/bad regex/dup
 *      criterion/secret output/direct unknown kind refused
 *      named EvalRefusal, clean eval after works.
 *   E. Cross-shift: park, fresh-process override, then
 *      driver SIGKILLed in slow exec; restart completes
 *      exactly once, override journaled once.
 *   F. Mock leg.
 *   EVAL_HARNESS_WORKDIR=<dir> bun tests/test-eval-harness.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-eval-harness.ts");
const WORKDIR = process.env.EVAL_HARNESS_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "eval-harness-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const FAILURES: string[] = [];
let checks = 0;
function check(cond: boolean, msg: string): void {
  checks++;
  if (cond) console.log(msg);
  else { console.log(`FAIL: ${msg}`); FAILURES.push(msg); }
}
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);
function cli(args: string[]): { rc: number; out: string; err: string } {
  const env = { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" };
  delete env.AGENTTS_NAMESPACE; delete env.AGENTTS_NAMESPACE_TOKEN;
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], { encoding: "utf8", env });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
function cliAsync(args: string[]) {
  const env = { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" };
  delete env.AGENTTS_NAMESPACE;
  const p = spawn(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], { env, detached: true });
  let out = "", err = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
  const done = new Promise<{ rc: number; out: string; err: string }>((resolve) =>
    p.on("close", (rc) => resolve({ rc: rc ?? 1, out, err })));
  return { done, pid: p.pid ?? -1 };
}
function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name); fs.mkdirSync(d, { recursive: true }); return d;
}
function counter(sd: string): string[] {
  const p = path.join(sd, "counter.txt");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
}
function submit(sd: string, runId: string, mode: string, opts: { adapter?: string; namespace?: string } = {}) {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", opts.adapter ?? "direct",
    "--gates", "hold", "--input", JSON.stringify({ mode, counterFile: path.join(sd, "counter.txt"), label: runId }),
    ...(opts.namespace ? ["--namespace", opts.namespace] : []), "--state-dir", sd]);
}
function drive(sd: string, opts: { adapter?: string; namespace?: string } = {}) {
  return cli(["queue", "run", "--adapter", opts.adapter ?? "direct", "--gates", "hold",
    ...(opts.namespace ? ["--namespace", opts.namespace] : []), "--state-dir", sd]);
}
function result(sd: string, runId: string, namespace?: string): any {
  const r = cli(["result", runId, ...(namespace ? ["--namespace", namespace] : []), "--state-dir", sd]);
  try { return JSON.parse(r.out); } catch { return { __raw: r.out, __err: r.err, __rc: r.rc }; }
}
function queueStatus(sd: string, runId: string): string | undefined {
  const q = JSON.parse(fs.readFileSync(path.join(sd, "queue.json"), "utf8"));
  const entries = (Array.isArray(q) ? q : q.entries).filter((e: any) => e.runId === runId);
  return entries[entries.length - 1]?.status;
}
function journalEvents(sd: string, runId: string): any[] {
  const p = path.join(sd, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (cond()) return true; await sleep(50); }
  check(false, `timeout waiting for: ${what}`); return false;
}
function runMode(sd: string, runId: string, mode: string, opts: { adapter?: string; namespace?: string } = {}) {
  const s = submit(sd, runId, mode, opts);
  const d = drive(sd, opts);
  return { result: result(sd, runId, opts.namespace), err: `${s.err} ${d.err}`.trim() };
}


// ---------------------------------------------------------------- A. pass
{
  const sd = stateDirFor("pass");
  const r = runMode(sd, "eval-a1", "pass");
  check(queueStatus(sd, "eval-a1") === "done" &&
    r.result?.value === "pass:1:true:false:mentions-mitochondria=1,has-confidence=1,no-hedging=1",
    `A OK: weighted rubric passes with per-criterion scores (${r.result?.value} ${r.err.slice(0, 150)})`);
  const ev = journalEvents(sd, "eval-a1").filter((e) => e.event === "eval-scored");
  check(ev.length === 1 && ev[0].score === 1 && ev[0].scores.length === 3 &&
    typeof ev[0].outputHash === "string" && !JSON.stringify(ev[0]).includes("powerhouse"),
    `A OK: eval-scored journaled scores + output hash only`);
  const tl = cli(["timeline", "eval-a1", "--state-dir", sd]);
  check(tl.out.includes("eval passed"), `A OK: timeline names eval pass`);
}

// ---------------------------------------------------------------- B. park override/fail
{
  const sd = stateDirFor("park");
  check(submit(sd, "eval-b1", "park").rc === 0, `B OK: park run submitted`);
  drive(sd);
  check(queueStatus(sd, "eval-b1") === "held", `B OK: below threshold parks held`);
  const parked = journalEvents(sd, "eval-b1").filter((e) => e.event === "eval-parked");
  check(parked.length === 1 && parked[0].score === 0 && parked[0].threshold === 0.5 &&
    parked[0].scores.length === 2,
    `B OK: eval-parked journaled named with scores`);
  const inbox = cli(["inbox", "--json", "--state-dir", sd]);
  check(inbox.out.includes("eval-b1") && inbox.out.includes("override"),
    `B OK: inbox lists parked eval with override option`);
  const wrong = cli(["deliver-gate", "eval-b1", '{"answer":"maybe"}', "--state-dir", sd]);
  check(wrong.rc === 1 && wrong.err.includes("parked at a evalHarness trap") &&
    queueStatus(sd, "eval-b1") === "held",
    `B OK: wrong park answer refused named, still held (${wrong.err.slice(0, 200)})`);
  const resume = cli(["inbox", "resume", "eval-b1", '{"answer":"override"}', "--state-dir", sd]);
  const drv = drive(sd);
  const r = result(sd, "eval-b1");
  check(resume.rc === 0 && drv.rc === 0 && r.value === "park:0:false:true",
    `B OK: override resumes passed:false overridden:true (value=${r.value} err=${resume.err.slice(0, 150)})`);
  check(journalEvents(sd, "eval-b1").filter((e) => e.event === "eval-overridden").length === 1,
    `B OK: eval-overridden journaled once`);
  // fail answer
  submit(sd, "eval-b2", "park"); drive(sd);
  const failResume = cli(["inbox", "resume", "eval-b2", '{"answer":"fail"}', "--state-dir", sd]);
  drive(sd);
  check(failResume.rc === 0 && queueStatus(sd, "eval-b2") === "failed" &&
    journalEvents(sd, "eval-b2").some((e) => e.event === "eval-failed"),
    `B OK: fail answer settles run failed, eval-failed journaled (status=${queueStatus(sd, "eval-b2")})`);
}

// ---------------------------------------------------------------- C. onFail throw
{
  const sd = stateDirFor("throw");
  const r = runMode(sd, "eval-c1", "throw");
  check(r.result?.value === "throw-caught" &&
    String(r.result?.lines?.[0]).includes("EvalBelowThreshold") &&
    String(r.result?.lines?.[0]).includes("scored 0 below threshold 1"),
    `C OK: onFail throw named with score/threshold (${r.result?.lines?.[0]})`);
}

// ---------------------------------------------------------------- D. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "eval-d1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("empty-rubric EvalRefusal") &&
    lines.includes("bad-threshold EvalRefusal") &&
    lines.includes("bad-regex EvalRefusal") &&
    lines.includes("dup-criterion EvalRefusal") &&
    lines.includes("secret-output EvalRefusal") &&
    lines.includes("direct-unknown-kind EvalRefusal") &&
    lines.includes("clean 1 true"),
    `D OK: hostile evals refused named, clean after works (${lines.slice(0, 400)})`);
  const scored = journalEvents(sd, "eval-d1").filter((e) => e.event === "eval-scored");
  check(scored.length === 1 && scored[0].name === "clean",
    `D OK: only clean eval journaled scored`);
}

// ---------------------------------------------------------------- E. cross-shift kill
{
  const sd = stateDirFor("kill");
  check(submit(sd, "eval-e1", "kill").rc === 0, `E OK: kill run submitted`);
  drive(sd);
  check(queueStatus(sd, "eval-e1") === "held", `E OK: parked before kill leg`);
  const resume = cli(["inbox", "resume", "eval-e1", '{"answer":"override"}', "--state-dir", sd]);
  check(resume.rc === 0, `E OK: fresh-process override delivered`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => journalEvents(sd, "eval-e1").some((e) => e.event === "eval-overridden"),
    60_000, "override journaled, slow exec running");
  await sleep(1000);
  check(saw, `E OK: resumed into slow exec`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "eval-e1") !== "done") drv2 = drive(sd);
  const r = result(sd, "eval-e1");
  check(drv2.rc === 0 && queueStatus(sd, "eval-e1") === "done" &&
    r.value === "kill:0:true:slow-done" && counter(sd).length === 1 &&
    journalEvents(sd, "eval-e1").filter((e) => e.event === "eval-overridden").length === 1,
    `E OK: restart completes exactly once, override journaled once (value=${r.value} counter=${counter(sd).length})`);
}

// ---------------------------------------------------------------- F. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "eval-f1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "eval-f1") === "done" && String(r.result?.value).startsWith("pass:1:true"),
    `F OK: mock leg identical scoring (${r.err.slice(0, 150)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
