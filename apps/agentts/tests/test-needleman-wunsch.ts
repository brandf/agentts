#!/usr/bin/env bun
/**
 * needleman-wunsch trap (PM sequence 2026-12-24i slice 4).
 *   A. Basic: exact sequence;
 *      journal + timeline + needleman-wunsch list.
 *   B. Hostile: bad-op, reconfigure, query-before-configure, bad-seq-a, bad-seq-b, bad-scores, bad-probe, seq-a-on-query, secret-name, secret-field, unknown-field
 *      refused named NeedlemanWunschRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned needleman-wunsch same.
 *   NEEDLEMAN_WUNSCH_WORKDIR=<dir> bun tests/test-needleman-wunsch.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-needleman-wunsch.ts");
const WORKDIR = process.env.NEEDLEMAN_WUNSCH_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "needleman-wunsch-"));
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
  return journalEvents(sd, runId).filter((e) => ["needleman-wunsch-configured", "needleman-wunsch-queried", "needleman-wunsch-status"].includes(e.event));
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
  const r = runMode(sd, "needleman-wunsch-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "needleman-wunsch-a1") === "done" &&
    lines.includes("main:configure:configured:key=score=14:value=14:items=score=14,alignedA=acg-tacgt,alignedB=acgttacgt:total=8:count=0:changed=1:config=seqA=acgtacgt;seqB=acgttacgt;scores=2|-1|-2;score=14;alignedA=acg-tacgt;alignedB=acgttacgt:computations=-") &&
    lines.includes("main:query:queried:key=probe=10:value=14:items=probe=10,score=14,above=1:total=8:count=1:changed=1") &&
    lines.includes("main:status:status:key=score=14:value=14:items=score=14,alignedA=acg-tacgt,alignedB=acgttacgt:total=8:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "needleman-wunsch-a1");
  check(ev.length === 3,
    `A OK: needleman-wunsch events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "needleman-wunsch-a1", "--state-dir", sd]);
  check(tl.out.includes("needleman-wunsch \"main\" configured key=score=14 total=8 count=0"),
    `A OK: timeline names the needleman-wunsch in plain words`);
  const list = cli(["needleman-wunsch", "list", "needleman-wunsch-a1", "--name", "main", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["needleman-wunsch"].length === 3 &&
    parsed["needleman-wunsch"].every((e: any) => e.name === "main"),
    `A OK: needleman-wunsch list --name --json queries records`);
  const plain = cli(["needleman-wunsch", "list", "needleman-wunsch-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("needleman-wunsch \"main\" configure configured key=score=14 total=8 count=0 changed=1"),
    `A OK: needleman-wunsch list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "needleman-wunsch-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op NeedlemanWunschRefusal") &&
    lines.includes("reconfigure NeedlemanWunschRefusal") &&
    lines.includes("query-before-configure NeedlemanWunschRefusal") &&
    lines.includes("bad-seq-a NeedlemanWunschRefusal") &&
    lines.includes("bad-seq-b NeedlemanWunschRefusal") &&
    lines.includes("bad-scores NeedlemanWunschRefusal") &&
    lines.includes("bad-probe NeedlemanWunschRefusal") &&
    lines.includes("seq-a-on-query NeedlemanWunschRefusal") &&
    lines.includes("secret-name NeedlemanWunschRefusal") &&
    lines.includes("secret-field NeedlemanWunschRefusal") &&
    lines.includes("unknown-field NeedlemanWunschRefusal") &&
    lines.includes("op must be one of") &&
    lines.includes("reconfigure refused") &&
    lines.includes("query before configure") &&
    lines.includes("bad seqA") &&
    lines.includes("bad seqB") &&
    lines.includes("bad scores") &&
    lines.includes("bad probe") &&
    lines.includes("query carries seqA") &&
    lines.includes("secret-named") &&
    lines.includes("secret-named field") &&
    lines.includes("unknown field") &&
    lines.includes("clean main:query:queried:key=probe=10:value=14:items=probe=10,score=14,above=1:total=8:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "needleman-wunsch-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "needleman-wunsch-b1").length})`);
  const d = runMode(sd, "needleman-wunsch-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage NeedlemanWunschRefusal") &&
    dlines.includes("direct-secret NeedlemanWunschRefusal") &&
    dlines.includes("direct-bad-scores NeedlemanWunschRefusal") &&
    dlines.includes("non-object spec") &&
    dlines.includes("secret-named") &&
    dlines.includes("bad scores") &&
    dlines.includes("clean main:status:status:key=score=14:value=14:items=score=14,alignedA=acg-tacgt,alignedB=acgttacgt:total=8:count=0:changed=0") &&
    trapEvents(sd, "needleman-wunsch-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "needleman-wunsch-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "needleman-wunsch-c1").length >= 1 &&
      queueStatus(sd, "needleman-wunsch-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "needleman-wunsch-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "needleman-wunsch-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "needleman-wunsch-c1");
  const ev = trapEvents(sd, "needleman-wunsch-c1");
  check(drv2.rc === 0 && queueStatus(sd, "needleman-wunsch-c1") === "done" &&
    String(r.value).includes("kill:yes:main:query:queried:key=probe=10:value=14:items=probe=10,score=14,above=1:total=8:count=1:changed=1") &&
    ev.length === 2,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "needleman-wunsch-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "needleman-wunsch-d1") === "done" &&
    String(r.result?.value).includes("mock:main:configure:configured:key=score=14:value=14:items=score=14,alignedA=acg-tacgt,alignedB=acgttacgt"),
    `D OK: mock leg — host-owned needleman-wunsch identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
