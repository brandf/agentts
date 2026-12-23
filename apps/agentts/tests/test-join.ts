#!/usr/bin/env bun
/**
 * Join trap (PM sequence 2026-12-23g slice 5).
 *   A. Basic: left/right arrivals, joined pairs on
 *      key match exact, unmatched named at close,
 *      status; journal + timeline + join list query.
 *   B. Hostile: bad side/key/item, duplicate
 *      arrival, already-joined, after-close, second
 *      close, secret name/key/item/field, unknown
 *      field refused named JoinRefusal, only clean
 *      arrivals journaled; direct-trap garbage same.
 *   C. Cross-shift: arrive, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays the arrival exactly once, joins on.
 *   D. Mock leg: host-owned join identical.
 *   JOIN_WORKDIR=<dir> bun tests/test-join.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-join.ts");
const WORKDIR = process.env.JOIN_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "join-"));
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
function joinEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["join-arrived", "join-joined", "join-closed", "join-status"].includes(e.event));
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
  const r = runMode(sd, "join-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "join-a1") === "done" &&
    lines.includes("pairing:left:key=k1:item=alpha:matched=false:partner=null:pair=null+null:pendingL=[k1]:pendingR=[]") &&
    lines.includes("pairing:right:key=k1:item=charlie:matched=true:partner=alpha:pair=alpha+charlie:pendingL=[]:pendingR=[k2]") &&
    lines.includes("pairing:left:key=k2:item=delta:matched=true:partner=bravo:pair=delta+bravo") &&
    lines.includes("pairing:status:key=null:item=null:matched=false") &&
    lines.includes("pendingL=[k3]:pendingR=[k4]") &&
    lines.includes("pairing:close:key=null:item=null:matched=false") &&
    lines.includes("unmatchedL=[k3]:unmatchedR=[k4]:closed=true:matches=2"),
    `A OK: joined pairs exact, unmatched named at close (${lines.slice(0, 1200)} ${r.err.slice(0, 200)})`);
  const ev = joinEvents(sd, "join-a1");
  const joined = ev.filter((e: any) => e.event === "join-joined");
  check(ev.length === 10 && joined.length === 2 &&
    joined[0].key === "k1" && joined[0].leftItem === "alpha" &&
    joined[0].rightItem === "charlie" && joined[1].key === "k2",
    `A OK: join-arrived/-joined journaled, each pair exactly once (${ev.length} events, ${joined.length} pairs)`);
  const tl = cli(["timeline", "join-a1", "--state-dir", sd]);
  check(tl.out.includes('join "pairing" joined k1: alpha+charlie') &&
    tl.out.includes('join "pairing" closed unmatchedLeft=[k3] unmatchedRight=[k4]'),
    `A OK: timeline names the join in plain words`);
  const list = cli(["join", "list", "join-a1", "--name", "pairing", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.join.length === 10 &&
    parsed.join.every((e: any) => e.name === "pairing"),
    `A OK: join list --name --json queries the arrivals/pairs`);
  const plain = cli(["join", "list", "join-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('join "pairing" joined k1: alpha+charlie') &&
    plain.out.includes('join "pairing" left k1=alpha'),
    `A OK: join list names pairs in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "join-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-side JoinRefusal") &&
    lines.includes("bad-key JoinRefusal") &&
    lines.includes("missing-item JoinRefusal") &&
    lines.includes("duplicate-arrival JoinRefusal") && lines.includes("duplicate") &&
    lines.includes("already-joined JoinRefusal") && lines.includes("already joined") &&
    lines.includes("after-close JoinRefusal") && lines.includes("closed") &&
    lines.includes("second-close JoinRefusal") &&
    lines.includes("secret-key JoinRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-item JoinRefusal") &&
    lines.includes("secret-name JoinRefusal") &&
    lines.includes("secret-field JoinRefusal") &&
    lines.includes("unknown-field JoinRefusal") &&
    lines.includes("clean other:left:key=k1:item=alpha:matched=false"),
    `B OK: hostile specs refused named, clean arrival intact (${lines.slice(0, 2000)})`);
  check(joinEvents(sd, "join-b1").length === 5,
    `B OK: only the clean arrivals/pairs/close journaled (${joinEvents(sd, "join-b1").length})`);
  const d = runMode(sd, "join-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage JoinRefusal") &&
    dlines.includes("direct-secret JoinRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-duplicate JoinRefusal") &&
    dlines.includes("clean pairing:right:key=k1:item=charlie:matched=true") &&
    joinEvents(sd, "join-b2").length === 3,
    `B OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "join-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => joinEvents(sd, "join-c1").length >= 1 &&
      queueStatus(sd, "join-c1") === "held",
    60_000, "arrived, run held at gate");
  check(saw, `C OK: arrived before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "join-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "join-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "join-c1");
  const ev = joinEvents(sd, "join-c1");
  check(drv2.rc === 0 && queueStatus(sd, "join-c1") === "done" &&
    String(r.value).includes("kill:yes:pairing:right:key=k1:item=charlie:matched=true:partner=alpha:pair=alpha+charlie") &&
    ev.length === 4 &&
    ev.filter((e: any) => e.event === "join-joined").length === 1,
    `C OK: SIGKILL cross-shift replay arrival exactly once, joins on after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "join-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "join-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:pairing:right:key=k1:item=charlie:matched=true:partner=alpha:pair=alpha+charlie"),
    `D OK: mock leg — host-owned join identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
