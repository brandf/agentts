#!/usr/bin/env bun
/**
 * fibonacci-heap trap (PM sequence 2026-12-24c slice 1).
 *   A. Basic: exact sequence;
 *      journal + timeline + fibonacci-heap list.
 *   B. Hostile: bad-op, reconfigure, extract-before-configure, duplicate-entry, bad-entry, bad-decrease, missing-decrease, extract-too-many, zero-takes, entries-on-extract, secret-name, secret-field, unknown-field
 *      refused named FibonacciHeapRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned fibonacci-heap same.
 *   FIBONACCI_HEAP_WORKDIR=<dir> bun tests/test-fibonacci-heap.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-fibonacci-heap.ts");
const WORKDIR = process.env.FIBONACCI_HEAP_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "fibonacci-heap-"));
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
  return journalEvents(sd, runId).filter((e) => ["fibonacci-heap-configured", "fibonacci-heap-extracted", "fibonacci-heap-status"].includes(e.event));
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
  const r = runMode(sd, "fibonacci-heap-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "fibonacci-heap-a1") === "done" &&
    lines.includes("main:configure:configured:key=root=d:1:value=1:items=a:10,b:3,c:7,d:1,e:8,f:4,g:9,h:2:total=3:count=0:changed=1:config=entries=a:10|b:3|c:7|d:1|e:8|f:4|g:9|h:2;roots=a|b|c|d|e|f|g|h;root=d:1:computations=-") &&
    lines.includes("main:extract:extracted:key=extracted=3:value=3:items=a:0,d:1,h:2:total=3:count=1:changed=1") &&
    lines.includes("main:status:status:key=root=d:1:value=1:items=a:10,b:3,c:7,d:1,e:8,f:4,g:9,h:2:total=3:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "fibonacci-heap-a1");
  check(ev.length === 3,
    `A OK: fibonacci-heap events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "fibonacci-heap-a1", "--state-dir", sd]);
  check(tl.out.includes("fibonacci-heap \"main\" configured key=root=d:1 total=3 count=0"),
    `A OK: timeline names the fibonacci-heap in plain words`);
  const list = cli(["fibonacci-heap", "list", "fibonacci-heap-a1", "--name", "main", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["fibonacci-heap"].length === 3 &&
    parsed["fibonacci-heap"].every((e: any) => e.name === "main"),
    `A OK: fibonacci-heap list --name --json queries records`);
  const plain = cli(["fibonacci-heap", "list", "fibonacci-heap-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("fibonacci-heap \"main\" configure configured key=root=d:1 total=3 count=0 changed=1"),
    `A OK: fibonacci-heap list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "fibonacci-heap-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op FibonacciHeapRefusal") &&
    lines.includes("reconfigure FibonacciHeapRefusal") &&
    lines.includes("extract-before-configure FibonacciHeapRefusal") &&
    lines.includes("duplicate-entry FibonacciHeapRefusal") &&
    lines.includes("bad-entry FibonacciHeapRefusal") &&
    lines.includes("bad-decrease FibonacciHeapRefusal") &&
    lines.includes("missing-decrease FibonacciHeapRefusal") &&
    lines.includes("extract-too-many FibonacciHeapRefusal") &&
    lines.includes("zero-takes FibonacciHeapRefusal") &&
    lines.includes("entries-on-extract FibonacciHeapRefusal") &&
    lines.includes("secret-name FibonacciHeapRefusal") &&
    lines.includes("secret-field FibonacciHeapRefusal") &&
    lines.includes("unknown-field FibonacciHeapRefusal") &&
    lines.includes("reconfigure refused") &&
    lines.includes("extract before configure") &&
    lines.includes("bad entries") &&
    lines.includes("bad decrease") &&
    lines.includes("bad takes") &&
    lines.includes("secret-named") &&
    lines.includes("clean main:extract:extracted:key=extracted=3:value=3:items=a:0,d:1,h:2"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "fibonacci-heap-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "fibonacci-heap-b1").length})`);
  const d = runMode(sd, "fibonacci-heap-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage FibonacciHeapRefusal") &&
    dlines.includes("direct-secret FibonacciHeapRefusal") &&
    dlines.includes("direct-duplicate FibonacciHeapRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean main:status:status:key=root=d:1:value=1") &&
    trapEvents(sd, "fibonacci-heap-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "fibonacci-heap-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "fibonacci-heap-c1").length >= 1 &&
      queueStatus(sd, "fibonacci-heap-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "fibonacci-heap-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "fibonacci-heap-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "fibonacci-heap-c1");
  const ev = trapEvents(sd, "fibonacci-heap-c1");
  check(drv2.rc === 0 && queueStatus(sd, "fibonacci-heap-c1") === "done" &&
    String(r.value).includes("kill:yes:main:extract:extracted:key=extracted=3:value=3:items=a:0,d:1,h:2:total=3:count=1:changed=1") &&
    ev.length === 2,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "fibonacci-heap-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "fibonacci-heap-d1") === "done" &&
    String(r.result?.value).includes("mock:main:configure:configured:key=root=d:1:value=1"),
    `D OK: mock leg — host-owned fibonacci-heap identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
