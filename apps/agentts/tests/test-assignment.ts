#!/usr/bin/env bun
/**
 * assignment trap (PM sequence 2026-12-23r slice 7).
 *   A. Basic: exact sequence;
 *      journal + timeline + assignment list.
 *   B. Hostile: bad-op, duplicate-cell, assign-empty, incomplete-matrix, cost-on-assign, bad-cost, secret-name, secret-field, unknown-field
 *      refused named AssignmentRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned assignment same.
 *   ASSIGNMENT_WORKDIR=<dir> bun tests/test-assignment.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-assignment.ts");
const WORKDIR = process.env.ASSIGNMENT_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "assignment-"));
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
function submit(sd: string, runId: string, mode: string,
  opts: { adapter?: string } = {}) {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", opts.adapter ?? "direct",
    "--gates", "hold",
    "--input", JSON.stringify({ mode, label: runId }),
    "--state-dir", sd]);
}
function drive(sd: string, opts: { adapter?: string } = {}) {
  return cli(["queue", "run", "--adapter", opts.adapter ?? "direct", "--gates", "hold",
    "--state-dir", sd]);
}
function result(sd: string, runId: string): any {
  const r = cli(["result", runId, "--state-dir", sd]);
  try { return JSON.parse(r.out); } catch { return { __raw: r.out, __err: r.err, __rc: r.rc }; }
}
function queueStatus(sd: string, runId: string): string | undefined {
  const q = JSON.parse(fs.readFileSync(path.join(sd, "queue.json"), "utf8"));
  const entries = (Array.isArray(q) ? q : q.entries).filter((e: any) => e.runId === runId);
  return entries[entries.length - 1]?.status;
}
function journalEvents(sd: string, runId: string): any[] {
  const p = path.join(sd, "journals", `${runId}.journal`);
  const raw = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
  return raw.split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
function trapEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["assignment-cost-added", "assignment-assigned", "assignment-status"].includes(e.event));
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (cond()) return true; await sleep(50); }
  check(false, `timeout waiting for: ${what}`); return false;
}
function runMode(sd: string, runId: string, mode: string,
  opts: { adapter?: string } = {}) {
  const s = submit(sd, runId, mode, opts);
  const d = drive(sd, opts);
  return { result: result(sd, runId), err: `${s.err} ${d.err}`.trim() };
}



// ---------------------------------------------------------------- A. basic
{
  const sd = stateDirFor("basic");
  const r = runMode(sd, "assignment-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "assignment-a1") === "done" &&
    lines.includes("crew:add-cost:cost-added:key=w1>t1:4:value=1:items=w1>t1:4:total=1:count=0:changed=1:costs=w1>t1:4:assignments=-") &&
    lines.includes("crew:assign:assigned:key=assignment:value=5:items=w1=t2,w2=t1,w3=t3:total=9:count=1:changed=1:costs=w1>t1:4;w1>t2:1;w1>t3:3;w2>t1:2;w2>t2:0;w2>t3:5;w3>t1:3;w3>t2:2;w3>t3:2:assignments=w1=t2,w2=t1,w3=t3") &&
    lines.includes("crew:status:status:key=matrix:value=9:items=w1>t1:4,w1>t2:1,w1>t3:3,w2>t1:2,w2>t2:0,w2>t3:5,w3>t1:3,w3>t2:2,w3>t3:2:total=9:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "assignment-a1");
  check(ev.length === 11,
    `A OK: assignment events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "assignment-a1", "--state-dir", sd]);
  check(tl.out.includes("assignment \"crew\" cost-added key=w1>t1:4 total=1 count=0"),
    `A OK: timeline names the assignment in plain words`);
  const list = cli(["assignment", "list", "assignment-a1", "--name", "crew", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.assignment.length === 11 &&
    parsed.assignment.every((e: any) => e.name === "crew"),
    `A OK: assignment list --name --json queries records`);
  const plain = cli(["assignment", "list", "assignment-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("assignment \"crew\" add-cost cost-added key=w1>t1:4 total=1 count=0 changed=1"),
    `A OK: assignment list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "assignment-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op AssignmentRefusal") &&
    lines.includes("duplicate-cell AssignmentRefusal") &&
    lines.includes("assign-empty AssignmentRefusal") &&
    lines.includes("incomplete-matrix AssignmentRefusal") &&
    lines.includes("cost-on-assign AssignmentRefusal") &&
    lines.includes("bad-cost AssignmentRefusal") &&
    lines.includes("secret-name AssignmentRefusal") &&
    lines.includes("secret-field AssignmentRefusal") &&
    lines.includes("unknown-field AssignmentRefusal") &&
    lines.includes("duplicate cell") &&
    lines.includes("assign over empty") &&
    lines.includes("incomplete matrix") &&
    lines.includes("secret-named") &&
    lines.includes("clean crew:assign:assigned:key=assignment:value=2:items=w1=t1,w2=t2:total=4:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "assignment-b1").length === 5,
    `B OK: only the clean records journaled (${trapEvents(sd, "assignment-b1").length})`);
  const d = runMode(sd, "assignment-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage AssignmentRefusal") &&
    dlines.includes("direct-secret AssignmentRefusal") &&
    dlines.includes("direct-cost-garbage AssignmentRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean crew:status:status:key=matrix:value=1:items=w1>t1:7:total=1:count=0:changed=0") &&
    trapEvents(sd, "assignment-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "assignment-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "assignment-c1").length >= 4 &&
      queueStatus(sd, "assignment-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "assignment-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "assignment-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "assignment-c1");
  const ev = trapEvents(sd, "assignment-c1");
  check(drv2.rc === 0 && queueStatus(sd, "assignment-c1") === "done" &&
    String(r.value).includes("kill:yes:crew:assign:assigned:key=assignment:value=3:items=w1=t2,w2=t1:total=4:count=1:changed=1:costs=w1>t1:4;w1>t2:1;w2>t1:2;w2>t2:3:assignments=w1=t2,w2=t1") &&
    ev.length === 5,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "assignment-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "assignment-d1") === "done" &&
    String(r.result?.value).includes("mock:crew:add-cost:cost-added:key=w1>t1:4:value=1:items=w1>t1:4:total=1:count=0:changed=1:costs=w1>t1:4:assignments=-"),
    `D OK: mock leg — host-owned assignment identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
