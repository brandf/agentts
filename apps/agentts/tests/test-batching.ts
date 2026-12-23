#!/usr/bin/env bun
/**
 * Batching trap (PM sequence 2026-12-23g slice 2).
 *   A. Basic: size threshold flushes exactly, manual
 *      partial flush named, age threshold flushes
 *      pending partial on next add, status; journal
 *      + timeline + batching list query.
 *   B. Hostile: bad op/item/size/maxAgeMs, threshold
 *      drift, empty flush, secret name/item/field,
 *      unknown field refused named BatchingRefusal,
 *      only clean ops journaled; direct-trap garbage
 *      same.
 *   C. Cross-shift: add, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays the add exactly once, flushes on.
 *   D. Mock leg: host-owned batching identical.
 *   BATCHING_WORKDIR=<dir> bun tests/test-batching.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-batching.ts");
const WORKDIR = process.env.BATCHING_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "batching-"));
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
function batchingEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["batching-added", "batching-flushed", "batching-status"].includes(e.event));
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
  const r = runMode(sd, "batching-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "batching-a1") === "done" &&
    lines.includes("out:add:item=alpha:pending=[alpha]:flushed=false") &&
    lines.includes("out:add:item=charlie:pending=[]:flushed=true:batch=[alpha,bravo,charlie]:idx=0:reason=size:partial=false:flushes=1") &&
    lines.includes("out:status:item=null:pending=[delta]:flushed=false") &&
    lines.includes("out:flush:item=null:pending=[]:flushed=true:batch=[delta]:idx=1:reason=manual:partial=true:flushes=2") &&
    lines.includes("aged:add:item=foxtrot:pending=[foxtrot]:flushed=true:batch=[echo]:idx=0:reason=age:partial=true:flushes=1") &&
    lines.includes("aged:flush:item=null:pending=[]:flushed=true:batch=[foxtrot]:idx=1:reason=manual:partial=true"),
    `A OK: size/age/manual thresholds exact, partial named (${lines.slice(0, 1100)} ${r.err.slice(0, 200)})`);
  const ev = batchingEvents(sd, "batching-a1");
  const flushed = ev.filter((e: any) => e.event === "batching-flushed");
  check(ev.length === 11 && flushed.length === 4 &&
    flushed[0].flushReason === "size" && flushed[1].partial === true &&
    flushed[2].flushReason === "age" && flushed[3].flushReason === "manual",
    `A OK: batching-added/-flushed journaled, each flush exactly once (${ev.length} events, ${flushed.length} flushes)`);
  const tl = cli(["timeline", "batching-a1", "--state-dir", sd]);
  check(tl.out.includes('batching "out" flushed [alpha, bravo, charlie] (size)') &&
    tl.out.includes('batching "out" flushed [delta] (manual, partial)'),
    `A OK: timeline names the batching in plain words`);
  const list = cli(["batching", "list", "batching-a1", "--name", "out", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.batching.length === 7 &&
    parsed.batching.every((e: any) => e.name === "out"),
    `A OK: batching list --name --json queries the batch ops`);
  const plain = cli(["batching", "list", "batching-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('batching "out" flushed [alpha,bravo,charlie] (size)') &&
    plain.out.includes('batching "out" added alpha pending=1'),
    `A OK: batching list names flushes in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "batching-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op BatchingRefusal") &&
    lines.includes("bad-item BatchingRefusal") &&
    lines.includes("size-zero BatchingRefusal") &&
    lines.includes("size-oversized BatchingRefusal") &&
    lines.includes("size-drift BatchingRefusal") && lines.includes("drifts") &&
    lines.includes("age-too-small BatchingRefusal") &&
    lines.includes("empty-flush BatchingRefusal") && lines.includes("empty") &&
    lines.includes("flush-with-item BatchingRefusal") &&
    lines.includes("secret-item BatchingRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-name BatchingRefusal") &&
    lines.includes("secret-field BatchingRefusal") &&
    lines.includes("unknown-field BatchingRefusal") &&
    lines.includes("clean out:flush:item=null:pending=[]:flushed=true:batch=[alpha]:idx=0:reason=manual:partial=true"),
    `B OK: hostile specs refused named, clean flush intact (${lines.slice(0, 1800)})`);
  check(batchingEvents(sd, "batching-b1").length === 2,
    `B OK: only the clean ops journaled (${batchingEvents(sd, "batching-b1").length})`);
  const d = runMode(sd, "batching-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage BatchingRefusal") &&
    dlines.includes("direct-secret BatchingRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-no-size BatchingRefusal") &&
    dlines.includes("clean out:add:item=bravo:pending=[]:flushed=true:batch=[alpha,bravo]") &&
    batchingEvents(sd, "batching-b2").length === 3,
    `B OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "batching-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => batchingEvents(sd, "batching-c1").length >= 1 &&
      queueStatus(sd, "batching-c1") === "held",
    60_000, "added, run held at gate");
  check(saw, `C OK: added before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "batching-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "batching-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "batching-c1");
  const ev = batchingEvents(sd, "batching-c1");
  check(drv2.rc === 0 && queueStatus(sd, "batching-c1") === "done" &&
    String(r.value).includes("kill:yes:out:add:item=bravo:pending=[]:flushed=true:batch=[alpha,bravo]:idx=0:reason=size") &&
    ev.length === 4 &&
    ev.filter((e: any) => e.event === "batching-flushed").length === 1,
    `C OK: SIGKILL cross-shift replay add exactly once, flushes on after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "batching-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "batching-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:out:add:item=charlie:pending=[]:flushed=true:batch=[alpha,bravo,charlie]"),
    `D OK: mock leg — host-owned batching identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
