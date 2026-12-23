#!/usr/bin/env bun
/**
 * Barrier trap (PM sequence 2026-12-23f slice 2).
 *   A. Basic: quorum-2-of-3 release, duplicate
 *      idempotent, late party passes, all-parties
 *      release, timeout named; journal + timeline +
 *      barrier list query.
 *   B. Hostile: undeclared party, duplicate/
 *      oversized parties, bad quorum/timeout,
 *      parties/quorum drift, secret party+name+
 *      field, unknown field refused named
 *      BarrierRefusal, only clean arrivals
 *      journaled; direct-trap garbage same.
 *   C. Cross-shift: two arrivals, park at a gate;
 *      driver SIGKILLed; gate answered while dead;
 *      restart replays arrivals exactly once, third
 *      arrival releases.
 *   D. Mock leg: host-owned barrier identical.
 *   BARRIER_WORKDIR=<dir> bun tests/test-barrier.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-barrier.ts");
const WORKDIR = process.env.BARRIER_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "barrier-"));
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
function barrierEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["barrier-arrived","barrier-released","barrier-timeout"].includes(e.event));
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
  const r = runMode(sd, "barrier-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "barrier-a1") === "done" &&
    lines.includes("sync:party=alice:status=waiting:arrived=[alice]:missing=[bob,carol]:dup=false:released=false") &&
    lines.includes("sync:party=alice:status=waiting:arrived=[alice]:missing=[bob,carol]:dup=true:released=false") &&
    lines.includes("sync:party=bob:status=released:arrived=[alice,bob]:missing=[carol]:dup=false:released=true") &&
    lines.includes("sync:party=carol:status=released:arrived=[alice,bob,carol]:missing=[]") &&
    lines.includes("all:party=bob:status=released:arrived=[alice,bob]:missing=[]:dup=false:released=true:timedOut=false:quorum=2") &&
    lines.includes("slow:party=bob:status=timeout:arrived=[alice]:missing=[bob,carol]:dup=false:released=false:timedOut=true"),
    `A OK: quorum release only at quorum, duplicate idempotent, late passes, all-parties release, timeout named (${lines.slice(0, 700)} ${r.err.slice(0, 200)})`);
  const ev = barrierEvents(sd, "barrier-a1");
  check(ev.filter((e) => e.event === "barrier-arrived").length === 8 &&
    ev.filter((e) => e.event === "barrier-released").length === 2 &&
    ev.filter((e) => e.event === "barrier-timeout").length === 1,
    `A OK: arrivals/releases/timeout journaled (${ev.length} events)`);
  const tl = cli(["timeline", "barrier-a1", "--state-dir", sd]);
  check(tl.out.includes('barrier "sync" released at quorum 2 (arrived [alice, bob])') &&
    tl.out.includes('barrier "slow" timed out'),
    `A OK: timeline names release + timeout in plain words`);
  const list = cli(["barrier", "list", "barrier-a1", "--name", "sync", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.barrier.length === 5 &&
    parsed.barrier.every((e: any) => e.name === "sync"),
    `A OK: barrier list --name --json queries the arrivals`);
  const plain = cli(["barrier", "list", "barrier-a1", "--name", "slow", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('barrier "slow" barrier-timeout'),
    `A OK: barrier list names the timeout in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "barrier-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("undeclared-party BarrierRefusal") && lines.includes("not in the declared parties") &&
    lines.includes("duplicate-parties BarrierRefusal") &&
    lines.includes("oversized-parties BarrierRefusal") &&
    lines.includes("bad-quorum BarrierRefusal") &&
    lines.includes("bad-timeout BarrierRefusal") &&
    lines.includes("parties-drift BarrierRefusal") && lines.includes("drift") &&
    lines.includes("quorum-drift BarrierRefusal") &&
    lines.includes("secret-party BarrierRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-name BarrierRefusal") &&
    lines.includes("secret-field BarrierRefusal") &&
    lines.includes("unknown-field BarrierRefusal") &&
    lines.includes("clean sync:party=bob:status=released:arrived=[alice,bob]"),
    `B OK: undeclared/drift/hostile specs refused named, clean release intact (${lines.slice(0, 1600)})`);
  check(barrierEvents(sd, "barrier-b1").length === 3,
    `B OK: only the clean arrivals + release journaled (${barrierEvents(sd, "barrier-b1").length})`);
  const d = runMode(sd, "barrier-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage BarrierRefusal") &&
    dlines.includes("direct-secret BarrierRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-undeclared BarrierRefusal") &&
    dlines.includes("clean sync:party=bob:status=released") &&
    barrierEvents(sd, "barrier-b2").length === 3,
    `B OK: direct trap() garbage + undeclared get the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "barrier-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => barrierEvents(sd, "barrier-c1").length >= 2 &&
      queueStatus(sd, "barrier-c1") === "held",
    60_000, "two arrivals recorded, run held at gate");
  check(saw, `C OK: arrivals recorded before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "barrier-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "barrier-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "barrier-c1");
  const ev = barrierEvents(sd, "barrier-c1");
  check(drv2.rc === 0 && queueStatus(sd, "barrier-c1") === "done" &&
    String(r.value).includes("kill:yes:sync:party=carol:status=released:arrived=[alice,bob,carol]") &&
    ev.filter((e) => e.event === "barrier-arrived").length === 3 &&
    ev.filter((e) => e.event === "barrier-released").length === 1,
    `C OK: SIGKILL cross-shift replay arrivals exactly once, third arrival releases (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "barrier-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "barrier-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:sync:party=bob:status=released:arrived=[alice,bob]") &&
    String(r.result?.value).includes("slow:party=bob:status=timeout"),
    `D OK: mock leg — host-owned barrier identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
