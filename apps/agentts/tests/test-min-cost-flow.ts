#!/usr/bin/env bun
/**
 * min-cost-flow trap (PM sequence 2026-12-23s slice 5).
 *   A. Basic: exact sequence;
 *      journal + timeline + min-cost-flow list.
 *   B. Hostile: bad-op, self-edge, duplicate-edge, infeasible-amount, unknown-sink, same-source-sink, amount-on-add-edge, bad-capacity, secret-name, secret-field, unknown-field
 *      refused named MinCostFlowRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned min-cost-flow same.
 *   MIN_COST_FLOW_WORKDIR=<dir> bun tests/test-min-cost-flow.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-min-cost-flow.ts");
const WORKDIR = process.env.MIN_COST_FLOW_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "min-cost-flow-"));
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
  return journalEvents(sd, runId).filter((e) => ["min-cost-flow-edge-added", "min-cost-flow-flowed", "min-cost-flow-status"].includes(e.event));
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
  const r = runMode(sd, "min-cost-flow-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "min-cost-flow-a1") === "done" &&
    lines.includes("pipe:add-edge:edge-added:key=s>a:2@1:value=1:items=s>a:2@1:total=1:count=0:changed=1:edges=s>a:2@1:flows=-") &&
    lines.includes("pipe:flow:flowed:key=s>t:3:value=8:items=a>t=2/2@1,b>t=1/2@1,s>a=2/2@1,s>b=1/2@3:total=5:count=1:changed=1") &&
    lines.includes("pipe:status:status:key=graph:value=5:items=s>a:2@1,s>b:2@3,a>t:2@1,b>t:2@1,a>b:1@1:total=5:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "min-cost-flow-a1");
  check(ev.length === 7,
    `A OK: min-cost-flow events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "min-cost-flow-a1", "--state-dir", sd]);
  check(tl.out.includes("min-cost-flow \"pipe\" edge-added key=s>a:2@1 total=1 count=0"),
    `A OK: timeline names the min-cost-flow in plain words`);
  const list = cli(["min-cost-flow", "list", "min-cost-flow-a1", "--name", "pipe", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["min-cost-flow"].length === 7 &&
    parsed["min-cost-flow"].every((e: any) => e.name === "pipe"),
    `A OK: min-cost-flow list --name --json queries records`);
  const plain = cli(["min-cost-flow", "list", "min-cost-flow-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("min-cost-flow \"pipe\" add-edge edge-added key=s>a:2@1 total=1 count=0 changed=1"),
    `A OK: min-cost-flow list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "min-cost-flow-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op MinCostFlowRefusal") &&
    lines.includes("self-edge MinCostFlowRefusal") &&
    lines.includes("duplicate-edge MinCostFlowRefusal") &&
    lines.includes("infeasible-amount MinCostFlowRefusal") &&
    lines.includes("unknown-sink MinCostFlowRefusal") &&
    lines.includes("same-source-sink MinCostFlowRefusal") &&
    lines.includes("amount-on-add-edge MinCostFlowRefusal") &&
    lines.includes("bad-capacity MinCostFlowRefusal") &&
    lines.includes("secret-name MinCostFlowRefusal") &&
    lines.includes("secret-field MinCostFlowRefusal") &&
    lines.includes("unknown-field MinCostFlowRefusal") &&
    lines.includes("infeasible amount") &&
    lines.includes("unknown sink") &&
    lines.includes("same source and sink") &&
    lines.includes("secret-named") &&
    lines.includes("clean pipe:flow:flowed:key=s>t:2:value=4:items=a>t=2/2@1,s>a=2/2@1:total=2:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "min-cost-flow-b1").length === 3,
    `B OK: only the clean records journaled (${trapEvents(sd, "min-cost-flow-b1").length})`);
  const d = runMode(sd, "min-cost-flow-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage MinCostFlowRefusal") &&
    dlines.includes("direct-secret MinCostFlowRefusal") &&
    dlines.includes("direct-capacity-garbage MinCostFlowRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean pipe:status:status:key=graph:value=1:items=s>t:3@2:total=1:count=0:changed=0") &&
    trapEvents(sd, "min-cost-flow-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "min-cost-flow-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "min-cost-flow-c1").length >= 2 &&
      queueStatus(sd, "min-cost-flow-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "min-cost-flow-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "min-cost-flow-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "min-cost-flow-c1");
  const ev = trapEvents(sd, "min-cost-flow-c1");
  check(drv2.rc === 0 && queueStatus(sd, "min-cost-flow-c1") === "done" &&
    String(r.value).includes("kill:yes:pipe:flow:flowed:key=s>t:2:value=6:items=a>t=2/2@2,s>a=2/2@1:total=2:count=1:changed=1:edges=s>a:2@1;a>t:2@2:flows=s>t:2:6") &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "min-cost-flow-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "min-cost-flow-d1") === "done" &&
    String(r.result?.value).includes("mock:pipe:add-edge:edge-added:key=s>a:2@1:value=1:items=s>a:2@1:total=1:count=0:changed=1:edges=s>a:2@1:flows=-"),
    `D OK: mock leg — host-owned min-cost-flow identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
