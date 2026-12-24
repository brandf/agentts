#!/usr/bin/env bun
/**
 * closest-pair trap (PM sequence 2026-12-23s slice 7).
 *   A. Basic: exact sequence;
 *      journal + timeline + closest-pair list.
 *   B. Hostile: bad-op, duplicate-point, duplicate-id, closest-too-few, x-on-closest, bad-x, secret-name, secret-field, unknown-field
 *      refused named ClosestPairRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned closest-pair same.
 *   CLOSEST_PAIR_WORKDIR=<dir> bun tests/test-closest-pair.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-closest-pair.ts");
const WORKDIR = process.env.CLOSEST_PAIR_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "closest-pair-"));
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
  return journalEvents(sd, runId).filter((e) => ["closest-pair-point-added", "closest-pair-closest", "closest-pair-status"].includes(e.event));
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
  const r = runMode(sd, "closest-pair-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "closest-pair-a1") === "done" &&
    lines.includes("embeds:add-point:point-added:key=a=0,0:value=1:items=a=0,0:total=1:count=0:changed=1:points=a=0,0:pairs=-") &&
    lines.includes("embeds:closest:closest:key=a~c:value=1.414214:items=pair=a~c,distance=1.414214:total=4:count=1:changed=1:points=a=0,0;b=3,4;c=1,1;d=10,10:pairs=a~c:1.414214") &&
    lines.includes("embeds:status:status:key=points:value=4:items=a=0,0,b=3,4,c=1,1,d=10,10:total=4:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "closest-pair-a1");
  check(ev.length === 6,
    `A OK: closest-pair events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "closest-pair-a1", "--state-dir", sd]);
  check(tl.out.includes("closest-pair \"embeds\" point-added key=a=0,0 total=1 count=0"),
    `A OK: timeline names the closest-pair in plain words`);
  const list = cli(["closest-pair", "list", "closest-pair-a1", "--name", "embeds", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["closest-pair"].length === 6 &&
    parsed["closest-pair"].every((e: any) => e.name === "embeds"),
    `A OK: closest-pair list --name --json queries records`);
  const plain = cli(["closest-pair", "list", "closest-pair-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("closest-pair \"embeds\" add-point point-added key=a=0,0 total=1 count=0 changed=1"),
    `A OK: closest-pair list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "closest-pair-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op ClosestPairRefusal") &&
    lines.includes("duplicate-point ClosestPairRefusal") &&
    lines.includes("duplicate-id ClosestPairRefusal") &&
    lines.includes("closest-too-few ClosestPairRefusal") &&
    lines.includes("x-on-closest ClosestPairRefusal") &&
    lines.includes("bad-x ClosestPairRefusal") &&
    lines.includes("secret-name ClosestPairRefusal") &&
    lines.includes("secret-field ClosestPairRefusal") &&
    lines.includes("unknown-field ClosestPairRefusal") &&
    lines.includes("duplicate point") &&
    lines.includes("closest over fewer than two") &&
    lines.includes("secret-named") &&
    lines.includes("clean embeds:closest:closest:key=a~b:value=5:items=pair=a~b,distance=5:total=2:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "closest-pair-b1").length === 3,
    `B OK: only the clean records journaled (${trapEvents(sd, "closest-pair-b1").length})`);
  const d = runMode(sd, "closest-pair-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage ClosestPairRefusal") &&
    dlines.includes("direct-secret ClosestPairRefusal") &&
    dlines.includes("direct-x-garbage ClosestPairRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean embeds:status:status:key=points:value=1:items=a=0,0:total=1:count=0:changed=0") &&
    trapEvents(sd, "closest-pair-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "closest-pair-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "closest-pair-c1").length >= 2 &&
      queueStatus(sd, "closest-pair-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "closest-pair-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "closest-pair-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "closest-pair-c1");
  const ev = trapEvents(sd, "closest-pair-c1");
  check(drv2.rc === 0 && queueStatus(sd, "closest-pair-c1") === "done" &&
    String(r.value).includes("kill:yes:embeds:closest:closest:key=a~b:value=5:items=pair=a~b,distance=5:total=2:count=1:changed=1:points=a=0,0;b=3,4:pairs=a~b:5") &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "closest-pair-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "closest-pair-d1") === "done" &&
    String(r.result?.value).includes("mock:embeds:add-point:point-added:key=a=0,0:value=1:items=a=0,0:total=1:count=0:changed=1:points=a=0,0:pairs=-"),
    `D OK: mock leg — host-owned closest-pair identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
