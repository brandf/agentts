#!/usr/bin/env bun
/**
 * segment-tree trap (PM sequence 2026-12-23r slice 2).
 *   A. Basic: exact sequence;
 *      journal + timeline + segment-tree list.
 *   B. Hostile: bad-op, reconfigure, update-before-configure, range-before-configure, index-out-of-bounds, range-out-of-bounds, range-inverted, size-on-update, bad-value, secret-name, secret-field, unknown-field
 *      refused named SegmentTreeRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned segment-tree same.
 *   SEGMENT_TREE_WORKDIR=<dir> bun tests/test-segment-tree.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-segment-tree.ts");
const WORKDIR = process.env.SEGMENT_TREE_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "segment-tree-"));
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
  return journalEvents(sd, runId).filter((e) => ["segment-tree-configured", "segment-tree-updated", "segment-tree-ranged", "segment-tree-status"].includes(e.event));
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
  const r = runMode(sd, "segment-tree-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "segment-tree-a1") === "done" &&
    lines.includes("win:configure:configured:key=cells:value=5:items=0,0,0,0,0:total=5:count=0:changed=1:cells=0;0;0;0;0:queries=-") &&
    lines.includes("win:range:ranged:key=2-4:value=5:items=sum=5,min=-2,max=7:total=5:count=5:changed=1:cells=4;-2;7;0;3:queries=1=4;2=-2;3=7;5=3;2-4:5/-2/7") &&
    lines.includes("win:range:ranged:key=1-5:value=12:items=sum=12,min=-2,max=7:total=5:count=6:changed=1") &&
    lines.includes("win:status:status:key=cells:value=12:items=4,-2,7,0,3:total=5:count=6:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "segment-tree-a1");
  check(ev.length === 8,
    `A OK: segment-tree events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "segment-tree-a1", "--state-dir", sd]);
  check(tl.out.includes("segment-tree \"win\" configured key=cells total=5 count=0"),
    `A OK: timeline names the segment-tree in plain words`);
  const list = cli(["segment-tree", "list", "segment-tree-a1", "--name", "win", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.segmentTree.length === 8 &&
    parsed.segmentTree.every((e: any) => e.name === "win"),
    `A OK: segment-tree list --name --json queries records`);
  const plain = cli(["segment-tree", "list", "segment-tree-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("segment-tree \"win\" configure configured key=cells total=5 count=0 changed=1"),
    `A OK: segment-tree list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "segment-tree-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op SegmentTreeRefusal") &&
    lines.includes("reconfigure SegmentTreeRefusal") &&
    lines.includes("update-before-configure SegmentTreeRefusal") &&
    lines.includes("range-before-configure SegmentTreeRefusal") &&
    lines.includes("index-out-of-bounds SegmentTreeRefusal") &&
    lines.includes("range-out-of-bounds SegmentTreeRefusal") &&
    lines.includes("range-inverted SegmentTreeRefusal") &&
    lines.includes("size-on-update SegmentTreeRefusal") &&
    lines.includes("bad-value SegmentTreeRefusal") &&
    lines.includes("secret-name SegmentTreeRefusal") &&
    lines.includes("secret-field SegmentTreeRefusal") &&
    lines.includes("unknown-field SegmentTreeRefusal") &&
    lines.includes("already configured") &&
    lines.includes("before configure") &&
    lines.includes("out of bounds") &&
    lines.includes("secret-named") &&
    lines.includes("clean win:range:ranged:key=1-3:value=9:items=sum=9,min=0,max=9:total=3:count=2:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "segment-tree-b1").length === 3,
    `B OK: only the clean records journaled (${trapEvents(sd, "segment-tree-b1").length})`);
  const d = runMode(sd, "segment-tree-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage SegmentTreeRefusal") &&
    dlines.includes("direct-secret SegmentTreeRefusal") &&
    dlines.includes("direct-index-garbage SegmentTreeRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean win:status:status:key=cells:value=0:items=0,0:total=2:count=0:changed=0") &&
    trapEvents(sd, "segment-tree-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "segment-tree-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "segment-tree-c1").length >= 3 &&
      queueStatus(sd, "segment-tree-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "segment-tree-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "segment-tree-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "segment-tree-c1");
  const ev = trapEvents(sd, "segment-tree-c1");
  check(drv2.rc === 0 && queueStatus(sd, "segment-tree-c1") === "done" &&
    String(r.value).includes("kill:yes:win:range:ranged:key=1-3:value=4:items=sum=4,min=-1,max=5:total=3:count=3:changed=1:cells=5;0;-1:queries=1=5;3=-1;1-3:4/-1/5") &&
    ev.length === 4,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "segment-tree-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "segment-tree-d1") === "done" &&
    String(r.result?.value).includes("mock:win:configure:configured:key=cells:value=5:items=0,0,0,0,0:total=5:count=0:changed=1:cells=0;0;0;0;0:queries=-"),
    `D OK: mock leg — host-owned segment-tree identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
