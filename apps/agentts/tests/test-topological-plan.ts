#!/usr/bin/env bun
/**
 * topological-plan trap (PM sequence 2026-12-23n slice 7).
 *   A. Basic: exact sequence;
 *      journal + timeline + topological-plan list.
 *   B. Hostile: bad-op, cycle, self-edge, duplicate-edge, unknown-node, from-on-plan, secret-name, secret-field, unknown-field
 *      refused named TopologicalPlanRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned topological-plan same.
 *   TOPOLOGICAL_PLAN_WORKDIR=<dir> bun tests/test-topological-plan.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-topological-plan.ts");
const WORKDIR = process.env.TOPOLOGICAL_PLAN_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "topological-plan-"));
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
  return journalEvents(sd, runId).filter((e) => ["topological-plan-edge-added", "topological-plan-planned", "topological-plan-status"].includes(e.event));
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
  const r = runMode(sd, "topological-plan-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "topological-plan-a1") === "done" &&
    lines.includes("shared:addEdge:added:key=fetch>build:value=1:items=fetch>build:total=2:count=1:changed=1:edges=fetch>build") &&
    lines.includes("shared:addEdge:added:key=build>test:value=2:items=build>test,fetch>build:total=3:count=2:changed=1:edges=build>test,fetch>build") &&
    lines.includes("shared:addEdge:added:key=build>package:value=3:items=build>package,build>test,fetch>build:total=4:count=3:changed=1:edges=build>package,build>test,fetch>build") &&
    lines.includes("shared:addEdge:added:key=lint>test:value=4:items=build>package,build>test,fetch>build,lint>test:total=5:count=4:changed=1:edges=build>package,build>test,fetch>build,lint>test") &&
    lines.includes("shared:plan:planned:key=-:value=5:items=fetch,build,lint,package,test:total=5:count=4:changed=0:edges=build>package,build>test,fetch>build,lint>test") &&
    lines.includes("shared:status:status:key=test:value=5:items=fetch,build,lint,package,test:total=5:count=4:changed=0:edges=build>package,build>test,fetch>build,lint>test"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "topological-plan-a1");
  check(ev.length === 6,
    `A OK: topological-plan events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "topological-plan-a1", "--state-dir", sd]);
  check(tl.out.includes('topological-plan "shared" edge-added key=fetch>build total=2 count=1'),
    `A OK: timeline names the topological-plan in plain words`);
  const list = cli(["topological-plan", "list", "topological-plan-a1", "--name", "shared", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.topologicalPlan.length === 6 &&
    parsed.topologicalPlan.every((e: any) => e.name === "shared"),
    `A OK: topological-plan list --name --json queries records`);
  const plain = cli(["topological-plan", "list", "topological-plan-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('topological-plan "shared" addEdge added key=fetch>build total=2 count=1 changed=1'),
    `A OK: topological-plan list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "topological-plan-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op TopologicalPlanRefusal") &&
    lines.includes("cycle TopologicalPlanRefusal") &&
    lines.includes("self-edge TopologicalPlanRefusal") &&
    lines.includes("duplicate-edge TopologicalPlanRefusal") &&
    lines.includes("unknown-node TopologicalPlanRefusal") &&
    lines.includes("from-on-plan TopologicalPlanRefusal") &&
    lines.includes("secret-name TopologicalPlanRefusal") &&
    lines.includes("secret-field TopologicalPlanRefusal") &&
    lines.includes("unknown-field TopologicalPlanRefusal") &&
    lines.includes("closes a cycle fetch>build>fetch") &&
    lines.includes("unknown node") &&
    lines.includes("secret-named") &&
    lines.includes("clean shared:addEdge:added:key=build>test:value=2:items=build>test,fetch>build:total=3:count=2:changed=1:edges=build>test,fetch>build"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "topological-plan-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "topological-plan-b1").length})`);
  const d = runMode(sd, "topological-plan-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage TopologicalPlanRefusal") &&
    dlines.includes("direct-secret TopologicalPlanRefusal") &&
    dlines.includes("direct-from-garbage TopologicalPlanRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean shared:plan:planned:key=-:value=2:items=fetch,build:total=2:count=1:changed=0:edges=fetch>build") &&
    trapEvents(sd, "topological-plan-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "topological-plan-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "topological-plan-c1").length >= 1 &&
      queueStatus(sd, "topological-plan-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "topological-plan-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "topological-plan-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "topological-plan-c1");
  const ev = trapEvents(sd, "topological-plan-c1");
  check(drv2.rc === 0 && queueStatus(sd, "topological-plan-c1") === "done" &&
    String(r.value).includes('kill:yes:shared:status:status:key=-:value=3:items=fetch,build,test:total=3:count=2:changed=0:edges=build>test,fetch>build') &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "topological-plan-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "topological-plan-d1") === "done" &&
    String(r.result?.value).includes('mock:shared:addEdge:added:key=fetch>build:value=1:items=fetch>build:total=2:count=1:changed=1:edges=fetch>build'),
    `D OK: mock leg — host-owned topological-plan identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
