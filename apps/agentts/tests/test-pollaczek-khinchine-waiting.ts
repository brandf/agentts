#!/usr/bin/env bun
/**
 * pollaczek-khinchine-waiting trap (sequence 2026-12-28 slice 5).
 *   A. Basic: exact sequence;
 *      journal + timeline + pollaczek-khinchine-waiting list.
 *   B. Hostile: bad-op, reconfigure, query-before-configure, bad-pkfigures, bad-probe, pkfigures-on-query, secret-name, secret-field, unknown-field
 *      refused named PollaczekKhinchineWaitingRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned pollaczek-khinchine-waiting same.
 *   POLLACZEK_KHINCHINE_WAITING_WORKDIR=<dir> bun tests/test-pollaczek-khinchine-waiting.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-pollaczek-khinchine-waiting.ts");
const WORKDIR = process.env.POLLACZEK_KHINCHINE_WAITING_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "pollaczek-khinchine-waiting-"));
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
  return journalEvents(sd, runId).filter((e) => ["pollaczek-khinchine-waiting-configured", "pollaczek-khinchine-waiting-queried", "pollaczek-khinchine-waiting-status"].includes(e.event));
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
  const r = runMode(sd, "pollaczek-khinchine-waiting-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "pollaczek-khinchine-waiting-a1") === "done" &&
    lines.includes("main:configure:configured:key=result=meanwait:4.000000|arrivalrate:0.800000|meanservice:1.000000|secondmoment:2.000000:value=4:items=result=meanwait:4.000000|arrivalrate:0.800000|meanservice:1.000000|secondmoment:2.000000,utilization=0.800000:total=1:count=0:changed=1:config=pkfigures=0.8,1,2;result=meanwait:4.000000|arrivalrate:0.800000|meanservice:1.000000|secondmoment:2.000000;utilization=0.800000:computations=-") &&
    lines.includes("main:query:queried:key=probe=1:value=4:items=probe=1,meanwait=4.000000:total=2:count=1:changed=1") &&
    lines.includes("main:status:status:key=result=meanwait:4.000000|arrivalrate:0.800000|meanservice:1.000000|secondmoment:2.000000:value=4:items=result=meanwait:4.000000|arrivalrate:0.800000|meanservice:1.000000|secondmoment:2.000000,utilization=0.800000:total=2:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "pollaczek-khinchine-waiting-a1");
  check(ev.length === 3,
    `A OK: pollaczek-khinchine-waiting events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "pollaczek-khinchine-waiting-a1", "--state-dir", sd]);
  check(tl.out.includes("pollaczek-khinchine-waiting \"main\" configured key=result=meanwait:4.000000|arrivalrate:0.800000|meanservice:1.000000|secondmoment:2.000000 total=1 count=0"),
    `A OK: timeline names the pollaczek-khinchine-waiting in plain words`);
  const list = cli(["pollaczek-khinchine-waiting", "list", "pollaczek-khinchine-waiting-a1", "--name", "main", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["pollaczek-khinchine-waiting"].length === 3 &&
    parsed["pollaczek-khinchine-waiting"].every((e: any) => e.name === "main"),
    `A OK: pollaczek-khinchine-waiting list --name --json queries records`);
  const plain = cli(["pollaczek-khinchine-waiting", "list", "pollaczek-khinchine-waiting-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("pollaczek-khinchine-waiting \"main\" configure configured key=result=meanwait:4.000000|arrivalrate:0.800000|meanservice:1.000000|secondmoment:2.000000 total=1 count=0 changed=1"),
    `A OK: pollaczek-khinchine-waiting list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "pollaczek-khinchine-waiting-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op PollaczekKhinchineWaitingRefusal") &&
    lines.includes("reconfigure PollaczekKhinchineWaitingRefusal") &&
    lines.includes("query-before-configure PollaczekKhinchineWaitingRefusal") &&
    lines.includes("bad-pkfigures PollaczekKhinchineWaitingRefusal") &&
    lines.includes("bad-probe PollaczekKhinchineWaitingRefusal") &&
    lines.includes("pkfigures-on-query PollaczekKhinchineWaitingRefusal") &&
    lines.includes("secret-name PollaczekKhinchineWaitingRefusal") &&
    lines.includes("secret-field PollaczekKhinchineWaitingRefusal") &&
    lines.includes("unknown-field PollaczekKhinchineWaitingRefusal") &&
    lines.includes("op must be one of") &&
    lines.includes("reconfigure refused") &&
    lines.includes("query before configure") &&
    lines.includes("bad pkfigures") &&
    lines.includes("bad probe") &&
    lines.includes("query carries pkfigures") &&
    lines.includes("secret-named") &&
    lines.includes("secret-named field") &&
    lines.includes("unknown field") &&
    lines.includes("clean main:query:queried:key=probe=1:value=4:items=probe=1,meanwait=4.000000:total=2:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "pollaczek-khinchine-waiting-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "pollaczek-khinchine-waiting-b1").length})`);
  const d = runMode(sd, "pollaczek-khinchine-waiting-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage PollaczekKhinchineWaitingRefusal") &&
    dlines.includes("direct-secret PollaczekKhinchineWaitingRefusal") &&
    dlines.includes("direct-bad-pkfigures PollaczekKhinchineWaitingRefusal") &&
    dlines.includes("non-object spec") &&
    dlines.includes("secret-named") &&
    dlines.includes("bad pkfigures") &&
    dlines.includes("clean main:status:status:key=result=meanwait:4.000000|arrivalrate:0.800000|meanservice:1.000000|secondmoment:2.000000:value=4") &&
    trapEvents(sd, "pollaczek-khinchine-waiting-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "pollaczek-khinchine-waiting-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "pollaczek-khinchine-waiting-c1").length >= 1 &&
      queueStatus(sd, "pollaczek-khinchine-waiting-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "pollaczek-khinchine-waiting-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "pollaczek-khinchine-waiting-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "pollaczek-khinchine-waiting-c1");
  const ev = trapEvents(sd, "pollaczek-khinchine-waiting-c1");
  check(drv2.rc === 0 && queueStatus(sd, "pollaczek-khinchine-waiting-c1") === "done" &&
    String(r.value).includes("kill:yes:main:query:queried:key=probe=1:value=4:items=probe=1,meanwait=4.000000:total=2:count=1:changed=1") &&
    ev.length === 2,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "pollaczek-khinchine-waiting-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "pollaczek-khinchine-waiting-d1") === "done" &&
    String(r.result?.value).includes("mock:main:configure:configured:key=result=meanwait:4.000000|arrivalrate:0.800000|meanservice:1.000000|secondmoment:2.000000:value=4"),
    `D OK: mock leg — host-owned pollaczek-khinchine-waiting identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
