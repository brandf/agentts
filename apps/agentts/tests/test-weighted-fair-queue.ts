#!/usr/bin/env bun
/**
 * weighted-fair-queue trap (PM sequence 2026-12-23n slice 5).
 *   A. Basic: exact sequence;
 *      journal + timeline + weighted-fair-queue list.
 *   B. Hostile: bad-op, weight-change, indivisible, duplicate-item, dequeue-unknown-queue, bad-size, item-on-status, secret-name, secret-field, unknown-field
 *      refused named WeightedFairQueueRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned weighted-fair-queue same.
 *   WEIGHTED_FAIR_QUEUE_WORKDIR=<dir> bun tests/test-weighted-fair-queue.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-weighted-fair-queue.ts");
const WORKDIR = process.env.WEIGHTED_FAIR_QUEUE_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "weighted-fair-queue-"));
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
  return journalEvents(sd, runId).filter((e) => ["weighted-fair-queue-enqueued", "weighted-fair-queue-dequeued", "weighted-fair-queue-status"].includes(e.event));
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
  const r = runMode(sd, "weighted-fair-queue-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "weighted-fair-queue-a1") === "done" &&
    lines.includes("shared:enqueue:enqueued:key=a1:value=1000:items=I|1|fast|a1|2|1000,Q|fast|2|1000:total=1:count=1:changed=1") &&
    lines.includes("shared:enqueue:enqueued:key=b1:value=3000:items=I|1|fast|a1|2|1000,I|2|slow|b1|2|3000,Q|fast|2|1000,Q|slow|1|3000:total=2:count=2:changed=1") &&
    lines.includes("shared:enqueue:enqueued:key=a2:value=2000:items=I|1|fast|a1|2|1000,I|2|slow|b1|2|3000,I|3|fast|a2|2|2000,Q|fast|2|2000,Q|slow|1|3000:total=3:count=2:changed=1") &&
    lines.includes("shared:enqueue:enqueued:key=b2:value=4000:items=I|1|fast|a1|2|1000,I|2|slow|b1|2|3000,I|3|fast|a2|2|2000,I|4|slow|b2|1|4000,Q|fast|2|2000,Q|slow|1|4000:total=4:count=2:changed=1") &&
    lines.includes("shared:dequeue:dequeued:key=a1:value=1000:items=I|2|slow|b1|2|3000,I|3|fast|a2|2|2000,I|4|slow|b2|1|4000,Q|fast|2|2000,Q|slow|1|4000:total=3:count=2:changed=1") &&
    lines.includes("shared:dequeue:dequeued:key=a2:value=2000:items=I|2|slow|b1|2|3000,I|4|slow|b2|1|4000,Q|fast|2|2000,Q|slow|1|4000:total=2:count=2:changed=1") &&
    lines.includes("shared:status:status:key=-:value=2:items=I|2|slow|b1|2|3000,I|4|slow|b2|1|4000,Q|fast|2|2000,Q|slow|1|4000:total=2:count=2:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "weighted-fair-queue-a1");
  check(ev.length === 7,
    `A OK: weighted-fair-queue events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "weighted-fair-queue-a1", "--state-dir", sd]);
  check(tl.out.includes('weighted-fair-queue "shared" enqueued key=a1 total=1 count=1'),
    `A OK: timeline names the weighted-fair-queue in plain words`);
  const list = cli(["weighted-fair-queue", "list", "weighted-fair-queue-a1", "--name", "shared", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.weightedFairQueue.length === 7 &&
    parsed.weightedFairQueue.every((e: any) => e.name === "shared"),
    `A OK: weighted-fair-queue list --name --json queries records`);
  const plain = cli(["weighted-fair-queue", "list", "weighted-fair-queue-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('weighted-fair-queue "shared" enqueue enqueued key=a1 total=1 count=1 changed=1'),
    `A OK: weighted-fair-queue list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "weighted-fair-queue-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op WeightedFairQueueRefusal") &&
    lines.includes("weight-change WeightedFairQueueRefusal") &&
    lines.includes("indivisible WeightedFairQueueRefusal") &&
    lines.includes("duplicate-item WeightedFairQueueRefusal") &&
    lines.includes("dequeue-unknown-queue WeightedFairQueueRefusal") &&
    lines.includes("bad-size WeightedFairQueueRefusal") &&
    lines.includes("item-on-status WeightedFairQueueRefusal") &&
    lines.includes("secret-name WeightedFairQueueRefusal") &&
    lines.includes("secret-field WeightedFairQueueRefusal") &&
    lines.includes("unknown-field WeightedFairQueueRefusal") &&
    lines.includes("unknown queue") &&
    lines.includes("secret-named") &&
    lines.includes("clean shared:enqueue:enqueued:key=b1:value=3000:items=I|1|fast|a1|2|1000,I|2|slow|b1|2|3000,Q|fast|2|1000,Q|slow|1|3000:total=2:count=2:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "weighted-fair-queue-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "weighted-fair-queue-b1").length})`);
  const d = runMode(sd, "weighted-fair-queue-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage WeightedFairQueueRefusal") &&
    dlines.includes("direct-secret WeightedFairQueueRefusal") &&
    dlines.includes("direct-size-garbage WeightedFairQueueRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean shared:dequeue:dequeued:key=a1:value=1000:items=Q|fast|2|1000:total=0:count=1:changed=1") &&
    trapEvents(sd, "weighted-fair-queue-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "weighted-fair-queue-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "weighted-fair-queue-c1").length >= 1 &&
      queueStatus(sd, "weighted-fair-queue-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "weighted-fair-queue-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "weighted-fair-queue-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "weighted-fair-queue-c1");
  const ev = trapEvents(sd, "weighted-fair-queue-c1");
  check(drv2.rc === 0 && queueStatus(sd, "weighted-fair-queue-c1") === "done" &&
    String(r.value).includes('kill:yes:shared:status:status:key=-:value=2:items=I|1|fast|a1|2|1000,I|2|slow|b1|2|3000,Q|fast|2|1000,Q|slow|1|3000:total=2:count=2:changed=0') &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "weighted-fair-queue-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "weighted-fair-queue-d1") === "done" &&
    String(r.result?.value).includes('mock:shared:enqueue:enqueued:key=a1:value=1000:items=I|1|fast|a1|2|1000,Q|fast|2|1000:total=1:count=1:changed=1'),
    `D OK: mock leg — host-owned weighted-fair-queue identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
