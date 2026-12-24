#!/usr/bin/env bun
/**
 * bipartite-matching trap (PM sequence 2026-12-23q slice 7).
 *   A. Basic: exact sequence;
 *      journal + timeline + bipartite-matching list.
 *   B. Hostile: bad-op, duplicate-edge, match-empty, left-on-match, bad-left, secret-name, secret-field, unknown-field
 *      refused named BipartiteMatchingRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned bipartite-matching same.
 *   BIPARTITE_MATCHING_WORKDIR=<dir> bun tests/test-bipartite-matching.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-bipartite-matching.ts");
const WORKDIR = process.env.BIPARTITE_MATCHING_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bipartite-matching-"));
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
  return journalEvents(sd, runId).filter((e) => ["bipartite-matching-edge-added", "bipartite-matching-matched", "bipartite-matching-status"].includes(e.event));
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
  const r = runMode(sd, "bipartite-matching-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "bipartite-matching-a1") === "done" &&
    lines.includes("assign:add-edge:edge-added:key=l1>r1:value=1:items=l1>r1:total=1:count=0:changed=1:edges=l1>r1:matchings=-") &&
    lines.includes("assign:match:matched:key=matching:value=3:items=l1=r2,l2=r1,l3=r3:total=4:count=1:changed=1:edges=l1>r1;l1>r2;l2>r1;l3>r3:matchings=l1=r2,l2=r1,l3=r3") &&
    lines.includes("assign:status:status:key=graph:value=4:items=l1>r1,l1>r2,l2>r1,l3>r3:total=4:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "bipartite-matching-a1");
  check(ev.length === 6,
    `A OK: bipartite-matching events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "bipartite-matching-a1", "--state-dir", sd]);
  check(tl.out.includes('bipartite-matching "assign" edge-added key=l1>r1 total=1 count=0'),
    `A OK: timeline names the bipartite-matching in plain words`);
  const list = cli(["bipartite-matching", "list", "bipartite-matching-a1", "--name", "assign", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.bipartiteMatching.length === 6 &&
    parsed.bipartiteMatching.every((e: any) => e.name === "assign"),
    `A OK: bipartite-matching list --name --json queries records`);
  const plain = cli(["bipartite-matching", "list", "bipartite-matching-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('bipartite-matching "assign" add-edge edge-added key=l1>r1 total=1 count=0 changed=1'),
    `A OK: bipartite-matching list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "bipartite-matching-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op BipartiteMatchingRefusal") &&
    lines.includes("duplicate-edge BipartiteMatchingRefusal") &&
    lines.includes("match-empty BipartiteMatchingRefusal") &&
    lines.includes("left-on-match BipartiteMatchingRefusal") &&
    lines.includes("bad-left BipartiteMatchingRefusal") &&
    lines.includes("secret-name BipartiteMatchingRefusal") &&
    lines.includes("secret-field BipartiteMatchingRefusal") &&
    lines.includes("unknown-field BipartiteMatchingRefusal") &&
    lines.includes("duplicate edge") &&
    lines.includes("match over empty") &&
    lines.includes("secret-named") &&
    lines.includes("clean assign:match:matched:key=matching:value=2:items=l1=r2,l2=r1:total=3:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "bipartite-matching-b1").length === 4,
    `B OK: only the clean records journaled (${trapEvents(sd, "bipartite-matching-b1").length})`);
  const d = runMode(sd, "bipartite-matching-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage BipartiteMatchingRefusal") &&
    dlines.includes("direct-secret BipartiteMatchingRefusal") &&
    dlines.includes("direct-left-garbage BipartiteMatchingRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean assign:status:status:key=graph:value=3:items=l1>r1,l1>r2,l2>r1:total=3:count=0:changed=0") &&
    trapEvents(sd, "bipartite-matching-b2").length === 4,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "bipartite-matching-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "bipartite-matching-c1").length >= 4 &&
      queueStatus(sd, "bipartite-matching-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "bipartite-matching-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "bipartite-matching-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "bipartite-matching-c1");
  const ev = trapEvents(sd, "bipartite-matching-c1");
  check(drv2.rc === 0 && queueStatus(sd, "bipartite-matching-c1") === "done" &&
    String(r.value).includes('kill:yes:assign:match:matched:key=matching:value=3:items=l1=r2,l2=r1,l3=r3:total=4:count=1:changed=1:edges=l1>r1;l1>r2;l2>r1;l3>r3:matchings=l1=r2,l2=r1,l3=r3') &&
    ev.length === 5,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "bipartite-matching-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "bipartite-matching-d1") === "done" &&
    String(r.result?.value).includes('mock:assign:add-edge:edge-added:key=l1>r1:value=1:items=l1>r1:total=1:count=0:changed=1:edges=l1>r1:matchings=-'),
    `D OK: mock leg — host-owned bipartite-matching identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
