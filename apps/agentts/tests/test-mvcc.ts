#!/usr/bin/env bun
/**
 * MVCC trap (PM sequence 2026-12-23m slice 6).
 *   A. Basic: exact sequence;
 *      journal + timeline + mvcc list.
 *   B. Hostile: bad-op, bad-tx, unknown-tx, duplicate-begin, bad-data, key-on-begin, data-on-read, secret-name, secret-field, unknown-field
 *      refused named MvccRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned mvcc same.
 *   MVCC_WORKDIR=<dir> bun tests/test-mvcc.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-mvcc.ts");
const WORKDIR = process.env.MVCC_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "mvcc-"));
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
  return journalEvents(sd, runId).filter((e) => ["mvcc-begun", "mvcc-written", "mvcc-read", "mvcc-committed", "mvcc-aborted", "mvcc-status"].includes(e.event));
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
  const r = runMode(sd, "mvcc-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "mvcc-a1") === "done" &&
    lines.includes("store:begin:begun:key=tx1:value=0:items=tx1@0=open:total=0:count=1:changed=1") &&
    lines.includes("store:write:written:key=k:value=-:items=tx1@0=open:k=alpha:total=0:count=1:changed=1") &&
    lines.includes("store:commit:committed:key=tx1:value=1:items=k@1=alpha,tx1@0=committed:total=1:count=0:changed=1") &&
    lines.includes("store:begin:begun:key=tx2:value=1:items=k@1=alpha,tx1@0=committed,tx2@1=open:total=1:count=1:changed=1") &&
    lines.includes("store:begin:begun:key=tx3:value=1:items=k@1=alpha,tx1@0=committed,tx2@1=open,tx3@1=open:total=1:count=2:changed=1") &&
    lines.includes("store:write:written:key=k:value=-:items=k@1=alpha,tx1@0=committed,tx2@1=open:k=beta,tx3@1=open:total=1:count=2:changed=1") &&
    lines.includes("store:commit:committed:key=tx2:value=2:items=k@1=alpha,k@2=beta,tx1@0=committed,tx2@1=committed,tx3@1=open:total=2:count=1:changed=1") &&
    lines.includes("store:read:read:key=k:value=1:items=k@1=alpha,k@2=beta,tx1@0=committed,tx2@1=committed,tx3@1=open:total=2:count=1:changed=0") &&
    lines.includes("store:write:written:key=k:value=-:items=k@1=alpha,k@2=beta,tx1@0=committed,tx2@1=committed,tx3@1=open:k=gamma:total=2:count=1:changed=1") &&
    lines.includes("commit-conflict MvccRefusal") &&
    lines.includes("store:abort:aborted:key=tx3:value=1:items=k@1=alpha,k@2=beta,tx1@0=committed,tx2@1=committed,tx3@1=aborted:total=2:count=0:changed=1") &&
    lines.includes("store:status:status:key=-:value=2:items=k@1=alpha,k@2=beta,tx1@0=committed,tx2@1=committed,tx3@1=aborted:total=2:count=0:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "mvcc-a1");
  check(ev.length === 11,
    `A OK: mvcc events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "mvcc-a1", "--state-dir", sd]);
  check(tl.out.includes("mvcc \"store\" begun key=tx1 total=0 count=1"),
    `A OK: timeline names the mvcc in plain words`);
  const list = cli(["mvcc", "list", "mvcc-a1", "--name", "store", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.mvcc.length === 11 &&
    parsed.mvcc.every((e: any) => e.name === "store"),
    `A OK: mvcc list --name --json queries records`);
  const plain = cli(["mvcc", "list", "mvcc-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("mvcc \"store\" begin begun key=tx1 total=0 count=1 changed=1"),
    `A OK: mvcc list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "mvcc-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op MvccRefusal") &&
    lines.includes("bad-tx MvccRefusal") &&
    lines.includes("unknown-tx MvccRefusal") &&
    lines.includes("duplicate-begin MvccRefusal") &&
    lines.includes("bad-data MvccRefusal") &&
    lines.includes("key-on-begin MvccRefusal") &&
    lines.includes("data-on-read MvccRefusal") &&
    lines.includes("secret-name MvccRefusal") &&
    lines.includes("secret-field MvccRefusal") &&
    lines.includes("unknown-field MvccRefusal") &&
    lines.includes("secret-named") &&
    lines.includes("clean store:write:written:key=k:value=-:items=tx1@0=open:k=alpha:total=0:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "mvcc-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "mvcc-b1").length})`);
  const d = runMode(sd, "mvcc-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage MvccRefusal") &&
    dlines.includes("direct-secret MvccRefusal") &&
    dlines.includes("direct-tx-garbage MvccRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean store:write:written:key=k:value=-:items=tx1@0=open:k=alpha:total=0:count=1:changed=1") &&
    trapEvents(sd, "mvcc-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "mvcc-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "mvcc-c1").length >= 1 &&
      queueStatus(sd, "mvcc-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "mvcc-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "mvcc-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "mvcc-c1");
  const ev = trapEvents(sd, "mvcc-c1");
  check(drv2.rc === 0 && queueStatus(sd, "mvcc-c1") === "done" &&
    String(r.value).includes("kill:yes:store:status:status:key=-:value=1:items=k@1=alpha,tx1@0=committed:total=1:count=0:changed=0") &&
    ev.length === 4,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "mvcc-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "mvcc-d1") === "done" &&
    String(r.result?.value).includes("mock:store:begin:begun:key=tx1:value=0:items=tx1@0=open:total=0:count=1:changed=1"),
    `D OK: mock leg — host-owned mvcc identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
