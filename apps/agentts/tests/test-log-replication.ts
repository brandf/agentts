#!/usr/bin/env bun
/**
 * Log-replication trap (PM sequence 2026-12-23k slice 6).
 *   A. Basic: append x3, replicate ada x2 bob, commit, status;
 *      journal + timeline + log-replication list.
 *   B. Hostile: bad op, replication gap, beyond the log, unreplicated commit, entry on status, secret name/field, unknown field
 *      refused named LogReplicationRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned log-replication same.
 *   LOG_REPLICATION_WORKDIR=<dir> bun tests/test-log-replication.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-log-replication.ts");
const WORKDIR = process.env.LOG_REPLICATION_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "log-replication-"));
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
  return journalEvents(sd, runId).filter((e) => ["log-replication-appended", "log-replication-replicated", "log-replication-committed", "log-replication-status"].includes(e.event));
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
  const r = runMode(sd, "log-replication-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "log-replication-a1") === "done" &&
    lines.includes("log:append:appended:entry=alpha:follower=-:index=1:entries=1:commitIndex=0:followers=-:lag=1") &&
    lines.includes("log:append:appended:entry=gamma:follower=-:index=3:entries=3:commitIndex=0:followers=-:lag=3") &&
    lines.includes("log:replicate:replicated:entry=-:follower=ada:index=2:entries=3:commitIndex=0:followers=ada=2:lag=3") &&
    lines.includes("log:replicate:replicated:entry=-:follower=bob:index=1:entries=3:commitIndex=0:followers=ada=2+bob=1:lag=3") &&
    lines.includes("log:commit:committed:entry=-:follower=-:index=2:entries=3:commitIndex=2:followers=ada=2+bob=1:lag=1") &&
    lines.includes("log:status:status:entry=-:follower=-:index=-:entries=3:commitIndex=2:followers=ada=2+bob=1:lag=1"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "log-replication-a1");
  check(ev.length === 8,
    `A OK: log-replication events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "log-replication-a1", "--state-dir", sd]);
  check(tl.out.includes("log-replication \"log\" appended index=1 entries=1 commitIndex=0"),
    `A OK: timeline names the log-replication in plain words`);
  const list = cli(["log-replication", "list", "log-replication-a1", "--name", "log", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.logReplication.length === 8 &&
    parsed.logReplication.every((e: any) => e.name === "log"),
    `A OK: log-replication list --name --json queries records`);
  const plain = cli(["log-replication", "list", "log-replication-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("log-replication \"log\" append appended entry=alpha follower=null index=1 entries=1 commitIndex=0"),
    `A OK: log-replication list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "log-replication-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op LogReplicationRefusal") &&
    lines.includes("gap LogReplicationRefusal") &&
    lines.includes("beyond-log LogReplicationRefusal") &&
    lines.includes("unreplicated-commit LogReplicationRefusal") &&
    lines.includes("entry-on-status LogReplicationRefusal") &&
    lines.includes("secret-name LogReplicationRefusal") &&
    lines.includes("secret-field LogReplicationRefusal") &&
    lines.includes("unknown-field LogReplicationRefusal") &&
    lines.includes("secret-named") &&
    lines.includes("clean log:replicate:replicated:entry=-:follower=ada:index=1:entries=2:commitIndex=0:followers=ada=1:lag=2"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "log-replication-b1").length === 3,
    `B OK: only the clean records journaled (${trapEvents(sd, "log-replication-b1").length})`);
  const d = runMode(sd, "log-replication-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage LogReplicationRefusal") &&
    dlines.includes("direct-secret LogReplicationRefusal") &&
    dlines.includes("direct-index-garbage LogReplicationRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean log:status:status:entry=-:follower=-:index=-:entries=1:commitIndex=0:followers=-:lag=1") &&
    trapEvents(sd, "log-replication-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "log-replication-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "log-replication-c1").length >= 1 &&
      queueStatus(sd, "log-replication-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "log-replication-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "log-replication-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "log-replication-c1");
  const ev = trapEvents(sd, "log-replication-c1");
  check(drv2.rc === 0 && queueStatus(sd, "log-replication-c1") === "done" &&
    String(r.value).includes("kill:yes:log:status:status:entry=-:follower=-:index=-:entries=1:commitIndex=0:followers=ada=1:lag=1") &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "log-replication-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "log-replication-d1") === "done" &&
    String(r.result?.value).includes("mock:log:append:appended:entry=alpha:follower=-:index=1:entries=1:commitIndex=0:followers=-:lag=1"),
    `D OK: mock leg — host-owned log-replication identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
