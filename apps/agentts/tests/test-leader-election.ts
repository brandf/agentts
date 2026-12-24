#!/usr/bin/env bun
/**
 * Leader-election trap (PM sequence 2026-12-23i slice 4).
 *   A. Basic: campaign ada term1 elected, heartbeat, campaign bob term2 lost, status;
 *      journal + timeline + leader-election list.
 *   B. Hostile: bad op, stale term, split-brain, non-leader heartbeat, bad votes/quorum, secret name/candidate/field, unknown field, candidate on status
 *      refused named LeaderElectionRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned leader-election same.
 *   LEADER_ELECTION_WORKDIR=<dir> bun tests/test-leader-election.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-leader-election.ts");
const WORKDIR = process.env.LEADER_ELECTION_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "leader-election-"));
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
  return journalEvents(sd, runId).filter((e) => ["leader-election-elected", "leader-election-lost", "leader-election-heartbeat", "leader-election-status"].includes(e.event));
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
  const r = runMode(sd, "leader-election-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "leader-election-a1") === "done" &&
    lines.includes("cluster:campaign:elected:leader=ada:term=1:votes=2:quorum=2:heartbeats=0") &&
    lines.includes("cluster:heartbeat:heartbeat:leader=ada:term=1:votes=null:quorum=null:heartbeats=1") &&
    lines.includes("cluster:campaign:lost:leader=ada:term=2:votes=1:quorum=2:heartbeats=1") &&
    lines.includes("cluster:status:status:leader=ada:term=1:votes=null:quorum=null:heartbeats=1"),
    `A OK: basic exact (${lines.slice(0, 1100)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "leader-election-a1");
  check(ev.length === 4,
    `A OK: leader-election events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "leader-election-a1", "--state-dir", sd]);
  check(tl.out.includes('leader-election "cluster" elected leader=ada term=1'),
    `A OK: timeline names the leader-election in plain words`);
  const list = cli(["leader-election", "list", "leader-election-a1", "--name", 'cluster', "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.leaderElection.length === 4 &&
    parsed.leaderElection.every((e: any) => e.name === 'cluster'),
    `A OK: leader-election list --name --json queries records`);
  const plain = cli(["leader-election", "list", "leader-election-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('leader-election "cluster" campaign elected leader=ada term=1 heartbeats=0'),
    `A OK: leader-election list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "leader-election-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op LeaderElectionRefusal") &&
    lines.includes("stale-term LeaderElectionRefusal") && lines.includes("stale term") &&
    lines.includes("split-brain LeaderElectionRefusal") &&
    lines.includes("non-leader-heartbeat LeaderElectionRefusal") &&
    lines.includes("bad-votes LeaderElectionRefusal") &&
    lines.includes("bad-quorum LeaderElectionRefusal") &&
    lines.includes("secret-candidate LeaderElectionRefusal") &&
    lines.includes("secret-name LeaderElectionRefusal") &&
    lines.includes("secret-field LeaderElectionRefusal") && lines.includes("secret-named") &&
    lines.includes("unknown-field LeaderElectionRefusal") &&
    lines.includes("candidate-on-status LeaderElectionRefusal") &&
    lines.includes("clean cluster:heartbeat:heartbeat:leader=ada:term=2:votes=null:quorum=null:heartbeats=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "leader-election-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "leader-election-b1").length})`);
  const d = runMode(sd, "leader-election-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage LeaderElectionRefusal") &&
    dlines.includes("direct-secret LeaderElectionRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-stale LeaderElectionRefusal") &&
    dlines.includes("clean cluster:status:status:leader=ada:term=2:votes=null:quorum=null:heartbeats=0") &&
    trapEvents(sd, "leader-election-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "leader-election-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "leader-election-c1").length >= 1 &&
      queueStatus(sd, "leader-election-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "leader-election-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "leader-election-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "leader-election-c1");
  const ev = trapEvents(sd, "leader-election-c1");
  check(drv2.rc === 0 && queueStatus(sd, "leader-election-c1") === "done" &&
    String(r.value).includes("kill:yes:cluster:status:status:leader=bob:term=2:votes=null:quorum=null:heartbeats=1") &&
    ev.length === 4,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "leader-election-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "leader-election-d1") === "done" &&
    String(r.result?.value).includes('mock:cluster:campaign:elected:leader=ada:term=1:votes=2:quorum=2:heartbeats=0'),
    `D OK: mock leg — host-owned leader-election identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
