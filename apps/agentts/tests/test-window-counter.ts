#!/usr/bin/env bun
/**
 * Window-counter trap (PM sequence 2026-12-23g
 * slice 6).
 *   A. Basic: fixed counts exact, over-limit named
 *      count unchanged, fixed expiry resets, sliding
 *      expiry exact, status; journal + timeline +
 *      window-counter list query.
 *   B. Hostile: bad op/mode/limit/windowMs/amount,
 *      config drift, secret name/field, unknown
 *      field refused named WindowCounterRefusal,
 *      only clean hits journaled; direct-trap
 *      garbage same.
 *   C. Cross-shift: hit, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays the hit exactly once, counts on.
 *   D. Mock leg: host-owned window-counter identical.
 *   WINDOW_COUNTER_WORKDIR=<dir> bun tests/test-window-counter.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-window-counter.ts");
const WORKDIR = process.env.WINDOW_COUNTER_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "window-counter-"));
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
function window_counterEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["window-counter-hit", "window-counter-refused", "window-counter-status"].includes(e.event));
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
  const r = runMode(sd, "window-counter-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "window-counter-a1") === "done" &&
    lines.includes("api:hit:fixed:count=1/3:remaining=2:allowed=true:reason=hit:amount=1") &&
    lines.includes("api:hit:fixed:count=3/3:remaining=0:allowed=true:reason=hit:amount=2") &&
    lines.includes("api:hit:fixed:count=3/3:remaining=0:allowed=false:reason=over-limit") &&
    lines.includes("api:status:fixed:count=3/3:remaining=0:allowed=false:reason=status") &&
    (lines.match(/fast-fixed:hit:fixed:count=1\/1:remaining=0:allowed=true/g) ?? []).length === 2 &&
    lines.includes("fast-fixed:hit:fixed:count=1/1:remaining=0:allowed=false:reason=over-limit") &&
    lines.includes("fast-sliding:hit:sliding:count=2/2:remaining=0:allowed=false:reason=over-limit") &&
    lines.includes("fast-sliding:hit:sliding:count=1/2:remaining=1:allowed=true"),
    `A OK: fixed/sliding counts, expiry, over-limit exact (${lines.slice(0, 1300)} ${r.err.slice(0, 200)})`);
  const ev = window_counterEvents(sd, "window-counter-a1");
  check(ev.length === 11 &&
    ev.filter((e: any) => e.event === "window-counter-refused").length === 3 &&
    ev[2].reason === "over-limit" && ev[2].count === 3,
    `A OK: window-counter-hit/-refused journaled per decision (${ev.length} events)`);
  const tl = cli(["timeline", "window-counter-a1", "--state-dir", sd]);
  check(tl.out.includes('window-counter "api" fixed count=3/3 over-limit refused') &&
    tl.out.includes('window-counter "api" fixed count=1/3 hit allowed'),
    `A OK: timeline names the window-counter in plain words`);
  const list = cli(["window-counter", "list", "window-counter-a1", "--name", "api", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.windowCounter.length === 4 &&
    parsed.windowCounter.every((e: any) => e.name === "api"),
    `A OK: window-counter list --name --json queries the hits`);
  const plain = cli(["window-counter", "list", "window-counter-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('window-counter "api" fixed count=3/3 over-limit'),
    `A OK: window-counter list names over-limit in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "window-counter-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op WindowCounterRefusal") &&
    lines.includes("bad-mode WindowCounterRefusal") &&
    lines.includes("limit-zero WindowCounterRefusal") &&
    lines.includes("window-too-small WindowCounterRefusal") &&
    lines.includes("amount-zero WindowCounterRefusal") &&
    lines.includes("amount-over-limit WindowCounterRefusal") &&
    lines.includes("config-drift WindowCounterRefusal") && lines.includes("drifts") &&
    lines.includes("secret-name WindowCounterRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-field WindowCounterRefusal") &&
    lines.includes("unknown-field WindowCounterRefusal") &&
    lines.includes("clean api:hit:fixed:count=2/3"),
    `B OK: hostile specs refused named, clean hit intact (${lines.slice(0, 2000)})`);
  check(window_counterEvents(sd, "window-counter-b1").length === 2,
    `B OK: only the clean hits journaled (${window_counterEvents(sd, "window-counter-b1").length})`);
  const d = runMode(sd, "window-counter-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage WindowCounterRefusal") &&
    dlines.includes("direct-secret WindowCounterRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-drift WindowCounterRefusal") &&
    dlines.includes("clean api:hit:fixed:count=2/2") &&
    window_counterEvents(sd, "window-counter-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "window-counter-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => window_counterEvents(sd, "window-counter-c1").length >= 1 &&
      queueStatus(sd, "window-counter-c1") === "held",
    60_000, "hit, run held at gate");
  check(saw, `C OK: hit before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "window-counter-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "window-counter-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "window-counter-c1");
  const ev = window_counterEvents(sd, "window-counter-c1");
  check(drv2.rc === 0 && queueStatus(sd, "window-counter-c1") === "done" &&
    String(r.value).includes("kill:yes:api:hit:fixed:count=2/2") &&
    String(r.value).includes("allowed=false:reason=over-limit") &&
    ev.length === 3 && ev[2].event === "window-counter-refused",
    `C OK: SIGKILL cross-shift replay hit exactly once, counts on after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "window-counter-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "window-counter-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:api:hit:fixed:count=3/3:remaining=0:allowed=false:reason=over-limit"),
    `D OK: mock leg — host-owned window-counter identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
