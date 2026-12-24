#!/usr/bin/env bun
/**
 * max-flow trap (PM sequence 2026-12-23r slice 6).
 *   A. Basic: exact sequence;
 *      journal + timeline + max-flow list.
 *   B. Hostile: bad-op, self-edge, duplicate-edge, unknown-sink, same-source-sink, capacity-on-flow, bad-capacity, secret-name, secret-field, unknown-field
 *      refused named MaxFlowRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned max-flow same.
 *   MAX_FLOW_WORKDIR=<dir> bun tests/test-max-flow.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-max-flow.ts");
const WORKDIR = process.env.MAX_FLOW_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "max-flow-"));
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
  return journalEvents(sd, runId).filter((e) => ["max-flow-edge-added", "max-flow-flowed", "max-flow-status"].includes(e.event));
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
  const r = runMode(sd, "max-flow-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "max-flow-a1") === "done" &&
    lines.includes("pipe:add-edge:edge-added:key=s>a:10:value=1:items=s>a:10:total=1:count=0:changed=1:edges=s>a:10:flows=-") &&
    lines.includes("pipe:flow:flowed:key=s>t:value=15:items=flow=15,cut=15,reachable=a,b,s:total=5:count=1:changed=1:edges=s>a:10;s>b:8;a>b:2;a>t:6;b>t:9:flows=s>t:15:15") &&
    lines.includes("pipe:status:status:key=graph:value=5:items=s>a:10,s>b:8,a>b:2,a>t:6,b>t:9:total=5:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "max-flow-a1");
  check(ev.length === 7,
    `A OK: max-flow events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "max-flow-a1", "--state-dir", sd]);
  check(tl.out.includes("max-flow \"pipe\" edge-added key=s>a:10 total=1 count=0"),
    `A OK: timeline names the max-flow in plain words`);
  const list = cli(["max-flow", "list", "max-flow-a1", "--name", "pipe", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.maxFlow.length === 7 &&
    parsed.maxFlow.every((e: any) => e.name === "pipe"),
    `A OK: max-flow list --name --json queries records`);
  const plain = cli(["max-flow", "list", "max-flow-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("max-flow \"pipe\" add-edge edge-added key=s>a:10 total=1 count=0 changed=1"),
    `A OK: max-flow list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "max-flow-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op MaxFlowRefusal") &&
    lines.includes("self-edge MaxFlowRefusal") &&
    lines.includes("duplicate-edge MaxFlowRefusal") &&
    lines.includes("unknown-sink MaxFlowRefusal") &&
    lines.includes("same-source-sink MaxFlowRefusal") &&
    lines.includes("capacity-on-flow MaxFlowRefusal") &&
    lines.includes("bad-capacity MaxFlowRefusal") &&
    lines.includes("secret-name MaxFlowRefusal") &&
    lines.includes("secret-field MaxFlowRefusal") &&
    lines.includes("unknown-field MaxFlowRefusal") &&
    lines.includes("unknown sink") &&
    lines.includes("same source and sink") &&
    lines.includes("secret-named") &&
    lines.includes("clean pipe:flow:flowed:key=s>t:value=2:items=flow=2,cut=2,reachable=a,s:total=2:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "max-flow-b1").length === 3,
    `B OK: only the clean records journaled (${trapEvents(sd, "max-flow-b1").length})`);
  const d = runMode(sd, "max-flow-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage MaxFlowRefusal") &&
    dlines.includes("direct-secret MaxFlowRefusal") &&
    dlines.includes("direct-capacity-garbage MaxFlowRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean pipe:status:status:key=graph:value=1:items=s>t:4:total=1:count=0:changed=0") &&
    trapEvents(sd, "max-flow-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "max-flow-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "max-flow-c1").length >= 3 &&
      queueStatus(sd, "max-flow-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "max-flow-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "max-flow-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "max-flow-c1");
  const ev = trapEvents(sd, "max-flow-c1");
  check(drv2.rc === 0 && queueStatus(sd, "max-flow-c1") === "done" &&
    String(r.value).includes("kill:yes:pipe:flow:flowed:key=s>t:value=5:items=flow=5,cut=5,reachable=a,s:total=3:count=1:changed=1:edges=s>a:5;a>t:3;s>t:2:flows=s>t:5:5") &&
    ev.length === 4,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "max-flow-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "max-flow-d1") === "done" &&
    String(r.result?.value).includes("mock:pipe:add-edge:edge-added:key=s>a:10:value=1:items=s>a:10:total=1:count=0:changed=1:edges=s>a:10:flows=-"),
    `D OK: mock leg — host-owned max-flow identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
