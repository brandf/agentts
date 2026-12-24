#!/usr/bin/env bun
/**
 * Streak trap (PM sequence 2026-12-23j slice 6).
 *   A. Basic: record x6, alert at threshold, status;
 *      journal + timeline + streak list.
 *   B. Hostile: bad op/outcome/threshold, outcome on status, secret name/field, unknown field
 *      refused named StreakRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned streak same.
 *   STREAK_WORKDIR=<dir> bun tests/test-streak.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-streak.ts");
const WORKDIR = process.env.STREAK_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "streak-"));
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
  return journalEvents(sd, runId).filter((e) => ["streak-recorded", "streak-status", "streak-reset"].includes(e.event));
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
  const r = runMode(sd, "streak-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "streak-a1") === "done" &&
    lines.includes("job:record:recorded:outcome=failure:current=1:best=1:total=1:successes=0:failures=1:threshold=3:alert=false") &&
    lines.includes("job:record:recorded:outcome=failure:current=2:best=2:total=2:successes=0:failures=2:threshold=3:alert=false") &&
    lines.includes("job:record:recorded:outcome=success:current=0:best=2:total=3:successes=1:failures=2:threshold=3:alert=false") &&
    lines.includes("job:record:recorded:outcome=failure:current=1:best=2:total=4:successes=1:failures=3:threshold=3:alert=false") &&
    lines.includes("job:record:recorded:outcome=failure:current=2:best=2:total=5:successes=1:failures=4:threshold=3:alert=false") &&
    lines.includes("job:record:recorded:outcome=failure:current=3:best=3:total=6:successes=1:failures=5:threshold=3:alert=true") &&
    lines.includes("job:status:status:outcome=null:current=3:best=3:total=6:successes=1:failures=5:threshold=3:alert=true"),
    `A OK: basic exact (${lines.slice(0, 1100)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "streak-a1");
  check(ev.length === 7,
    `A OK: streak events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "streak-a1", "--state-dir", sd]);
  check(tl.out.includes('streak "job" recorded currentFailures=1 alert=false'),
    `A OK: timeline names the streak in plain words`);
  const list = cli(["streak", "list", "streak-a1", "--name", 'job', "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.streak.length === 7 &&
    parsed.streak.every((e: any) => e.name === 'job'),
    `A OK: streak list --name --json queries records`);
  const plain = cli(["streak", "list", "streak-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('streak "job" record recorded outcome=failure currentFailures=1 alert=false'),
    `A OK: streak list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "streak-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op StreakRefusal") &&
    lines.includes("bad-outcome StreakRefusal") &&
    lines.includes("bad-threshold StreakRefusal") &&
    lines.includes("outcome-on-status StreakRefusal") &&
    lines.includes("secret-name StreakRefusal") &&
    lines.includes("secret-field StreakRefusal") &&
    lines.includes("unknown-field StreakRefusal") &&
    lines.includes("secret-named") &&
    lines.includes("clean job:record:recorded:outcome=failure:current=2:best=2:total=2:successes=0:failures=2:threshold=3:alert=false"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "streak-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "streak-b1").length})`);
  const d = runMode(sd, "streak-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage StreakRefusal") &&
    dlines.includes("direct-secret StreakRefusal") &&
    dlines.includes("direct-bad-outcome StreakRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean job:status:status:outcome=null:current=1:best=1:total=1:successes=0:failures=1:threshold=3:alert=false") &&
    trapEvents(sd, "streak-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "streak-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "streak-c1").length >= 1 &&
      queueStatus(sd, "streak-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "streak-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "streak-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "streak-c1");
  const ev = trapEvents(sd, "streak-c1");
  check(drv2.rc === 0 && queueStatus(sd, "streak-c1") === "done" &&
    String(r.value).includes('kill:yes:job:status:status:outcome=null:current=2:best=2:total=2:successes=0:failures=2:threshold=3:alert=false') &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "streak-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "streak-d1") === "done" &&
    String(r.result?.value).includes('mock:job:record:recorded:outcome=failure:current=1:best=1:total=1:successes=0:failures=1:threshold=3:alert=false'),
    `D OK: mock leg — host-owned streak identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
