#!/usr/bin/env bun
/**
 * Semaphore trap (PM sequence 2026-12-23g slice 7).
 *   A. Basic: acquire to full exact, over-acquire
 *      refused named, release frees, re-acquire,
 *      status; journal + timeline + semaphore list
 *      query.
 *   B. Hostile: bad holder/action/permits, permits
 *      drift, duplicate acquire, non-holder release,
 *      secret name/holder/field, unknown field
 *      refused named SemaphoreRefusal, only clean
 *      permits journaled; direct-trap garbage same.
 *   C. Cross-shift: acquire, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays the acquire exactly once, permits on.
 *   D. Mock leg: host-owned semaphore identical.
 *   SEMAPHORE_WORKDIR=<dir> bun tests/test-semaphore.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-semaphore.ts");
const WORKDIR = process.env.SEMAPHORE_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "semaphore-"));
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
function semaphoreEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["semaphore-acquired", "semaphore-released", "semaphore-status"].includes(e.event));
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
  const r = runMode(sd, "semaphore-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "semaphore-a1") === "done" &&
    lines.includes("gpu:acquire:alice:permits=2:holders=[alice]:available=1:status=available") &&
    lines.includes("gpu:acquire:bob:permits=2:holders=[alice,bob]:available=0:status=full") &&
    lines.includes("over-acquire SemaphoreRefusal") && lines.includes("over-acquire") &&
    lines.includes("gpu:release:alice:permits=2:holders=[bob]:available=1:status=released") &&
    lines.includes("gpu:acquire:carol:permits=2:holders=[bob,carol]:available=0:status=full") &&
    lines.includes("gpu:status:bob:permits=2:holders=[bob,carol]:available=0:status=full"),
    `A OK: permits exact, over-acquire named, release/re-acquire (${lines.slice(0, 1100)} ${r.err.slice(0, 200)})`);
  const ev = semaphoreEvents(sd, "semaphore-a1");
  check(ev.length === 5 && ev[1].available === 0 &&
    JSON.stringify(ev[4].holders) === JSON.stringify(["bob", "carol"]),
    `A OK: semaphore-acquired/-released/-status journaled (${ev.length} events)`);
  const tl = cli(["timeline", "semaphore-a1", "--state-dir", sd]);
  check(tl.out.includes('semaphore "gpu" acquired bob holders=[alice, bob] available=0') &&
    tl.out.includes('semaphore "gpu" released alice holders=[bob] available=1'),
    `A OK: timeline names the semaphore in plain words`);
  const list = cli(["semaphore", "list", "semaphore-a1", "--name", "gpu", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.semaphore.length === 5 &&
    parsed.semaphore.every((e: any) => e.name === "gpu"),
    `A OK: semaphore list --name --json queries the permits`);
  const plain = cli(["semaphore", "list", "semaphore-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('semaphore "gpu" acquire bob holders=[alice,bob] available=0'),
    `A OK: semaphore list names holders in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "semaphore-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-holder SemaphoreRefusal") &&
    lines.includes("bad-action SemaphoreRefusal") &&
    lines.includes("permits-zero SemaphoreRefusal") &&
    lines.includes("permits-oversized SemaphoreRefusal") &&
    lines.includes("permits-drift SemaphoreRefusal") && lines.includes("drifts") &&
    lines.includes("duplicate-acquire SemaphoreRefusal") &&
    lines.includes("non-holder-release SemaphoreRefusal") && lines.includes("non-holder") &&
    lines.includes("release-with-permits SemaphoreRefusal") &&
    lines.includes("secret-holder SemaphoreRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-name SemaphoreRefusal") &&
    lines.includes("secret-field SemaphoreRefusal") &&
    lines.includes("unknown-field SemaphoreRefusal") &&
    lines.includes("clean gpu:acquire:bob:permits=2:holders=[alice,bob]:available=0"),
    `B OK: hostile specs refused named, clean acquire intact (${lines.slice(0, 2000)})`);
  check(semaphoreEvents(sd, "semaphore-b1").length === 2,
    `B OK: only the clean permits journaled (${semaphoreEvents(sd, "semaphore-b1").length})`);
  const d = runMode(sd, "semaphore-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage SemaphoreRefusal") &&
    dlines.includes("direct-secret SemaphoreRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-over-acquire SemaphoreRefusal") &&
    dlines.includes("clean gpu:release:alice:permits=1:holders=[]:available=1") &&
    semaphoreEvents(sd, "semaphore-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "semaphore-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => semaphoreEvents(sd, "semaphore-c1").length >= 1 &&
      queueStatus(sd, "semaphore-c1") === "held",
    60_000, "acquired, run held at gate");
  check(saw, `C OK: acquired before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "semaphore-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "semaphore-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "semaphore-c1");
  const ev = semaphoreEvents(sd, "semaphore-c1");
  check(drv2.rc === 0 && queueStatus(sd, "semaphore-c1") === "done" &&
    String(r.value).includes("kill:yes:gpu:acquire:bob:permits=1:holders=[bob]:available=0") &&
    ev.length === 3 && ev[2].holder === "bob",
    `C OK: SIGKILL cross-shift replay acquire exactly once, permits on after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "semaphore-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "semaphore-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:gpu:acquire:bob:permits=2:holders=[alice,bob]:available=0:status=full"),
    `D OK: mock leg — host-owned semaphore identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
