#!/usr/bin/env bun
/**
 * dynamic-time-warping trap (PM sequence 2026-12-23u slice 4).
 *   A. Basic: exact sequence;
 *      journal + timeline + dynamic-time-warping list.
 *   B. Hostile: bad-op, reconfigure, distance-before-configure, empty-series, bad-series, a-on-distance, secret-name, secret-field, unknown-field
 *      refused named DynamicTimeWarpingRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned dynamic-time-warping same.
 *   DYNAMIC_TIME_WARPING_WORKDIR=<dir> bun tests/test-dynamic-time-warping.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-dynamic-time-warping.ts");
const WORKDIR = process.env.DYNAMIC_TIME_WARPING_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "dynamic-time-warping-"));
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
  return journalEvents(sd, runId).filter((e) => ["dynamic-time-warping-configured", "dynamic-time-warping-computed", "dynamic-time-warping-status"].includes(e.event));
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
  const r = runMode(sd, "dynamic-time-warping-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "dynamic-time-warping-a1") === "done" &&
    lines.includes("series:configure:configured:key=a=0,1,2;b=0,2,2:value=6:items=a=0,1,2,b=0,2,2:total=2:count=0:changed=1") &&
    lines.includes("series:distance:computed:key=distance=1:value=1:items=distance=1,path=3:total=2:count=1:changed=1") &&
    lines.includes("series:status:status:key=config:value=2:items=a=0,1,2,b=0,2,2:total=2:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "dynamic-time-warping-a1");
  check(ev.length === 3,
    `A OK: dynamic-time-warping events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "dynamic-time-warping-a1", "--state-dir", sd]);
  check(tl.out.includes('dynamic-time-warping "series" configured key=a=0,1,2;b=0,2,2 total=2 count=0'),
    `A OK: timeline names the dynamic-time-warping in plain words`);
  const list = cli(["dynamic-time-warping", "list", "dynamic-time-warping-a1", "--name", "series", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["dynamic-time-warping"].length === 3 &&
    parsed["dynamic-time-warping"].every((e: any) => e.name === "series"),
    `A OK: dynamic-time-warping list --name --json queries records`);
  const plain = cli(["dynamic-time-warping", "list", "dynamic-time-warping-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('dynamic-time-warping "series" configure configured key=a=0,1,2;b=0,2,2 total=2 count=0 changed=1'),
    `A OK: dynamic-time-warping list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "dynamic-time-warping-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op DynamicTimeWarpingRefusal") &&
    lines.includes("reconfigure DynamicTimeWarpingRefusal") &&
    lines.includes("distance-before-configure DynamicTimeWarpingRefusal") &&
    lines.includes("empty-series DynamicTimeWarpingRefusal") &&
    lines.includes("bad-series DynamicTimeWarpingRefusal") &&
    lines.includes("a-on-distance DynamicTimeWarpingRefusal") &&
    lines.includes("secret-name DynamicTimeWarpingRefusal") &&
    lines.includes("secret-field DynamicTimeWarpingRefusal") &&
    lines.includes("unknown-field DynamicTimeWarpingRefusal") &&
    lines.includes("reconfigure refused") &&
    lines.includes("empty series") &&
    lines.includes("secret-named") &&
    lines.includes("clean series:distance:computed:key=distance=1:value=1:items=distance=1,path=3:total=2:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "dynamic-time-warping-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "dynamic-time-warping-b1").length})`);
  const d = runMode(sd, "dynamic-time-warping-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage DynamicTimeWarpingRefusal") &&
    dlines.includes("direct-secret DynamicTimeWarpingRefusal") &&
    dlines.includes("direct-empty-series DynamicTimeWarpingRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean series:status:status:key=config:value=2:items=a=0,1,2,b=0,2,2:total=2:count=0:changed=0") &&
    trapEvents(sd, "dynamic-time-warping-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "dynamic-time-warping-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "dynamic-time-warping-c1").length >= 1 &&
      queueStatus(sd, "dynamic-time-warping-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "dynamic-time-warping-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "dynamic-time-warping-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "dynamic-time-warping-c1");
  const ev = trapEvents(sd, "dynamic-time-warping-c1");
  check(drv2.rc === 0 && queueStatus(sd, "dynamic-time-warping-c1") === "done" &&
    String(r.value).includes('kill:yes:series:distance:computed:key=distance=1:value=1:items=distance=1,path=3:total=2:count=1:changed=1') &&
    ev.length === 2,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "dynamic-time-warping-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "dynamic-time-warping-d1") === "done" &&
    String(r.result?.value).includes('mock:series:configure:configured:key=a=0,1,2;b=0,2,2:value=6'),
    `D OK: mock leg — host-owned dynamic-time-warping identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
