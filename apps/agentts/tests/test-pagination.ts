#!/usr/bin/env bun
/**
 * Pagination trap (PM sequence 2026-12-23h slice 2).
 *   A. Basic: open + pages exact exactly once to
 *      exhausted, status; journal + timeline +
 *      pagination list query.
 *   B. Hostile: bad op, open without items, bad
 *      pageSize, re-open, next before open, missing/
 *      tampered/gap cursor, exhausted next, secret
 *      name/field, unknown field refused named
 *      PaginationRefusal, only clean pages journaled;
 *      direct-trap garbage same.
 *   C. Cross-shift: open, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays the open exactly once, pages on.
 *   D. Mock leg: host-owned pagination identical.
 *   PAGINATION_WORKDIR=<dir> bun tests/test-pagination.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-pagination.ts");
const WORKDIR = process.env.PAGINATION_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "pagination-"));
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
function paginationEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["pagination-opened", "pagination-page", "pagination-status"].includes(e.event));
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
  const r = runMode(sd, "pagination-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "pagination-a1") === "done" &&
    lines.includes("rows:open:paging:page=[a,b]:offset=0->2/5:done=false") &&
    lines.includes("rows:next:paging:page=[c,d]:offset=2->4/5:done=false") &&
    lines.includes("rows:next:exhausted:page=[e]:offset=4->5/5:done=true") &&
    lines.includes("exhausted-next PaginationRefusal") && lines.includes("exhausted") &&
    lines.includes("rows:status:exhausted:page=[]:offset=5->5/5:done=true"),
    `A OK: pages exact exactly once to exhausted (${lines.slice(0, 1100)} ${r.err.slice(0, 200)})`);
  const ev = paginationEvents(sd, "pagination-a1");
  check(ev.length === 4 && ev[0].event === "pagination-opened" && ev[2].nextOffset === 5,
    `A OK: pagination-opened/-page/-status journaled (${ev.length} events)`);
  const tl = cli(["timeline", "pagination-a1", "--state-dir", sd]);
  check(tl.out.includes('pagination "rows" opened paging offset=0->2/5 done=false') &&
    tl.out.includes('pagination "rows" page exhausted offset=4->5/5 done=true'),
    `A OK: timeline names the pagination in plain words`);
  const list = cli(["pagination", "list", "pagination-a1", "--name", "rows", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.pagination.length === 4 &&
    parsed.pagination.every((e: any) => e.name === "rows"),
    `A OK: pagination list --name --json queries the pages`);
  const plain = cli(["pagination", "list", "pagination-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('pagination "rows" next paging offset=2->4/5 done=false'),
    `A OK: pagination list names pages in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "pagination-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op PaginationRefusal") &&
    lines.includes("open-no-items PaginationRefusal") &&
    lines.includes("page-size-zero PaginationRefusal") &&
    lines.includes("page-size-oversized PaginationRefusal") &&
    lines.includes("re-open PaginationRefusal") && lines.includes("already open") &&
    lines.includes("next-before-open PaginationRefusal") &&
    lines.includes("next-no-cursor PaginationRefusal") &&
    lines.includes("tampered-cursor PaginationRefusal") && lines.includes("tampered") &&
    lines.includes("gap-cursor PaginationRefusal") && lines.includes("gap") &&
    lines.includes("cursor-on-open PaginationRefusal") &&
    lines.includes("secret-name PaginationRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-field PaginationRefusal") &&
    lines.includes("unknown-field PaginationRefusal") &&
    lines.includes("clean rows:next:paging:page=[c,d]:offset=2->4/5:done=false"),
    `B OK: hostile specs refused named, clean page intact (${lines.slice(0, 2000)})`);
  check(paginationEvents(sd, "pagination-b1").length === 2,
    `B OK: only the clean pages journaled (${paginationEvents(sd, "pagination-b1").length})`);
  const d = runMode(sd, "pagination-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage PaginationRefusal") &&
    dlines.includes("direct-secret PaginationRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-bad-item PaginationRefusal") &&
    dlines.includes("clean rows:next:exhausted:page=[c]:offset=2->3/3:done=true") &&
    paginationEvents(sd, "pagination-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "pagination-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => paginationEvents(sd, "pagination-c1").length >= 1 &&
      queueStatus(sd, "pagination-c1") === "held",
    60_000, "opened, run held at gate");
  check(saw, `C OK: opened before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "pagination-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "pagination-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "pagination-c1");
  const ev = paginationEvents(sd, "pagination-c1");
  check(drv2.rc === 0 && queueStatus(sd, "pagination-c1") === "done" &&
    String(r.value).includes("kill:yes:rows:next:exhausted:page=[e]:offset=4->5/5:done=true") &&
    ev.length === 3 && ev[2].nextOffset === 5,
    `C OK: SIGKILL cross-shift replay open exactly once, pages on after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "pagination-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "pagination-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:rows:next:paging:page=[c,d]:offset=2->4/5:done=false"),
    `D OK: mock leg — host-owned pagination identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
