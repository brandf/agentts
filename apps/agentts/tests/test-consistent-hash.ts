#!/usr/bin/env bun
/**
 * Consistent-hash trap (PM sequence 2026-12-23l slice 3).
 *   A. Basic: exact sequence;
 *      journal + timeline + consistent-hash list.
 *   B. Hostile: bad-op, duplicate-node, remove-unknown, weight-zero, key-on-add, node-on-lookup, secret-node, secret-name, secret-field, unknown-field
 *      refused named ConsistentHashRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned consistent-hash same.
 *   CONSISTENT_HASH_WORKDIR=<dir> bun tests/test-consistent-hash.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-consistent-hash.ts");
const WORKDIR = process.env.CONSISTENT_HASH_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "consistent-hash-"));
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
  return journalEvents(sd, runId).filter((e) => ["consistent-hash-added", "consistent-hash-removed", "consistent-hash-looked-up", "consistent-hash-status"].includes(e.event));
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
  const r = runMode(sd, "consistent-hash-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "consistent-hash-a1") === "done" &&
    lines.includes("ring:add:added:key=ada:value=2:items=ada=2:total=2:count=1:changed=1") &&
    lines.includes("ring:add:added:key=bob:value=1:items=ada=2,bob=1:total=3:count=2:changed=1") &&
    lines.includes("ring:add:added:key=cy:value=3:items=ada=2,bob=1,cy=3:total=6:count=3:changed=1") &&
    lines.includes("ring:lookup:looked-up:key=job-a>bob:value=791:items=ada=2,bob=1,cy=3:total=6:count=3:changed=0") &&
    lines.includes("ring:remove:removed:key=bob:value=1:items=ada=2,cy=3:total=5:count=2:changed=1") &&
    lines.includes("ring:lookup:looked-up:key=job-a>ada:value=791:items=ada=2,cy=3:total=5:count=2:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "consistent-hash-a1");
  check(ev.length === 6,
    `A OK: consistent-hash events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "consistent-hash-a1", "--state-dir", sd]);
  check(tl.out.includes("consistent-hash \"ring\" added key=ada total=2 count=1"),
    `A OK: timeline names the consistent-hash in plain words`);
  const list = cli(["consistent-hash", "list", "consistent-hash-a1", "--name", "ring", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.consistentHash.length === 6 &&
    parsed.consistentHash.every((e: any) => e.name === "ring"),
    `A OK: consistent-hash list --name --json queries records`);
  const plain = cli(["consistent-hash", "list", "consistent-hash-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("consistent-hash \"ring\" add added key=ada total=2 count=1 changed=1"),
    `A OK: consistent-hash list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "consistent-hash-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op ConsistentHashRefusal") &&
    lines.includes("duplicate-node ConsistentHashRefusal") &&
    lines.includes("remove-unknown ConsistentHashRefusal") &&
    lines.includes("weight-zero ConsistentHashRefusal") &&
    lines.includes("key-on-add ConsistentHashRefusal") &&
    lines.includes("node-on-lookup ConsistentHashRefusal") &&
    lines.includes("secret-node ConsistentHashRefusal") &&
    lines.includes("secret-name ConsistentHashRefusal") &&
    lines.includes("secret-field ConsistentHashRefusal") &&
    lines.includes("unknown-field ConsistentHashRefusal") &&
    lines.includes("secret-named") &&
    lines.includes("clean ring:lookup:looked-up:key=beta>ada:value=99:items=ada=2:total=2:count=1:changed=0"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "consistent-hash-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "consistent-hash-b1").length})`);
  const d = runMode(sd, "consistent-hash-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage ConsistentHashRefusal") &&
    dlines.includes("direct-secret ConsistentHashRefusal") &&
    dlines.includes("direct-weight-garbage ConsistentHashRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean ring:status:status:key=-:value=-:items=ada=2:total=2:count=1:changed=0") &&
    trapEvents(sd, "consistent-hash-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "consistent-hash-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "consistent-hash-c1").length >= 1 &&
      queueStatus(sd, "consistent-hash-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "consistent-hash-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "consistent-hash-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "consistent-hash-c1");
  const ev = trapEvents(sd, "consistent-hash-c1");
  check(drv2.rc === 0 && queueStatus(sd, "consistent-hash-c1") === "done" &&
    String(r.value).includes("kill:yes:ring:lookup:looked-up:key=job-a>bob:value=791:items=ada=2,bob=1:total=3:count=2:changed=0") &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "consistent-hash-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "consistent-hash-d1") === "done" &&
    String(r.result?.value).includes("mock:ring:add:added:key=ada:value=2:items=ada=2:total=2:count=1:changed=1"),
    `D OK: mock leg — host-owned consistent-hash identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
