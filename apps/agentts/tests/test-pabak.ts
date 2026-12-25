#!/usr/bin/env bun
/**
 * pabak trap (PM sequence 2026-12-25j slice 1).
 *   A. Basic: exact sequence;
 *      journal + timeline + pabak list.
 *   B. Hostile: bad-op, reconfigure, query-before-configure, bad-bothpositive, bad-firstonly, bad-secondonly, bad-bothnegative, bad-probe, bothpositive-on-query, secret-name, secret-field, unknown-field
 *      refused named PabakRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned pabak same.
 *   PABAK_WORKDIR=<dir> bun tests/test-pabak.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-pabak.ts");
const WORKDIR = process.env.PABAK_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "pabak-"));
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
  return journalEvents(sd, runId).filter((e) => ["pabak-configured", "pabak-queried", "pabak-status"].includes(e.event));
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
  const r = runMode(sd, "pabak-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "pabak-a1") === "done" &&
    lines.includes("main:configure:configured:key=result=observations:100.000000|pabak:0.700000|agreement:0.850000|prevalenceindex:-0.050000|biasindex:0.050000:value=100:items=result=observations:100.000000|pabak:0.700000|agreement:0.850000|prevalenceindex:-0.050000|biasindex:0.050000,discordant=15.000000:total=4:count=0:changed=1:config=bothpositive=40;firstonly=10;secondonly=5;bothnegative=45;result=observations:100.000000|pabak:0.700000|agreement:0.850000|prevalenceindex:-0.050000|biasindex:0.050000;discordant=15.000000:computations=-") &&
    lines.includes("main:query:queried:key=probe=1:value=100:items=probe=1,observations=100.000000:total=2:count=1:changed=1") &&
    lines.includes("main:status:status:key=result=observations:100.000000|pabak:0.700000|agreement:0.850000|prevalenceindex:-0.050000|biasindex:0.050000:value=100:items=result=observations:100.000000|pabak:0.700000|agreement:0.850000|prevalenceindex:-0.050000|biasindex:0.050000,discordant=15.000000:total=2:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "pabak-a1");
  check(ev.length === 3,
    `A OK: pabak events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "pabak-a1", "--state-dir", sd]);
  check(tl.out.includes("pabak \"main\" configured key=result=observations:100.000000|pabak:0.700000|agreement:0.850000|prevalenceindex:-0.050000|biasindex:0.050000 total=4 count=0"),
    `A OK: timeline names the pabak in plain words`);
  const list = cli(["pabak", "list", "pabak-a1", "--name", "main", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["pabak"].length === 3 &&
    parsed["pabak"].every((e: any) => e.name === "main"),
    `A OK: pabak list --name --json queries records`);
  const plain = cli(["pabak", "list", "pabak-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("pabak \"main\" configure configured key=result=observations:100.000000|pabak:0.700000|agreement:0.850000|prevalenceindex:-0.050000|biasindex:0.050000 total=4 count=0 changed=1"),
    `A OK: pabak list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "pabak-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op PabakRefusal") &&
    lines.includes("reconfigure PabakRefusal") &&
    lines.includes("query-before-configure PabakRefusal") &&
    lines.includes("bad-bothpositive PabakRefusal") &&
    lines.includes("bad-firstonly PabakRefusal") &&
    lines.includes("bad-secondonly PabakRefusal") &&
    lines.includes("bad-bothnegative PabakRefusal") &&
    lines.includes("bad-probe PabakRefusal") &&
    lines.includes("bothpositive-on-query PabakRefusal") &&
    lines.includes("secret-name PabakRefusal") &&
    lines.includes("secret-field PabakRefusal") &&
    lines.includes("unknown-field PabakRefusal") &&
    lines.includes("op must be one of") &&
    lines.includes("reconfigure refused") &&
    lines.includes("query before configure") &&
    lines.includes("bad bothpositive") &&
    lines.includes("bad firstonly") &&
    lines.includes("bad secondonly") &&
    lines.includes("bad bothnegative") &&
    lines.includes("bad probe") &&
    lines.includes("query carries bothpositive") &&
    lines.includes("secret-named") &&
    lines.includes("secret-named field") &&
    lines.includes("unknown field") &&
    lines.includes("clean main:query:queried:key=probe=1:value=100:items=probe=1,observations=100.000000:total=2:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "pabak-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "pabak-b1").length})`);
  const d = runMode(sd, "pabak-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage PabakRefusal") &&
    dlines.includes("direct-secret PabakRefusal") &&
    dlines.includes("direct-bad-bothnegative PabakRefusal") &&
    dlines.includes("non-object spec") &&
    dlines.includes("secret-named") &&
    dlines.includes("bad bothnegative") &&
    dlines.includes("clean main:status:status:key=result=observations:100.000000|pabak:0.700000|agreement:0.850000|prevalenceindex:-0.050000|biasindex:0.050000:value=100") &&
    trapEvents(sd, "pabak-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "pabak-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "pabak-c1").length >= 1 &&
      queueStatus(sd, "pabak-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "pabak-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "pabak-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "pabak-c1");
  const ev = trapEvents(sd, "pabak-c1");
  check(drv2.rc === 0 && queueStatus(sd, "pabak-c1") === "done" &&
    String(r.value).includes("kill:yes:main:query:queried:key=probe=1:value=100:items=probe=1,observations=100.000000:total=2:count=1:changed=1") &&
    ev.length === 2,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "pabak-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "pabak-d1") === "done" &&
    String(r.result?.value).includes("mock:main:configure:configured:key=result=observations:100.000000|pabak:0.700000|agreement:0.850000|prevalenceindex:-0.050000|biasindex:0.050000:value=100"),
    `D OK: mock leg — host-owned pabak identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
