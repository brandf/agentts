#!/usr/bin/env bun
/**
 * dijkstra trap (PM sequence 2026-12-23q slice 1).
 *   A. Basic: exact sequence;
 *      journal + timeline + dijkstra list.
 *   B. Hostile: bad-op, self-edge, duplicate-edge, negative-weight, unknown-source, unreachable, weight-on-route, secret-name, secret-field, unknown-field
 *      refused named DijkstraRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned dijkstra same.
 *   DIJKSTRA_WORKDIR=<dir> bun tests/test-dijkstra.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-dijkstra.ts");
const WORKDIR = process.env.DIJKSTRA_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "dijkstra-"));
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
  return journalEvents(sd, runId).filter((e) => ["dijkstra-edge-added", "dijkstra-routed", "dijkstra-status"].includes(e.event));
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
  const r = runMode(sd, "dijkstra-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "dijkstra-a1") === "done" &&
    lines.includes("route:add-edge:edge-added:key=a>b:value=2:items=a>b:2:total=1:count=0:changed=1:edges=a>b:2:routes=-") &&
    lines.includes("route:route:routed:key=d:value=4:items=a,b,d:total=5:count=1:changed=1:edges=a>b:2;b>d:2;a>c:1;c>d:5;a>d:10:routes=a>d=4:a>b>d") &&
    lines.includes("route:status:status:key=graph:value=5:items=a,b,c,d:total=5:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "dijkstra-a1");
  check(ev.length === 7,
    `A OK: dijkstra events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "dijkstra-a1", "--state-dir", sd]);
  check(tl.out.includes('dijkstra "route" edge-added key=a>b total=1 count=0'),
    `A OK: timeline names the dijkstra in plain words`);
  const list = cli(["dijkstra", "list", "dijkstra-a1", "--name", "route", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.dijkstra.length === 7 &&
    parsed.dijkstra.every((e: any) => e.name === "route"),
    `A OK: dijkstra list --name --json queries records`);
  const plain = cli(["dijkstra", "list", "dijkstra-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('dijkstra "route" add-edge edge-added key=a>b total=1 count=0 changed=1'),
    `A OK: dijkstra list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "dijkstra-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op DijkstraRefusal") &&
    lines.includes("self-edge DijkstraRefusal") &&
    lines.includes("duplicate-edge DijkstraRefusal") &&
    lines.includes("negative-weight DijkstraRefusal") &&
    lines.includes("unknown-source DijkstraRefusal") &&
    lines.includes("unreachable DijkstraRefusal") &&
    lines.includes("weight-on-route DijkstraRefusal") &&
    lines.includes("secret-name DijkstraRefusal") &&
    lines.includes("secret-field DijkstraRefusal") &&
    lines.includes("unknown-field DijkstraRefusal") &&
    lines.includes("duplicate edge") &&
    lines.includes("unreachable in the directed graph") &&
    lines.includes("secret-named") &&
    lines.includes("clean route:route:routed:key=d:value=4:items=a,b,d:total=4:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "dijkstra-b1").length === 5,
    `B OK: only the clean records journaled (${trapEvents(sd, "dijkstra-b1").length})`);
  const d = runMode(sd, "dijkstra-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage DijkstraRefusal") &&
    dlines.includes("direct-secret DijkstraRefusal") &&
    dlines.includes("direct-weight-garbage DijkstraRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean route:status:status:key=graph:value=2:items=a,b,d:total=2:count=0:changed=0") &&
    trapEvents(sd, "dijkstra-b2").length === 3,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "dijkstra-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "dijkstra-c1").length >= 3 &&
      queueStatus(sd, "dijkstra-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "dijkstra-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "dijkstra-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "dijkstra-c1");
  const ev = trapEvents(sd, "dijkstra-c1");
  check(drv2.rc === 0 && queueStatus(sd, "dijkstra-c1") === "done" &&
    String(r.value).includes('kill:yes:route:route:routed:key=d:value=4:items=a,b,d:total=3:count=1:changed=1:edges=a>b:2;b>d:2;a>d:10:routes=a>d=4:a>b>d') &&
    ev.length === 4,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "dijkstra-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "dijkstra-d1") === "done" &&
    String(r.result?.value).includes('mock:route:add-edge:edge-added:key=a>b:value=2:items=a>b:2:total=1:count=0:changed=1:edges=a>b:2:routes=-'),
    `D OK: mock leg — host-owned dijkstra identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
