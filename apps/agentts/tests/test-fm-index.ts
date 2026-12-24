#!/usr/bin/env bun
/**
 * fm-index trap (PM sequence 2026-12-24c slice 5).
 *   A. Basic: exact sequence;
 *      journal + timeline + fm-index list.
 *   B. Hostile: bad-op, reconfigure, query-before-configure, empty-text, empty-pattern, bad-pattern, pattern-too-long, text-on-query, secret-name, secret-field, unknown-field
 *      refused named FmIndexRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned fm-index same.
 *   FM_INDEX_WORKDIR=<dir> bun tests/test-fm-index.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-fm-index.ts");
const WORKDIR = process.env.FM_INDEX_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "fm-index-"));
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
  return journalEvents(sd, runId).filter((e) => ["fm-index-configured", "fm-index-queried", "fm-index-status"].includes(e.event));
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
  const r = runMode(sd, "fm-index-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "fm-index-a1") === "done" &&
    lines.includes("main:configure:configured:key=text=banana:value=6:items=bwt=annb$aa,sa=6|5|3|1|0|4|2:total=4:count=0:changed=1:config=text=banana;bwt=annb$aa;sa=6|5|3|1|0|4|2;c=$:0|a:1|b:4|n:5:computations=-") &&
    lines.includes("main:query:queried:key=pattern=ana:value=2:items=occ=2,interval=2-4,positions=1|3:total=4:count=1:changed=1") &&
    lines.includes("main:status:status:key=text=banana:value=6:items=bwt=annb$aa,sa=6|5|3|1|0|4|2:total=4:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "fm-index-a1");
  check(ev.length === 3,
    `A OK: fm-index events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "fm-index-a1", "--state-dir", sd]);
  check(tl.out.includes("fm-index \"main\" configured key=text=banana total=4 count=0"),
    `A OK: timeline names the fm-index in plain words`);
  const list = cli(["fm-index", "list", "fm-index-a1", "--name", "main", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["fm-index"].length === 3 &&
    parsed["fm-index"].every((e: any) => e.name === "main"),
    `A OK: fm-index list --name --json queries records`);
  const plain = cli(["fm-index", "list", "fm-index-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("fm-index \"main\" configure configured key=text=banana total=4 count=0 changed=1"),
    `A OK: fm-index list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "fm-index-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op FmIndexRefusal") &&
    lines.includes("reconfigure FmIndexRefusal") &&
    lines.includes("query-before-configure FmIndexRefusal") &&
    lines.includes("empty-text FmIndexRefusal") &&
    lines.includes("empty-pattern FmIndexRefusal") &&
    lines.includes("bad-pattern FmIndexRefusal") &&
    lines.includes("pattern-too-long FmIndexRefusal") &&
    lines.includes("text-on-query FmIndexRefusal") &&
    lines.includes("secret-name FmIndexRefusal") &&
    lines.includes("secret-field FmIndexRefusal") &&
    lines.includes("unknown-field FmIndexRefusal") &&
    lines.includes("reconfigure refused") &&
    lines.includes("query before configure") &&
    lines.includes("bad text") &&
    lines.includes("bad pattern") &&
    lines.includes("secret-named") &&
    lines.includes("clean main:query:queried:key=pattern=ana:value=2:items=occ=2,interval=2-4,positions=1|3"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "fm-index-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "fm-index-b1").length})`);
  const d = runMode(sd, "fm-index-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage FmIndexRefusal") &&
    dlines.includes("direct-secret FmIndexRefusal") &&
    dlines.includes("direct-empty-text FmIndexRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean main:status:status:key=text=banana:value=6") &&
    trapEvents(sd, "fm-index-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "fm-index-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "fm-index-c1").length >= 1 &&
      queueStatus(sd, "fm-index-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "fm-index-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "fm-index-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "fm-index-c1");
  const ev = trapEvents(sd, "fm-index-c1");
  check(drv2.rc === 0 && queueStatus(sd, "fm-index-c1") === "done" &&
    String(r.value).includes("kill:yes:main:query:queried:key=pattern=ana:value=2:items=occ=2,interval=2-4,positions=1|3:total=4:count=1:changed=1") &&
    ev.length === 2,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "fm-index-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "fm-index-d1") === "done" &&
    String(r.result?.value).includes("mock:main:configure:configured:key=text=banana:value=6"),
    `D OK: mock leg — host-owned fm-index identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
