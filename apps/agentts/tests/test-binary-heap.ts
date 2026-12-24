#!/usr/bin/env bun
/**
 * binary-heap trap (PM sequence 2026-12-23y slice 1).
 *   A. Basic: exact sequence;
 *      journal + timeline + binary-heap list.
 *   B. Hostile: bad-op, reconfigure, extract-before-configure, bad-values, empty-heap, values-on-extract, secret-name, secret-field, unknown-field
 *      refused named BinaryHeapRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned binary-heap same.
 *   BINARY_HEAP_WORKDIR=<dir> bun tests/test-binary-heap.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-binary-heap.ts");
const WORKDIR = process.env.BINARY_HEAP_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "binary-heap-"));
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
  return journalEvents(sd, runId).filter((e) => ["binary-heap-configured", "binary-heap-extracted", "binary-heap-status"].includes(e.event));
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
  const r = runMode(sd, "binary-heap-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "binary-heap-a1") === "done" &&
    lines.includes("main:configure:configured:key=min=1@4:value=6:items=1@4,3@1,8@5,7@0,3@3,9@2:total=1:count=0:changed=1:config=heap=1@4|3@1|8@5|7@0|3@3|9@2:computations=-") &&
    lines.includes("main:extract:extracted:key=1@4:value=1:items=value=1,index=4,remaining=5:total=1:count=1:changed=1") &&
    lines.includes("main:status:status:key=heap:value=5:items=3@1,3@3,8@5,7@0,9@2:total=1:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "binary-heap-a1");
  check(ev.length === 3,
    `A OK: binary-heap events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "binary-heap-a1", "--state-dir", sd]);
  check(tl.out.includes("binary-heap \"main\" configured key=min=1@4 total=1 count=0"),
    `A OK: timeline names the binary-heap in plain words`);
  const list = cli(["binary-heap", "list", "binary-heap-a1", "--name", "main", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["binary-heap"].length === 3 &&
    parsed["binary-heap"].every((e: any) => e.name === "main"),
    `A OK: binary-heap list --name --json queries records`);
  const plain = cli(["binary-heap", "list", "binary-heap-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("binary-heap \"main\" configure configured key=min=1@4 total=1 count=0 changed=1"),
    `A OK: binary-heap list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "binary-heap-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op BinaryHeapRefusal") &&
    lines.includes("reconfigure BinaryHeapRefusal") &&
    lines.includes("extract-before-configure BinaryHeapRefusal") &&
    lines.includes("bad-values BinaryHeapRefusal") &&
    lines.includes("empty-heap BinaryHeapRefusal") &&
    lines.includes("values-on-extract BinaryHeapRefusal") &&
    lines.includes("secret-name BinaryHeapRefusal") &&
    lines.includes("secret-field BinaryHeapRefusal") &&
    lines.includes("unknown-field BinaryHeapRefusal") &&
    lines.includes("reconfigure refused") &&
    lines.includes("extract before configure") &&
    lines.includes("bad values") &&
    lines.includes("empty heap") &&
    lines.includes("secret-named") &&
    lines.includes("clean main:extract:extracted:key=1@4:value=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "binary-heap-b1").length === 4,
    `B OK: only the clean records journaled (${trapEvents(sd, "binary-heap-b1").length})`);
  const d = runMode(sd, "binary-heap-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage BinaryHeapRefusal") &&
    dlines.includes("direct-secret BinaryHeapRefusal") &&
    dlines.includes("direct-bad-values BinaryHeapRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean main:status:status:key=heap:value=6:items=1@4,3@1,8@5,7@0,3@3,9@2:total=1:count=0:changed=0") &&
    trapEvents(sd, "binary-heap-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "binary-heap-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "binary-heap-c1").length >= 1 &&
      queueStatus(sd, "binary-heap-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "binary-heap-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "binary-heap-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "binary-heap-c1");
  const ev = trapEvents(sd, "binary-heap-c1");
  check(drv2.rc === 0 && queueStatus(sd, "binary-heap-c1") === "done" &&
    String(r.value).includes("kill:yes:main:extract:extracted:key=1@4:value=1:items=value=1,index=4,remaining=5:total=1:count=1:changed=1") &&
    ev.length === 2,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "binary-heap-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "binary-heap-d1") === "done" &&
    String(r.result?.value).includes("mock:main:configure:configured:key=min=1@4:value=6"),
    `D OK: mock leg — host-owned binary-heap identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
