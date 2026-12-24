#!/usr/bin/env bun
/**
 * q-learning trap (PM sequence 2026-12-23v slice 5).
 *   A. Basic: exact sequence;
 *      journal + timeline + q-learning list.
 *   B. Hostile: bad-op, reconfigure, update-before-configure, unknown-state, unknown-action, bad-alpha, bad-gamma, reward-on-policy, secret-name, secret-field, unknown-field
 *      refused named QLearningRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned q-learning same.
 *   Q_LEARNING_WORKDIR=<dir> bun tests/test-q-learning.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-q-learning.ts");
const WORKDIR = process.env.Q_LEARNING_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "q-learning-"));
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
  return journalEvents(sd, runId).filter((e) => ["q-learning-configured", "q-learning-updated", "q-learning-policy", "q-learning-status"].includes(e.event));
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
  const r = runMode(sd, "q-learning-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "q-learning-a1") === "done" &&
    lines.includes("agent:configure:configured:key=states=s0,s1:value=2:items=states=s0|s1,actions=left|right,alpha=0.5,gamma=0.9:total=4:count=0:changed=1") &&
    lines.includes("agent:update:updated:key=s0|right:value=5:items=q=5,target=10:total=4:count=1:changed=1") &&
    lines.includes("agent:update:updated:key=s0|right:value=7.5:items=q=7.5,target=10:total=4:count=3:changed=1") &&
    lines.includes("agent:update:updated:key=s1|left:value=4.375:items=q=4.375,target=8.75:total=4:count=4:changed=1") &&
    lines.includes("agent:policy:policy:key=policy:value=7.5:items=s0->right:7.5,s1->left:4.375:total=4:count=5:changed=1:config=states=s0|s1;actions=left|right;alpha=0.5;gamma=0.9:updates=q=s0|right=5;q=s1|right=0;q=s0|right=7.5;q=s1|left=4.375;policy=s0->right:7.5|s1->left:4.375") &&
    lines.includes("agent:status:status:key=config:value=4:items=states=s0|s1,actions=left|right,alpha=0.5,gamma=0.9:total=4:count=5:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "q-learning-a1");
  check(ev.length === 7,
    `A OK: q-learning events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "q-learning-a1", "--state-dir", sd]);
  check(tl.out.includes('q-learning "agent" configured key=states=s0,s1 total=4 count=0'),
    `A OK: timeline names the q-learning in plain words`);
  const list = cli(["q-learning", "list", "q-learning-a1", "--name", "agent", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["q-learning"].length === 7 &&
    parsed["q-learning"].every((e: any) => e.name === "agent"),
    `A OK: q-learning list --name --json queries records`);
  const plain = cli(["q-learning", "list", "q-learning-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('q-learning "agent" configure configured key=states=s0,s1 total=4 count=0 changed=1'),
    `A OK: q-learning list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "q-learning-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op QLearningRefusal") &&
    lines.includes("reconfigure QLearningRefusal") &&
    lines.includes("update-before-configure QLearningRefusal") &&
    lines.includes("unknown-state QLearningRefusal") &&
    lines.includes("unknown-action QLearningRefusal") &&
    lines.includes("bad-alpha QLearningRefusal") &&
    lines.includes("bad-gamma QLearningRefusal") &&
    lines.includes("reward-on-policy QLearningRefusal") &&
    lines.includes("secret-name QLearningRefusal") &&
    lines.includes("secret-field QLearningRefusal") &&
    lines.includes("unknown-field QLearningRefusal") &&
    lines.includes("reconfigure refused") &&
    lines.includes("update before configure") &&
    lines.includes("unknown state") &&
    lines.includes("unknown action") &&
    lines.includes("bad alpha/gamma") &&
    lines.includes("secret-named") &&
    lines.includes("clean agent:update:updated:key=s0|right:value=5"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "q-learning-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "q-learning-b1").length})`);
  const d = runMode(sd, "q-learning-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage QLearningRefusal") &&
    dlines.includes("direct-secret QLearningRefusal") &&
    dlines.includes("direct-bad-alpha QLearningRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean agent:status:status:key=config:value=4:items=states=s0|s1,actions=left|right,alpha=0.5,gamma=0.9:total=4:count=0:changed=0") &&
    trapEvents(sd, "q-learning-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "q-learning-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "q-learning-c1").length >= 2 &&
      queueStatus(sd, "q-learning-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "q-learning-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "q-learning-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "q-learning-c1");
  const ev = trapEvents(sd, "q-learning-c1");
  check(drv2.rc === 0 && queueStatus(sd, "q-learning-c1") === "done" &&
    String(r.value).includes('kill:yes:agent:policy:policy:key=policy:value=5:items=s0->right:5,s1->left:0:total=4:count=2:changed=1') &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "q-learning-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "q-learning-d1") === "done" &&
    String(r.result?.value).includes('mock:agent:configure:configured:key=states=s0,s1:value=2'),
    `D OK: mock leg — host-owned q-learning identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
