#!/usr/bin/env bun
/**
 * logistic-regression trap (PM sequence 2026-12-23u slice 2).
 *   A. Basic: exact sequence;
 *      journal + timeline + logistic-regression list.
 *   B. Hostile: bad-op, duplicate-id, bad-label, predict-before-train, bad-lr, bad-epochs, lr-on-add, secret-name, secret-field, unknown-field
 *      refused named LogisticRegressionRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned logistic-regression same.
 *   LOGISTIC_REGRESSION_WORKDIR=<dir> bun tests/test-logistic-regression.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-logistic-regression.ts");
const WORKDIR = process.env.LOGISTIC_REGRESSION_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "logistic-regression-"));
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
  return journalEvents(sd, runId).filter((e) => ["logistic-regression-example-added", "logistic-regression-trained", "logistic-regression-predicted", "logistic-regression-status"].includes(e.event));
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
  const r = runMode(sd, "logistic-regression-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "logistic-regression-a1") === "done" &&
    lines.includes("risk:add-example:example-added:key=p1:value=1:items=p1:1:2:1:total=1:count=0:changed=1") &&
    lines.includes("risk:train:trained:key=w0=2.037408,w1=2.037408,b=0:value=200:items=w0=2.037408,w1=2.037408,b=0,epochs=200:total=4:count=1:changed=1") &&
    lines.includes("risk:predict:predicted:key=label=1:value=0.997789:items=probability=0.997789,label=1:total=4:count=2:changed=1") &&
    lines.includes("risk:status:status:key=examples:value=4:items=p1:1:2:1,p2:1:1:2,n1:0:-1:-2,n2:0:-2:-1:total=4:count=2:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "logistic-regression-a1");
  check(ev.length === 7,
    `A OK: logistic-regression events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "logistic-regression-a1", "--state-dir", sd]);
  check(tl.out.includes('logistic-regression "risk" example-added key=p1 total=1 count=0'),
    `A OK: timeline names the logistic-regression in plain words`);
  const list = cli(["logistic-regression", "list", "logistic-regression-a1", "--name", "risk", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["logistic-regression"].length === 7 &&
    parsed["logistic-regression"].every((e: any) => e.name === "risk"),
    `A OK: logistic-regression list --name --json queries records`);
  const plain = cli(["logistic-regression", "list", "logistic-regression-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('logistic-regression "risk" add-example example-added key=p1 total=1 count=0 changed=1'),
    `A OK: logistic-regression list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "logistic-regression-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op LogisticRegressionRefusal") &&
    lines.includes("duplicate-id LogisticRegressionRefusal") &&
    lines.includes("bad-label LogisticRegressionRefusal") &&
    lines.includes("predict-before-train LogisticRegressionRefusal") &&
    lines.includes("bad-lr LogisticRegressionRefusal") &&
    lines.includes("bad-epochs LogisticRegressionRefusal") &&
    lines.includes("lr-on-add LogisticRegressionRefusal") &&
    lines.includes("secret-name LogisticRegressionRefusal") &&
    lines.includes("secret-field LogisticRegressionRefusal") &&
    lines.includes("unknown-field LogisticRegressionRefusal") &&
    lines.includes("duplicate id") &&
    lines.includes("bad learning rate") &&
    lines.includes("secret-named") &&
    lines.includes("clean risk:train:trained:"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "logistic-regression-b1").length === 3,
    `B OK: only the clean records journaled (${trapEvents(sd, "logistic-regression-b1").length})`);
  const d = runMode(sd, "logistic-regression-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage LogisticRegressionRefusal") &&
    dlines.includes("direct-secret LogisticRegressionRefusal") &&
    dlines.includes("direct-bad-lr LogisticRegressionRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean risk:status:status:key=examples:value=1:items=p1:1:2:1:total=1:count=0:changed=0") &&
    trapEvents(sd, "logistic-regression-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "logistic-regression-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "logistic-regression-c1").length >= 4 &&
      queueStatus(sd, "logistic-regression-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "logistic-regression-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "logistic-regression-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "logistic-regression-c1");
  const ev = trapEvents(sd, "logistic-regression-c1");
  check(drv2.rc === 0 && queueStatus(sd, "logistic-regression-c1") === "done" &&
    String(r.value).includes('kill:yes:risk:train:trained:key=w0=2.037408,w1=2.037408,b=0:value=200:items=w0=2.037408,w1=2.037408,b=0,epochs=200:total=4:count=1:changed=1') &&
    ev.length === 5,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "logistic-regression-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "logistic-regression-d1") === "done" &&
    String(r.result?.value).includes('mock:risk:add-example:example-added:key=p1:value=1'),
    `D OK: mock leg — host-owned logistic-regression identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
