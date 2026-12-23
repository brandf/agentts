#!/usr/bin/env bun
/**
 * Structured output validation trap (PM 2026-12-23b slice 5).
 *   A. Valid output passes attempt 1, journaled, timeline.
 *   B. Repair loop: fenced JSON string + numeric-string +
 *      missing default + unknown property repaired bounded,
 *      structured-repair journaled with repairs applied.
 *   C. Exhausted parks held named with issues; wrong answer
 *      refused; accept resumes acceptedInvalid:true; fail
 *      answer settles failed. onExhausted throw immediate.
 *   D. Hostile: $ref/invalid schema/secret/bad repair/direct
 *      unknown field StructuredRefusal, clean after.
 *   E. Cross-shift: park, fresh-process accept, SIGKILL in
 *      slow exec, restart exactly once.
 *   F. Mock leg.
 *   STRUCTURED_OUTPUT_WORKDIR=<dir> bun tests/test-structured-output.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-structured-output.ts");
const WORKDIR = process.env.STRUCTURED_OUTPUT_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "structured-output-"));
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


// ---------------------------------------------------------------- A. valid
{
  const sd = stateDirFor("valid");
  const r = runMode(sd, "struct-a1", "valid");
  check(queueStatus(sd, "struct-a1") === "done" &&
    r.result?.value === "valid:struct-a1:3:attempts1:repairedfalse",
    `A OK: valid output passes attempt 1 (${r.result?.value} ${r.err.slice(0, 150)})`);
  check(journalEvents(sd, "struct-a1").some((e) => e.event === "structured-validated" && e.attempts === 1),
    `A OK: structured-validated journaled`);
  const tl = cli(["timeline", "struct-a1", "--state-dir", sd]);
  check(tl.out.includes("structured output valid"), `A OK: timeline names validation`);
}

// ---------------------------------------------------------------- B. repair
{
  const sd = stateDirFor("repair");
  const r = runMode(sd, "struct-b1", "repair");
  check(String(r.result?.value).startsWith("repair:fixed:7:true:") &&
    String(r.result?.value).includes("repairedtrue"),
    `B OK: fenced/coerced/defaulted/pruned output repaired (${r.result?.value})`);
  const repairs = journalEvents(sd, "struct-b1").filter((e) => e.event === "structured-repair");
  check(repairs.length >= 1 && repairs[0].issues.length > 0 &&
    repairs.some((e) => (e.repairsApplied ?? []).includes("parse-json-string")),
    `B OK: structured-repair journaled with issues + repairs applied (${JSON.stringify(repairs.map((e) => e.repairsApplied))})`);
}

// ---------------------------------------------------------------- C. park accept/fail + throw
{
  const sd = stateDirFor("park");
  submit(sd, "struct-c1", "park"); drive(sd);
  check(queueStatus(sd, "struct-c1") === "held", `C OK: exhausted repair parks held`);
  const parked = journalEvents(sd, "struct-c1").filter((e) => e.event === "structured-parked");
  check(parked.length === 1 && parked[0].issues.length > 0,
    `C OK: structured-parked journaled with issues`);
  const inbox = cli(["inbox", "--json", "--state-dir", sd]);
  check(inbox.out.includes("struct-c1") && inbox.out.includes("accept"),
    `C OK: inbox lists parked structured output with accept option`);
  const wrong = cli(["deliver-gate", "struct-c1", '{"answer":"override"}', "--state-dir", sd]);
  check(wrong.rc === 1 && queueStatus(sd, "struct-c1") === "held",
    `C OK: wrong park answer refused named, still held`);
  const resume = cli(["inbox", "resume", "struct-c1", '{"answer":"accept"}', "--state-dir", sd]);
  drive(sd);
  const r = result(sd, "struct-c1");
  check(resume.rc === 0 && String(r.value).includes("acceptedInvalidtrue"),
    `C OK: accept resumes acceptedInvalid:true (value=${r.value})`);
  submit(sd, "struct-c2", "park"); drive(sd);
  cli(["inbox", "resume", "struct-c2", '{"answer":"fail"}', "--state-dir", sd]);
  drive(sd);
  check(queueStatus(sd, "struct-c2") === "failed" &&
    journalEvents(sd, "struct-c2").some((e) => e.event === "structured-failed"),
    `C OK: fail answer settles failed, structured-failed journaled`);
  const t = runMode(sd, "struct-c3", "throw");
  check(String(t.result?.lines?.[0]).includes("StructuredOutputInvalid"),
    `C OK: onExhausted throw named (${t.result?.lines?.[0]})`);
}

// ---------------------------------------------------------------- D. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "struct-d1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("ref-schema StructuredRefusal") &&
    lines.includes("invalid-schema StructuredRefusal") &&
    lines.includes("secret-output StructuredRefusal") &&
    lines.includes("bad-repair StructuredRefusal") &&
    lines.includes("direct-unknown-field StructuredRefusal") &&
    lines.includes("clean attempts1"),
    `D OK: hostile structured refused named, clean after (${lines.slice(0, 400)})`);
}

// ---------------------------------------------------------------- E. kill cross-shift
{
  const sd = stateDirFor("kill");
  submit(sd, "struct-e1", "kill"); drive(sd);
  check(queueStatus(sd, "struct-e1") === "held", `E OK: parked before kill leg`);
  const resume = cli(["inbox", "resume", "struct-e1", '{"answer":"accept"}', "--state-dir", sd]);
  check(resume.rc === 0, `E OK: fresh-process accept delivered`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => journalEvents(sd, "struct-e1").some((e) => e.event === "structured-accepted"),
    60_000, "accept journaled, slow exec running");
  await sleep(1000);
  check(saw, `E OK: accepted and resumed into slow exec`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "struct-e1") !== "done") drv2 = drive(sd);
  const r = result(sd, "struct-e1");
  check(drv2.rc === 0 && queueStatus(sd, "struct-e1") === "done" &&
    r.value === "kill:acceptedInvalidtrue:slow-done" && counter(sd).length === 1 &&
    journalEvents(sd, "struct-e1").filter((e) => e.event === "structured-accepted").length === 1,
    `E OK: restart completes exactly once, accept journaled once (value=${r.value} counter=${counter(sd).length})`);
}

// ---------------------------------------------------------------- F. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "struct-f1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "struct-f1") === "done" && String(r.result?.value).startsWith("valid:struct-f1"),
    `F OK: mock leg validation (${r.err.slice(0, 150)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
