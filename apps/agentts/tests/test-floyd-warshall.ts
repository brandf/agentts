#!/usr/bin/env bun
/**
 * floyd-warshall trap (PM sequence 2026-12-23s slice 1).
 *   A. Basic: exact sequence;
 *      journal + timeline + floyd-warshall list.
 *   B. Hostile: bad-op, self-edge, duplicate-edge, all-pairs-empty, negative-cycle, unknown-node, weight-on-status, bad-weight, secret-name, secret-field, unknown-field
 *      refused named FloydWarshallRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned floyd-warshall same.
 *   FLOYD_WARSHALL_WORKDIR=<dir> bun tests/test-floyd-warshall.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-floyd-warshall.ts");
const WORKDIR = process.env.FLOYD_WARSHALL_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "floyd-warshall-"));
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
  return journalEvents(sd, runId).filter((e) => ["floyd-warshall-edge-added", "floyd-warshall-all-pairs", "floyd-warshall-status"].includes(e.event));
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
  const r = runMode(sd, "floyd-warshall-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "floyd-warshall-a1") === "done" &&
    lines.includes("routes:add-edge:edge-added:key=a>b:3:value=1:items=a>b:3:total=1:count=0:changed=1:edges=a>b:3:routes=-") &&
    lines.includes("routes:all-pairs:all-pairs:key=all-pairs:value=20:items=a>a=0/a,a>b=3/b,a>c=5/b,a>d=6/b,b>a=inf/-,b>b=0/b,b>c=2/c,b>d=3/c,c>a=inf/-,c>b=inf/-,c>c=0/c,c>d=1/d,d>a=inf/-,d>b=inf/-,d>c=inf/-,d>d=0/d:total=5:count=1:changed=1") &&
    lines.includes("routes:status:status:key=graph:value=5:items=a>b:3,b>c:2,a>c:10,c>d:1,b>d:7:total=5:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "floyd-warshall-a1");
  check(ev.length === 7,
    `A OK: floyd-warshall events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "floyd-warshall-a1", "--state-dir", sd]);
  check(tl.out.includes("floyd-warshall \"routes\" edge-added key=a>b:3 total=1 count=0"),
    `A OK: timeline names the floyd-warshall in plain words`);
  const list = cli(["floyd-warshall", "list", "floyd-warshall-a1", "--name", "routes", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["floyd-warshall"].length === 7 &&
    parsed["floyd-warshall"].every((e: any) => e.name === "routes"),
    `A OK: floyd-warshall list --name --json queries records`);
  const plain = cli(["floyd-warshall", "list", "floyd-warshall-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("floyd-warshall \"routes\" add-edge edge-added key=a>b:3 total=1 count=0 changed=1"),
    `A OK: floyd-warshall list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "floyd-warshall-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op FloydWarshallRefusal") &&
    lines.includes("self-edge FloydWarshallRefusal") &&
    lines.includes("duplicate-edge FloydWarshallRefusal") &&
    lines.includes("all-pairs-empty FloydWarshallRefusal") &&
    lines.includes("negative-cycle FloydWarshallRefusal") &&
    lines.includes("unknown-node FloydWarshallRefusal") &&
    lines.includes("weight-on-status FloydWarshallRefusal") &&
    lines.includes("bad-weight FloydWarshallRefusal") &&
    lines.includes("secret-name FloydWarshallRefusal") &&
    lines.includes("secret-field FloydWarshallRefusal") &&
    lines.includes("unknown-field FloydWarshallRefusal") &&
    lines.includes("negative cycle") &&
    lines.includes("unknown node") &&
    lines.includes("secret-named") &&
    lines.includes("clean routes:all-pairs:all-pairs:key=a>c:value=4:items=a>c=4/b:total=2:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "floyd-warshall-b1").length === 5,
    `B OK: only the clean records journaled (${trapEvents(sd, "floyd-warshall-b1").length})`);
  const d = runMode(sd, "floyd-warshall-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage FloydWarshallRefusal") &&
    dlines.includes("direct-secret FloydWarshallRefusal") &&
    dlines.includes("direct-weight-garbage FloydWarshallRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean routes:status:status:key=graph:value=1:items=a>b:7:total=1:count=0:changed=0") &&
    trapEvents(sd, "floyd-warshall-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "floyd-warshall-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "floyd-warshall-c1").length >= 2 &&
      queueStatus(sd, "floyd-warshall-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "floyd-warshall-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "floyd-warshall-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "floyd-warshall-c1");
  const ev = trapEvents(sd, "floyd-warshall-c1");
  check(drv2.rc === 0 && queueStatus(sd, "floyd-warshall-c1") === "done" &&
    String(r.value).includes("kill:yes:routes:all-pairs:all-pairs:key=a>c:value=5:items=a>c=5/b:total=2:count=1:changed=1:edges=a>b:2;b>c:3:routes=a>c=5/b") &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "floyd-warshall-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "floyd-warshall-d1") === "done" &&
    String(r.result?.value).includes("mock:routes:add-edge:edge-added:key=a>b:3:value=1:items=a>b:3:total=1:count=0:changed=1:edges=a>b:3:routes=-"),
    `D OK: mock leg — host-owned floyd-warshall identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
