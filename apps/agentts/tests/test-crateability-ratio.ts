#!/usr/bin/env bun
/**
 * crateability-ratio trap (sequence 2026-12-25da slice 4).
 *   A. Basic: exact sequence;
 *      journal + timeline + crateability-ratio list.
 *   B. Hostile: bad-op, reconfigure, query-before-configure, bad-crateabilityfigures, bad-probe, crateabilityfigures-on-query, secret-name, secret-field, unknown-field
 *      refused named CrateabilityRatioRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned crateability-ratio same.
 *   CRATEABILITY_RATIO_WORKDIR=<dir> bun tests/test-crateability-ratio.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-crateability-ratio.ts");
const WORKDIR = process.env.CRATEABILITY_RATIO_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "crateability-ratio-"));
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
  return journalEvents(sd, runId).filter((e) => ["crateability-ratio-configured", "crateability-ratio-queried", "crateability-ratio-status"].includes(e.event));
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
  const r = runMode(sd, "crateability-ratio-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "crateability-ratio-a1") === "done" &&
    lines.includes("main:configure:configured:key=result=crateabilityratio:0.590000|cratableitems:590.000000|totalitems:1000.000000|crateditems:210.000000:value=0.59:items=result=crateabilityratio:0.590000|cratableitems:590.000000|totalitems:1000.000000|crateditems:210.000000,cratedtototal=0.210000:total=1:count=0:changed=1:config=crateabilityfigures=590,1000,210;result=crateabilityratio:0.590000|cratableitems:590.000000|totalitems:1000.000000|crateditems:210.000000;cratedtototal=0.210000:computations=-") &&
    lines.includes("main:query:queried:key=probe=1:value=0.59:items=probe=1,crateabilityratio=0.590000:total=2:count=1:changed=1") &&
    lines.includes("main:status:status:key=result=crateabilityratio:0.590000|cratableitems:590.000000|totalitems:1000.000000|crateditems:210.000000:value=0.59:items=result=crateabilityratio:0.590000|cratableitems:590.000000|totalitems:1000.000000|crateditems:210.000000,cratedtototal=0.210000:total=2:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "crateability-ratio-a1");
  check(ev.length === 3,
    `A OK: crateability-ratio events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "crateability-ratio-a1", "--state-dir", sd]);
  check(tl.out.includes("crateability-ratio \"main\" configured key=result=crateabilityratio:0.590000|cratableitems:590.000000|totalitems:1000.000000|crateditems:210.000000 total=1 count=0"),
    `A OK: timeline names the crateability-ratio in plain words`);
  const list = cli(["crateability-ratio", "list", "crateability-ratio-a1", "--name", "main", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["crateability-ratio"].length === 3 &&
    parsed["crateability-ratio"].every((e: any) => e.name === "main"),
    `A OK: crateability-ratio list --name --json queries records`);
  const plain = cli(["crateability-ratio", "list", "crateability-ratio-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("crateability-ratio \"main\" configure configured key=result=crateabilityratio:0.590000|cratableitems:590.000000|totalitems:1000.000000|crateditems:210.000000 total=1 count=0 changed=1"),
    `A OK: crateability-ratio list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "crateability-ratio-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op CrateabilityRatioRefusal") &&
    lines.includes("reconfigure CrateabilityRatioRefusal") &&
    lines.includes("query-before-configure CrateabilityRatioRefusal") &&
    lines.includes("bad-crateabilityfigures CrateabilityRatioRefusal") &&
    lines.includes("bad-probe CrateabilityRatioRefusal") &&
    lines.includes("crateabilityfigures-on-query CrateabilityRatioRefusal") &&
    lines.includes("secret-name CrateabilityRatioRefusal") &&
    lines.includes("secret-field CrateabilityRatioRefusal") &&
    lines.includes("unknown-field CrateabilityRatioRefusal") &&
    lines.includes("op must be one of") &&
    lines.includes("reconfigure refused") &&
    lines.includes("query before configure") &&
    lines.includes("bad crateabilityfigures") &&
    lines.includes("bad probe") &&
    lines.includes("query carries crateabilityfigures") &&
    lines.includes("secret-named") &&
    lines.includes("secret-named field") &&
    lines.includes("unknown field") &&
    lines.includes("clean main:query:queried:key=probe=1:value=0.59:items=probe=1,crateabilityratio=0.590000:total=2:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "crateability-ratio-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "crateability-ratio-b1").length})`);
  const d = runMode(sd, "crateability-ratio-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage CrateabilityRatioRefusal") &&
    dlines.includes("direct-secret CrateabilityRatioRefusal") &&
    dlines.includes("direct-bad-crateabilityfigures CrateabilityRatioRefusal") &&
    dlines.includes("non-object spec") &&
    dlines.includes("secret-named") &&
    dlines.includes("bad crateabilityfigures") &&
    dlines.includes("clean main:status:status:key=result=crateabilityratio:0.590000|cratableitems:590.000000|totalitems:1000.000000|crateditems:210.000000:value=0.59") &&
    trapEvents(sd, "crateability-ratio-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "crateability-ratio-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "crateability-ratio-c1").length >= 1 &&
      queueStatus(sd, "crateability-ratio-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "crateability-ratio-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "crateability-ratio-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "crateability-ratio-c1");
  const ev = trapEvents(sd, "crateability-ratio-c1");
  check(drv2.rc === 0 && queueStatus(sd, "crateability-ratio-c1") === "done" &&
    String(r.value).includes("kill:yes:main:query:queried:key=probe=1:value=0.59:items=probe=1,crateabilityratio=0.590000:total=2:count=1:changed=1") &&
    ev.length === 2,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "crateability-ratio-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "crateability-ratio-d1") === "done" &&
    String(r.result?.value).includes("mock:main:configure:configured:key=result=crateabilityratio:0.590000|cratableitems:590.000000|totalitems:1000.000000|crateditems:210.000000:value=0.59"),
    `D OK: mock leg — host-owned crateability-ratio identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
