#!/usr/bin/env bun
/**
 * Blackboard trap (PM sequence 2026-12-23i slice 6).
 *   A. Basic: post t1+t2, claim t1, resolve t1, status;
 *      journal + timeline + blackboard list.
 *   B. Hostile: bad op, duplicate post, claim unknown/claimed, resolve non-claimant/resolved, secret name/payload/field, unknown field, id on status
 *      refused named BlackboardRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned blackboard same.
 *   BLACKBOARD_WORKDIR=<dir> bun tests/test-blackboard.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-blackboard.ts");
const WORKDIR = process.env.BLACKBOARD_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "blackboard-"));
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
  return journalEvents(sd, runId).filter((e) => ["blackboard-posted", "blackboard-claimed", "blackboard-resolved", "blackboard-status"].includes(e.event));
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
  const r = runMode(sd, "blackboard-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "blackboard-a1") === "done" &&
    lines.includes("board:post:posted:id=t1:topic=plan:claimedBy=null:open=[t1]:claimed=[]:resolved=[]") &&
    lines.includes("board:post:posted:id=t2:topic=review:claimedBy=null:open=[t1,t2]:claimed=[]:resolved=[]") &&
    lines.includes("board:claim:claimed:id=t1:topic=plan:claimedBy=ada:open=[t2]:claimed=[t1]:resolved=[]") &&
    lines.includes("board:resolve:resolved:id=t1:topic=plan:claimedBy=ada:open=[t2]:claimed=[]:resolved=[t1]") &&
    lines.includes("board:status:status:id=null:topic=null:claimedBy=null:open=[t2]:claimed=[]:resolved=[t1]"),
    `A OK: basic exact (${lines.slice(0, 1100)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "blackboard-a1");
  check(ev.length === 5,
    `A OK: blackboard events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "blackboard-a1", "--state-dir", sd]);
  check(tl.out.includes('blackboard "board" posted id=t1 claimedBy=null'),
    `A OK: timeline names the blackboard in plain words`);
  const list = cli(["blackboard", "list", "blackboard-a1", "--name", 'board', "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.blackboard.length === 5 &&
    parsed.blackboard.every((e: any) => e.name === 'board'),
    `A OK: blackboard list --name --json queries records`);
  const plain = cli(["blackboard", "list", "blackboard-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('blackboard "board" post posted id=t1 claimedBy=null open=[t1]'),
    `A OK: blackboard list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "blackboard-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op BlackboardRefusal") &&
    lines.includes("duplicate-post BlackboardRefusal") &&
    lines.includes("claim-unknown BlackboardRefusal") &&
    lines.includes("double-claim BlackboardRefusal") &&
    lines.includes("resolve-non-claimant BlackboardRefusal") &&
    lines.includes("resolve-resolved BlackboardRefusal") &&
    lines.includes("secret-in-payload BlackboardRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-name BlackboardRefusal") &&
    lines.includes("secret-field BlackboardRefusal") &&
    lines.includes("unknown-field BlackboardRefusal") &&
    lines.includes("id-on-status BlackboardRefusal") &&
    lines.includes("clean board:claim:claimed:id=t2:topic=review:claimedBy=bob:open=[]:claimed=[t2]:resolved=[t1]"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "blackboard-b1").length === 5,
    `B OK: only the clean records journaled (${trapEvents(sd, "blackboard-b1").length})`);
  const d = runMode(sd, "blackboard-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage BlackboardRefusal") &&
    dlines.includes("direct-secret BlackboardRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-double-claim BlackboardRefusal") &&
    dlines.includes("clean board:status:status:id=null:topic=null:claimedBy=null:open=[]:claimed=[t1]:resolved=[]") &&
    trapEvents(sd, "blackboard-b2").length === 3,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "blackboard-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "blackboard-c1").length >= 2 &&
      queueStatus(sd, "blackboard-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "blackboard-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "blackboard-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "blackboard-c1");
  const ev = trapEvents(sd, "blackboard-c1");
  check(drv2.rc === 0 && queueStatus(sd, "blackboard-c1") === "done" &&
    String(r.value).includes("kill:yes:board:status:status:id=null:topic=null:claimedBy=null:open=[]:claimed=[]:resolved=[t1]") &&
    ev.length === 4,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "blackboard-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "blackboard-d1") === "done" &&
    String(r.result?.value).includes('mock:board:post:posted:id=t1:topic=plan:claimedBy=null:open=[t1]:claimed=[]:resolved=[]'),
    `D OK: mock leg — host-owned blackboard identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
