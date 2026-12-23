#!/usr/bin/env bun
/**
 * Priority-queue trap (PM sequence 2026-12-23f
 * slice 3).
 *   A. Basic: dequeue highest-first FIFO within
 *      priority exact, nack redelivers, ack settles,
 *      empty named, bounded nack dead-letters;
 *      journal + timeline + priority-queue list.
 *   B. Hostile: duplicate live item, ack/nack
 *      unknown delivery, bad op/item/priority/
 *      maxDeliveries, oversized/secret payload,
 *      secret item+name+field, unknown field refused
 *      named PriorityQueueRefusal, only clean ops
 *      journaled; direct-trap garbage same.
 *   C. Cross-shift: enqueue two, dequeue one, park
 *      at a gate; driver SIGKILLed; gate answered
 *      while dead; restart replays ops exactly once,
 *      acks, dequeues next.
 *   D. Mock leg: host-owned queue identical.
 *   PRIORITY_QUEUE_WORKDIR=<dir> bun tests/test-priority-queue.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-priority-queue.ts");
const WORKDIR = process.env.PRIORITY_QUEUE_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "priority-queue-"));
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
function pqEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["priority-queue-enqueued","priority-queue-dequeued","priority-queue-acked","priority-queue-nacked","priority-queue-status"].includes(e.event));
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
  const r = runMode(sd, "pq-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "pq-a1") === "done" &&
    lines.includes("work:enqueue:status=enqueued:item=high2:prio=10:delivery=null:attempts=0:pending=[high,high2,mid,low]") &&
    lines.includes("work:dequeue:status=dequeued:item=high:prio=10:delivery=high#1:attempts=1:pending=[high2,mid,low]:inflight=[high]") &&
    lines.includes("work:nack:status=nacked:item=high:prio=10:delivery=high#1:attempts=1:pending=[high,high2,mid,low]:inflight=[]") &&
    lines.includes("work:dequeue:status=dequeued:item=high:prio=10:delivery=high#2:attempts=2") &&
    lines.includes("work:ack:status=acked:item=high") &&
    lines.includes("work:dequeue:status=dequeued:item=high2") &&
    lines.includes("work:dequeue:status=dequeued:item=mid") &&
    lines.includes("work:dequeue:status=dequeued:item=low") &&
    lines.includes("work:dequeue:status=empty:item=null") &&
    lines.includes("work:nack:status=dead:item=flaky:prio=7:delivery=flaky#2:attempts=2:pending=[]:inflight=[high2,mid,low]:dead=[flaky]"),
    `A OK: highest-first FIFO order, nack redelivery, ack, empty, dead-letter bounded exact (${lines.slice(0, 900)} ${r.err.slice(0, 200)})`);
  const ev = pqEvents(sd, "pq-a1");
  check(ev.filter((e) => e.event === "priority-queue-enqueued").length === 5 &&
    ev.filter((e) => e.event === "priority-queue-dequeued").length === 8 &&
    ev.filter((e) => e.event === "priority-queue-nacked").length === 3 &&
    ev.filter((e) => e.event === "priority-queue-acked").length === 1,
    `A OK: queue ops journaled (${ev.length} events)`);
  const tl = cli(["timeline", "pq-a1", "--state-dir", sd]);
  check(tl.out.includes('priority-queue "work" dequeued item=high delivery=high#1'),
    `A OK: timeline names the dequeue in plain words`);
  const list = cli(["priority-queue", "list", "pq-a1", "--name", "work", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.priorityQueue.length === ev.length &&
    parsed.priorityQueue.every((e: any) => e.name === "work"),
    `A OK: priority-queue list --name --json queries the ops`);
  const plain = cli(["priority-queue", "list", "pq-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('priority-queue "work" priority-queue-nacked item=flaky') &&
    plain.out.includes("dead=[flaky]"),
    `A OK: priority-queue list names the dead-letter in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "pq-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("duplicate-live PriorityQueueRefusal") && lines.includes("already pending") &&
    lines.includes("ack-unknown PriorityQueueRefusal") && lines.includes("no inflight delivery") &&
    lines.includes("nack-unknown PriorityQueueRefusal") &&
    lines.includes("bad-op PriorityQueueRefusal") &&
    lines.includes("bad-item PriorityQueueRefusal") &&
    lines.includes("bad-priority PriorityQueueRefusal") &&
    lines.includes("bad-max-deliveries PriorityQueueRefusal") &&
    lines.includes("oversized-payload PriorityQueueRefusal") &&
    lines.includes("secret-payload PriorityQueueRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-item PriorityQueueRefusal") &&
    lines.includes("secret-name PriorityQueueRefusal") &&
    lines.includes("secret-field PriorityQueueRefusal") &&
    lines.includes("unknown-field PriorityQueueRefusal") &&
    lines.includes("clean work:dequeue:status=dequeued:item=job-a"),
    `B OK: duplicate/unknown-delivery/hostile specs refused named, clean dequeue intact (${lines.slice(0, 1600)})`);
  check(pqEvents(sd, "pq-b1").length === 2,
    `B OK: only the clean ops journaled (${pqEvents(sd, "pq-b1").length})`);
  const d = runMode(sd, "pq-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage PriorityQueueRefusal") &&
    dlines.includes("direct-secret PriorityQueueRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-duplicate PriorityQueueRefusal") &&
    dlines.includes("clean work:dequeue:status=dequeued:item=job-a") &&
    pqEvents(sd, "pq-b2").length === 2,
    `B OK: direct trap() garbage + duplicate get the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "pq-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => pqEvents(sd, "pq-c1").length >= 3 &&
      queueStatus(sd, "pq-c1") === "held",
    60_000, "two enqueues + dequeue recorded, run held at gate");
  check(saw, `C OK: queue ops recorded before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "pq-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "pq-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "pq-c1");
  const ev = pqEvents(sd, "pq-c1");
  check(drv2.rc === 0 && queueStatus(sd, "pq-c1") === "done" &&
    String(r.value).includes("kill:yes:work:dequeue:status=dequeued:item=second") &&
    ev.length === 5 &&
    ev.filter((e) => e.event === "priority-queue-enqueued").length === 2 &&
    ev.filter((e) => e.event === "priority-queue-dequeued").length === 2,
    `C OK: SIGKILL cross-shift replay ops exactly once, ack + next dequeue after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "pq-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "pq-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:work:nack:status=dead:item=flaky"),
    `D OK: mock leg — host-owned priority queue identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
