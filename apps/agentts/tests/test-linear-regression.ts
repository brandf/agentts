#!/usr/bin/env bun
/**
 * linear-regression trap (PM sequence 2026-12-23s slice 3).
 *   A. Basic: exact sequence;
 *      journal + timeline + linear-regression list.
 *   B. Hostile: bad-op, duplicate-point, degenerate-x, predict-before-fit, y-on-predict, bad-x, secret-name, secret-field, unknown-field
 *      refused named LinearRegressionRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned linear-regression same.
 *   LINEAR_REGRESSION_WORKDIR=<dir> bun tests/test-linear-regression.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-linear-regression.ts");
const WORKDIR = process.env.LINEAR_REGRESSION_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "linear-regression-"));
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
  return journalEvents(sd, runId).filter((e) => ["linear-regression-point-added", "linear-regression-fitted", "linear-regression-predicted", "linear-regression-status"].includes(e.event));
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
  const r = runMode(sd, "linear-regression-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "linear-regression-a1") === "done" &&
    lines.includes("trend:add-point:point-added:key=0,1:value=1:items=0,1:total=1:count=0:changed=1:points=0,1:fits=-") &&
    lines.includes("trend:fit:fitted:key=fit:value=2:items=slope=2,intercept=1,r2=1,count=4:total=4:count=1:changed=1:points=0,1;1,3;2,5;3,7:fits=slope=2,intercept=1,r2=1,count=4") &&
    lines.includes("trend:predict:predicted:key=x=10:value=21:items=x=10,y=21:total=4:count=1:changed=1") &&
    lines.includes("trend:status:status:key=points:value=4:items=0,1,1,3,2,5,3,7:total=4:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "linear-regression-a1");
  check(ev.length === 7,
    `A OK: linear-regression events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "linear-regression-a1", "--state-dir", sd]);
  check(tl.out.includes("linear-regression \"trend\" point-added key=0,1 total=1 count=0"),
    `A OK: timeline names the linear-regression in plain words`);
  const list = cli(["linear-regression", "list", "linear-regression-a1", "--name", "trend", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["linear-regression"].length === 7 &&
    parsed["linear-regression"].every((e: any) => e.name === "trend"),
    `A OK: linear-regression list --name --json queries records`);
  const plain = cli(["linear-regression", "list", "linear-regression-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("linear-regression \"trend\" add-point point-added key=0,1 total=1 count=0 changed=1"),
    `A OK: linear-regression list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "linear-regression-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op LinearRegressionRefusal") &&
    lines.includes("duplicate-point LinearRegressionRefusal") &&
    lines.includes("degenerate-x LinearRegressionRefusal") &&
    lines.includes("predict-before-fit LinearRegressionRefusal") &&
    lines.includes("y-on-predict LinearRegressionRefusal") &&
    lines.includes("bad-x LinearRegressionRefusal") &&
    lines.includes("secret-name LinearRegressionRefusal") &&
    lines.includes("secret-field LinearRegressionRefusal") &&
    lines.includes("unknown-field LinearRegressionRefusal") &&
    lines.includes("duplicate point") &&
    lines.includes("degenerate x-variance") &&
    lines.includes("predict before fit") &&
    lines.includes("secret-named") &&
    lines.includes("clean trend:predict:predicted:key=x=4:value=9:items=x=4,y=9:total=2:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "linear-regression-b1").length === 6,
    `B OK: only the clean records journaled (${trapEvents(sd, "linear-regression-b1").length})`);
  const d = runMode(sd, "linear-regression-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage LinearRegressionRefusal") &&
    dlines.includes("direct-secret LinearRegressionRefusal") &&
    dlines.includes("direct-x-garbage LinearRegressionRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean trend:status:status:key=points:value=1:items=0,2:total=1:count=0:changed=0") &&
    trapEvents(sd, "linear-regression-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "linear-regression-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "linear-regression-c1").length >= 2 &&
      queueStatus(sd, "linear-regression-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "linear-regression-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "linear-regression-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "linear-regression-c1");
  const ev = trapEvents(sd, "linear-regression-c1");
  check(drv2.rc === 0 && queueStatus(sd, "linear-regression-c1") === "done" &&
    String(r.value).includes("kill:yes:trend:fit:fitted:key=fit:value=2:items=slope=2,intercept=1,r2=1,count=2:total=2:count=1:changed=1:points=0,1;2,5:fits=slope=2,intercept=1,r2=1,count=2") &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "linear-regression-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "linear-regression-d1") === "done" &&
    String(r.result?.value).includes("mock:trend:add-point:point-added:key=0,1:value=1:items=0,1:total=1:count=0:changed=1:points=0,1:fits=-"),
    `D OK: mock leg — host-owned linear-regression identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
