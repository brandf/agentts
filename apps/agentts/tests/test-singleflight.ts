#!/usr/bin/env bun
/**
 * singleflight trap (PM sequence 2026-12-23o slice 7).
 *   A. Basic: exact sequence;
 *      journal + timeline + singleflight list.
 *   B. Hostile: bad-op, duplicate-leader, duplicate-waiter, complete-without-begin, complete-by-waiter, unknown-call, result-on-begin, secret-name, secret-field, unknown-field
 *      refused named SingleflightRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned singleflight same.
 *   SINGLEFLIGHT_WORKDIR=<dir> bun tests/test-singleflight.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-singleflight.ts");
const WORKDIR = process.env.SINGLEFLIGHT_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "singleflight-"));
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
  return journalEvents(sd, runId).filter((e) => ["singleflight-begun", "singleflight-waiter-joined", "singleflight-completed", "singleflight-status"].includes(e.event));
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
  const r = runMode(sd, "singleflight-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "singleflight-a1") === "done" &&
    lines.includes("shared:begin:leader:key=fetch:value=0:items=-:total=1:count=0:changed=1:flights=fetch=ann::completed=-") &&
    lines.includes("shared:begin:waiter:key=fetch:value=2:items=bob,cid:total=1:count=0:changed=1:flights=fetch=ann:bob,cid") &&
    lines.includes("shared:status:status:key=fetch:value=2:items=bob,cid:total=1:count=0:changed=0") &&
    lines.includes("shared:complete:completed:key=fetch:value=2:items=bob,cid:total=0:count=1:changed=3:flights=-:completed=fetch=ready:ann") &&
    lines.includes("shared:status:completed:key=fetch:value=0:items=ready:total=0:count=1:changed=0") &&
    lines.includes("shared:begin:leader:key=fetch:value=0:items=-:total=1:count=1:changed=1:flights=fetch=bob::completed=fetch=ready:ann"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "singleflight-a1");
  check(ev.length === 7,
    `A OK: singleflight events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "singleflight-a1", "--state-dir", sd]);
  check(tl.out.includes('singleflight "shared" begun key=fetch total=1 count=0'),
    `A OK: timeline names the singleflight in plain words`);
  const list = cli(["singleflight", "list", "singleflight-a1", "--name", "shared", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.singleflight.length === 7 &&
    parsed.singleflight.every((e: any) => e.name === "shared"),
    `A OK: singleflight list --name --json queries records`);
  const plain = cli(["singleflight", "list", "singleflight-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('singleflight "shared" begin leader key=fetch total=1 count=0 changed=1'),
    `A OK: singleflight list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "singleflight-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op SingleflightRefusal") &&
    lines.includes("duplicate-leader SingleflightRefusal") &&
    lines.includes("duplicate-waiter SingleflightRefusal") &&
    lines.includes("complete-without-begin SingleflightRefusal") &&
    lines.includes("complete-by-waiter SingleflightRefusal") &&
    lines.includes("unknown-call SingleflightRefusal") &&
    lines.includes("result-on-begin SingleflightRefusal") &&
    lines.includes("secret-name SingleflightRefusal") &&
    lines.includes("secret-field SingleflightRefusal") &&
    lines.includes("unknown-field SingleflightRefusal") &&
    lines.includes("duplicate leader") &&
    lines.includes("complete without begin") &&
    lines.includes("unknown call") &&
    lines.includes("secret-named") &&
    lines.includes("clean shared:complete:completed:key=fetch:value=1:items=bob:total=0:count=1:changed=2:flights=-:completed=fetch=ready:ann"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "singleflight-b1").length === 3,
    `B OK: only the clean records journaled (${trapEvents(sd, "singleflight-b1").length})`);
  const d = runMode(sd, "singleflight-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage SingleflightRefusal") &&
    dlines.includes("direct-secret SingleflightRefusal") &&
    dlines.includes("direct-caller-garbage SingleflightRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean shared:status:status:key=fetch:value=0:items=-:total=1:count=0:changed=0:flights=fetch=ann::completed=-") &&
    trapEvents(sd, "singleflight-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "singleflight-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "singleflight-c1").length >= 1 &&
      queueStatus(sd, "singleflight-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "singleflight-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "singleflight-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "singleflight-c1");
  const ev = trapEvents(sd, "singleflight-c1");
  check(drv2.rc === 0 && queueStatus(sd, "singleflight-c1") === "done" &&
    String(r.value).includes('kill:yes:shared:complete:completed:key=fetch:value=1:items=bob:total=0:count=1:changed=2:flights=-:completed=fetch=ready:ann') &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "singleflight-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "singleflight-d1") === "done" &&
    String(r.result?.value).includes('mock:shared:begin:leader:key=fetch:value=0:items=-:total=1:count=0:changed=1:flights=fetch=ann::completed=-'),
    `D OK: mock leg — host-owned singleflight identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
