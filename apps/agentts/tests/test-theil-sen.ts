#!/usr/bin/env bun
/**
 * theil-sen trap (PM sequence 2026-12-24v slice 3).
 *   A. Basic: exact sequence;
 *      journal + timeline + theil-sen list.
 *   B. Hostile: bad-op, reconfigure, query-before-configure, bad-inputs, bad-targets, bad-probe, inputs-on-query, secret-name, secret-field, unknown-field
 *      refused named TheilSenRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned theil-sen same.
 *   THEIL_SEN_WORKDIR=<dir> bun tests/test-theil-sen.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-theil-sen.ts");
const WORKDIR = process.env.THEIL_SEN_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "theil-sen-"));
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
  return journalEvents(sd, runId).filter((e) => ["theil-sen-configured", "theil-sen-queried", "theil-sen-status"].includes(e.event));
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
  const r = runMode(sd, "theil-sen-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "theil-sen-a1") === "done" &&
    lines.includes("main:configure:configured:key=result=observations:6.000000|slope:2.000000|intercept:1.000000|rmse:3.696846:value=6:items=result=observations:6.000000|slope:2.000000|intercept:1.000000|rmse:3.696846,pairs=15:total=2:count=0:changed=1:config=inputs=0,1,2,3,4,5;targets=1,3,4,7,9,20;result=observations:6.000000|slope:2.000000|intercept:1.000000|rmse:3.696846;pairs=15:computations=-") &&
    lines.includes("main:query:queried:key=probe=1:value=6:items=probe=1,observations=6.000000:total=2:count=1:changed=1") &&
    lines.includes("main:status:status:key=result=observations:6.000000|slope:2.000000|intercept:1.000000|rmse:3.696846:value=6:items=result=observations:6.000000|slope:2.000000|intercept:1.000000|rmse:3.696846,pairs=15:total=2:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "theil-sen-a1");
  check(ev.length === 3,
    `A OK: theil-sen events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "theil-sen-a1", "--state-dir", sd]);
  check(tl.out.includes("theil-sen \"main\" configured key=result=observations:6.000000|slope:2.000000|intercept:1.000000|rmse:3.696846 total=2 count=0"),
    `A OK: timeline names the theil-sen in plain words`);
  const list = cli(["theil-sen", "list", "theil-sen-a1", "--name", "main", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["theil-sen"].length === 3 &&
    parsed["theil-sen"].every((e: any) => e.name === "main"),
    `A OK: theil-sen list --name --json queries records`);
  const plain = cli(["theil-sen", "list", "theil-sen-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("theil-sen \"main\" configure configured key=result=observations:6.000000|slope:2.000000|intercept:1.000000|rmse:3.696846 total=2 count=0 changed=1"),
    `A OK: theil-sen list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "theil-sen-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op TheilSenRefusal") &&
    lines.includes("reconfigure TheilSenRefusal") &&
    lines.includes("query-before-configure TheilSenRefusal") &&
    lines.includes("bad-inputs TheilSenRefusal") &&
    lines.includes("bad-targets TheilSenRefusal") &&
    lines.includes("bad-probe TheilSenRefusal") &&
    lines.includes("inputs-on-query TheilSenRefusal") &&
    lines.includes("secret-name TheilSenRefusal") &&
    lines.includes("secret-field TheilSenRefusal") &&
    lines.includes("unknown-field TheilSenRefusal") &&
    lines.includes("op must be one of") &&
    lines.includes("reconfigure refused") &&
    lines.includes("query before configure") &&
    lines.includes("bad inputs") &&
    lines.includes("bad targets") &&
    lines.includes("bad probe") &&
    lines.includes("query carries inputs") &&
    lines.includes("secret-named") &&
    lines.includes("secret-named field") &&
    lines.includes("unknown field") &&
    lines.includes("clean main:query:queried:key=probe=1:value=6:items=probe=1,observations=6.000000:total=2:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "theil-sen-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "theil-sen-b1").length})`);
  const d = runMode(sd, "theil-sen-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage TheilSenRefusal") &&
    dlines.includes("direct-secret TheilSenRefusal") &&
    dlines.includes("direct-bad-targets TheilSenRefusal") &&
    dlines.includes("non-object spec") &&
    dlines.includes("secret-named") &&
    dlines.includes("bad targets") &&
    dlines.includes("clean main:status:status:key=result=observations:6.000000|slope:2.000000|intercept:1.000000|rmse:3.696846:value=6") &&
    trapEvents(sd, "theil-sen-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "theil-sen-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "theil-sen-c1").length >= 1 &&
      queueStatus(sd, "theil-sen-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "theil-sen-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "theil-sen-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "theil-sen-c1");
  const ev = trapEvents(sd, "theil-sen-c1");
  check(drv2.rc === 0 && queueStatus(sd, "theil-sen-c1") === "done" &&
    String(r.value).includes("kill:yes:main:query:queried:key=probe=1:value=6:items=probe=1,observations=6.000000:total=2:count=1:changed=1") &&
    ev.length === 2,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "theil-sen-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "theil-sen-d1") === "done" &&
    String(r.result?.value).includes("mock:main:configure:configured:key=result=observations:6.000000|slope:2.000000|intercept:1.000000|rmse:3.696846:value=6"),
    `D OK: mock leg — host-owned theil-sen identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
