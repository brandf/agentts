#!/usr/bin/env bun
/**
 * dbscan trap (PM sequence 2026-12-23t slice 3).
 *   A. Basic: exact sequence;
 *      journal + timeline + dbscan list.
 *   B. Hostile: bad-op, duplicate-point, duplicate-id, cluster-empty, bad-eps, bad-minpts, eps-on-add, secret-name, secret-field, unknown-field
 *      refused named DbscanRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned dbscan same.
 *   DBSCAN_WORKDIR=<dir> bun tests/test-dbscan.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-dbscan.ts");
const WORKDIR = process.env.DBSCAN_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "dbscan-"));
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
  return journalEvents(sd, runId).filter((e) => ["dbscan-point-added", "dbscan-clustered", "dbscan-status"].includes(e.event));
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
  const r = runMode(sd, "dbscan-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "dbscan-a1") === "done" &&
    lines.includes("embeds:add-point:point-added:key=a=0,0:value=1:items=a=0,0:total=1:count=0:changed=1") &&
    lines.includes("embeds:cluster:clustered:key=clusters:2:value=2:items=cluster0=a;b;c,cluster1=d;e,noise=f:total=6:count=1:changed=1:points=a=0,0;b=1,0;c=0,1;d=10,10;e=11,10;f=50,50:clusterings=eps1.5:min2:2") &&
    lines.includes("embeds:status:status:key=points:value=6:items=a=0,0,b=1,0,c=0,1,d=10,10,e=11,10,f=50,50:total=6:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "dbscan-a1");
  check(ev.length === 8,
    `A OK: dbscan events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "dbscan-a1", "--state-dir", sd]);
  check(tl.out.includes('dbscan "embeds" point-added key=a=0,0 total=1 count=0'),
    `A OK: timeline names the dbscan in plain words`);
  const list = cli(["dbscan", "list", "dbscan-a1", "--name", "embeds", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["dbscan"].length === 8 &&
    parsed["dbscan"].every((e: any) => e.name === "embeds"),
    `A OK: dbscan list --name --json queries records`);
  const plain = cli(["dbscan", "list", "dbscan-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('dbscan "embeds" add-point point-added key=a=0,0 total=1 count=0 changed=1'),
    `A OK: dbscan list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "dbscan-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op DbscanRefusal") &&
    lines.includes("duplicate-point DbscanRefusal") &&
    lines.includes("duplicate-id DbscanRefusal") &&
    lines.includes("cluster-empty DbscanRefusal") &&
    lines.includes("bad-eps DbscanRefusal") &&
    lines.includes("bad-minpts DbscanRefusal") &&
    lines.includes("eps-on-add DbscanRefusal") &&
    lines.includes("secret-name DbscanRefusal") &&
    lines.includes("secret-field DbscanRefusal") &&
    lines.includes("unknown-field DbscanRefusal") &&
    lines.includes("duplicate point") &&
    lines.includes("cluster over no points") &&
    lines.includes("secret-named") &&
    lines.includes("clean embeds:cluster:clustered:key=clusters:1:value=1:items=cluster0=a;b,noise=-:total=2:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "dbscan-b1").length === 3,
    `B OK: only the clean records journaled (${trapEvents(sd, "dbscan-b1").length})`);
  const d = runMode(sd, "dbscan-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage DbscanRefusal") &&
    dlines.includes("direct-secret DbscanRefusal") &&
    dlines.includes("direct-x-garbage DbscanRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean embeds:status:status:key=points:value=1:items=a=0,0:total=1:count=0:changed=0") &&
    trapEvents(sd, "dbscan-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "dbscan-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "dbscan-c1").length >= 2 &&
      queueStatus(sd, "dbscan-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "dbscan-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "dbscan-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "dbscan-c1");
  const ev = trapEvents(sd, "dbscan-c1");
  check(drv2.rc === 0 && queueStatus(sd, "dbscan-c1") === "done" &&
    String(r.value).includes('kill:yes:embeds:cluster:clustered:key=clusters:1:value=1:items=cluster0=a;b,noise=-:total=2:count=1:changed=1') &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "dbscan-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "dbscan-d1") === "done" &&
    String(r.result?.value).includes('mock:embeds:add-point:point-added:key=a=0,0:value=1'),
    `D OK: mock leg — host-owned dbscan identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
