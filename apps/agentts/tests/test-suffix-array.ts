#!/usr/bin/env bun
/**
 * suffix-array trap (PM sequence 2026-12-23r slice 4).
 *   A. Basic: exact sequence;
 *      journal + timeline + suffix-array list.
 *   B. Hostile: bad-op, reconfigure, search-before-configure, empty-pattern, bad-charset-pattern, text-on-search, secret-name, secret-field, unknown-field
 *      refused named SuffixArrayRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned suffix-array same.
 *   SUFFIX_ARRAY_WORKDIR=<dir> bun tests/test-suffix-array.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-suffix-array.ts");
const WORKDIR = process.env.SUFFIX_ARRAY_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "suffix-array-"));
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
  return journalEvents(sd, runId).filter((e) => ["suffix-array-configured", "suffix-array-searched", "suffix-array-status"].includes(e.event));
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
  const r = runMode(sd, "suffix-array-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "suffix-array-a1") === "done" &&
    lines.includes("idx:configure:configured:key=suffix-array:value=6:items=sa=5,3,1,0,4,2,lcp=0,1,3,0,0,2:total=6:count=0:changed=1:suffixes=a;ana;anana;banana;na;nana:searches=-") &&
    lines.includes("idx:search:searched:key=pattern:value=2:items=1,3:total=6:count=1:changed=1") &&
    lines.includes("idx:search:searched:key=pattern:value=2:items=2,4:total=6:count=2:changed=1:suffixes=a;ana;anana;banana;na;nana:searches=ana=1,3;na=2,4") &&
    lines.includes("idx:search:searched:key=pattern:value=0:items=-:total=6:count=3:changed=1") &&
    lines.includes("idx:status:status:key=suffix-array:value=6:items=sa=5,3,1,0,4,2,lcp=0,1,3,0,0,2:total=6:count=3:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "suffix-array-a1");
  check(ev.length === 5,
    `A OK: suffix-array events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "suffix-array-a1", "--state-dir", sd]);
  check(tl.out.includes("suffix-array \"idx\" configured key=suffix-array total=6 count=0"),
    `A OK: timeline names the suffix-array in plain words`);
  const list = cli(["suffix-array", "list", "suffix-array-a1", "--name", "idx", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.suffixArray.length === 5 &&
    parsed.suffixArray.every((e: any) => e.name === "idx"),
    `A OK: suffix-array list --name --json queries records`);
  const plain = cli(["suffix-array", "list", "suffix-array-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("suffix-array \"idx\" configure configured key=suffix-array total=6 count=0 changed=1"),
    `A OK: suffix-array list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "suffix-array-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op SuffixArrayRefusal") &&
    lines.includes("reconfigure SuffixArrayRefusal") &&
    lines.includes("search-before-configure SuffixArrayRefusal") &&
    lines.includes("empty-pattern SuffixArrayRefusal") &&
    lines.includes("bad-charset-pattern SuffixArrayRefusal") &&
    lines.includes("text-on-search SuffixArrayRefusal") &&
    lines.includes("secret-name SuffixArrayRefusal") &&
    lines.includes("secret-field SuffixArrayRefusal") &&
    lines.includes("unknown-field SuffixArrayRefusal") &&
    lines.includes("already configured") &&
    lines.includes("search before configure") &&
    lines.includes("secret-named") &&
    lines.includes("clean idx:search:searched:key=pattern:value=2:items=1,3:total=6:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "suffix-array-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "suffix-array-b1").length})`);
  const d = runMode(sd, "suffix-array-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage SuffixArrayRefusal") &&
    dlines.includes("direct-secret SuffixArrayRefusal") &&
    dlines.includes("direct-pattern-garbage SuffixArrayRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean idx:status:status:key=suffix-array:value=6:items=sa=5,3,1,0,4,2,lcp=0,1,3,0,0,2:total=6:count=0:changed=0") &&
    trapEvents(sd, "suffix-array-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "suffix-array-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "suffix-array-c1").length >= 2 &&
      queueStatus(sd, "suffix-array-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "suffix-array-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "suffix-array-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "suffix-array-c1");
  const ev = trapEvents(sd, "suffix-array-c1");
  check(drv2.rc === 0 && queueStatus(sd, "suffix-array-c1") === "done" &&
    String(r.value).includes("kill:yes:idx:search:searched:key=pattern:value=2:items=1,3:total=6:count=2:changed=1:suffixes=a;ana;anana;banana;na;nana:searches=na=2,4;ana=1,3") &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "suffix-array-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "suffix-array-d1") === "done" &&
    String(r.result?.value).includes("mock:idx:configure:configured:key=suffix-array:value=6:items=sa=5,3,1,0,4,2,lcp=0,1,3,0,0,2:total=6:count=0:changed=1:suffixes=a;ana;anana;banana;na;nana:searches=-"),
    `D OK: mock leg — host-owned suffix-array identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
